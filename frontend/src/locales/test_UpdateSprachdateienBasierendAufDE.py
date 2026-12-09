"""
Regressionstests für UpdateSprachdateienBasierendAufDE.py.

Deckt konkret aufgetretene Pipeline-Bugs ab:

1. Sonderzeichen-Schutz ("&" und "–" haben faelschlich die komplette
   Uebersetzung verworfen und den deutschen Text unuebersetzt durchgereicht).
2. Change-Detection-Leck INNERHALB eines Namespace (`--force-key` hat
   unabhaengige, nicht angefragte Keys mit ohnehin schon abweichendem
   Manifest-Hash "gratis" mitgenommen) - siehe ForceKeyScopingTests.
3. Change-Detection-Leck ÜBER Namespace-Grenzen hinweg: ein `--force-key` fuer
   Namespace A loeste bei UNBETEILIGTEN Namespaces B, C, ... trotzdem die
   generische Hash-Drift-Erkennung aus, sobald deren Manifest (z.B. durch
   Hand-Edits an Sprachdateien vorbei am Skript) bereits vorher aus dem Tritt
   geraten war - konkret an trading.json reproduziert waehrend eines
   --force-key common.accountMode-Laufs, inkl. einer echten Fehluebersetzung
   ("different issuers" -> "different exhibitors"). Siehe
   CrossNamespaceScopingTests. Das war KEIN Hash-gegen-EN-Pivot-statt-DE-
   Quelle-Fehler (Phase A vergleicht nachweislich korrekt gegen die DE-
   Quelle) - der Manifest-Vergleich selbst war korrekt, nur nicht auf den
   angefragten Namespace beschraenkt.
4. protect_parenthesized_english() maskierte JEDES rein aus ASCII-Grossbuchstaben-
   freien-Zeichen bestehende Klammer-Wort als vermeintlich bewusst beizubehaltenden
   Fachbegriff - unabhaengig davon, ob es tatsaechlich Englisch war. Betraf sowohl
   Phase B (EN-Pivot -> andere Sprache, wo der Quelltext ohnehin schon Englisch ist -
   siehe protect_parenthesized_english_for_target) als auch Phase A selbst (z.B.
   "(leer)" ist reines ASCII-Deutsch ohne Umlaute und wurde faelschlich wie ein
   Fachbegriff wie "Multi-Signature" behandelt - siehe _looks_like_kept_english_term).
   Der Platzhalter kam in beiden Faellen unuebersetzt zurueck. Konkret beobachtet:
   payment.send.memoMismatch.empty = "(empty)"/"(leer)" blieb unlokalisiert. Siehe
   ParenthesizedEnglishPhaseTests.
5. translate_text_deepl() rief die DeepL-API nie mit explizitem source_lang auf und
   verliess sich auf Sprach-Auto-Detection - bei kurzen, kontextlosen Strings (z.B.
   einem einzelnen Wort ohne Satz drumherum) traf DeepL dabei nachweislich falsche
   Entscheidungen (verifiziert gegen die echte API: "(leer)" wurde als Afrikaans
   erkannt und zu "(learn)" statt "(empty)" uebersetzt). Da die Pipeline strukturell
   IMMER DE -> EN (Phase A) oder EN-Pivot -> andere Sprache (Phase B) uebersetzt, ist
   die Quellsprache nie unbekannt und wird jetzt explizit aus target_lang abgeleitet
   und mitgesendet. Siehe DeepLSourceLangTests.
6. _get_node_by_path() zerlegte --force-key-Pfade naiv an jedem Punkt. Namespaces
   mit FLACHEN Keys, die selbst einen Punkt enthalten (z.B. quiz.json: "d.fb" ist
   EIN Key, keine Verschachtelung d -> fb), wurden dadurch nie gefunden, sobald
   zusaetzlich ein gleichnamiges Prefix-Segment ("d") als eigener Key existierte
   (die Antwortoption) - node["d"] ist dort ein String, nicht das Elternobjekt von
   "fb". Konkret beobachtet: --force-key quiz.l1.q2.d.fb (und 44 strukturgleiche
   Keys) schlugen mit "Warnung: erzwungener Schluessel nicht gefunden" fehl, obwohl
   der Key existiert. Siehe DottedFlatKeyPathTests.
7. Nach einem erfolgreichen (nicht-None) DeepL-Response wurde nie geprueft, ob das
   Ergebnis sich ueberhaupt vom Quelltext unterscheidet. Ein Response, der den
   Ausgangstext unveraendert zurueckgibt (kein Sonderzeichen ging "verloren", also
   griff _preserve_special_chars nicht), wurde als Erfolg gewertet und der Hash
   dauerhaft gesperrt - kein spaeterer Lauf hat es je erneut versucht, obwohl Live-
   Tests zeigen, dass DeepL dieselben Texte heute korrekt uebersetzt (81-Instanzen-
   Root-Cause-Analyse, 16 von 23 betroffenen Keys ohne jedes Sonderzeichen). Siehe
   UntranslatedEchoTests.
8. Fachbegriffe (Trustline, Memo, Signer, Threshold, ...) wurden je Key mal
   uebersetzt, mal englisch gelassen - "Trustline" wurde in 93 Keys sogar zu
   "Kreditlinie" (fi, it, ru, es, fr, hr). Entscheidung: Fachbegriffe bleiben in
   allen Sprachen englisch; TECH_TERMS wird in beiden Phasen per Platzhalter
   geschuetzt, --fix-terms repariert Bestandsuebersetzungen. Siehe TechTermTests.
9. i18next-Variablen ({{time}}, {{detail}}, ...) gingen unmaskiert an DeepL, das die
   Variablennamen mituebersetzte ({{time}} -> {{tempo}}, {{detail}} -> {{détail}};
   35 Keys in 8 Sprachen). i18next fand die Variable nicht mehr, die Meldung zeigte
   den Platzhalter roh an. Jetzt als __KEEP_VAR_n__ maskiert. Siehe I18nVarTests.

Nur Standardbibliothek (unittest) - kein pytest/Netzwerk noetig.
Aufruf: python3 -m unittest test_UpdateSprachdateienBasierendAufDE -v
"""
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import UpdateSprachdateienBasierendAufDE as usd  # noqa: E402


class SpecialCharProtectionTests(unittest.TestCase):
    """Bug 2: gängige Interpunktion darf die Übersetzung nicht blockieren."""

    def test_common_punctuation_not_flagged_as_special(self):
        # Diese Zeichen sollen NICHT in _extract_special_chars auftauchen -
        # ein Übersetzer darf sie legitim anders formulieren/stylen.
        samples = {
            "&": "Äpfel & Birnen",
            "–": "Ein Satz – mit Gedankenstrich.",
            "—": "Ein Satz — mit langem Gedankenstrich.",
            "…": "Warte kurz…",
            "„": "„Zitat” im Text",
            "‘": "‘Zitat’ im Text",
        }
        for ch, text in samples.items():
            with self.subTest(char=ch):
                found = usd._extract_special_chars(text)
                self.assertNotIn(ch, found, f"{ch!r} sollte nicht als Sonderzeichen gelten")

    def test_ampersand_reworded_translation_is_kept(self):
        # Regressionstest fuer den konkret beobachteten Bug: DeepL uebersetzt
        # "&" oft als "und"/"and" statt es woertlich zu behalten - das darf die
        # Uebersetzung nicht verwerfen.
        source = "Token suchen & handeln"
        translated = "Find and Trade Tokens"  # kein "&" mehr enthalten
        result = usd._preserve_special_chars(source, translated, "menu.swap")
        self.assertEqual(result, translated, "Übersetzung ohne '&' darf nicht auf DE-Text zurückfallen")

    def test_en_dash_reworded_translation_is_kept(self):
        source = "Mehr Infos – siehe Glossar."
        translated = "Zie de woordenlijst voor meer informatie."  # kein "–" mehr enthalten
        result = usd._preserve_special_chars(source, translated, "glossary.tokenTrading.desc")
        self.assertEqual(result, translated, "Übersetzung ohne '–' darf nicht auf DE-Text zurückfallen")

    def test_star_icon_is_still_protected(self):
        # Regressionsschutz: echte Icons/Symbole (z.B. ★) muessen weiterhin
        # geschuetzt werden, sonst geht UI-Ikonografie verloren.
        source = "Bonus ★ Level"
        translated_missing_star = "Bonus Level"  # Symbol verloren gegangen
        result = usd._preserve_special_chars(source, translated_missing_star, "some.key")
        self.assertEqual(result, source, "Fehlendes ★ muss weiterhin zum Fallback auf den Quelltext führen")

    def test_star_icon_kept_when_present(self):
        source = "Bonus ★ Level"
        translated_with_star = "Bonus ★ Niveau"
        result = usd._preserve_special_chars(source, translated_with_star, "some.key")
        self.assertEqual(result, translated_with_star)


