// Entry point of the browser demo.
import { LANGUAGES, setLanguage, t } from '../i18n/index.js';
import { fillDates } from '../graph/sample-dates.js';
import { h } from '../ui/dom.js';
import { createDemoBridge } from './bridge.js';

const RELEASES = 'https://github.com/locko6634-mustafa/notepelago/releases/latest';

// ?lang=tr picks the language once; after that the choice in the settings counts.
const KEY = 'notepelago:demo-settings';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { /* storage is off */ }
const url = new URL(location.href);
const asked = url.searchParams.get('lang');
if (Object.hasOwn(LANGUAGES, asked ?? '')) {
  saved.language = asked;
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
    url.searchParams.delete('lang');
    history.replaceState(null, '', url);
  } catch { /* the address keeps the language */ }
}
const language = setLanguage(saved.language);
document.documentElement.lang = language;

const samples = await (await fetch(new URL(`../../data/samples-${language}.json`, import.meta.url))).json();
const today = new Date();
window.notepelago = createDemoBridge(samples.map(({ path, text }) => ({ path, text: fillDates(text, today) })));

document.body.append(h('p', { class: 'demo-bar' }, [
  h('span', { text: t('You are trying Notepelago with made-up notes. Changes stay in this tab.') }),
  h('a', { text: t('Get the app'), attrs: { href: RELEASES, target: '_blank', rel: 'noopener' } }),
]));
await import('../map/app.js');
