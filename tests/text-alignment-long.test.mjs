import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const bundle = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

// Exercise the exact alignment implementation embedded in the shipped bundle.
// This module has no imports, so its section can be evaluated in isolation.
function loadAlignment() {
  const start = bundle.indexOf('// utils/text-alignment.js');
  const end = bundle.indexOf('// utils/helpers.js', start);
  assert.ok(start >= 0 && end > start, 'alignment module should remain present in the bundle');
  const code = bundle.slice(start, end);
  const run = (definitions) => {
    for (const initialize of Object.values(definitions)) {
      if (typeof initialize === 'function') initialize();
    }
  };
  return new Function('__esm', `${code}\nreturn { alignCleanedToDom, alignAndBuildSourceToDom, normalizeForAlign };`)(run);
}

const { alignCleanedToDom, alignAndBuildSourceToDom, normalizeForAlign } = loadAlignment();
const paragraph = '少年低声说：“你好，世界。”她微微笑了笑，转过身去，看着远处的灯光。';

function longParagraphs(count) {
  return Array.from({ length: count }, (_, i) => `${paragraph}第${i}段。`);
}

function phraseAtEnd(count) {
  return `第${count - 5}段。`;
}

function assertMappedPhrase(result, cleaned, dom, phrase) {
  const start = cleaned.lastIndexOf(phrase);
  assert.ok(start >= 0);
  for (let i = start; i < start + phrase.length; i++) {
    const mapped = result.cleanToDom[i];
    assert.ok(mapped >= 0, `unmapped character at ${i}`);
    assert.equal(dom[mapped], cleaned[i]);
  }
}

test('long chat text aligns against textContent without paragraph separators', () => {
  const paragraphs = longParagraphs(1500);
  const cleaned = paragraphs.join('\n\n');
  const dom = paragraphs.join('');
  assert.ok(cleaned.length > 50000);

  const result = alignCleanedToDom(cleaned, dom, { enableCache: false, checkRatio: false });
  assert.equal(result.stage, 'M3');
  assert.equal(result.stats.chunkFallback, true);
  // The DOM text has no paragraph-separator whitespace; every visible character still maps.
  assert.ok(result.stats.matched / result.stats.normCleanedLen > 0.97);
  assert.equal(result.cleanToDom.filter((value) => value >= 0).length, dom.length);
  assertMappedPhrase(result, cleaned, dom, phraseAtEnd(1500));

  const map = alignAndBuildSourceToDom(dom, cleaned);
  assert.ok(Array.isArray(map));
  assert.equal(map.length, cleaned.length);
  assert.ok(map.filter((value) => value >= 0).length > dom.length * 0.95);
});

test('long markdown-decorated source aligns to its rendered DOM text', () => {
  const paragraphs = longParagraphs(1500);
  const cleaned = paragraphs.map((value) => `**${value}**`).join('\n\n');
  const dom = paragraphs.join('');
  assert.ok(cleaned.length > 50000);

  const result = alignCleanedToDom(cleaned, dom, { enableCache: false, checkRatio: false });
  assert.equal(result.stage, 'M3');
  assert.equal(result.stats.chunkFallback, true);
  assert.ok(result.cleanToDom.filter((value) => value >= 0).length > normalizeForAlign(cleaned).norm.length * 0.95);
  assertMappedPhrase(result, cleaned, dom, phraseAtEnd(1500));
});

test('unexpected leading DOM paragraph does not shift chunk pairing', () => {
  const paragraphs = longParagraphs(1500);
  const cleaned = paragraphs.join('\n\n');
  const dom = ['页面额外插入的说明。', ...paragraphs].join('');

  const result = alignCleanedToDom(cleaned, dom, { enableCache: false, checkRatio: false });
  assert.equal(result.stage, 'M3');
  assert.equal(result.stats.chunkFallback, true);
  assertMappedPhrase(result, cleaned, dom, phraseAtEnd(1500));
});

test('single oversized paragraph aligns without recursive chunking', () => {
  const cleaned = '他说：“好。”'.repeat(11000);
  const dom = cleaned.replace(/[“”]/g, '"');
  assert.ok(cleaned.length > 50000);

  const result = alignCleanedToDom(cleaned, dom, { enableCache: false, checkRatio: false });
  assert.equal(result.stage, 'M3');
  assert.equal(result.stats.chunkFallback, true);
  assert.equal(result.cleanToDom.length, cleaned.length);
  assert.ok(result.cleanToDom.every((value) => value >= 0));
  const map = alignAndBuildSourceToDom(dom, cleaned);
  assert.ok(Array.isArray(map));
  assert.equal(map.length, cleaned.length);
});

test('matching paragraphs can still use the accepted paragraph path', () => {
  const paragraphs = longParagraphs(1500);
  const cleaned = paragraphs.join('\n\n');
  const result = alignCleanedToDom(cleaned, cleaned, { enableCache: false });
  assert.equal(result.stage, 'M5-chunked');
  assert.equal(result.stats.chunkAccepted, true);
  assert.equal(result.stats.chunkPairs, 1500);
  assert.ok(result.stats.coverage > 0.99);
});

test('low-confidence long alignment is rejected instead of accepting a few accidental matches', () => {
  const paragraphs = longParagraphs(1500);
  const cleaned = paragraphs.join('\n\n');
  const dom = paragraphs.slice(0, 100).join('');
  assert.equal(alignAndBuildSourceToDom(dom, cleaned), null);
});
