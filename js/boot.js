// Entry point of the map: the language has to be known before any other module is evaluated.
import { setLanguage } from './i18n/index.js';

const settings = await window.notepelago.settings.get().catch(() => ({}));
document.documentElement.lang = setLanguage(settings.language);
await import('./map/app.js');
