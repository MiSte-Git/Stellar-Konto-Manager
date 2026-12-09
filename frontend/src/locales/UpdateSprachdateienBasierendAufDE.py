import json
import os
import argparse
from argparse import RawTextHelpFormatter
import getpass
import subprocess
import sys
import re
from typing import Dict, Any, Set

# Optionaler Import nur bei Bedarf
# (vermeidet harten Import-Fehler, wenn nur DeepL genutzt wird)
try:
    from openai import OpenAI  # type: ignore
except Exception:  # pragma: no cover
    OpenAI = None  # type: ignore

# Optionaler Import für die Keyring-Anbindung (siehe resolve_api_key()) - fehlt das
# Paket, verhält sich das Skript wie vorher (nur Umgebungsvariable + Eingabeaufforderung).
try:
    import keyring  # type: ignore
    from keyring.backends.fail import Keyring as _FailKeyring  # type: ignore
except Exception:  # pragma: no cover
    keyring = None  # type: ignore
    _FailKeyring = None  # type: ignore

BASE_LANG = "de"
TARGET_LANGS = ["en", "nl", "es", "fr", "it", "fi", "hr", "ru"]
# Standard-Basispfad: Verzeichnis dieser Datei, damit Aufruf von überall funktioniert
BASE_PATH = os.path.dirname(os.path.abspath(__file__))
# Verzeichnis für Hash-Manifeste
HASH_DIR = os.path.join(BASE_PATH, ".i18n_hash")
# Keyring-"Service"-Name (== Eintrag/Ordner im OS-Schlüsselbund), Standard - per
# DEEPL_KEYRING_SERVICE / OPENAI_KEYRING_SERVICE überschreibbar, falls ein bereits
# vorhandener Keyring-Eintrag einen anderen Namen nutzt.
DEFAULT_KEYRING_SERVICE = "SKM-i18n"


