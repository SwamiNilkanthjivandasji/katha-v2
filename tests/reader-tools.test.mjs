import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../reader-tools.js', import.meta.url), 'utf8');
const {
  normalizeGujaratiSearch,
  normalizedSearchMap,
  findSearchMatches,
  buildSearchSnippet,
  rankSearchTopics,
  resolveReadingAnchor,
  plainSearchText,
  parseReadingCheckpoint,
} = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('Gujarati and ASCII chapter digits match without discarding vowel signs', () => {
  assert.equal(normalizeGujaratiSearch('  પ્રકરણ  ૧૩૭\n'), 'પ્રકરણ 137');
  assert.equal(normalizeGujaratiSearch('વૈરાગ્ય'), 'વૈરાગ્ય');
  const text = 'ભક્તચિંતામણિ — પ્રકરણ ૧૩૭';
  const [hit] = findSearchMatches(text, 'પ્રકરણ 137');
  assert.equal(text.slice(hit.start, hit.end), 'પ્રકરણ ૧૩૭');
  assert.equal(findSearchMatches('વૈરાગ્ય', 'વરગ્ય').length, 0);
});

test('literal punctuation, repeated matches and whitespace preserve original offsets', () => {
  const text = 'પ્રકરણ\n  ૧૩૭ — [મહિમા] / [મહિમા]';
  const hits = findSearchMatches(text, '[મહિમા]');
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map((hit) => text.slice(hit.start, hit.end)), ['[મહિમા]', '[મહિમા]']);
  const [chapter] = findSearchMatches(text, 'પ્રકરણ 137');
  assert.equal(text.slice(chapter.start, chapter.end), 'પ્રકરણ\n  ૧૩૭');
  assert.equal(findSearchMatches(text, '').length, 0);
});

test('normalization maps complete graphemes and caps pathological match counts', () => {
  const text = 'Cafe\u0301 અને ૧';
  const [hit] = findSearchMatches(text, 'café');
  assert.equal(text.slice(hit.start, hit.end), 'Cafe\u0301');
  const mapping = normalizedSearchMap('a   b');
  assert.equal(mapping.text, 'a b');
  assert.equal(mapping.ends[1], 4);
  assert.equal(findSearchMatches('અ '.repeat(1100), 'અ', 50).length, 50);
});

test('snippets center on the actual match and return safe text segments, not HTML', () => {
  const input = `${'શરૂઆતનું લખાણ '.repeat(40)}<img src=x onerror=alert(1)> ભક્તિનો મહિમા અંત.`;
  const parts = buildSearchSnippet(input, 'મહિમા', 150);
  assert.equal(parts[0].text, '…');
  assert.deepEqual(parts.filter((part) => part.match).map((part) => part.text), ['મહિમા']);
  assert.ok(parts.some((part) => part.text.includes('<img')));
  assert.ok(parts.every((part) => typeof part.text === 'string' && typeof part.match === 'boolean'));
  assert.ok(parts.reduce((sum, part) => sum + part.text.length, 0) < input.length);
});

test('search ranks exact titles first and applies section and bookmark filters', () => {
  const topics = [
    { id: 'body', title: 'પ્રસંગ', content: 'અહીં ભક્તિનો મહિમા છે', section: 'vishay' },
    { id: 'title', title: 'મહિમા', content: 'પ્રસ્તાવના', section: 'shastra' },
    { id: 'prefix', title: 'મહિમા અને ભક્તિ', content: 'લખાણ', section: 'vishay' },
  ];
  assert.deepEqual(rankSearchTopics(topics, 'મહિમા', 'vishay', true, false, new Set()).map((t) => t.id), ['title', 'prefix', 'body']);
  assert.deepEqual(rankSearchTopics(topics, 'મહિમા', 'vishay', false, false, new Set()).map((t) => t.id), ['prefix', 'body']);
  assert.deepEqual(rankSearchTopics(topics, 'મહિમા', 'vishay', true, true, new Set(['body'])).map((t) => t.id), ['body']);
  assert.deepEqual(rankSearchTopics(topics, '', 'vishay', true, false, new Set()).map((t) => t.id), ['body', 'prefix']);
});

test('reading anchors survive inserted paragraphs and disambiguate repeated text', () => {
  const anchor = { text: 'મહિમાનો પ્રસંગ', before: 'બીજું શીર્ષક', after: 'અંતિમ સાર', index: 2 };
  const texts = ['નવું લખાણ', 'પહેલું શીર્ષક', 'મહિમાનો પ્રસંગ', 'અલગ સાર', 'બીજું શીર્ષક', 'મહિમાનો પ્રસંગ', 'અંતિમ સાર'];
  assert.deepEqual(resolveReadingAnchor(texts, anchor), { index: 5, exact: true });
  assert.deepEqual(resolveReadingAnchor([], anchor), { index: -1, exact: false });
  assert.equal(resolveReadingAnchor(['નવું', 'બદલાયેલું', 'ત્રીજું'], { text: 'જૂનું', index: 1 }).index, 1);
});

test('plain search text drops frontmatter and formatting without interpreting HTML', () => {
  assert.equal(plainSearchText('---\ntitle: "મહિમા"\n---\n\n## પ્રસંગ\n\n> **કથા**\n<img>'), 'પ્રસંગ\n\nકથા\n<img>');
});

test('last-reading checkpoint rejects malformed data and keeps only bounded reading fields', () => {
  assert.equal(parseReadingCheckpoint('{broken'), null);
  assert.equal(parseReadingCheckpoint(JSON.stringify({ topicId: 'one', updatedAt: 'yesterday', anchor: { text: 'કથા' } })), null);
  const restored = parseReadingCheckpoint(JSON.stringify({ topicId: 'one', title: 'પ્રકરણ ૧૩૭', updatedAt: '2026-12-11T12:00:00Z', progress: 2, idToken: 'never copy', anchor: { text: 'કથા', index: -2, charOffset: 12, charLineOffset: -3, ratio: 3, quote: 'કથા' } }));
  assert.equal(restored.progress, 1);
  assert.equal(restored.anchor.index, 0);
  assert.equal(restored.anchor.ratio, 1);
  assert.equal(restored.anchor.charOffset, 12);
  assert.equal(restored.anchor.charLineOffset, -3);
  assert.equal('idToken' in restored, false);
});
