import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuoteAnchor, resolveQuoteAnchor, reorderPlanItems, createPlanItem, hasStudyRecordChanged } from '../study-tools.js';

test('Gujarati UTF-16 selection survives unchanged source and stores exact quote', () => {
  const text = 'પ્રારંભ\nભક્તિ અને મહિમાની વાત.\nઅંતિમ સાર';
  const start = text.indexOf('ભક્તિ');
  const anchor = createQuoteAnchor(text, start, start + 'ભક્તિ અને મહિમાની વાત.'.length);
  assert.equal(anchor.quote, 'ભક્તિ અને મહિમાની વાત.');
  assert.deepEqual(resolveQuoteAnchor(text, anchor), { status: 'found', start, end: anchor.end });
});

test('quote follows a passage moved by new text while context still identifies it', () => {
  const text = 'પ્રથમ પ્રસંગ. શ્રદ્ધાથી ભજન કરવું. અંતિમ સાર.';
  const start = text.indexOf('શ્રદ્ધાથી');
  const anchor = createQuoteAnchor(text, start, start + 'શ્રદ્ધાથી ભજન કરવું.'.length);
  const changed = 'નવી પ્રસ્તાવના. ' + text;
  const resolved = resolveQuoteAnchor(changed, anchor);
  assert.equal(resolved.status, 'found');
  assert.equal(changed.slice(resolved.start, resolved.end), anchor.quote);
});

test('duplicate quote is resolved by distinct surrounding context', () => {
  const text = 'પહેલો પ્રસંગ: ભજન કરો. પહેલો સાર. બીજો પ્રસંગ: ભજન કરો. બીજો સાર.';
  const start = text.lastIndexOf('ભજન કરો.');
  const anchor = createQuoteAnchor(text, start, start + 'ભજન કરો.'.length, 12);
  const changed = 'પ્રસ્તાવના ' + text;
  const resolved = resolveQuoteAnchor(changed, anchor);
  assert.equal(resolved.status, 'found');
  assert.equal(resolved.start, changed.lastIndexOf('ભજન કરો.'));
});

test('ambiguous repeated text is not silently assigned to a different passage', () => {
  const anchor = { quote: 'ભજન કરો', start: 3, end: 11, prefix: 'સમાન ', suffix: ' સમાન', textFingerprint: 'old' };
  const changed = 'સમાન ભજન કરો સમાન / સમાન ભજન કરો સમાન';
  assert.equal(resolveQuoteAnchor(changed, anchor).status, 'ambiguous');
});

test('remaining duplicate with mismatched context is orphaned, not reassigned', () => {
  const text = 'પ્રસંગ એકમાં ભજન કરો એટલે આનંદ. પ્રસંગ બેમાં ભજન કરો એટલે ઉત્સવ.';
  const start = text.indexOf('ભજન કરો');
  const anchor = createQuoteAnchor(text, start, start + 'ભજન કરો'.length, 10);
  const changed = 'પ્રસંગ બેમાં ભજન કરો એટલે ઉત્સવ.';
  assert.equal(resolveQuoteAnchor(changed, anchor).status, 'changed');
});

test('removed scripture quotation stays missing instead of producing a fuzzy highlight', () => {
  const anchor = createQuoteAnchor('અહીં મૂળ વાક્ય લખેલું છે.', 5, 14);
  assert.equal(resolveQuoteAnchor('અહીં તદ્દન નવું લખાણ છે.', anchor).status, 'missing');
});

test('overlapping repeated quotes are treated as ambiguous after the source changed', () => {
  const anchor = { quote: 'અઅ', start: 0, end: 2, prefix: 'જૂનું', suffix: 'જૂનું', textFingerprint: 'old' };
  assert.equal(resolveQuoteAnchor('અઅઅ', anchor).status, 'ambiguous');
});

test('selection trimming updates both offsets without changing the source', () => {
  const text = 'શરૂઆત   ભક્તિભાવ   અંત';
  const anchor = createQuoteAnchor(text, 6, text.indexOf('અંત'));
  assert.equal(anchor.quote, 'ભક્તિભાવ');
  assert.equal(text.slice(anchor.start, anchor.end), anchor.quote);
});

test('reordering is immutable and preserves source snapshots', () => {
  const items = [{ id: 'a', quote: 'પ્રસંગ ૧' }, { id: 'b', quote: 'પ્રસંગ ૨' }, { id: 'c', quote: 'પ્રસંગ ૩' }];
  const reordered = reorderPlanItems(items, 'b', -1);
  assert.deepEqual(reordered.map((item) => item.id), ['b', 'a', 'c']);
  assert.deepEqual(items.map((item) => item.id), ['a', 'b', 'c']);
  assert.equal(reordered[0].quote, 'પ્રસંગ ૨');
  assert.deepEqual(reorderPlanItems(items, 'a', -1), items);
  assert.deepEqual(reorderPlanItems(items, 'missing', 1), items);
});

test('chapter snapshots and selected quotes retain original references', () => {
  const topic = { id: 'topic-1', title: 'પ્રકરણ ૧૩૭', folderPath: 'ભક્તચિંતામણિ', section: 'shastra', content: '## પ્રસંગ\n\nમૂળ લખાણ', updatedAt: 'version-1', format: '.md' };
  const before = structuredClone(topic);
  const whole = createPlanItem(topic, null, 'item-1', '2026-12-11T00:00:00Z');
  assert.equal(whole.markdown, topic.content);
  assert.equal(whole.sourceTitle, topic.title);
  assert.equal(whole.sourcePath, 'ભક્તચિંતામણિ');
  assert.equal(whole.sourceVersion, 'version-1');
  const anchor = createQuoteAnchor('મૂળ લખાણ', 0, 'મૂળ લખાણ'.length);
  const excerpt = createPlanItem(topic, anchor, 'item-2');
  assert.equal(excerpt.quote, 'મૂળ લખાણ');
  assert.equal(excerpt.markdown, '');
  assert.deepEqual(topic, before);
  excerpt.anchor.quote = 'ફેરફાર';
  assert.equal(anchor.quote, 'મૂળ લખાણ');
});

test('stale study editor detection ignores JSON key order but preserves true concurrent changes', () => {
  const before = { id: 'plan-1', title: 'મારી કથા', items: [{ id: 'item-1', note: 'જૂની નોંધ' }] };
  const same = { items: [{ note: 'જૂની નોંધ', id: 'item-1' }], title: 'મારી કથા', id: 'plan-1' };
  assert.equal(hasStudyRecordChanged(before, same), false);
  assert.equal(hasStudyRecordChanged(before, { ...same, title: 'બીજા ઉપકરણનો ફેરફાર' }), true);
  assert.equal(hasStudyRecordChanged(before, null), true);
});
