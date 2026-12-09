const localeModules = import.meta.glob('./locales/*/*.json', { import: 'default' });

export async function loadLocaleResources(language) {
  const prefix = `./locales/${language}/`;
  const files = Object.entries(localeModules).filter(([path]) => path.startsWith(prefix));
  if (!files.length) throw new Error(`Unknown locale: ${language}`);

  const bundles = await Promise.all(files.map(async ([path, load]) => [
    path.slice(prefix.length, -'.json'.length), await load(),
  ]));
  const resources = {};
  for (const [namespace, value] of bundles) {
    resources[namespace] = { ...resources[namespace], ...value };
    // Dotted namespaces remain addressable directly and inside their base namespace.
    if (namespace.includes('.')) {
      const [base, ...rest] = namespace.split('.');
      const nestedKey = rest.join('.');
      const baseNamespace = resources[base] ?? {};
      resources[base] = {
        ...baseNamespace,
        [nestedKey]: { ...baseNamespace[nestedKey], ...value },
      };
    }
  }
  return resources;
}
