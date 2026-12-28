// Display language preference. The text itself is in t.js and locales/table.json.
export const languagePreferences = Object.freeze(['auto', 'ja', 'en']);
export function validLanguage(value) {
  return languagePreferences.includes(value);
}

export function resolveLocale(preference, candidates = []) {
  if (preference === 'ja' || preference === 'en') return preference;
  for (const value of candidates) {
    const language = typeof value === 'string' && value.trim().toLowerCase().split('-')[0];
    if (language === 'ja' || language === 'en') return language;
  }
  return 'en';
}
