// Browser and dependency-free Node trace tests share the same catalogs.
async function load(name) {
  const url = new URL(name + '.json', import.meta.url);
  if (url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    return JSON.parse(await readFile(url, 'utf8'));
  }
  return (await fetch(url)).json();
}

export const languages = await load('languages');
const copy = Object.fromEntries(await Promise.all(Object.keys(languages).map(async code =>
  [code, (await load(code)).ui])));
export let language = 'en';
export const locale = () => languages[language].locale;

export function tr(key, ...values) {
  const text = copy[language][key] || copy.en[key];
  return values.length ? text.replace(/\{(\d+)\}/g, (_, i) => values[i]) : text;
}

export function labels(entries) {
  const result = {};
  for (const [key, id] of Object.entries(entries)) {
    Object.defineProperty(result, key, { enumerable: true, get: () => tr(id) });
  }
  return result;
}

// Bind only @keys in the source HTML, never user input or imported text.
const bindings = [];
export function bindStaticCopy(root) {
  const bind = (source, write) => {
    const key = source.trim();
    if (key.startsWith('@')) bindings.push(() => write(source.replace(key, () => tr(key.slice(1)))));
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    bind(node.data, text => { node.data = text; });
  }
  for (const attr of ['aria-label', 'title', 'placeholder']) {
    for (const node of root.querySelectorAll(`[${attr}]`)) {
      bind(node.getAttribute(attr), text => node.setAttribute(attr, text));
    }
  }
}

export function setLanguage(next) {
  language = Object.hasOwn(languages, next) ? next : 'en';
  if (typeof document === 'undefined') return;
  document.documentElement.lang = language;
  for (const update of bindings) update();
}