class ForceKeyScopingTests(unittest.TestCase):
    """Bug 1: --force-key darf ausschließlich den angegebenen Key anfassen."""

    def setUp(self):
        # Sicherheitsnetz: das ECHTE .i18n_hash-Verzeichnis des Repos darf durch
        # keinen dieser Tests je berührt werden. Snapshot vor dem Test, Vergleich
        # in tearDown - schlägt hart fehl, falls ein Test versehentlich doch den
        # realen HASH_DIR statt des Test-Verzeichnisses verwendet (das ist exakt
        # der Vorfall, der bei der ersten Version dieses Tests passiert ist).
        self._real_hash_dir = usd.HASH_DIR
        self._real_hash_snapshot = self._snapshot_dir(self._real_hash_dir)

        self.tmp = tempfile.TemporaryDirectory()
        self.base_path = self.tmp.name
        self.langs = [l for l in usd.TARGET_LANGS if l != "en"]

        de_dir = os.path.join(self.base_path, "de")
        os.makedirs(de_dir, exist_ok=True)
        with open(os.path.join(de_dir, "testns.json"), "w", encoding="utf-8") as f:
            json.dump({"a": "Wert A", "b": "Wert B"}, f)

        # EN + alle Zielsprachen bereits vollständig vorhanden ("a" und "b" schon übersetzt).
        en_dir = os.path.join(self.base_path, "en")
        os.makedirs(en_dir, exist_ok=True)
        with open(os.path.join(en_dir, "testns.json"), "w", encoding="utf-8") as f:
            json.dump({"a": "Value A (old)", "b": "Value B (old)"}, f)

        for lang in self.langs:
            lang_dir = os.path.join(self.base_path, lang)
            os.makedirs(lang_dir, exist_ok=True)
            with open(os.path.join(lang_dir, "testns.json"), "w", encoding="utf-8") as f:
                json.dump({"a": f"{lang}-A (old)", "b": f"{lang}-B (old)"}, f)

        # Manifeste: "a" korrekt (Hash passt zum aktuellen Text), "b" absichtlich
        # STALE (Hash passt NICHT mehr) - simuliert genau die Art von Drift, die
        # in der Praxis beobachtet wurde (Manifest und Content sind auseinandergelaufen).
        hash_dir = os.path.join(self.base_path, ".i18n_hash")
        os.makedirs(hash_dir, exist_ok=True)
        man_en_from_de = {
            "testns.a": usd._sha256("Wert A"),
            "testns.b": "stale-hash-does-not-match-current-content",
        }
        with open(os.path.join(hash_dir, "en_from_de.json"), "w", encoding="utf-8") as f:
            json.dump(man_en_from_de, f)
        for lang in self.langs:
            man_lang_from_en = {
                "testns.a": usd._sha256("Value A (old)"),
                "testns.b": "stale-hash-does-not-match-current-content",
            }
            with open(os.path.join(hash_dir, f"{lang}_from_en.json"), "w", encoding="utf-8") as f:
                json.dump(man_lang_from_en, f)

        os.environ["DEEPL_API_KEY"] = "test-key-not-used"

    def tearDown(self):
        self.tmp.cleanup()
        os.environ.pop("DEEPL_API_KEY", None)
        after = self._snapshot_dir(self._real_hash_dir)
        self.assertEqual(
            self._real_hash_snapshot, after,
            "Das echte Repo-.i18n_hash-Verzeichnis wurde von diesem Test verändert! "
            "Das darf nie passieren - Tests müssen ausschließlich im Temp-Verzeichnis schreiben.",
        )

    @staticmethod
    def _snapshot_dir(path: str) -> dict:
        if not os.path.isdir(path):
            return {}
        snap = {}
        for name in sorted(os.listdir(path)):
            full = os.path.join(path, name)
            if os.path.isfile(full):
                with open(full, "rb") as f:
                    snap[name] = f.read()
        return snap

    def _run_force_key(self, force_key: str):
        translated_texts = []

        def fake_translate_text_deepl(text, target_lang, api_key, api_url=None):
            translated_texts.append((target_lang, text))
            return f"[{target_lang}] {text}"

        argv = [
            "UpdateSprachdateienBasierendAufDE.py",
            "--provider", "deepl",
            "--base-path", self.base_path,
            "--force-key", force_key,
        ]
        # Zusaetzliche Absicherung (defense in depth) neben dem --base-path-Fix:
        # HASH_DIR wird hier zusaetzlich explizit auf das Test-Verzeichnis gepatcht,
        # damit ein Testlauf niemals die echten Repo-Manifeste beruehren kann,
        # selbst falls der --base-path-Fix in main() künftig regressiert.
        test_hash_dir = os.path.join(self.base_path, ".i18n_hash")
        with mock.patch.object(usd, "translate_text_deepl", side_effect=fake_translate_text_deepl), \
             mock.patch.object(usd, "HASH_DIR", test_hash_dir), \
             mock.patch.object(sys, "argv", argv):
            usd.main()
        return translated_texts

    def _load(self, lang):
        with open(os.path.join(self.base_path, lang, "testns.json"), encoding="utf-8") as f:
            return json.load(f)

    def _load_manifest(self, filename):
        with open(os.path.join(self.base_path, ".i18n_hash", filename), encoding="utf-8") as f:
            return json.load(f)

    def test_force_key_only_touches_forced_key_content(self):
        self._run_force_key("testns.a")

        en_data = self._load("en")
        self.assertEqual(en_data["a"], "[en] Wert A", "'a' hätte neu übersetzt werden müssen")
        self.assertEqual(en_data["b"], "Value B (old)", "'b' hätte trotz Hash-Drift NICHT angefasst werden dürfen")

        for lang in self.langs:
            data = self._load(lang)
            self.assertTrue(
                data["a"].startswith(f"[{lang}]"),
                f"'{lang}.a' hätte neu übersetzt werden müssen, ist aber: {data['a']!r}",
            )
            self.assertEqual(
                data["b"], f"{lang}-B (old)",
                f"'{lang}.b' hätte trotz Hash-Drift NICHT angefasst werden dürfen",
            )

    def test_force_key_does_not_silently_heal_unrelated_drift(self):
        self._run_force_key("testns.a")

        man_en = self._load_manifest("en_from_de.json")
        self.assertEqual(
            man_en["testns.a"], usd._sha256("Wert A"),
            "Manifest für 'a' hätte auf den aktuellen Hash aktualisiert werden müssen",
        )
        self.assertEqual(
            man_en["testns.b"], "stale-hash-does-not-match-current-content",
            "Manifest für 'b' darf NICHT still auf 'passend' gesetzt werden, ohne dass 'b' "
            "tatsächlich neu übersetzt wurde - sonst erkennt ein späterer normaler Lauf die "
            "echte Drift von 'b' nie mehr.",
        )

        for lang in self.langs:
            man_lang = self._load_manifest(f"{lang}_from_en.json")
            self.assertEqual(man_lang["testns.b"], "stale-hash-does-not-match-current-content")

    def test_normal_run_without_force_key_still_catches_real_drift(self):
        # Gegenprobe: OHNE --force-key muss die normale inkrementelle Drift-Erkennung
        # weiterhin greifen (sonst hätten wir den Bug nur verschoben, nicht behoben).
        argv = [
            "UpdateSprachdateienBasierendAufDE.py",
            "--provider", "deepl",
            "--base-path", self.base_path,
        ]

        def fake_translate_text_deepl(text, target_lang, api_key, api_url=None):
            return f"[{target_lang}] {text}"

        test_hash_dir = os.path.join(self.base_path, ".i18n_hash")
        with mock.patch.object(usd, "translate_text_deepl", side_effect=fake_translate_text_deepl), \
             mock.patch.object(usd, "HASH_DIR", test_hash_dir), \
             mock.patch.object(sys, "argv", argv):
            usd.main()

        en_data = self._load("en")
        self.assertEqual(en_data["b"], "[en] Wert B", "Echte Drift bei 'b' hätte ohne --force-key erkannt werden müssen")