def load_json(file: str) -> Dict[str, Any]:
    """Lade eine JSON-Datei."""
    try:
        with open(file, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        print(f"⚠️ Datei nicht gefunden: {file}")
        return {}
    except json.JSONDecodeError:
        print(f"⚠️ Ungültiges JSON in: {file}")
        return {}


def save_json(file: str, data: Dict[str, Any]) -> None:
    """Speichere eine JSON-Datei.

    newline="\\n" erzwingt LF-Zeilenenden unabhängig vom Betriebssystem:
    Ohne dieses Argument übersetzt Python im Textmodus unter Windows jedes
    \\n beim Schreiben in \\r\\n, obwohl das Repo (.gitattributes: *.json
    text eol=lf) LF erwartet. Ergebnis war reines CRLF-Rauschen bei jedem
    Lauf, das git status als "modified" markierte, obwohl sich inhaltlich
    nichts geändert hatte.
    """
    try:
        with open(file, "w", encoding="utf-8", newline="\n") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        print(f"💾 Datei gespeichert: {file}")
    except Exception as e:
        print(f"❌ Fehler beim Speichern von {file}: {e}")


def translate_text_openai(text: str, target_lang: str, api_key: str) -> str | None:
    """Übersetze via OpenAI Chat Completions."""
    if not OpenAI:
        raise RuntimeError(
            "openai-Paket ist nicht installiert. Bitte 'pip install openai' ausführen oder Provider 'deepl' verwenden."
        )
    try:
        client = OpenAI(api_key=api_key)
        response = client.chat.completions.create(
            model="gpt-4o",
            messages=[
                {
                    "role": "system",
                    "content": (
                        f"Übersetze den folgenden Text präzise ins {target_lang}. Behalte den Kontext und die Bedeutung bei. "
                        "Platzhalter der Form __KEEP_TERM_1__, __KEEP_EN_TERM_1__ oder __KEEP_VAR_1__ sowie {{...}}-Variablen exakt unverändert übernehmen."
                    ),
                },
                {"role": "user", "content": text},
            ],
        )
        msg = response.choices[0].message if response and response.choices else None
        content = (msg.content if msg and hasattr(msg, "content") and isinstance(msg.content, str) else "")
        translated = content.strip()
        return translated if translated else text
    except Exception as e:
        print(f"❌ Fehler bei OpenAI-Übersetzung nach {target_lang}: {e}")
        return None


def translate_text_deepl(text: str, target_lang: str, api_key: str, api_url: str | None = None) -> str:
    """Übersetze via DeepL REST API ohne zusätzliche Abhängigkeiten.
    Setzt 'DEEPL_API_URL' optional, sonst api-free.deepl.com.
    Bei Fehlern wird eine Exception geworfen, damit die aktuelle Sprache abgebrochen werden kann.
    Bei 429 (Rate Limit) wird mit Backoff automatisch erneut versucht, statt sofort abzubrechen.
    """
    import time
    import urllib.request
    import urllib.error

    raw_url = api_url if api_url is not None else os.getenv("DEEPL_API_URL")
    url: str = (raw_url or "https://api-free.deepl.com/v2/translate")
    url = url.strip()
    # DeepL hat die Form-Body-Authentifizierung (auth_key als POST-Parameter) im
    # November 2025 abgeschaltet. Stattdessen: Header-basierte Auth + JSON-Body.
    #
    # source_lang: Diese Pipeline übersetzt strukturell IMMER DE -> EN (Phase A) oder
    # vom bereits geschriebenen EN-Pivot in eine der anderen 7 Sprachen (Phase B) - die
    # Quellsprache ist also nie unbekannt und lässt sich direkt aus target_lang ableiten
    # (target=EN -> Quelle ist zwingend DE; jedes andere Ziel -> Quelle ist zwingend EN).
    # Ohne source_lang verlässt sich DeepL auf Auto-Detection, die bei kurzen,
    # kontextlosen Strings (einzelne Wörter ohne Satzkontext) ambige/falsche Ergebnisse
    # liefert. Konkret beobachtet und gegen die echte API verifiziert: "(leer)" wurde
    # als Afrikaans erkannt (detected_source_language: "AF") und zu "(learn)" statt
    # "(empty)" übersetzt; mit explizitem source_lang="DE" korrekt zu "(blank)".
    body = {
        "text": [text],
        "target_lang": target_lang.upper(),  # z. B. EN, DE, FR
        "source_lang": "DE" if target_lang.upper() == "EN" else "EN",
    }
    if body["source_lang"] == "EN":
        body["formality"] = "prefer_less"
    data = json.dumps(body).encode("utf-8")

    max_retries = 5
    backoff = 2.0
    time.sleep(0.25)  # kleine, proaktive Drosselung, um 429s von vornherein seltener zu machen
    for attempt in range(max_retries):
        req = urllib.request.Request(url, data=data, method="POST")
        req.add_header("Content-Type", "application/json")
        req.add_header("Authorization", f"DeepL-Auth-Key {api_key}")
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
                trans_list = payload.get("translations") or []
                if trans_list:
                    return (trans_list[0].get("text") or text).strip()
                raise RuntimeError("DeepL: leere Antwort erhalten")
        except urllib.error.HTTPError as e:
            if e.code == 429:
                if attempt < max_retries - 1:
                    print(f"INFO: DeepL 429 (Rate Limit) - warte {backoff:.0f}s und versuche erneut ({attempt + 1}/{max_retries})")
                    time.sleep(backoff)
                    backoff *= 2
                    continue
                raise RuntimeError("DeepL: 429 Too Many Requests (Rate Limit) - auch nach mehreren Versuchen. Abbruch der aktuellen Sprache.")
            raise RuntimeError(f"DeepL: HTTP {e.code} {e.reason}")
        except urllib.error.URLError as e:
            raise RuntimeError(f"DeepL: Netzwerkfehler: {e.reason}")
        except Exception as e:
            raise RuntimeError(f"DeepL: unbekannter Fehler: {e}")


def translate_text(
    text: str,
    target_lang: str,
    provider: str,
    openai_key: str | None,
    deepl_key: str | None,
) -> str | None:
    if provider == "openai":
        if not openai_key:
            raise RuntimeError("OPENAI_API_KEY fehlt in der Umgebung.")
        return translate_text_openai(text, target_lang, openai_key)
    elif provider == "deepl":
        if not deepl_key:
            raise RuntimeError("DEEPL_API_KEY (oder DEEPL_AUTH_KEY) fehlt in der Umgebung.")
        return translate_text_deepl(text, target_lang, deepl_key)
    else:
        raise RuntimeError(f"Unbekannter Provider: {provider}")


# -------- Original-Key Handling (never translate, copy from de.json) --------
ORIGINAL_RE = re.compile(r'(^|\.)original$')
# Sonderzeichen-Erkennung (z.B. ★, Emojis), die wir nicht verlieren dürfen.
# Enthält bewusst KEINE gängige Interpunktion (&, Gedankenstriche, Ellipse,
# typografische Anführungszeichen, Guillemets) - ein Übersetzer/DeepL darf diese
# legitim an die Zielsprache anpassen (z.B. "&" -> "und"/"and", "–" -> ein anderer
# Strich-Stil). Wären sie hier als "special" gelistet, würde jede solche (inhaltlich
# korrekte) Abweichung _preserve_special_chars dazu bringen, die KOMPLETTE Übersetzung
# zu verwerfen und stattdessen den unübersetzten deutschen Text durchzureichen - das
# ist genau der Bug, der bei "&" und "–" beobachtet wurde. Echte Icons/Symbole wie
# ★ oder Emoji bleiben weiterhin geschützt.
SPECIAL_CHAR_RE = re.compile(
    r"[^\w\s.,;:!?'\"()\[\]{}<>\\\-\/"
    r"&–—―‐‑‒…"
    r"‘’‚‛“”„‟"
    r"«»‹›]"
)

def is_original_key(path: str) -> bool:
    return bool(ORIGINAL_RE.search(path))

def _handle_skip_original(path: str, counters: Dict[str, int] | None = None) -> None:
    # Log and increment skipped counter; raise and catch for UI-compat string
    print(f"Überspringe Übersetzung für Original-Key: {path}")
    if counters is not None:
        counters['skippedOriginalKeysCount'] = counters.get('skippedOriginalKeysCount', 0) + 1
    try:
        raise Exception('i18n.translate.skipOriginal:' + path)
    except Exception:
        # Swallow to continue processing
        pass


def _extract_special_chars(text: str) -> Set[str]:
    """Finde Sonderzeichen, die nicht zu Standard-Punktuation gehören (z.B. ★, Emojis)."""
    return set(re.findall(SPECIAL_CHAR_RE, text or ""))


def _preserve_special_chars(
    source: Any,
    translated: str,
    path: str,
    counters: Dict[str, int] | None = None,
    failed_paths: Set[str] | None = None,
) -> str:
    """
    Stellt sicher, dass Sonderzeichen (z.B. ★, Emojis) aus dem Quelltext nicht verloren
    gehen. Falls Zeichen fehlen, wird der Quelltext zurückgegeben, um Layout/Ikonen zu
    bewahren.

    Konkret beobachtet (quiz.json, mehrere l*.q*.d.fb/c.fb-Feedback-Texte mit Emoji):
    dieser Fallback feuerte bei einem älteren DeepL-Lauf, weil das Emoji in der
    Übersetzung fehlte - der deutsche Text blieb (korrekt, absichtlich) stehen. Das
    Problem war nicht der Fallback selbst, sondern dass er komplett unsichtbar blieb:
    weder in der Abschluss-Zusammenfassung sichtbar (siehe preservedSpecialCharKeys in
    main()) noch als "nicht wirklich fertig" markiert - der Key landete trotzdem mit
    aktuellem Hash im Manifest, ein inkrementeller Folgelauf hat ihn nie wieder
    angefasst, obwohl DeepL das Emoji inzwischen zuverlässig überträgt. failed_paths
    (falls übergeben) schließt den Key jetzt von der Manifest-Aktualisierung aus - der
    nächste Lauf versucht es automatisch erneut, statt den Fallback für immer
    einzufrieren.
    """
    if not isinstance(source, str):
        return translated
    specials = _extract_special_chars(source)
    if not specials:
        return translated
    translated_str = translated if isinstance(translated, str) else str(translated)
    missing = [ch for ch in specials if ch not in translated_str]
    if missing:
        if counters is not None:
            counters['preservedSpecialCharKeys'] = counters.get('preservedSpecialCharKeys', 0) + 1
        if failed_paths is not None:
            failed_paths.add(path)
        print(f"INFO: Bewahre Sonderzeichen für {path}: {''.join(missing)} → Originaltext übernommen")
        return source
    return translated_str


# Mindestlänge, ab der eine wortgleiche "Übersetzung" als verdächtig gilt. Kürzere/
# einwortige Texte (Markennamen, Codes, URLs) sind legitim sprachübergreifend identisch -
# z.B. "Multisig: N-of-M" (17 Zeichen) wäre ein echter, aber bewusst NICHT abgedeckter
# Fall (siehe 81-Instanzen-Root-Cause-Analyse). Das Leerzeichen-Kriterium schließt
# einzelne technische Tokens zusätzlich aus.
ECHO_MIN_LEN = 20


def _looks_like_untranslated_echo(source: Any, translated: str) -> bool:
    """
    Erkennt einen DeepL-Response, der zwar erfolgreich (nicht None) war, aber textlich
    IDENTISCH zum Ausgangstext ist - keine tatsächliche Übersetzung stattgefunden hat.

    Konkret beobachtet (81-Instanzen-Analyse, "Phase B übersetzt Key für manche Sprachen
    gar nicht"): 16 von 23 betroffenen Keys enthielten KEIN Sonderzeichen und wurden daher
    nie von _preserve_special_chars aufgefangen (dort geht nichts "verloren", wenn der
    komplette Text unverändert zurückkommt). Bisher wurde ein solcher Response als Erfolg
    gewertet und der Hash dauerhaft gesperrt - kein späterer Lauf hat es je erneut
    versucht, obwohl Live-Tests zeigen, dass DeepL dieselben Texte heute korrekt übersetzt
    (reine historische/transiente Modellvarianz, kein reproduzierbarer Bug). Nur
    ausreichend lange, mehrwortige Texte werden gewertet (siehe ECHO_MIN_LEN), um legitime
    sprachübergreifend identische kurze Begriffe nicht fälschlich als Fehler zu markieren.
    """
    if not isinstance(source, str) or not isinstance(translated, str):
        return False
    src = source.strip()
    tgt = translated.strip()
    if src != tgt:
        return False
    if len(src) < ECHO_MIN_LEN or " " not in src:
        return False
    if not _has_translatable_letters(protect_tech_terms(src)[0]):
        # Besteht nur aus Fachbegriffen (z.B. "Secret Key / Public Key") - die bleiben
        # per Entscheidung in allen Sprachen englisch, Gleichheit ist hier korrekt.
        return False
    return True


# -------- Klammer-Begriffe vor Übersetzung schützen --------
KEEP_EN_RE = re.compile(r"\(([^()]*)\)")
# ASCII_EN_ALLOWED prüft nur das ZEICHEN-Alphabet (verhindert Umlaute/Sonderzeichen),
# nicht ob der Inhalt tatsächlich Englisch ist - Deutsch ohne Umlaute ist genauso ASCII
# (z.B. "leer", "schnell", "systembedingt" oder ganze Phrasen wie "zum Aktivieren").
# ASCII_EN_ALLOWED bleibt daher bewusst als reine Zeichen-Vorprüfung bestehen; das
# eigentliche Gate unten (_looks_like_kept_english_term) verlangt zusätzlich ein
# konkretes Signal für "das ist ein bewusst beibehaltener Fachbegriff", nicht irgendein
# ASCII-Text.
ASCII_EN_ALLOWED = re.compile(r"^[A-Za-z0-9 ,._\-/:]+$")



# Bindestrich-Komposita, deren letzter Teil ein gewöhnliches deutsches Wort ist, obwohl
# der Rest des Kompositums (Großbuchstabe/Ziffer) wie ein Fachbegriff aussieht - konkret
# zweimal unabhängig gefunden: "Hash-Vorlage" und "M-Adresse" (siehe
# _looks_like_kept_english_term-Docstring für die ausführliche Begründung, warum das
# NICHT über eine allgemeine Form-Regel lösbar ist). Bewusst eine kleine, kuratierte
# Denylist statt eines Wörterbuchs: jeder Eintrag hier bedeutet zweifelsfrei "das ist
# deutsch, nicht schützen" (keine Fehlalarme möglich) - ein noch nicht gelisteter Fall
# bleibt einfach beim bisherigen (sicheren) Default "schützen" hängen, bis er auffällt
# und ergänzt wird. Kleingeschrieben, da nur das Wort selbst verglichen wird.
GERMAN_COMPOUND_TAILS_NOT_KEPT = {"vorlage", "adresse"}


def _looks_like_kept_english_term(inner: str) -> bool:
    """Grenzt "Mehrfachsignatur (Multi-Signature)" (schützen) von "(leer)"/"(zum
    Aktivieren)" (normal übersetzen) ab. Reines ASCII-Alphabet allein reicht nicht -
    gewöhnliche deutsche Wörter/Sätze ohne Umlaute sind ebenfalls ASCII (konkret
    beobachtet: "(leer)" wurde dadurch in Phase A/DE->EN maskiert, die Übersetzung
    "empty" kam nie an, EN blieb wörtlich "(leer)" stehen).

    Zwei Kriterien, beide müssen erfüllt sein:
    - Kein Leerzeichen: schließt mehrwortige deutsche Phrasen/Sätze aus (die absolute
      Mehrheit der falschen Treffer, z.B. "einmalig beim ersten Aktivieren").
    - Enthält eine Ziffer, einen Großbuchstaben oder eines von "_:/" - ein Signal für
      bewusst gewählte Fachbegriffe/Codes (Testnet, uint64, ed25519, MEMO_RETURN, M...,
      CODE:ISSUER, S-Key) statt eines gewöhnlichen klein geschriebenen Wortes (leer,
      optional, schnell).
    Kein Wörterbuch, keine Sprachdetektion - bewusst konservativ und mechanisch, um das
    Verhalten nachvollziehbar und testbar zu halten. Deckt nicht jeden Fall ab (z.B.
    "Alle" bliebe fälschlich geschützt, da großgeschrieben), reduziert die Falsch-
    Positiv-Rate aber drastisch gegenüber der reinen ASCII-Prüfung.

    Dritte, bewusst enger gefasste Ergänzung für Bindestrich-Komposita ("Hash-Vorlage",
    "M-Adresse" wurden dadurch fälschlich geschützt und blieben unübersetzt): Eine
    allgemeine Form-Regel ("beide Seiten müssen das Signal erfüllen") wurde geprüft und
    verworfen, weil sie sich als nicht tragfähig erwiesen hat - "S-Key" (muss geschützt
    bleiben) und "M-Adresse" (darf nicht geschützt bleiben) haben exakt dieselbe Form
    (ein Großbuchstabe + ein großgeschriebenes Wort), ebenso "Multi-Signature" (muss
    geschützt bleiben) und "Hash-Vorlage" (darf nicht). Deutsche Substantive werden
    genauso großgeschrieben wie englische Fachbegriffe/Eigennamen - Form allein
    (Länge, Großschreibung, Bindestrich-Position) kann die beiden Sprachen hier nicht
    unterscheiden, das ist keine Lücke in der Regel, sondern eine echte Mehrdeutigkeit.
    Deshalb: nur der Wortteil NACH dem letzten Bindestrich wird gegen
    GERMAN_COMPOUND_TAILS_NOT_KEPT geprüft (kleine, gezielte Denylist statt Form-Regel);
    ein Treffer schaltet den Schutz für das gesamte Kompositum ab.
    """
    if not inner or " " in inner:
        return False
    if not re.search(r"[0-9A-Z_:/]", inner):
        return False
    # Reine Kleinwort-Aufzählungen mit Schrägstrich ("niedrig/mittel/hoch") sind
    # gewöhnlicher Text, kein Fachbegriff - der "/" allein ist hier kein Signal.
    # Konkret beobachtet: "Threshold (niedrig/mittel/hoch)" blieb in en/fr deutsch.
    if re.fullmatch(r"[a-zäöüß]+(?:/[a-zäöüß]+)+", inner):
        return False
    if "-" in inner:
        tail = inner.rsplit("-", 1)[-1]
        if tail.lower() in GERMAN_COMPOUND_TAILS_NOT_KEPT:
            return False
    return True


def protect_parenthesized_english(text: str) -> tuple[str, dict[str, str]]:
    """
    Maskiert englische Begriffe in Klammern, damit die Übersetzung sie nicht verändert.
    Beispiel: \"Mehrfachsignatur (Multi-Signature)\" -> \"Mehrfachsignatur (__KEEP_EN_TERM_1__)\".
    """
    placeholders: dict[str, str] = {}
    if not isinstance(text, str) or "(" not in text or ")" not in text:
        return text, placeholders

    def _repl(match: re.Match[str]) -> str:
        inner = match.group(1)
        # Bereits maskierte Variablen ("({{code}})" -> "(__KEEP_VAR_1__)") nicht erneut maskieren:
        # das verschachtelte Token würde beim Wiederherstellen nicht mehr aufgelöst.
        if KEEP_PLACEHOLDER_RE.fullmatch(inner or ""):
            return match.group(0)
        if not inner or not ASCII_EN_ALLOWED.fullmatch(inner) or not _looks_like_kept_english_term(inner):
            return match.group(0)
        placeholder = f"__KEEP_EN_TERM_{len(placeholders) + 1}__"
        placeholders[placeholder] = inner
        return f"({placeholder})"

    return KEEP_EN_RE.sub(_repl, text), placeholders


def restore_parenthesized_english(text: str, mapping: dict[str, str]) -> str:
    """Setzt zuvor maskierte Klammer-Begriffe wieder zurück (Platzhalter → Original)."""
    if not mapping or not isinstance(text, str):
        return text
    restored = text
    for placeholder, original in mapping.items():
        restored = restored.replace(placeholder, original)
    return restored


def protect_parenthesized_english_for_target(text: str, target_lang: str) -> tuple[str, dict[str, str]]:
    """Wendet protect_parenthesized_english() NUR für Phase A (DE -> EN, target_lang == "en")
    an. Grund: Die Maskierung soll bewusst gewählte englische Fachbegriffe in einem
    NICHT-englischen Quelltext bewahren (z.B. "Mehrfachsignatur (Multi-Signature)"). In
    Phase B (EN-Pivot -> andere Sprache) ist der Quelltext aber bereits vollständig
    Englisch - ASCII_EN_ALLOWED matcht dort JEDES kurze Klammer-Wort (nicht nur bewusst
    beibehaltene Fachbegriffe), maskiert es zu einem Platzhalter-Token, und DeepL lässt
    einen Platzhalter-Token (keine natürliche Sprache) unverändert stehen - die Übersetzung
    kommt dadurch nie an. Konkret beobachtet: "(empty)" blieb dadurch in allen 7
    Nicht-EN-Sprachen unübersetzt "(empty)" statt z.B. "(vacío)"/"(leer)"/... zu werden.
    """
    if target_lang != "en":
        return text, {}
    return protect_parenthesized_english(text)


# -------- Fachbegriffe: in allen Sprachen englisch lassen --------
# Entscheidung (Okt. 2026): Stellar-/Krypto-Fachbegriffe werden in KEINER Sprache
# übersetzt, auch nicht im deutschen Quelltext. Anlass war eine Stichprobe über alle
# Sprachen: DeepL hat "Trustline" in 93 Keys als "Kreditlinie" übersetzt (fi, it, ru,
# es, fr, hr) - fachlich falsch - und Begriffe wie Trustline, Memo, Signer, Threshold
# je Key mal übersetzt, mal englisch gelassen. Ein DeepL-Glossar wurde verworfen:
# Platzhalter wirken für beide Provider (DeepL + OpenAI), in beiden Phasen (DE -> EN und
# EN -> andere) und brauchen keine Glossar-Verwaltung pro Sprachpaar.
# Neue Begriffe einfach hier ergänzen. Mehrwortige Begriffe matchen mit Leerzeichen
# oder Bindestrich ("Public Key" / "Public-Key"), Plural-Endung -s/-n ist erlaubt
# (Trustlines, Signern). Groß-/Kleinschreibung wird aus dem Quelltext übernommen.
TECH_TERMS = [
    "Muxed Account",
    "Claimable Balance",
    "Batch-Convert",
    "Sequence Number",
    "Secret Key",
    "Public Key",
    "Trustline",
    "Multi-Signature",
    "Multisig",
    "Signer",
    "Threshold",
    "Memo",
    "Anchor",
    "Asset",
    "Token",
    "Wallet",
    "Testnet",
    "Mainnet",
    "Lumen",
]


def _term_pattern(term: str) -> str:
    words = [re.escape(w) for w in term.split()]
    # (?<![\w{]): nicht innerhalb von i18next-Variablen wie {{memo}} / {memo}.
    return r"(?<![\w{])" + r"[ \-]".join(words) + r"(?:s|n)?(?!\w)"


# Längere Begriffe zuerst, damit "Muxed Account" vor Teilbegriffen greift.
TECH_TERM_RXS = [
    (t, re.compile(_term_pattern(t), re.IGNORECASE))
    for t in sorted(TECH_TERMS, key=len, reverse=True)
]
TECH_TERM_RE = re.compile("|".join(rx.pattern for _, rx in TECH_TERM_RXS), re.IGNORECASE)
KEEP_PLACEHOLDER_RE = re.compile(r"__KEEP_(?:EN_TERM|TERM|VAR)_\d+__")

# -------- i18next-Variablen: {{name}} nie übersetzen --------
# DeepL behandelt "{{time}}" als normalen Text und übersetzt den Variablennamen mit
# (konkret beobachtet, 35 Keys in 8 Sprachen: {{time}} -> {{tempo}}/{{время}},
# {{detail}} -> {{détail}}/{{detalle}}/{{dettaglio}}, {{date}} -> {{datum}}/{{fecha}} ...).
# i18next findet die Variable dann nicht mehr und zeigt den Platzhalter roh an.
# Maskierung wie bei den Fachbegriffen; fehlt ein Token in der Antwort, greift dieselbe
# Fehlerbehandlung (translate_protected -> None, nächster Lauf versucht es erneut).
I18N_VAR_RE = re.compile(r"\{\{[^{}]*\}\}")


def protect_i18n_vars(text: str) -> tuple[str, dict[str, str]]:
    """Ersetzt {{...}}-Variablen durch __KEEP_VAR_n__. Beispiel: "Dauer: {{time}}" -> "Dauer: __KEEP_VAR_1__"."""
    placeholders: dict[str, str] = {}
    if not isinstance(text, str) or "{{" not in text:
        return text, placeholders

    def _repl(match: re.Match[str]) -> str:
        placeholder = f"__KEEP_VAR_{len(placeholders) + 1}__"
        placeholders[placeholder] = match.group(0)
        return placeholder

    return I18N_VAR_RE.sub(_repl, text), placeholders


def rx_fullmatch(term: str, text: str) -> bool:
    return bool(re.fullmatch(_term_pattern(term), text, re.IGNORECASE))


def protect_tech_terms(text: str) -> tuple[str, dict[str, str]]:
    """Ersetzt Fachbegriffe aus TECH_TERMS durch Platzhalter __KEEP_TERM_n__.
    Beispiel: "Trustline anlegen" -> "__KEEP_TERM_1__ anlegen".
    Gilt in BEIDEN Phasen (anders als protect_parenthesized_english): die Begriffe sind
    eine feste Liste, keine Heuristik, daher gibt es in Phase B keine Fehlalarme.
    """
    placeholders: dict[str, str] = {}
    if not isinstance(text, str) or not text:
        return text, placeholders

    def _repl(match: re.Match[str]) -> str:
        placeholder = f"__KEEP_TERM_{len(placeholders) + 1}__"
        found = match.group(0)
        # Deutscher Dativ-Plural ("mit den Signern") -> englischer Plural ("Signers"):
        # Ziel ist nie Deutsch, die -n-Form wäre in jeder Zielsprache falsch.
        if found[-1:].lower() == "n" and any(len(found) == len(t) + 1 for t in TECH_TERMS if rx_fullmatch(t, found)):
            found = found[:-1] + "s"
        placeholders[placeholder] = found
        return placeholder

    return TECH_TERM_RE.sub(_repl, text), placeholders


def _has_translatable_letters(text: str) -> bool:
    """True, wenn nach Entfernen aller Platzhalter noch Buchstaben übrig sind."""
    rest = KEEP_PLACEHOLDER_RE.sub("", text or "")
    return bool(re.search(r"[^\W\d_]", rest))


def protect_for_translation(text: str, target_lang: str) -> tuple[str, dict[str, str]]:
    """Kombiniert Variablen-Schutz, Klammer-Schutz (nur Phase A) und Fachbegriff-Schutz (beide Phasen).
    Variablen zuerst, damit weder Klammer- noch Fachbegriff-Heuristik in {{...}} hineingreift.
    """
    protected, placeholders = protect_i18n_vars(text)
    protected, paren_placeholders = protect_parenthesized_english_for_target(protected, target_lang)
    placeholders.update(paren_placeholders)
    protected, term_placeholders = protect_tech_terms(protected)
    placeholders.update(term_placeholders)
    return protected, placeholders


def translate_protected(
    protected: str,
    placeholders: dict[str, str],
    lang: str,
    provider: str,
    openai_key: str | None,
    deepl_key: str | None,
    path: str,
    counters: Dict[str, int] | None = None,
) -> str | None:
    """Übersetzt einen bereits maskierten Text.
    - Besteht er nur aus Platzhaltern (z.B. "Trustlines"), wird gar nicht übersetzt
      (spart API-Zeichen, das Ergebnis ist ohnehin der Begriff selbst).
    - Fehlt in der Antwort ein Platzhalter, gilt die Übersetzung als fehlgeschlagen
      (None): sonst würde der Fachbegriff still verschwinden. Der Key wird dann vom
      Aufrufer als failed markiert und beim nächsten Lauf erneut versucht.
    """
    if placeholders and not _has_translatable_letters(protected):
        return protected
    translated_raw = translate_text(protected, lang, provider, openai_key, deepl_key)
    if translated_raw is None:
        return None
    missing = [ph for ph in placeholders if ph not in translated_raw]
    # DeepL hängt an einen Platzhalter, der schon für einen Plural steht, gern noch ein
    # Plural-s an ("__KEEP_TERM_1__s"). Konkret beobachtet: "Wallets" -> "Walletss".
    for ph, original in placeholders.items():
        if ph.startswith("__KEEP_TERM_") and original[-1:].lower() == "s":
            translated_raw = re.sub(re.escape(ph) + r"s(?!\w)", ph, translated_raw)
    if missing:
        if counters is not None:
            counters["lostPlaceholderKeys"] = counters.get("lostPlaceholderKeys", 0) + 1
        print(f"INFO: Platzhalter verloren für {path} ({lang}): {', '.join(missing)} → nicht übernommen, nächster Lauf versucht es erneut")
        return None
    return translated_raw


def _terms_in(text: Any) -> Set[str]:
    if not isinstance(text, str):
        return set()
    return {t for t, rx in TECH_TERM_RXS if rx.search(text)}


def find_term_mismatches(
    source_flat: Dict[str, Any],
    target_flat: Dict[str, Any],
    only_terms: Set[str] | None = None,
) -> Set[str]:
    """Keys, deren Quelltext einen Fachbegriff enthält, der in der vorhandenen
    Übersetzung fehlt (z.B. "Trustline" -> "Kreditlinie"). Grundlage für --fix-terms.
    only_terms schränkt auf bestimmte Begriffe ein (Kosten in Etappen verteilen).
    Fehlende Keys zählen nicht - die werden ohnehin ergänzt."""
    out: Set[str] = set()
    for k, src in source_flat.items():
        if is_original_key(k) or k not in target_flat:
            continue
        missing = _terms_in(src) - _terms_in(target_flat.get(k))
        if only_terms is not None:
            missing &= only_terms
        if missing:
            out.add(k)
    return out


def parse_fix_terms(raw: str | None) -> Set[str] | None:
    """--fix-terms ohne Wert = alle Begriffe (None), sonst komma-separierte Auswahl."""
    if raw is None or raw == "ALL":
        return None
    by_lower = {t.lower(): t for t in TECH_TERMS}
    picked: Set[str] = set()
    for part in raw.split(","):
        name = part.strip()
        if not name:
            continue
        if name.lower() not in by_lower:
            raise SystemExit(f"Unbekannter Fachbegriff für --fix-terms: {name!r}. Erlaubt: {', '.join(TECH_TERMS)}")
        picked.add(by_lower[name.lower()])
    return picked


# -------- Hash-basierte Änderungs-Erkennung --------

def _collect_leaf_paths(d: Dict[str, Any], prefix: str = "") -> Set[str]:
    paths: Set[str] = set()
    for k, v in d.items():
        p = f"{prefix}.{k}" if prefix else k
        if isinstance(v, dict):
            paths |= _collect_leaf_paths(v, p)
        else:
            paths.add(p)
    return paths


def _flatten_dict(d: Dict[str, Any], prefix: str = "") -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for k, v in d.items():
        p = f"{prefix}.{k}" if prefix else k
        if isinstance(v, dict):
            out.update(_flatten_dict(v, p))
        else:
            out[p] = v
    return out


def _sha256(s: str) -> str:
    import hashlib
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def check_namespace_key_collisions(de_ns_dir: str, ns_files: list[str]) -> None:
    """Warnt laut, falls zwei verschiedene Quellen denselben zusammengesetzten
    Manifest-Schlüssel "<namespace>.<relativer Key>" erzeugen würden - z.B.
    Namespace-Datei "quiz.ui.json" (ns_name="quiz.ui", Key "allDone") kollidiert
    mit einem verschachtelten "ui"-Objekt in "quiz.json" (ns_name="quiz",
    relativer Key "ui.allDone" -> ebenfalls "quiz.ui.allDone").

    Ohne diese Prüfung überschreiben sich beide Quellen gegenseitig im
    Hash-Manifest (wer zuletzt verarbeitet wird, gewinnt), und die
    Änderungserkennung wird für BEIDE Quellen dauerhaft unzuverlässig - das war
    die tatsächliche Ursache der wiederkehrenden "quiz.ui.*"-Drift bei jedem
    Lauf, unabhängig von --force-key.
    """
    key_origin: Dict[str, str] = {}
    collisions: Set[str] = set()
    for ns_file in sorted(ns_files):
        ns_name = ns_file[:-5]
        data = load_json(os.path.join(de_ns_dir, ns_file))
        if not isinstance(data, dict):
            continue
        for rel in _collect_leaf_paths(data):
            composite = f"{ns_name}.{rel}"
            origin = f"{ns_file} ({rel})"
            if composite in key_origin and key_origin[composite] != origin:
                collisions.add(f"{composite}:  {key_origin[composite]}  <->  {origin}")
            else:
                key_origin[composite] = origin
    if collisions:
        print(
            "⚠️  WARNUNG: Namespace-Key-Kollisionen im Hash-Manifest entdeckt - "
            "zwei verschiedene Quellen erzeugen denselben Manifest-Schlüssel, "
            "die Änderungserkennung wird für beide unzuverlässig:"
        )
        for c in sorted(collisions):
            print(f"   {c}")


def _missing_rel_keys(base_flat_rel: Dict[str, Any], target_dict: Dict[str, Any]) -> Set[str]:
    """Relative Keys aus base_flat_rel, die im (noch verschachtelten) target_dict fehlen.
    Wird gebraucht, um das Hash-Manifest nur für tatsächlich neu befüllte/übersetzte
    Keys zu aktualisieren (siehe merge_keys_missing_or_changed: fehlende Keys werden
    immer ergänzt, unabhängig von changed_paths/forced_paths).
    """
    existing_flat = _flatten_dict(target_dict)
    return set(base_flat_rel.keys()) - set(existing_flat.keys())


def _load_manifest(lang: str, from_pivot: str) -> Dict[str, str]:
    path = os.path.join(HASH_DIR, f"{lang}_from_{from_pivot}.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict):
                return {str(k): str(v) for k, v in data.items()}
            return {}
    except FileNotFoundError:
        return {}
    except Exception:
        return {}


def _save_manifest(lang: str, from_pivot: str, data: Dict[str, str]) -> None:
    os.makedirs(HASH_DIR, exist_ok=True)
    path = os.path.join(HASH_DIR, f"{lang}_from_{from_pivot}.json")
    try:
        # newline="\n": siehe save_json() – erzwingt LF statt CRLF unter Windows.
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        print(f"💾 Manifest gespeichert: {path}")
    except Exception as e:
        print(f"❌ Fehler beim Speichern von Manifest {path}: {e}")


def _get_node_by_path(d: Dict[str, Any], path: str):
    """Löst einen dot-Pfad zu seinem Knoten auf.

    Manche Namespaces (z.B. quiz.json) haben flache Keys, die selbst einen
    Punkt enthalten (z.B. "d.fb" als EIN Key, nicht verschachtelt d -> fb).
    Ein naives path.split('.') zerlegt "l1.q2.d.fb" fälschlich in vier
    Segmente und scheitert an node["d"], weil "d" dort ein String ist
    (die Antwortoption), nicht das Elternobjekt von "fb". Ergebnis (beobachtet):
    --force-key quiz.l1.q2.d.fb fand den Key nie, obwohl er existiert.
    Fix: auf jeder Ebene wird unter den Kindschlüsseln der LÄNGSTE Präfix
    von "remaining" gewählt, der ein echter Schlüssel-Übereinstimmung ist
    (exakt oder gefolgt von einem Punkt) - das bevorzugt "d.fb" gegenüber "d".
    """
    node: Any = d
    remaining = path
    while remaining:
        if not isinstance(node, dict):
            return None
        candidates = [
            k for k in node.keys()
            if remaining == k or remaining.startswith(k + ".")
        ]
        if not candidates:
            return None
        best = max(candidates, key=len)
        node = node[best]
        remaining = remaining[len(best):]
        if remaining.startswith("."):
            remaining = remaining[1:]
    return node


def expand_forced_paths(base_dict: Dict[str, Any], forced_list: list[str], namespace: str) -> Set[str]:
    """Löst --force-key-Pfade zu relativen Leaf-Paths innerhalb von base_dict auf.

    base_dict ist das namespace-eigene Dict OHNE Namespace-Wrapper (z.B. ns_base
    für "menu" ist direkt {"createAccount": ..., ...}, nicht {"menu": {...}}).
    forced_list-Einträge haben die dokumentierte Form "<namespace>.<key>" oder
    exakt "<namespace>" (= ganzer Namespace). Nur Einträge, deren führendes
    Segment zu DIESEM Namespace passt, werden berücksichtigt - alle anderen
    gehören zu einem anderen Namespace-File und werden still übersprungen
    (kein "nicht gefunden", das ist kein Fehler). Der Namespace-Präfix wird vor
    dem Lookup abgeschnitten, denn base_dict selbst hat diesen Präfix nicht -
    und die zurückgegebenen Pfade müssen namespace-RELATIV sein, weil
    changed_rel/de_flat_rel/en_flat_rel ebenfalls relative (unpräfixierte)
    Keys verwenden.

    Vorher (Bug): der volle "<namespace>.<key>"-Pfad wurde direkt gegen das
    unpräfixierte base_dict aufgelöst -> _get_node_by_path fand nie etwas (das
    erste Pfadsegment war ja der Namespace-Name, kein echter Top-Level-Key),
    --force-key griff für JEDEN Namespace ins Leere und hatte de facto NIE
    eine Wirkung auf bereits vorhandene Keys.
    """
    out: Set[str] = set()
    for p in forced_list:
        if not p:
            continue
        if p == namespace:
            rel = ""
        elif p.startswith(f"{namespace}."):
            rel = p[len(namespace) + 1:]
        else:
            continue

        if rel == "":
            out |= _collect_leaf_paths(base_dict, "")
            continue

        node = _get_node_by_path(base_dict, rel)
        if node is None:
            print(f"INFO: Warnung: erzwungener Schlüssel nicht gefunden: {p}")
            continue
        if isinstance(node, dict):
            out |= _collect_leaf_paths(node, rel)
        else:
            out.add(rel)
    return out


def merge_keys_missing_or_changed(
    base_dict: Dict[str, Any],
    target_dict: Dict[str, Any],
    lang: str,
    provider: str,
    openai_key: str | None,
    deepl_key: str | None,
    changed_paths: Set[str],
    forced_paths: Set[str],
    counters: Dict[str, int],
    failed_paths: Set[str],
    prefix: str = "",
) -> Dict[str, Any]:
    """Füge fehlende Schlüssel hinzu ODER aktualisiere gezielt geänderte Leaf-Pfade aus de.json.
    - Wenn ein Pfad in changed_paths liegt, wird er neu übersetzt (überschreibt bestehende Werte).
    - Fehlende Keys werden wie zuvor ergänzt.
    - Keys, die auf '.original' enden, werden nie übersetzt. Sie werden aus de.json kopiert;
      vorhandene Werte werden nur überschrieben, wenn der Pfad in forced_paths liegt.
    """
    out = dict(target_dict)
    for key, value in base_dict.items():
        cur_path = f"{prefix}.{key}" if prefix else key
        if isinstance(value, dict):
            # Achtung Signatur: failed_paths kommt VOR prefix. Der rekursive
            # Aufruf hatte hier lange ein Argument zu wenig - cur_path rutschte
            # in den failed_paths-Slot und prefix blieb leer, wodurch
            # verschachtelte Keys mit nacktem Blattnamen (statt dot-Pfad) gegen
            # changed_paths/forced_paths geprüft wurden: geänderte oder per
            # --force-key erzwungene verschachtelte Keys wurden nie neu
            # übersetzt (nur komplett fehlende ergänzt).
            out[key] = merge_keys_missing_or_changed(
                value,
                out.get(key, {}),
                lang,
                provider,
                openai_key,
                deepl_key,
                changed_paths,
                forced_paths,
                counters,
                failed_paths,
                cur_path,
            )
        else:
            if is_original_key(cur_path):
                # Skip translation, copy from base; overwrite only if forced
                _handle_skip_original(cur_path, counters)
                if key not in out:
                    out[key] = value
                    counters['copiedOriginalKeysCount'] = counters.get('copiedOriginalKeysCount', 0) + 1
                else:
                    if cur_path in forced_paths and out.get(key) != value:
                        out[key] = value
                        counters['copiedOriginalKeysCount'] = counters.get('copiedOriginalKeysCount', 0) + 1
                continue
            needs_update = (key not in out) or (cur_path in changed_paths)
            if needs_update:
                protected, placeholders = protect_for_translation(value if isinstance(value, str) else "", lang)
                translated_raw = translate_protected(protected, placeholders, lang, provider, openai_key, deepl_key, cur_path, counters)
                if translated_raw is None:
                    failed_paths.add(cur_path)
                    out[key] = out.get(key, value)
                else:
                    translated = restore_parenthesized_english(translated_raw, placeholders)
                    translated = _preserve_special_chars(value, translated, cur_path, counters, failed_paths)
                    if _looks_like_untranslated_echo(value, translated):
                        if counters is not None:
                            counters['untranslatedEchoKeys'] = counters.get('untranslatedEchoKeys', 0) + 1
                        failed_paths.add(cur_path)
                        print(f"INFO: Unübersetztes Echo für {cur_path}: DeepL-Antwort identisch zum Quelltext → nicht als erledigt markiert")
                    out[key] = translated
    return out


def translate_full(
    base_dict: Dict[str, Any],
    lang: str,
    provider: str,
    openai_key: str | None,
    deepl_key: str | None,
    target_existing: Dict[str, Any] | None = None,
    forced_paths: Set[str] | None = None,
    counters: Dict[str, int] | None = None,
    failed_paths: Set[str] | None = None,
    prefix: str = "",
) -> Dict[str, Any]:
    """Übersetze alle Schlüssel aus base_dict neu in die Zielsprache.
    Für Keys, die auf '.original' enden, wird niemals übersetzt; sie werden aus der Basis kopiert.
    Bereits bestehende Werte werden nur überschrieben, wenn der Pfad in forced_paths liegt.
    """
    target_dict: Dict[str, Any] = {}
    target_existing = target_existing or {}
    forced_paths = forced_paths or set()
    for key, value in base_dict.items():
        cur_path = f"{prefix}.{key}" if prefix else key
        existing_val = target_existing.get(key)
        if isinstance(value, dict):
            target_dict[key] = translate_full(
                value,
                lang,
                provider,
                openai_key,
                deepl_key,
                (existing_val if isinstance(existing_val, dict) else {}),
                forced_paths,
                counters,
                failed_paths,
                cur_path,
            )
        else:
            if is_original_key(cur_path):
                _handle_skip_original(cur_path, counters)
                if existing_val is None or cur_path in forced_paths:
                    target_dict[key] = value
                    if counters is not None:
                        counters['copiedOriginalKeysCount'] = counters.get('copiedOriginalKeysCount', 0) + 1
                else:
                    # bestehenden Wert behalten
                    target_dict[key] = existing_val
            else:
                # Bestehende Übersetzungen nur überschreiben, wenn erzwungen
                if existing_val is None or cur_path in forced_paths:
                    protected, placeholders = protect_for_translation(value if isinstance(value, str) else "", lang)
                    translated_raw = translate_protected(protected, placeholders, lang, provider, openai_key, deepl_key, cur_path, counters)
                    if translated_raw is None:
                        if failed_paths is not None:
                            failed_paths.add(cur_path)
                        target_dict[key] = existing_val if existing_val is not None else value
                    else:
                        translated = restore_parenthesized_english(translated_raw, placeholders)
                        translated = _preserve_special_chars(value, translated, cur_path, counters, failed_paths)
                        if _looks_like_untranslated_echo(value, translated):
                            if counters is not None:
                                counters['untranslatedEchoKeys'] = counters.get('untranslatedEchoKeys', 0) + 1
                            if failed_paths is not None:
                                failed_paths.add(cur_path)
                            print(f"INFO: Unübersetztes Echo für {cur_path}: DeepL-Antwort identisch zum Quelltext → nicht als erledigt markiert")
                        target_dict[key] = translated
                else:
                    target_dict[key] = existing_val
    return target_dict


def prune_extra_keys(base_dict: Dict[str, Any], target_dict: Dict[str, Any]) -> Dict[str, Any]:
    """Entfernt Keys aus target_dict, die in base_dict nicht existieren (rekursiv)."""
    pruned: Dict[str, Any] = {}
    for key, base_val in base_dict.items():
        if key not in target_dict:
            continue
        tgt_val = target_dict[key]
        if isinstance(base_val, dict) and isinstance(tgt_val, dict):
            pruned[key] = prune_extra_keys(base_val, tgt_val)
        else:
            pruned[key] = tgt_val
    return pruned


# -------- Learn-Namespace: fehlende Keys aus lessons.json ergänzen + Spiegel erzeugen --------

def deep_merge_missing(target: Dict[str, Any], source: Dict[str, Any], diffs: list[str] | None = None, prefix: str = "") -> None:
    """Fügt nur fehlende Keys aus source in target ein. Bei unterschiedlichen vorhandenen Werten wird NICHT überschrieben,
    sondern der Pfad in diffs vermerkt.
    """
    for k, v in (source or {}).items():
        cur = f"{prefix}.{k}" if prefix else k
        if isinstance(v, dict):
            if k not in target or not isinstance(target.get(k), dict):
                target[k] = {}
            deep_merge_missing(target[k], v, diffs, cur)
        else:
            if k not in target:
                target[k] = v
            else:
                if target[k] != v and diffs is not None:
                    diffs.append(cur)


def _keyring_backend_available() -> bool:
    """True nur, wenn `keyring` installiert ist UND ein echter Backend (nicht der
    fail-Sentinel) verfügbar ist. Der fail-Backend ist typischerweise, was
    `keyring.get_keyring()` liefert, wenn kein Session-Keyring erreichbar ist
    (z. B. keine laufende Desktop-Sitzung/kein D-Bus) - `get_password()` würde dort
    ohnehin nur fehlschlagen, also gar nicht erst versuchen."""
    if keyring is None or _FailKeyring is None:
        return False
    try:
        return not isinstance(keyring.get_keyring(), _FailKeyring)
    except Exception:  # pragma: no cover
        return False


def resolve_api_key(
    *,
    env_names: list[str],
    keyring_service_env: str,
    keyring_username_env: str,
    keyring_username_default: str,
    label: str,
    keyring_service_default: str = DEFAULT_KEYRING_SERVICE,
) -> tuple[str | None, str | None]:
    """Löst einen API-Key in dieser Reihenfolge auf (nie stillschweigend, jeder
    Schritt gibt eine kurze Info aus, ohne den Key-Wert selbst zu loggen):
      1. Umgebungsvariablen (env_names, erste gefundene gewinnt) - unverändertes
         Verhalten, hat weiterhin Vorrang vor allem anderen.
      2. OS-Keyring (Service/Username per *_KEYRING_SERVICE / *_KEYRING_USERNAME
         überschreibbar, für den Fall, dass ein vorhandener Eintrag anders heißt).
      3. Interaktive Eingabe (nur an einem echten Terminal - läuft das Skript z. B.
         unbeaufsichtigt/aus einem Cronjob, wird hier korrekt übersprungen statt zu
         hängen). Ein hier eingegebener Key wird - nach Rückfrage nicht nötig, aber
         mit klarer Info - im Keyring für künftige Läufe gespeichert.
    Gibt (key, quelle) zurück; (None, None), wenn nichts gefunden wurde - main()
    entscheidet, ob das für den gewählten Provider ein Abbruchgrund ist.
    """
    for name in env_names:
        value = os.getenv(name)
        if value:
            return value, f"Umgebungsvariable {name}"

    service = os.getenv(keyring_service_env, keyring_service_default)
    username = os.getenv(keyring_username_env, keyring_username_default)

    if _keyring_backend_available():
        try:
            value = keyring.get_password(service, username)
        except Exception as exc:  # pragma: no cover
            print(f"WARNUNG: Keyring-Zugriff fehlgeschlagen ({exc}). Fahre ohne Keyring fort.")
            value = None
        if value:
            return value, f"Keyring ({service}/{username})"
    elif keyring is None:
        print("INFO: Paket 'keyring' nicht installiert - überspringe Keyring-Suche (pip install keyring).")
    else:
        print("INFO: Kein Keyring-Backend erreichbar (z. B. keine Desktop-Sitzung) - überspringe Keyring-Suche.")

    if sys.stdin.isatty():
        print(f"Kein {label}-Key in Umgebungsvariablen oder Keyring gefunden.")
        try:
            entered = getpass.getpass(f"{label}-Key eingeben (Eingabe bleibt unsichtbar, leer = abbrechen): ").strip()
        except (EOFError, KeyboardInterrupt):
            return None, None
        if not entered:
            return None, None
        if _keyring_backend_available():
            try:
                keyring.set_password(service, username, entered)
                print(f"INFO: Key im Keyring gespeichert ({service}/{username}) - beim nächsten Lauf nicht erneut nötig.")
            except Exception as exc:  # pragma: no cover
                print(f"WARNUNG: Key konnte nicht im Keyring gespeichert werden ({exc}). Wird nur für diesen Lauf verwendet.")
        return entered, "interaktive Eingabe"

    return None, None


def main():
    # Argumente parsen
    parser = argparse.ArgumentParser(
        description=(
            "Aktualisiert Sprachdateien auf Basis der Namespace-Struktur.\n"
            "Standard: de/<ns>.json → en/<ns>.json → andere/<ns>.json (inkrementell: nur fehlende/ geänderte Keys laut Hash-Manifest).\n"
            "\n"
            "Optionen:\n"
            "  --force-key <pfad>   Erzwingt Neuübersetzung einzelner Schlüssel (dot-Pfade).\n"
            "                       Mehrfach nutzbar oder komma-separiert.\n"
            "                       Beispiele: feedback.title  |  menu.feedback  |  feedback\n"
            "  --full               Vollständiger Lauf: alle Schlüssel neu übersetzen (langsamer/teurer).\n"
            "  --fix-terms [LISTE]  Zusätzlich Keys neu übersetzen, in denen ein Fachbegriff (TECH_TERMS) fehlt.\n"
            "                       Optional nur bestimmte Begriffe, komma-separiert (Kosten in Etappen).\n"
            "\n"
            "Beispiele:\n"
            "  python3 UpdateSprachdateienBasierendAufDE.py --provider deepl\n"
            "  python3 UpdateSprachdateienBasierendAufDE.py --provider deepl --force-key feedback.title --force-key menu.feedback\n"
            "  python3 UpdateSprachdateienBasierendAufDE.py --provider deepl --full\n"
            "  python3 UpdateSprachdateienBasierendAufDE.py --provider deepl --fix-terms\n"
            "  python3 UpdateSprachdateienBasierendAufDE.py --provider deepl --fix-terms \"Trustline,Memo\"\n"
        ),
        formatter_class=RawTextHelpFormatter,
    )
    # Kein --mode mehr nötig; Standard ist 'missing+changed'. Optional kann vollständig neu übersetzt werden.
    parser.add_argument(
        "--full",
        action="store_true",
        help="Alle Schlüssel vollständig neu übersetzen (anstatt nur fehlende/geänderte)",
    )
    parser.add_argument(
        "--provider",
        choices=["openai", "deepl"],
        required=True,
        help="Welcher Übersetzungsdienst genutzt werden soll: 'openai' oder 'deepl'",
    )
    parser.add_argument(
        "--base-path",
        default=BASE_PATH,
        help="Pfad zum Verzeichnis mit Sprachdateien (Standard: aktuelles Verzeichnis)",
    )
    parser.add_argument(
        "--force-key",
        dest="force_keys",
        action="append",
        help="Erzwingt Neuübersetzung für bestimmte Schlüssel (dot-Pfade, mehrfach nutzbar oder komma-separiert)",
    )
    parser.add_argument(
        "--fix-terms",
        nargs="?",
        const="ALL",
        default=None,
        metavar="BEGRIFFE",
        help="Übersetzt zusätzlich alle Keys neu, deren Übersetzung einen Fachbegriff aus TECH_TERMS\n"
             "nicht enthält (z.B. 'Trustline' als 'Kreditlinie' übersetzt). Pro Sprache geprüft.\n"
             "Ohne Wert: alle Begriffe. Mit Wert nur Auswahl, z.B. --fix-terms \"Trustline,Memo\".",
    )
    parser.add_argument(
        "--prune-extra",
        action="store_true",
        help="Entfernt Keys in Zielsprachen, die in der Basis nicht mehr existieren (rekursiv).",
    )
    parser.add_argument(
        "--namespaced-only",
        action="store_true",
        help="[veraltet, ohne Wirkung] Verarbeitung ist bereits ausschließlich Namespace-basiert (de/<ns>.json → en → andere).",
    )
    # Wenn ohne Argumente aufgerufen: vollständige Hilfe zeigen und beenden
    if len(sys.argv) == 1:
        parser.print_help()
        print("\nHinweis: --provider ist erforderlich (openai|deepl). Beispiele siehe oben.")
        return

    args = parser.parse_args()

    base_path = args.base_path
    # HASH_DIR war bisher fest an das Skriptverzeichnis gebunden und ignorierte
    # --base-path - ein --base-path-Lauf (z.B. Tests, alternativer Checkout) hat
    # dadurch unbemerkt die Manifeste im ECHTEN Repo mitverändert. HASH_DIR folgt
    # jetzt konsistent dem gewählten base_path (Default unverändert = Skriptverzeichnis).
    global HASH_DIR
    HASH_DIR = os.path.join(base_path, ".i18n_hash")
    provider = args.provider
    # --full schaltet bewusst in den Voll-Lauf; ohne Flag wird inkrementell (nur neue/geänderte Keys laut Hash) gearbeitet.
    do_full = bool(args.full)
    force_keys_raw = args.force_keys or []
    do_prune = bool(args.prune_extra)
    do_fix_terms = args.fix_terms is not None
    fix_only_terms = parse_fix_terms(args.fix_terms) if do_fix_terms else None

    # API-Keys: Umgebungsvariable -> OS-Keyring -> interaktive Abfrage (mit Angebot,
    # den eingegebenen Key im Keyring zu speichern - siehe resolve_api_key()). Nur
    # relevant für den tatsächlich gewählten Provider, damit z. B. ein deepl-Lauf
    # nicht unnötig nach einem OpenAI-Key fragt.
    openai_key = openai_source = None
    deepl_key = deepl_source = None
    if provider == "openai":
        openai_key, openai_source = resolve_api_key(
            env_names=["OPENAI_API_KEY", "OPENAI_KEY"],
            keyring_service_env="OPENAI_KEYRING_SERVICE",
            keyring_username_env="OPENAI_KEYRING_USERNAME",
            keyring_username_default="OPENAI_API_KEY",
            label="OpenAI",
        )
    if provider == "deepl":
        deepl_key, deepl_source = resolve_api_key(
            env_names=["DEEPL_API_KEY", "DEEPL_AUTH_KEY"],
            keyring_service_env="DEEPL_KEYRING_SERVICE",
            keyring_username_env="DEEPL_KEYRING_USERNAME",
            keyring_username_default="DEEPL_API_KEY",
            label="DeepL",
        )

    # Frühzeitige Validierung + Debug-Hinweis (ohne Secrets)
    if provider == "openai" and not openai_key:
        print("❌ OPENAI_API_KEY: nicht in Umgebungsvariablen, Keyring oder Eingabe gefunden. Abbruch.")
        return
    if provider == "deepl":
        if not deepl_key:
            print("❌ DEEPL_API_KEY/DEEPL_AUTH_KEY: nicht in Umgebungsvariablen, Keyring oder Eingabe gefunden. Abbruch.")
            return
        print(f"INFO: DeepL-Key-Quelle: {deepl_source}")
        print(f"INFO: DeepL endpoint: {(os.getenv('DEEPL_API_URL') or 'https://api-free.deepl.com/v2/translate')}")

    # Standard: Namespaces verarbeiten (de/<ns>.json → en/<ns>.json → andere/<ns>.json)
    de_ns_dir = os.path.join(base_path, BASE_LANG)
    if not os.path.isdir(de_ns_dir):
        print(f"❌ Namespace-Verzeichnis fehlt: {de_ns_dir}")
        return

    # Learn-Sync: lessons.json → de/learn.json (nur fehlende Keys ergänzen)
    try:
        lessons_path = os.path.normpath(os.path.join(base_path, "..", "data", "learn", "lessons.json"))
        lessons_raw = load_json(lessons_path)
        if isinstance(lessons_raw, list):
            learn_from_lessons: Dict[str, Any] = {}
            for l in lessons_raw:
                if not isinstance(l, dict):
                    continue
                lid = l.get("id")
                if not isinstance(lid, str) or not lid:
                    continue
                learn_from_lessons[lid] = {
                    "title": l.get("title", ""),
                    "goal": l.get("goal", ""),
                    "task": l.get("task", ""),
                    "learningOutcome": l.get("learningOutcome", ""),
                    "reward": l.get("reward", ""),
                }
            de_learn_file = os.path.join(de_ns_dir, "learn.json")
            existing_learn = load_json(de_learn_file)
            next_learn = json.loads(json.dumps(existing_learn)) if existing_learn else {}
            diffs_ns_de: list[str] = []
            deep_merge_missing(next_learn, learn_from_lessons, diffs_ns_de)
            if json.dumps(existing_learn, ensure_ascii=False, sort_keys=True) != json.dumps(next_learn, ensure_ascii=False, sort_keys=True):
                os.makedirs(os.path.dirname(de_learn_file), exist_ok=True)
                save_json(de_learn_file, next_learn)
            if diffs_ns_de:
                print(f"INFO: de/learn.json ergänzt. Abweichende bestehende Werte nicht überschrieben: {len(diffs_ns_de)}")
        else:
            print("INFO: Keine gültige lessons.json-Liste gefunden; Überspringe Learn-Sync.")
    except Exception as e:
        print(f"INFO: Learn-Sync (de/learn.json) übersprungen: {e}")

    # openai_key/deepl_key wurden bereits weiter oben aufgelöst (Umgebungsvariable ->
    # Keyring -> interaktive Eingabe, siehe resolve_api_key()) und sind hier als
    # lokale Variablen derselben Funktion weiterhin gültig - kein erneutes Lesen,
    # das würde einen aus Keyring/Eingabe stammenden Key stillschweigend verwerfen.
    counters: Dict[str, int] = {"skippedOriginalKeysCount": 0, "copiedOriginalKeysCount": 0}
    # Abbrüche pro Sprache/Namespace (z.B. DeepL HTTP 456 Kontingent erschöpft) sammeln,
    # damit sie am Ende gesammelt ausgegeben werden und nicht im Log untergehen.
    aborts: list[tuple[str, str, str]] = []

    # Force-Keys einsammeln (dot-Pfade, können Subtrees sein)
    force_keys_raw = args.force_keys or []
    forced_list: list[str] = []
    for raw in force_keys_raw:
        forced_list.extend([s.strip() for s in raw.split(',') if s and s.strip()])
    # True, sobald IRGENDEIN --force-key übergeben wurde - unabhängig davon, ob er zum
    # gerade verarbeiteten Namespace gehört. Siehe Kommentar bei changed_rel unten:
    # ein scoped --force-key-Lauf darf für Namespaces AUSSERHALB seines Ziels keine
    # generische Hash-Drift-Erkennung mehr auslösen.
    any_force_key = bool(forced_list)

    ns_files = [f for f in os.listdir(de_ns_dir) if f.endswith('.json')]
    if not ns_files:
        print(f"INFO: Keine Namespaces in {de_ns_dir} gefunden. Nichts zu tun.")
        return

    check_namespace_key_collisions(de_ns_dir, ns_files)

    for ns_file in sorted(ns_files):
        ns_name = ns_file[:-5]
        ns_base_path = os.path.join(de_ns_dir, ns_file)
        ns_base = load_json(ns_base_path)
        if not isinstance(ns_base, dict):
            print(f"INFO: Überspringe ungültigen Namespace {ns_name} ({ns_file})")
            continue

        print(f"\n🧩 Namespace '{ns_name}':")

        # Force-Keys für diesen Namespace
        forced_paths = expand_forced_paths(ns_base, forced_list, namespace=ns_name) if forced_list else set()

        # Phase A: de -> en (hash-basiert)
        try:
            en_dir = os.path.join(base_path, "en")
            os.makedirs(en_dir, exist_ok=True)
            en_out = os.path.join(en_dir, f"{ns_name}.json")
            en_existing = load_json(en_out)
            failed_paths_en: Set[str] = set()

            # Flatten DE-NS (relativ) und bilde Präfix für Manifest
            de_flat_rel = _flatten_dict(ns_base, prefix="")
            de_flat_pref = {f"{ns_name}.{k}": v for k, v in de_flat_rel.items()}
            man_en = _load_manifest("en", "de")

            # Inkrementell: nur Keys mit geändertem Hash übersetzen; Full-Lauf übersetzt alles.
            # Ein gezielter --force-key-Lauf (ohne --full) rührt NUR die erzwungenen Pfade an -
            # keine generelle Hash-Drift-Erkennung über den ganzen Namespace, damit unabhängige,
            # längst übersetzte Keys nicht durch einen zufällig abweichenden Hash (z.B. History-
            # bedingte Manifest/Content-Drift) erneut angefasst werden.
            #
            # Bug (reproduziert u.a. an trading.json während eines --force-key
            # common.accountMode-Laufs): war forced_paths für DIESEN Namespace leer (der
            # Force-Key gehörte zu einem ANDEREN Namespace), fiel der Code in den
            # generischen Hash-Drift-Zweig - und jede vorbestehende, unabhängige
            # Manifest/Content-Drift (typischerweise von Hand-Edits an Sprachdateien vorbei
            # am Skript) wurde bei diesem völlig unbeteiligten Lauf "gratis" mitübersetzt.
            # any_force_key unterscheidet jetzt "kein --force-key angegeben" (normaler
            # inkrementeller Lauf, Hash-Drift-Erkennung soll greifen) von "--force-key
            # angegeben, aber nicht für DIESEN Namespace" (dieser Namespace bleibt komplett
            # unangetastet - nur echte Lücken werden weiterhin gefüllt, siehe
            # merge_keys_missing_or_changed: "key not in out" ist unabhängig von changed_rel).
            if do_full:
                changed_rel = set(de_flat_rel.keys())
            elif forced_paths:
                changed_rel = set(forced_paths)
            elif any_force_key:
                changed_rel = set()
            else:
                changed_rel = set(
                    k for k, v in de_flat_rel.items()
                    if man_en.get(f"{ns_name}.{k}") != _sha256(str(v))
                )

            if do_fix_terms and not do_full:
                fix_en = find_term_mismatches(de_flat_rel, _flatten_dict(en_existing), fix_only_terms)
                if fix_en:
                    print(f"   INFO: --fix-terms: {len(fix_en)} Key(s) in en/{ns_name}.json ohne passenden Fachbegriff")
                changed_rel |= fix_en

            if do_full:
                en_translated = translate_full(
                    ns_base,
                    "en",
                    provider,
                    openai_key,
                    deepl_key,
                    target_existing={},
                    forced_paths=forced_paths,
                    counters=counters,
                    failed_paths=failed_paths_en,
                )
            else:
                en_translated = merge_keys_missing_or_changed(
                    ns_base,
                    en_existing,
                    "en",
                    provider,
                    openai_key,
                    deepl_key,
                    changed_paths=changed_rel,
                    forced_paths=forced_paths,
                    counters=counters,
                    failed_paths=failed_paths_en,
                )
            if do_prune:
                en_translated = prune_extra_keys(ns_base, en_translated)
            save_json(en_out, en_translated)
            print(f"   → en/{ns_name}.json aktualisiert")

            # Manifest aktualisieren (EN from DE) - NUR für Keys, die dieser Lauf
            # tatsächlich übersetzt/ergänzt hat (do_full: alle; sonst: fehlende + changed_rel).
            # Alle anderen Keys behalten ihren bisherigen Manifest-Eintrag unangetastet, damit
            # echte, noch nicht nachgezogene Drift nicht durch einen unbeteiligten --force-key-
            # Lauf still als "erledigt" markiert wird, ohne je neu übersetzt worden zu sein.
            touched_rel_en = set(de_flat_rel.keys()) if do_full else (_missing_rel_keys(de_flat_rel, en_existing) | changed_rel)
            for k, v in de_flat_pref.items():
                rel = k.split(f"{ns_name}.", 1)[-1]
                if rel in failed_paths_en or rel not in touched_rel_en:
                    continue
                man_en[k] = _sha256(str(v))
            _save_manifest("en", "de", man_en)
        except Exception as e:
            print(f"❌ Abbruch für Sprache en / Namespace {ns_name}: {e}")
            aborts.append(("en", ns_name, f"{e} (Folgesprachen für diesen Namespace übersprungen)"))
            continue

        # Phase B: en -> andere (hash-basiert, Pivot EN-NS)
        en_ns = load_json(en_out) or {}
        en_flat_rel = _flatten_dict(en_ns, prefix="")
        en_flat_pref = {f"{ns_name}.{k}": v for k, v in en_flat_rel.items()}

        for lang in TARGET_LANGS:
            if lang == "en":
                continue
            try:
                out_dir = os.path.join(base_path, lang)
                os.makedirs(out_dir, exist_ok=True)
                out_file = os.path.join(out_dir, f"{ns_name}.json")
                existing = load_json(out_file)
                failed_paths_lang: Set[str] = set()

                man_lang = _load_manifest(lang, "en")

                # Gleiche Begründung wie bei changed_rel in Phase A oben: ein --force-key
                # für einen anderen Namespace darf hier keine generische Hash-Drift-
                # Erkennung auslösen.
                if do_full:
                    changed_rel_lang = set(en_flat_rel.keys())
                elif forced_paths:
                    changed_rel_lang = set(forced_paths)
                elif any_force_key:
                    changed_rel_lang = set()
                else:
                    changed_rel_lang = set(
                        k for k, v in en_flat_rel.items()
                        if man_lang.get(f"{ns_name}.{k}") != _sha256(str(v))
                    )

                if do_fix_terms and not do_full:
                    fix_lang = find_term_mismatches(en_flat_rel, _flatten_dict(existing), fix_only_terms)
                    if fix_lang:
                        print(f"   INFO: --fix-terms: {len(fix_lang)} Key(s) in {lang}/{ns_name}.json ohne passenden Fachbegriff")
                    changed_rel_lang |= fix_lang

                if do_full:
                    translated = translate_full(
                        en_ns,
                        lang,
                        provider,
                        openai_key,
                        deepl_key,
                        target_existing={},
                        forced_paths=set(),
                        counters=counters,
                        failed_paths=failed_paths_lang,
                    )
                else:
                    translated = merge_keys_missing_or_changed(
                        en_ns,
                        existing,
                        lang,
                        provider,
                        openai_key,
                        deepl_key,
                        changed_paths=changed_rel_lang,
                        forced_paths=forced_paths,
                        counters=counters,
                        failed_paths=failed_paths_lang,
                    )
                if do_prune:
                    translated = prune_extra_keys(en_ns, translated)
                save_json(out_file, translated)
                print(f"   → {lang}/{ns_name}.json aktualisiert")

                # Manifest aktualisieren (lang from EN) - NUR für tatsächlich verarbeitete Keys
                # (siehe Kommentar bei Phase A oben - gleiche Begründung).
                touched_rel_lang = set(en_flat_rel.keys()) if do_full else (_missing_rel_keys(en_flat_rel, existing) | changed_rel_lang)
                for k, v in en_flat_pref.items():
                    rel = k.split(f"{ns_name}.", 1)[-1]
                    if rel in failed_paths_lang or rel not in touched_rel_lang:
                        continue
                    man_lang[k] = _sha256(str(v))
                _save_manifest(lang, "en", man_lang)
            except Exception as e:
                print(f"❌ Abbruch für Sprache {lang} / Namespace {ns_name}: {e}")
                aborts.append((lang, ns_name, str(e)))
                continue

    print(f"\nZusammenfassung Namespaces: {{'skippedOriginalKeysCount': {counters.get('skippedOriginalKeysCount', 0)}, 'copiedOriginalKeysCount': {counters.get('copiedOriginalKeysCount', 0)}, 'preservedSpecialCharKeys': {counters.get('preservedSpecialCharKeys', 0)}, 'untranslatedEchoKeys': {counters.get('untranslatedEchoKeys', 0)}, 'lostPlaceholderKeys': {counters.get('lostPlaceholderKeys', 0)}}}")
    if counters.get('preservedSpecialCharKeys', 0) > 0:
        print(
            f"⚠️  {counters['preservedSpecialCharKeys']} Key(s) blieben unübersetzt, weil ein Sonderzeichen "
            "(z.B. Emoji) in der Übersetzung fehlte - siehe die 'Bewahre Sonderzeichen'-Zeilen oben. "
            "Diese Keys wurden NICHT als erledigt ins Manifest übernommen und werden beim nächsten Lauf "
            "automatisch erneut versucht."
        )
    if counters.get('untranslatedEchoKeys', 0) > 0:
        print(
            f"⚠️  {counters['untranslatedEchoKeys']} Key(s) blieben unübersetzt, weil DeepL den Quelltext "
            "unverändert zurückgab - siehe die 'Unübersetztes Echo'-Zeilen oben. "
            "Diese Keys wurden NICHT als erledigt ins Manifest übernommen und werden beim nächsten Lauf "
            "automatisch erneut versucht."
        )
    if counters.get('lostPlaceholderKeys', 0) > 0:
        print(
            f"⚠️  {counters['lostPlaceholderKeys']} Key(s) wurden nicht übernommen, weil der Übersetzer einen "
            "Fachbegriff-Platzhalter verändert hat - siehe die 'Platzhalter verloren'-Zeilen oben. "
            "Diese Keys werden beim nächsten Lauf automatisch erneut versucht."
        )
    if aborts:
        print(f"\n❌ {len(aborts)} Abbruch/Abbrüche während der Verarbeitung:")
        for a_lang, a_ns, a_err in aborts:
            print(f"   - {a_lang}/{a_ns}: {a_err}")
        if any("456" in a_err for _, _, a_err in aborts):
            print("   Hinweis: DeepL HTTP 456 = Kontingent erschöpft. Nach Aufstockung bzw. Reset erneut starten.")
        print("   Betroffene Keys wurden nicht ins Manifest übernommen und werden beim nächsten Lauf erneut versucht.")
        print("\n⚠️  Namespaced-Verarbeitung mit Fehlern abgeschlossen.")
        sys.exit(1)
    print("\n✅ Namespaced-Verarbeitung abgeschlossen.")


if __name__ == "__main__":
    main()

# Mini-Selbsttest (gedanklich):
# Input: "Mehrfachsignatur (Multi-Signature) schützt dein Konto."
# Erwartung nach protect_parenthesized_english: "Mehrfachsignatur (__KEEP_EN_TERM_1__) schützt dein Konto."
# Erwartung nach restore_parenthesized_english: Klammerteil bleibt exakt "Multi-Signature".
