import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHtml, scrubNode } from './index.js';

const FIVE = `&<>"'`;
const ATTACK = `x" onmouseover="alert(1)`;
const ATTACK_SINGLE = `x' onmouseover='alert(1)`;

/** All tags, closing ones included; fails on attributes without double quotes and on event handlers. */
function assertCleanTags(html) {
  const tags = html.match(/<[^>]*>/g) || [];
  for (const tag of tags) {
    assert.match(tag, /^<\/?[a-z][a-z0-9]*(?: [a-z-]+="[^"<>]*")*>$/, tag);
    assert.doesNotMatch(tag, / on[a-z]+=/, tag);
  }
}

test('five special characters in link text are not read as tags or entities', () => {
  const { html, held } = buildHtml(`[[target|${FIVE}]]`);
  assert.ok(html.includes(`>&amp;&lt;&gt;&quot;'</a>`), html);
  assert.equal(held[0].wlTarget, 'target');
  assertCleanTags(html);
});

test('values from the note are not written into attributes but wait unchanged in held', () => {
  const ctx = { resolveLink: () => `folder/${FIVE}.md` };
  for (const target of [FIVE, ATTACK, ATTACK_SINGLE, '"><img src=x onerror=alert(1)>']) {
    const { html, held } = buildHtml(`[[${target}|name]]`, { ctx });
    assert.equal(held.length, 1);
    assert.equal(held[0].wlTarget, target.trim());
    assert.equal(held[0].wlPath, `folder/${FIVE}.md`);
    assert.match(html, /<a href="#" class="wl" data-held="0">name<\/a>/);
    assertCleanTags(html);
  }
});

test('embed, image and file targets cannot break out into attributes', () => {
  for (const source of [`![[${ATTACK}]]`, `![[${ATTACK}.png|${ATTACK}]]`, `![[${ATTACK_SINGLE}.pdf]]`]) {
    const { html, held } = buildHtml(source);
    assert.equal(held.length, 1, source);
    assertCleanTags(html);
  }
  assert.deepEqual(buildHtml('![[a.png|120x80]]').held[0], { vaultSrc: 'a.png', w: '120', h: '80', alt: 'a.png' });
});

test('a footnote id cannot break out into attributes', () => {
  const { html, held } = buildHtml(`text[^x"y'<b>]\n\n[^x"y'<b>]: explanation`);
  assert.deepEqual(held.map((d) => Object.keys(d)[0]).sort(), ['fn', 'fnDef', 'fnRef']);
  assert.ok(held.every((d) => Object.values(d)[0] === `x"y'<b>`));
  assertCleanTags(html);
});

test('a tag name is the same as text and as data', () => {
  const { html, held } = buildHtml('#topic/sub');
  assert.deepEqual(held, [{ tag: 'topic/sub' }]);
  assert.ok(html.includes('data-held="0">#topic/sub</a>'), html);
});

// ---------------------------------------------------------------- what is left after DOMPurify

/** Minimal element: scrubNode only touches the tag name and the attributes. */
function scrub(tagName, attrs) {
  const map = new Map(Object.entries(attrs));
  scrubNode({
    tagName,
    getAttribute: (k) => map.get(k) ?? null,
    setAttribute: (k, v) => map.set(k, String(v)),
    removeAttribute: (k) => map.delete(k),
  });
  return Object.fromEntries(map);
}

test('remote images and media never keep their address', () => {
  const urls = ['https://evil.test/a.png', '//evil.test/a.png', '\\\\evil.test/a.png', '/\\evil.test/a.png', 'https:evil.test/a.png', ' ht\ntps://evil.test/a.png', 'HTTP://evil.test/a.png'];
  for (const url of urls) {
    for (const tag of ['IMG', 'VIDEO', 'AUDIO', 'SOURCE', 'TRACK', 'INPUT']) {
      const out = scrub(tag, { src: url });
      assert.equal(out.src, undefined, `${tag} ${url}`);
      assert.equal(out['data-remote-src'], url.trim());
      assert.equal(out['data-vault-src'], undefined);
    }
    assert.equal(scrub('VIDEO', { poster: url }).poster, undefined);
    assert.equal(scrub('TABLE', { background: url }).background, undefined);
    assert.equal(scrub('image', { href: url, 'xlink:href': url }).href, undefined);
    assert.equal(scrub('image', { href: url, 'xlink:href': url })['xlink:href'], undefined);
  }
});

test('local images wait for fileUrl; app: and file: addresses load nothing', () => {
  assert.deepEqual(scrub('IMG', { src: 'pics/a.png' }), { 'data-vault-src': 'pics/a.png', loading: 'lazy' });
  assert.equal(scrub('IMG', { src: 'data:image/png;base64,AA' }).src, 'data:image/png;base64,AA');
  for (const src of ['file:///C:/secret.png', 'javascript:alert(1)', 'data:text/html,x']) {
    assert.deepEqual(scrub('IMG', { src }), { loading: 'lazy' });
  }
  for (const src of ['app://notepelago/x.svg', 'file:///x.mp4', 'clip.mp4', 'data:text/html,x']) {
    assert.deepEqual(scrub('VIDEO', { src }), {});
  }
});

test('links keep http, https, mailto and relative targets only', () => {
  for (const href of ['https://a.test/', 'http://a.test/', 'mailto:a@a.test', 'folder/note.md', '#heading']) {
    assert.deepEqual(scrub('A', { href, target: '_blank' }), { href });
    assert.deepEqual(scrub('a', { href, target: '_blank' }), { href });
  }
  for (const href of ['javascript:alert(1)', ' java\nscript:alert(1)', 'data:text/html,<script>1</script>', 'app://notepelago/index.html', 'file:///C:/x.html', 'vbscript:x', 'blob:x']) {
    assert.deepEqual(scrub('A', { href }), {}, href);
  }
  assert.deepEqual(scrub('linearGradient', { href: '#base' }), { href: '#base' });
  assert.deepEqual(scrub('linearGradient', { href: 'other.svg#base' }), {});
});

test('SVG paint attributes may only point inside the note', () => {
  const kept = { fill: 'url(#g)', stroke: 'rgb(1 2 3)' };
  assert.deepEqual(scrub('rect', { ...kept }), kept);
  assert.deepEqual(scrub('rect', { fill: 'url(https://evil.test/a.svg#g)', filter: 'u\\72l(//evil.test/a#b)', mask: 'url("//evil.test/a#b")' }), {});
});

test('a note cannot borrow the classes or the controls of the app', () => {
  assert.deepEqual(scrub('DIV', { class: 'nw-dialog md-reading wl' }), { class: 'wl' });
  assert.deepEqual(scrub('DIV', { class: 'md-reading' }), {});
  assert.deepEqual(scrub('CODE', { class: 'language-js' }), { class: 'language-js' });
  assert.deepEqual(scrub('INPUT', { type: 'password' }), { type: 'checkbox', disabled: '' });
  assert.deepEqual(scrub('INPUT', { type: 'checkbox', class: 'task-cb' }), { type: 'checkbox', class: 'task-cb' });
});
