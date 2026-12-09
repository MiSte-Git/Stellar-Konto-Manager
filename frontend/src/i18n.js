import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { languages } from './config/languages.js';
import { loadLocaleResources } from './localeResources.js';

const i18n = i18next.createInstance();
const fallbackLanguage = 'de';
const storageKey = 'i18nextLng';

function supportedLanguage(value) {
  const code = String(value ?? '').toLowerCase().split(/[-_]/)[0];
  return languages.some((lang) => lang.code === code) ? code : fallbackLanguage;
}

function readStartLanguage() {
  try {
    return supportedLanguage(localStorage.getItem(storageKey));
  } catch {
    return fallbackLanguage;
  }
}

// Sprache des Dokuments (lang am html-Element) folgt der App-Sprache: Screenreader waehlen danach Stimme und
// Aussprache, Browser die Silbentrennung. index.html startet mit lang=de, passend zum Fallback.
export function syncDocumentLang(lng) {
  if (typeof document === 'undefined') return;
  const lang = String(lng || '').trim();
  if (lang) document.documentElement.setAttribute('lang', lang);
}

const startLanguage = readStartLanguage();
const [fallback, initial] = await Promise.all([
  loadLocaleResources(fallbackLanguage),
  startLanguage === fallbackLanguage ? null : loadLocaleResources(startLanguage).catch(() => null),
]);
const resources = { [fallbackLanguage]: fallback };
if (initial) resources[startLanguage] = initial;

// Module, die i18n importieren, rendern erst mit vollständigem Start- und Fallback-Bundle.
await i18n.use(initReactI18next).init({
  resources,
  ns: Object.keys(fallback),
  defaultNS: 'common',
  fallbackNS: ['common', 'menu'],
  lng: initial ? startLanguage : fallbackLanguage,
  fallbackLng: fallbackLanguage,
  // Einige Texte sind absichtlich leer und sollen weder auf Fallback noch auf Schlüssel springen.
  returnEmptyString: true,
  interpolation: { escapeValue: false },
});

syncDocumentLang(i18n.language);
i18n.on('languageChanged', (lang) => {
  syncDocumentLang(lang);
  try { localStorage.setItem(storageKey, lang); } catch { /* Sprache gilt auch ohne Speicher. */ }
});

const loadedLanguages = new Set(Object.keys(resources));
const pendingLoads = new Map();

// Import und Export können ein Bundle laden, ohne die Oberflächensprache zu wechseln.
export async function loadLanguageResources(language) {
  if (loadedLanguages.has(language)) return;
  if (!pendingLoads.has(language)) {
    const pending = loadLocaleResources(language).then((bundles) => {
      for (const [namespace, bundle] of Object.entries(bundles)) {
        i18n.addResourceBundle(language, namespace, bundle);
      }
      loadedLanguages.add(language);
    }).finally(() => pendingLoads.delete(language));
    pendingLoads.set(language, pending);
  }
  await pendingLoads.get(language);
}

// i18next erhält die Auswahl erst, wenn alle Namespaces bereitstehen.
const applyLanguage = i18n.changeLanguage.bind(i18n);
let latestSelection = 0;
i18n.changeLanguage = async (value, callback) => {
  const selection = ++latestSelection;
  const language = supportedLanguage(value);
  const translate = i18n.t.bind(i18n);
  try {
    await loadLanguageResources(language);
  } catch (error) {
    callback?.(error, translate);
    return translate;
  }
  if (selection === latestSelection) return applyLanguage(language, callback);
  callback?.(null, translate);
  return translate;
};

export default i18n;