class CrossNamespaceScopingTests(unittest.TestCase):
    """Bug 1 (eigentliche Ursache): --force-key für Namespace A darf Namespace B mit
    vorbestehender, unabhängiger Manifest-Drift NICHT anfassen. ForceKeyScopingTests
    oben deckt nur Drift INNERHALB desselben Namespace ab (dort war forced_paths für
    diesen Namespace nie leer) - dieser Test bildet zwei getrennte Namespace-Dateien
    nach, wie sie im echten Repo vorkommen (z.B. "common" vs. "trading"), und ist damit
    der erste Test, der die eigentliche Lücke reproduziert."""

    def setUp(self):
        self._real_hash_dir = usd.HASH_DIR
        self._real_hash_snapshot = self._snapshot_dir(self._real_hash_dir)

        self.tmp = tempfile.TemporaryDirectory()
        self.base_path = self.tmp.name
        self.langs = [l for l in usd.TARGET_LANGS if l != "en"]

        de_dir = os.path.join(self.base_path, "de")
        os.makedirs(de_dir, exist_ok=True)
        # Namespace, der per --force-key angefragt wird.
        with open(os.path.join(de_dir, "targetns.json"), "w", encoding="utf-8") as f:
            json.dump({"a": "Wert A"}, f)
        # Völlig unbeteiligter zweiter Namespace mit bereits VORHANDENER, unabhängiger
        # Manifest-Drift (z.B. weil er früher per Hand-Edit an der Pipeline vorbei
        # aktualisiert wurde) - genau das Muster, das trading.json betraf.
        with open(os.path.join(de_dir, "otherns.json"), "w", encoding="utf-8") as f:
            json.dump({"x": "Anderer Wert X"}, f)

        en_dir = os.path.join(self.base_path, "en")
        os.makedirs(en_dir, exist_ok=True)
        with open(os.path.join(en_dir, "targetns.json"), "w", encoding="utf-8") as f:
            json.dump({"a": "Value A (old)"}, f)
        with open(os.path.join(en_dir, "otherns.json"), "w", encoding="utf-8") as f:
            json.dump({"x": "Other Value X (already correct, just not hashed)"}, f)

        for lang in self.langs:
            lang_dir = os.path.join(self.base_path, lang)
            os.makedirs(lang_dir, exist_ok=True)
            with open(os.path.join(lang_dir, "targetns.json"), "w", encoding="utf-8") as f:
                json.dump({"a": f"{lang}-A (old)"}, f)
            with open(os.path.join(lang_dir, "otherns.json"), "w", encoding="utf-8") as f:
                json.dump({"x": f"{lang}-X (already correct, just not hashed)"}, f)

        hash_dir = os.path.join(self.base_path, ".i18n_hash")
        os.makedirs(hash_dir, exist_ok=True)
        man_en_from_de = {
            "targetns.a": "stale",
            "otherns.x": "stale-drift-unrelated-to-this-run",
        }
        with open(os.path.join(hash_dir, "en_from_de.json"), "w", encoding="utf-8") as f:
            json.dump(man_en_from_de, f)
        for lang in self.langs:
            man_lang = {
                "targetns.a": "stale",
                "otherns.x": "stale-drift-unrelated-to-this-run",
            }
            with open(os.path.join(hash_dir, f"{lang}_from_en.json"), "w", encoding="utf-8") as f:
                json.dump(man_lang, f)

        os.environ["DEEPL_API_KEY"] = "test-key-not-used"

    def tearDown(self):
        self.tmp.cleanup()
        os.environ.pop("DEEPL_API_KEY", None)
        after = self._snapshot_dir(self._real_hash_dir)
        self.assertEqual(
            self._real_hash_snapshot, after,
            "Das echte Repo-.i18n_hash-Verzeichnis wurde von diesem Test verändert!",
        )

    @staticmethod
    def _snapshot_dir(path: str) -> dict:
        if not os.path.isdir(path):
            return {}
        snap = {}
        for name in sorted(os.listdir(path)):
            full = os.path.join(path, name)
            if os.path.isfile(full):
                with open(full, "rb") as f:
                    snap[name] = f.read()
        return snap

    def _load(self, lang, ns):
        with open(os.path.join(self.base_path, lang, f"{ns}.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_force_key_for_one_namespace_leaves_other_namespaces_untouched(self):
        def fake_translate_text_deepl(text, target_lang, api_key, api_url=None):
            return f"[{target_lang}] {text}"

        argv = [
            "UpdateSprachdateienBasierendAufDE.py",
            "--provider", "deepl",
            "--base-path", self.base_path,
            "--force-key", "targetns.a",
        ]
        test_hash_dir = os.path.join(self.base_path, ".i18n_hash")
        with mock.patch.object(usd, "translate_text_deepl", side_effect=fake_translate_text_deepl), \
             mock.patch.object(usd, "HASH_DIR", test_hash_dir), \
             mock.patch.object(sys, "argv", argv):
            usd.main()

        # Der angefragte Namespace/Key wurde übersetzt.
        self.assertEqual(self._load("en", "targetns")["a"], "[en] Wert A")

        # Der unbeteiligte Namespace bleibt in JEDER Sprache byte-identisch, obwohl sein
        # Manifest ebenfalls eine (vorbestehende, unabhängige) Drift aufwies.
        self.assertEqual(
            self._load("en", "otherns"),
            {"x": "Other Value X (already correct, just not hashed)"},
            "Unbeteiligter Namespace 'otherns' wurde durch --force-key 'targetns.a' angefasst",
        )
        for lang in self.langs:
            self.assertEqual(
                self._load(lang, "otherns"),
                {"x": f"{lang}-X (already correct, just not hashed)"},
                f"Unbeteiligter Namespace 'otherns' wurde für {lang} durch --force-key 'targetns.a' angefasst",
            )


class ParenthesizedEnglishPhaseTests(unittest.TestCase):
    """Bekannter Nebenbefund: protect_parenthesized_english() darf nur in Phase A
    (DE -> EN) greifen. In Phase B (EN-Pivot -> andere Sprache) ist der Quelltext
    bereits Englisch - jedes kurze ASCII-Klammer-Wort (z.B. "(empty)") wurde dort
    fälschlich als zu erhaltender Fachbegriff maskiert und kam unübersetzt zurück."""

    def test_phase_a_still_protects_deliberate_english_terms(self):
        protected, placeholders = usd.protect_parenthesized_english_for_target(
            "Mehrfachsignatur (Multi-Signature) schützt dein Konto.", "en"
        )
        self.assertIn("Multi-Signature", placeholders.values())
        self.assertNotIn("Multi-Signature", protected)

    def test_phase_a_does_not_protect_plain_german_words_or_phrases(self):
        # Zweite Bug-Ebene, unabhängig von der Phase-B-Beschränkung oben: reines
        # ASCII-Alphabet allein reicht nicht, um "Englisch" von "Deutsch ohne Umlaute"
        # zu unterscheiden. Konkret beobachtet: "(leer)" wurde SELBST in Phase A
        # (DE -> EN, wo die Maskierung grundsätzlich greifen soll) fälschlich als
        # Fachbegriff maskiert - die Übersetzung "empty" kam nie an, EN blieb
        # buchstäblich "(leer)" stehen.
        cases = [
            "(leer)",
            "(einmalig beim ersten Aktivieren)",
            "(zum Aktivieren)",
            "(schnell)",
        ]
        for text in cases:
            with self.subTest(text=text):
                protected, placeholders = usd.protect_parenthesized_english_for_target(text, "en")
                self.assertEqual(placeholders, {}, f"{text!r} sollte in Phase A nicht maskiert werden")
                self.assertEqual(protected, text)

    def test_phase_a_still_protects_technical_tokens(self):
        # Gegenprobe: kurze, eindeutig technische/Marken-Begriffe müssen weiterhin
        # geschützt bleiben, damit die Verschärfung nicht zu weit geht.
        cases = ["Testnet", "uint64", "MEMO_RETURN", "CODE:ISSUER", "ed25519", "S-Key"]
        for term in cases:
            with self.subTest(term=term):
                text = f"Wert ({term}) im Kontext."
                protected, placeholders = usd.protect_parenthesized_english_for_target(text, "en")
                self.assertIn(term, placeholders.values(), f"{term!r} sollte weiterhin geschützt werden")

    def test_phase_a_does_not_protect_hyphenated_german_compounds(self):
        # Dritte Bug-Ebene, unabhängig von den beiden obigen: ein Bindestrich-Kompositum
        # (kein Leerzeichen!) mit einem gewöhnlichen deutschen Wortteil rutschte bisher
        # trotzdem durch, weil IRGENDEIN Großbuchstabe im gesamten String reichte - und
        # deutsche Substantive sind immer großgeschrieben. Konkret zweimal beobachtet:
        # "hashX (Hash-Vorlage)" und "(M-Adresse)" blieben unübersetzt stehen.
        cases = ["Hash-Vorlage", "M-Adresse", "G-Adresse"]
        for term in cases:
            with self.subTest(term=term):
                text = f"Wert ({term}) im Kontext."
                protected, placeholders = usd.protect_parenthesized_english_for_target(text, "en")
                self.assertEqual(placeholders, {}, f"{term!r} sollte NICHT mehr geschützt werden")
                self.assertEqual(protected, text)

    def test_phase_a_still_protects_hyphenated_english_terms(self):
        # Gegenprobe zur vorigen Ergänzung: "S-Key" (bereits oben abgedeckt) und
        # "Multi-Signature" haben exakt dieselbe Form wie die jetzt freigegebenen
        # Fälle (Großbuchstabe/Wort + Bindestrich + großgeschriebenes Wort) - der Fix
        # unterscheidet gezielt über den Wortteil nach dem Bindestrich, nicht über die
        # Form, damit genau diese weiterhin geschützt bleiben.
        cases = ["Multi-Signature", "S-Key"]
        for term in cases:
            with self.subTest(term=term):
                text = f"Wert ({term}) im Kontext."
                protected, placeholders = usd.protect_parenthesized_english_for_target(text, "en")
                self.assertIn(term, placeholders.values(), f"{term!r} sollte weiterhin geschützt werden")

    def test_hyphenated_german_compound_denylist_is_documented_and_limited(self):
        # Dokumentiert bewusst die Abwägung: Form allein (Großschreibung, Bindestrich-
        # Position, Länge) kann Deutsch nicht zuverlässig von Englisch unterscheiden -
        # "S-Key" (schützen) und "M-Adresse" (nicht schützen) haben identische Form.
        # Der Fix verwendet daher eine kleine, kuratierte Denylist statt einer
        # allgemeinen Regel. Das hat eine bekannte, akzeptierte Grenze: ein noch nicht
        # gelisteter deutscher Wortteil bleibt weiterhin (fälschlich) geschützt, bis er
        # auffällt und ergänzt wird - sicherer Default (bewahrt den Text unverändert)
        # statt eines Blindfluges in die andere Richtung.
        self.assertFalse(usd._looks_like_kept_english_term("Hash-Vorlage"))
        self.assertFalse(usd._looks_like_kept_english_term("M-Adresse"))
        # Noch nicht in der Denylist -> bleibt (bekanntermaßen) geschützt, keine Regression:
        self.assertTrue(usd._looks_like_kept_english_term("Bild-Vorschau"))

    def test_phase_b_does_not_mask_short_english_words(self):
        protected, placeholders = usd.protect_parenthesized_english_for_target("(empty)", "es")
        self.assertEqual(placeholders, {}, "Phase B darf keine Platzhalter erzeugen")
        self.assertEqual(protected, "(empty)")

    def test_empty_placeholder_word_gets_translated_end_to_end(self):
        # Regressionstest für den konkreten Vorfall: merge_keys_missing_or_changed (der
        # tatsächliche Phase-B-Codepfad) muss "(empty)" ins Spanische übersetzen, statt
        # am selbstgebauten Platzhalter-Token hängen zu bleiben. protect/restore laufen
        # nur innerhalb von merge_keys_missing_or_changed/translate_full - translate_text
        # selbst kennt sie nicht, daher hier bewusst über den echten Merge-Codepfad testen.
        def fake_translate_es(text, target_lang, api_key, api_url=None):
            self.assertNotIn("__KEEP_EN_TERM_", text, "Phase B darf DeepL keinen Platzhalter-Token schicken")
            return "(vacío)"

        counters: dict = {}
        failed_paths: set = set()
        with mock.patch.object(usd, "translate_text_deepl", side_effect=fake_translate_es):
            result = usd.merge_keys_missing_or_changed(
                {"empty": "(empty)"},
                {},
                "es",
                "deepl",
                None,
                "fake-key",
                changed_paths=set(),
                forced_paths=set(),
                counters=counters,
                failed_paths=failed_paths,
            )
        self.assertEqual(result["empty"], "(vacío)")
        self.assertEqual(failed_paths, set())


class DeepLSourceLangTests(unittest.TestCase):
    """Bug 5: DeepL-Aufrufe müssen die Quellsprache explizit setzen statt sich auf
    Auto-Detection zu verlassen (siehe Modul-Docstring). Reine HTTP-Mocking-Tests,
    kein echter Netzwerkzugriff."""

    @staticmethod
    def _fake_urlopen_capturing(captured, translated_text):
        def _urlopen(req, timeout=60):
            captured["body"] = json.loads(req.data.decode("utf-8"))

            class _Resp:
                def __enter__(self_inner):
                    return self_inner

                def __exit__(self_inner, *exc_info):
                    return False

                def read(self_inner):
                    return json.dumps({"translations": [{"text": translated_text}]}).encode("utf-8")

            return _Resp()

        return _urlopen

    def test_phase_a_pins_source_lang_de(self):
        captured: dict = {}
        with mock.patch("urllib.request.urlopen", side_effect=self._fake_urlopen_capturing(captured, "(blank)")):
            result = usd.translate_text_deepl("(leer)", "en", "fake-key")
        self.assertEqual(captured["body"].get("source_lang"), "DE")
        self.assertEqual(captured["body"].get("target_lang"), "EN")
        self.assertNotIn("formality", captured["body"])
        self.assertEqual(result, "(blank)")

    def test_phase_b_pins_source_lang_en(self):
        captured: dict = {}
        with mock.patch("urllib.request.urlopen", side_effect=self._fake_urlopen_capturing(captured, "(vacío)")):
            result = usd.translate_text_deepl("(empty)", "es", "fake-key")
        self.assertEqual(captured["body"].get("source_lang"), "EN")
        self.assertEqual(captured["body"].get("target_lang"), "ES")
        self.assertEqual(captured["body"].get("formality"), "prefer_less")
        self.assertEqual(result, "(vacío)")

    def test_informal_translation_preserves_terms_and_variables(self):
        source = {"hint": "Prüfe das Memo für {{account}}."}
        for lang, translated, expected, formality in (
            ("en", "Check the __KEEP_TERM_1__ for __KEEP_VAR_1__.", "Check the Memo for {{account}}.", None),
            ("fr", "Vérifie le __KEEP_TERM_1__ de __KEEP_VAR_1__.", "Vérifie le Memo de {{account}}.", "prefer_less"),
        ):
            with self.subTest(lang=lang):
                captured: dict = {}
                failed_paths: set = set()
                with mock.patch("time.sleep"), mock.patch(
                    "urllib.request.urlopen", side_effect=self._fake_urlopen_capturing(captured, translated)
                ):
                    source = usd.merge_keys_missing_or_changed(
                        source, {}, lang, "deepl", None, "fake-key",
                        changed_paths=set(), forced_paths=set(), counters={}, failed_paths=failed_paths,
                    )
                self.assertEqual(failed_paths, set())
                self.assertEqual(source, {"hint": expected})
                sent_text = captured["body"]["text"][0]
                self.assertIn("__KEEP_TERM_1__", sent_text)
                self.assertIn("__KEEP_VAR_1__", sent_text)
                self.assertEqual(captured["body"].get("formality"), formality)


class DottedFlatKeyPathTests(unittest.TestCase):
    """Bug 6: --force-key muss flache Keys mit Punkt im Namen (z.B. quiz.json
    "d.fb") auflösen können, auch wenn ein gleichnamiges Prefix-Segment ("d")
    zusätzlich als eigener Key existiert."""

    def test_get_node_by_path_resolves_dotted_flat_leaf(self):
        tree = {
            "l1": {
                "q2": {
                    "question": "Wer kann sehen?",
                    "d": "Ein Trick.",
                    "d.fb": "Schön wär's!",
                }
            }
        }
        self.assertEqual(usd._get_node_by_path(tree, "l1.q2.d.fb"), "Schön wär's!")
        self.assertEqual(usd._get_node_by_path(tree, "l1.q2.d"), "Ein Trick.")
        self.assertEqual(usd._get_node_by_path(tree, "l1.q2.question"), "Wer kann sehen?")

    def test_get_node_by_path_returns_none_for_missing_path(self):
        tree = {"l1": {"q2": {"d": "x", "d.fb": "y"}}}
        self.assertIsNone(usd._get_node_by_path(tree, "l1.q2.nichtVorhanden"))
        self.assertIsNone(usd._get_node_by_path(tree, "l1.q9.d.fb"))

    def test_force_key_translates_dotted_flat_key_end_to_end(self):
        # Eigener API-Key-Scope: main() bricht ohne DEEPL_API_KEY sofort ab, bevor
        # der gemockte translate_text_deepl je aufgerufen wird. Andere Testklassen
        # setzen/entfernen dieselbe Variable in setUp/tearDown - ohne diesen eigenen
        # Schutz wäre dieser Test von der Ausführungsreihenfolge abhängig.
        os.environ["DEEPL_API_KEY"] = "test-key-not-used"
        self.addCleanup(lambda: os.environ.pop("DEEPL_API_KEY", None))

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base_path = tmp.name

        de_dir = os.path.join(base_path, "de")
        os.makedirs(de_dir, exist_ok=True)
        with open(os.path.join(de_dir, "quiz.json"), "w", encoding="utf-8") as f:
            json.dump({"l1": {"q2": {"d": "Ein Trick.", "d.fb": "Schön wär's!"}}}, f)

        en_dir = os.path.join(base_path, "en")
        os.makedirs(en_dir, exist_ok=True)
        with open(os.path.join(en_dir, "quiz.json"), "w", encoding="utf-8") as f:
            # "d.fb" ist (Bug-Symptom) unuebersetzt identisch zum deutschen Quelltext.
            json.dump({"l1": {"q2": {"d": "A trick.", "d.fb": "Schön wär's!"}}}, f)

        hash_dir = os.path.join(base_path, ".i18n_hash")
        os.makedirs(hash_dir, exist_ok=True)
        with open(os.path.join(hash_dir, "en_from_de.json"), "w", encoding="utf-8") as f:
            json.dump({
                "quiz.l1.q2.d": usd._sha256("Ein Trick."),
                "quiz.l1.q2.d.fb": usd._sha256("Schön wär's!"),
            }, f)

        def fake_translate_text_deepl(text, target_lang, api_key, api_url=None):
            return f"[{target_lang}] {text}"

        argv = [
            "UpdateSprachdateienBasierendAufDE.py",
            "--provider", "deepl",
            "--base-path", base_path,
            "--force-key", "quiz.l1.q2.d.fb",
        ]
        with mock.patch.object(usd, "translate_text_deepl", side_effect=fake_translate_text_deepl), \
             mock.patch.object(usd, "HASH_DIR", hash_dir), \
             mock.patch.object(sys, "argv", argv):
            usd.main()

        with open(os.path.join(en_dir, "quiz.json"), encoding="utf-8") as f:
            en_data = json.load(f)
        self.assertEqual(
            en_data["l1"]["q2"]["d.fb"], "[en] Schön wär's!",
            "'d.fb' haette per --force-key neu uebersetzt werden muessen",
        )
        self.assertEqual(
            en_data["l1"]["q2"]["d"], "A trick.",
            "'d' war nicht angefragt und haette unangetastet bleiben muessen",
        )


class UntranslatedEchoTests(unittest.TestCase):
    """Bug 7: ein DeepL-Response, der den Quelltext unveraendert zurueckgibt, darf
    nicht als erfolgreiche Uebersetzung gewertet werden."""

    def test_long_multiword_echo_is_detected(self):
        source = "The issuer is the Stellar account that issues an asset."
        translated = source  # DeepL hat nichts veraendert
        self.assertTrue(usd._looks_like_untranslated_echo(source, translated))

    def test_genuine_translation_is_not_flagged(self):
        source = "The issuer is the Stellar account that issues an asset."
        translated = "El emisor es la cuenta de Stellar que emite un activo."
        self.assertFalse(usd._looks_like_untranslated_echo(source, translated))

    def test_short_single_word_echo_is_not_flagged(self):
        # Kurze/einwortige Texte (Markennamen, Codes) sind legitim identisch,
        # z.B. "Stellar", "XLM", "PDF".
        self.assertFalse(usd._looks_like_untranslated_echo("Stellar", "Stellar"))

    def test_short_multiword_echo_below_threshold_is_not_flagged(self):
        # "Multisig: N-of-M" (17 Zeichen) liegt bewusst unter ECHO_MIN_LEN - ein
        # bekannter, hier NICHT abgedeckter Grenzfall (siehe Docstring/Root-Cause).
        self.assertFalse(usd._looks_like_untranslated_echo("Multisig: N-of-M", "Multisig: N-of-M"))

    def test_whitespace_only_difference_still_counts_as_echo(self):
        source = "  The issuer is the Stellar account that issues an asset.  "
        translated = "The issuer is the Stellar account that issues an asset."
        self.assertTrue(usd._looks_like_untranslated_echo(source, translated))

    def test_echo_is_excluded_from_manifest_and_auto_retried_on_next_normal_run(self):
        # Bildet den echten Bug nach: EIN normaler (nicht --force-key) Lauf trifft
        # auf ein Echo, EIN SPAETERER normaler Lauf muss den Key automatisch erneut
        # versuchen - genau das war vorher kaputt, weil der Hash trotz Echo sofort
        # gesperrt wurde.
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base_path = tmp.name

        de_dir = os.path.join(base_path, "de")
        os.makedirs(de_dir, exist_ok=True)
        long_text = "This is a sufficiently long multi word sentence for the echo check."
        with open(os.path.join(de_dir, "testns.json"), "w", encoding="utf-8") as f:
            json.dump({"a": long_text}, f)

        en_dir = os.path.join(base_path, "en")
        os.makedirs(en_dir, exist_ok=True)
        # "a" fehlt in EN noch komplett - erzwingt einen echten Uebersetzungsversuch.

        hash_dir = os.path.join(base_path, ".i18n_hash")
        os.makedirs(hash_dir, exist_ok=True)

        os.environ["DEEPL_API_KEY"] = "test-key-not-used"
        self.addCleanup(lambda: os.environ.pop("DEEPL_API_KEY", None))

        def run(translate_side_effect):
            argv = [
                "UpdateSprachdateienBasierendAufDE.py",
                "--provider", "deepl",
                "--base-path", base_path,
            ]
            with mock.patch.object(usd, "translate_text_deepl", side_effect=translate_side_effect), \
                 mock.patch.object(usd, "HASH_DIR", hash_dir), \
                 mock.patch.object(sys, "argv", argv):
                usd.main()

        # Lauf 1: DeepL "antwortet", liefert aber den Quelltext unveraendert zurueck.
        run(lambda text, target_lang, api_key, api_url=None: text)

        with open(os.path.join(en_dir, "testns.json"), encoding="utf-8") as f:
            en_after_run1 = json.load(f)
        self.assertEqual(
            en_after_run1["a"], long_text,
            "Der Echo-Wert wird trotzdem geschrieben (Inhalt nicht schlechter als vorher)",
        )
        with open(os.path.join(hash_dir, "en_from_de.json"), encoding="utf-8") as f:
            man_after_run1 = json.load(f)
        self.assertNotIn(
            "testns.a", man_after_run1,
            "Ein Echo darf NICHT als erledigt ins Manifest uebernommen werden",
        )

        # Lauf 2: DeepL liefert diesmal eine echte Uebersetzung.
        run(lambda text, target_lang, api_key, api_url=None: f"[{target_lang}] {text}")

        with open(os.path.join(en_dir, "testns.json"), encoding="utf-8") as f:
            en_after_run2 = json.load(f)
        self.assertEqual(
            en_after_run2["a"], f"[en] {long_text}",
            "Ein spaeterer normaler Lauf muss den zuvor als Echo erkannten Key "
            "automatisch erneut versuchen, statt ihn fuer immer uebersprungen zu lassen",
        )


class TechTermTests(unittest.TestCase):
    """Bug 8: Fachbegriffe bleiben in allen Sprachen englisch."""

    def test_terms_masked_and_restored_in_phase_b(self):
        protected, ph = usd.protect_for_translation("Create a trustline and add a memo.", "fr")
        self.assertNotIn("trustline", protected.lower())
        self.assertNotIn("memo", protected.lower())
        self.assertEqual(sorted(ph.values()), ["memo", "trustline"])
        restored = usd.restore_parenthesized_english(protected, ph)
        self.assertEqual(restored, "Create a trustline and add a memo.")

    def test_multiword_hyphen_and_plural(self):
        _, ph = usd.protect_tech_terms("Ziel-Public-Key, Secret Keys und Muxed Accounts")
        self.assertEqual(sorted(ph.values()), ["Muxed Accounts", "Public-Key", "Secret Keys"])

    def test_german_dative_plural_becomes_english_plural(self):
        _, ph = usd.protect_tech_terms("Fragen zu Signern")
        self.assertEqual(list(ph.values()), ["Signers"])

    def test_no_match_inside_words_variables_or_constants(self):
        for text in ["Memofeld", "{{memo}} fehlt", "{memo}", "MEMO_RETURN", "Tokenizer"]:
            _, ph = usd.protect_tech_terms(text)
            self.assertEqual(ph, {}, text)

    def test_only_terms_skips_api_call(self):
        protected, ph = usd.protect_for_translation("Trustlines", "ru")
        with mock.patch.object(usd, "translate_text") as tt:
            out = usd.translate_protected(protected, ph, "ru", "deepl", None, "k", "p")
        tt.assert_not_called()
        self.assertEqual(usd.restore_parenthesized_english(out, ph), "Trustlines")

    def test_lost_placeholder_counts_as_failure(self):
        protected, ph = usd.protect_for_translation("Delete the trustline now", "fi")
        counters = {}
        with mock.patch.object(usd, "translate_text", return_value="Poista luottolinja nyt"):
            out = usd.translate_protected(protected, ph, "fi", "deepl", None, "k", "p", counters)
        self.assertIsNone(out)
        self.assertEqual(counters.get("lostPlaceholderKeys"), 1)

    def test_lowercase_slash_list_in_parentheses_is_translated(self):
        protected, ph = usd.protect_for_translation("Threshold (niedrig/mittel/hoch)", "en")
        self.assertIn("niedrig/mittel/hoch", protected)
        self.assertEqual(list(ph.values()), ["Threshold"])
        # Echte Codes mit Schrägstrich bleiben geschützt
        self.assertTrue(usd._looks_like_kept_english_term("CODE/ISSUER"))

    def test_no_double_plural_s_after_placeholder(self):
        protected, ph = usd.protect_for_translation("in kompatiblen Wallets laden", "en")
        with mock.patch.object(usd, "translate_text", return_value="load in compatible __KEEP_TERM_1__s"):
            out = usd.translate_protected(protected, ph, "en", "deepl", None, "k", "p")
        self.assertEqual(usd.restore_parenthesized_english(out, ph), "load in compatible Wallets")

    def test_find_term_mismatches(self):
        src = {"a": "Create trustline", "b": "Add memo", "c": "Plain text", "x.original": "Trustline"}
        tgt = {"a": "Créer une ligne de crédit", "b": "Ajouter un memo", "c": "Texte", "x.original": "-"}
        self.assertEqual(usd.find_term_mismatches(src, tgt), {"a"})

    def test_find_term_mismatches_only_selected_terms(self):
        src = {"a": "Create trustline", "b": "Add memo"}
        tgt = {"a": "Créer une ligne de crédit", "b": "Ajouter une note"}
        self.assertEqual(usd.find_term_mismatches(src, tgt, {"Memo"}), {"b"})
        self.assertEqual(usd.parse_fix_terms("trustline, Public Key"), {"Trustline", "Public Key"})
        self.assertIsNone(usd.parse_fix_terms("ALL"))
        with self.assertRaises(SystemExit):
            usd.parse_fix_terms("Kreditlinie")

    def test_fix_terms_end_to_end(self):
        os.environ["DEEPL_API_KEY"] = "test-key-not-used"
        self.addCleanup(lambda: os.environ.pop("DEEPL_API_KEY", None))
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base_path = tmp.name
        de = {"t": "Trustline löschen", "o": "Abbrechen"}
        en = {"t": "Delete trustline", "o": "Cancel"}
        fr = {"t": "Supprimer la ligne de crédit", "o": "Annuler"}
        for lang, data in (("de", de), ("en", en), ("fr", fr)):
            os.makedirs(os.path.join(base_path, lang), exist_ok=True)
            with open(os.path.join(base_path, lang, "ns.json"), "w", encoding="utf-8") as f:
                json.dump(data, f)
        hash_dir = os.path.join(base_path, ".i18n_hash")
        os.makedirs(hash_dir, exist_ok=True)
        with open(os.path.join(hash_dir, "en_from_de.json"), "w", encoding="utf-8") as f:
            json.dump({f"ns.{k}": usd._sha256(v) for k, v in de.items()}, f)
        for lang in usd.TARGET_LANGS:
            if lang == "en":
                continue
            with open(os.path.join(hash_dir, f"{lang}_from_en.json"), "w", encoding="utf-8") as f:
                json.dump({f"ns.{k}": usd._sha256(v) for k, v in en.items()}, f)

        sent = []

        def fake_deepl(text, target_lang, api_key, api_url=None):
            sent.append((target_lang, text))
            return text.replace("Delete", "Supprimer")

        argv = ["UpdateSprachdateienBasierendAufDE.py", "--provider", "deepl",
                "--base-path", base_path, "--fix-terms"]
        with mock.patch.object(usd, "TARGET_LANGS", ["en", "fr"]), \
             mock.patch.object(usd, "translate_text_deepl", side_effect=fake_deepl), \
             mock.patch.object(usd, "HASH_DIR", hash_dir), \
             mock.patch.object(sys, "argv", argv):
            usd.main()

        with open(os.path.join(base_path, "fr", "ns.json"), encoding="utf-8") as f:
            fr_out = json.load(f)
        self.assertEqual(fr_out["t"], "Supprimer trustline")
        self.assertEqual(fr_out["o"], "Annuler", "Key ohne Fachbegriff darf nicht angefasst werden")
        self.assertEqual(sent, [("fr", "Delete __KEEP_TERM_1__")])


class I18nVarTests(unittest.TestCase):
    """Bug 9: {{...}}-Variablen dürfen nie übersetzt werden."""

    def test_vars_masked_and_restored_in_both_phases(self):
        for lang, text in (("en", "Dauer: {{time}}, Seite {{page}}"), ("it", "Elapsed: {{time}}")):
            protected, ph = usd.protect_for_translation(text, lang)
            self.assertNotIn("{{", protected)
            self.assertEqual(usd.restore_parenthesized_english(protected, ph), text)

    def test_var_in_parentheses_not_masked_twice(self):
        protected, ph = usd.protect_for_translation("Fehler ({{code}})", "en")
        self.assertEqual(protected, "Fehler (__KEEP_VAR_1__)")
        self.assertEqual(ph, {"__KEEP_VAR_1__": "{{code}}"})

    def test_var_with_tech_term_name_is_masked_as_var(self):
        protected, ph = usd.protect_for_translation("Memo: {{ memo }}", "fr")
        self.assertEqual(sorted(ph.values()), ["Memo", "{{ memo }}"])
        self.assertEqual(usd.restore_parenthesized_english(protected, ph), "Memo: {{ memo }}")

    def test_only_vars_skips_api_call(self):
        protected, ph = usd.protect_for_translation("{{count}}", "ru")
        with mock.patch.object(usd, "translate_text") as tt:
            out = usd.translate_protected(protected, ph, "ru", "deepl", None, "k", "p")
        tt.assert_not_called()
        self.assertEqual(usd.restore_parenthesized_english(out, ph), "{{count}}")

    def test_lost_var_token_counts_as_failure(self):
        protected, ph = usd.protect_for_translation("Elapsed: {{time}}", "it")
        counters = {}
        with mock.patch.object(usd, "translate_text", return_value="Trascorso: {{tempo}}"):
            out = usd.translate_protected(protected, ph, "it", "deepl", None, "k", "p", counters)
        self.assertIsNone(out)
        self.assertEqual(counters.get("lostPlaceholderKeys"), 1)

    def test_deepl_cannot_rename_vars_end_to_end(self):
        os.environ["DEEPL_API_KEY"] = "test-key-not-used"
        self.addCleanup(lambda: os.environ.pop("DEEPL_API_KEY", None))
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base_path = tmp.name
        os.makedirs(os.path.join(base_path, "de"), exist_ok=True)
        with open(os.path.join(base_path, "de", "ns.json"), "w", encoding="utf-8") as f:
            json.dump({"elapsed": "Vergangen: {{time}}", "err": "Fehler: {{detail}}"}, f)

        words = {"Vergangen": "Elapsed", "Fehler": "Error", "Elapsed": "Trascorso", "Error": "Errore",
                 "time": "tempo", "detail": "dettaglio"}
        sent = []

        def fake_deepl(text, target_lang, api_key, api_url=None):
            # Simuliert DeepL: übersetzt jedes bekannte Wort, auch innerhalb von {{...}}
            sent.append(text)
            return usd.re.sub(r"[A-Za-z]+", lambda m: words.get(m.group(0), m.group(0)), text)

        argv = ["UpdateSprachdateienBasierendAufDE.py", "--provider", "deepl", "--base-path", base_path]
        with mock.patch.object(usd, "TARGET_LANGS", ["en", "it"]), \
             mock.patch.object(usd, "translate_text_deepl", side_effect=fake_deepl), \
             mock.patch.object(usd, "HASH_DIR", os.path.join(base_path, ".i18n_hash")), \
             mock.patch.object(sys, "argv", argv):
            usd.main()

        for lang, expected in (("en", {"elapsed": "Elapsed: {{time}}", "err": "Error: {{detail}}"}),
                               ("it", {"elapsed": "Trascorso: {{time}}", "err": "Errore: {{detail}}"})):
            with open(os.path.join(base_path, lang, "ns.json"), encoding="utf-8") as f:
                self.assertEqual(json.load(f), expected, lang)
        self.assertFalse(any("{{" in t for t in sent), sent)


class FakeKeyring:
    """Minimales Doppel fuer das `keyring`-Paket, nur get_password/set_password/
    get_keyring - reicht fuer resolve_api_key(), ohne einen echten OS-Keyring
    (Session-Bus/Desktop-Sitzung) zu brauchen, der in CI/Sandboxen ohnehin nicht
    verfuegbar ist."""

    def __init__(self):
        self.store = {}
        self.set_password_calls = []

    def get_password(self, service, username):
        return self.store.get((service, username))

    def set_password(self, service, username, value):
        self.store[(service, username)] = value
        self.set_password_calls.append((service, username, value))

    def get_keyring(self):
        return object()  # irgendein Nicht-fail-Backend-Objekt


class _NeverMatchesFailKeyring:
    """Ersatz fuer keyring.backends.fail.Keyring in Tests: isinstance(..., das hier)
    ist fuer FakeKeyring.get_keyring()'s object() immer False, simuliert also ein
    echtes (nicht-fail) Backend."""
    pass


class ApiKeyResolutionTests(unittest.TestCase):
    """resolve_api_key(): Umgebungsvariable -> Keyring -> interaktive Eingabe.

    Konkreter Anlass: das Skript brach bisher ab, sobald keine der beiden
    API-Key-Umgebungsvariablen gesetzt war - auch wenn der Key laengst in einem
    bereits eingerichteten OS-Keyring lag. resolve_api_key() darf dabei nie
    stillschweigend einen bereits gefundenen Key verwerfen (siehe Bug: eine
    fruehere Version las die Keys weiter unten in main() ein zweites Mal direkt
    per os.getenv() und ueberschrieb damit einen aus Keyring/Eingabe stammenden
    Wert - das ist hier bewusst mitabgedeckt ueber den kompletten main()-Codepfad
    in test_second_read_does_not_shadow_keyring_key)."""

    def setUp(self):
        self._env_backup = dict(os.environ)
        for name in (
            "DEEPL_API_KEY", "DEEPL_AUTH_KEY", "OPENAI_API_KEY", "OPENAI_KEY",
            "DEEPL_KEYRING_SERVICE", "DEEPL_KEYRING_USERNAME",
            "OPENAI_KEYRING_SERVICE", "OPENAI_KEYRING_USERNAME",
        ):
            os.environ.pop(name, None)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self._env_backup)

    def _kwargs(self, **overrides):
        base = dict(
            env_names=["DEEPL_API_KEY", "DEEPL_AUTH_KEY"],
            keyring_service_env="DEEPL_KEYRING_SERVICE",
            keyring_username_env="DEEPL_KEYRING_USERNAME",
            keyring_username_default="DEEPL_API_KEY",
            label="DeepL",
        )
        base.update(overrides)
        return base

    def test_environment_variable_wins_over_keyring(self):
        fake = FakeKeyring()
        fake.store[(usd.DEFAULT_KEYRING_SERVICE, "DEEPL_API_KEY")] = "from-keyring"
        os.environ["DEEPL_API_KEY"] = "from-env"
        with mock.patch.object(usd, "keyring", fake), \
             mock.patch.object(usd, "_FailKeyring", _NeverMatchesFailKeyring):
            key, source = usd.resolve_api_key(**self._kwargs())
        self.assertEqual(key, "from-env")
        self.assertIn("Umgebungsvariable", source)

    def test_falls_back_to_keyring_when_env_missing(self):
        fake = FakeKeyring()
        fake.store[(usd.DEFAULT_KEYRING_SERVICE, "DEEPL_API_KEY")] = "from-keyring"
        with mock.patch.object(usd, "keyring", fake), \
             mock.patch.object(usd, "_FailKeyring", _NeverMatchesFailKeyring):
            key, source = usd.resolve_api_key(**self._kwargs())
        self.assertEqual(key, "from-keyring")
        self.assertIn("Keyring", source)

    def test_keyring_service_and_username_are_overridable(self):
        # Deckt genau den vom Nutzer beschriebenen Fall ab: ein bereits
        # bestehender Keyring-Eintrag unter einem ANDEREN Service/Username als
        # dem Skript-Default muss ohne Codeaenderung nutzbar sein.
        fake = FakeKeyring()
        fake.store[("custom-service", "custom-user")] = "from-custom-entry"
        os.environ["DEEPL_KEYRING_SERVICE"] = "custom-service"
        os.environ["DEEPL_KEYRING_USERNAME"] = "custom-user"
        with mock.patch.object(usd, "keyring", fake), \
             mock.patch.object(usd, "_FailKeyring", _NeverMatchesFailKeyring):
            key, source = usd.resolve_api_key(**self._kwargs())
        self.assertEqual(key, "from-custom-entry")

    def test_fail_backend_is_treated_like_no_keyring(self):
        # keyring.get_keyring() liefert den fail-Sentinel, wenn kein echtes
        # Backend erreichbar ist (z.B. keine Desktop-Sitzung/kein D-Bus - der
        # Normalfall in einer unbeaufsichtigten/Remote-Shell). get_password()
        # darf dort gar nicht erst aufgerufen werden.
        class FailSentinel:
            pass

        fake = FakeKeyring()
        fake.get_keyring = lambda: FailSentinel()
        fake.store[(usd.DEFAULT_KEYRING_SERVICE, "DEEPL_API_KEY")] = "should-not-be-used"
        with mock.patch.object(usd, "keyring", fake), \
             mock.patch.object(usd, "_FailKeyring", FailSentinel), \
             mock.patch("sys.stdin.isatty", return_value=False):
            key, source = usd.resolve_api_key(**self._kwargs())
        self.assertIsNone(key)
        self.assertIsNone(source)

    def test_no_env_no_keyring_non_interactive_returns_none_without_hanging(self):
        # Kein Terminal (z.B. Cron/CI): darf nie auf Eingabe warten, sondern muss
        # sauber (None, None) liefern, statt zu haengen.
        with mock.patch.object(usd, "keyring", None), \
             mock.patch("sys.stdin.isatty", return_value=False):
            key, source = usd.resolve_api_key(**self._kwargs())
        self.assertIsNone(key)
        self.assertIsNone(source)

    def test_interactive_prompt_is_used_and_stored_in_keyring(self):
        fake = FakeKeyring()
        with mock.patch.object(usd, "keyring", fake), \
             mock.patch.object(usd, "_FailKeyring", _NeverMatchesFailKeyring), \
             mock.patch("sys.stdin.isatty", return_value=True), \
             mock.patch("getpass.getpass", return_value="typed-key"):
            key, source = usd.resolve_api_key(**self._kwargs())
        self.assertEqual(key, "typed-key")
        self.assertEqual(source, "interaktive Eingabe")
        self.assertEqual(
            fake.store.get((usd.DEFAULT_KEYRING_SERVICE, "DEEPL_API_KEY")), "typed-key",
            "ein interaktiv eingegebener Key muss fuer kuenftige Laeufe im Keyring landen",
        )

    def test_interactive_prompt_empty_input_aborts_without_storing(self):
        fake = FakeKeyring()
        with mock.patch.object(usd, "keyring", fake), \
             mock.patch.object(usd, "_FailKeyring", _NeverMatchesFailKeyring), \
             mock.patch("sys.stdin.isatty", return_value=True), \
             mock.patch("getpass.getpass", return_value="   "):
            key, source = usd.resolve_api_key(**self._kwargs())
        self.assertIsNone(key)
        self.assertIsNone(source)
        self.assertEqual(fake.set_password_calls, [])

    def test_second_read_does_not_shadow_keyring_key(self):
        # Regressionstest fuer den Bug, der beim Einbau der Keyring-Anbindung
        # beinahe entstanden waere: main() las die Keys weiter unten ein
        # zweites Mal direkt per os.getenv() ("bereits oben geprueft, hier nur
        # Variablen verwenden") - das haette einen aus dem Keyring stammenden
        # Key stillschweigend wieder auf None zurueckgesetzt, weil die
        # Umgebungsvariable ja nach wie vor nicht gesetzt ist. Faehrt main() bis
        # zur echten Namespace-Verarbeitung durch (kein Namespace-Verzeichnis im
        # leeren temp-Ordner), muss der Abbruch an "Namespace-Verzeichnis fehlt"
        # erfolgen - NICHT an "DEEPL_API_KEY ... nicht gesetzt", denn dann waere
        # der Keyring-Key unterwegs verlorengegangen.
        fake = FakeKeyring()
        fake.store[(usd.DEFAULT_KEYRING_SERVICE, "DEEPL_API_KEY")] = "from-keyring"
        with tempfile.TemporaryDirectory() as tmp_dir:
            argv = ["prog", "--provider", "deepl", "--base-path", tmp_dir]
            with mock.patch.object(usd, "keyring", fake), \
                 mock.patch.object(usd, "_FailKeyring", _NeverMatchesFailKeyring), \
                 mock.patch.object(sys, "argv", argv), \
                 mock.patch("builtins.print") as mock_print:
                usd.main()
            printed = "\n".join(str(call.args[0]) for call in mock_print.call_args_list if call.args)
        self.assertNotIn(
            "nicht gesetzt", printed,
            "main() darf den aus dem Keyring geloesten Key nicht durch einen "
            "zweiten os.getenv()-Read verwerfen",
        )
        self.assertIn("Namespace-Verzeichnis fehlt", printed)


if __name__ == "__main__":
    unittest.main()
