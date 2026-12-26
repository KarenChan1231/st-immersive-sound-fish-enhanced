import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const bundle = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

// Evaluate the shipped alignment and voice-range helpers without importing the extension.
function loadHelpers() {
  const alignmentStart = bundle.indexOf('// utils/text-alignment.js');
  const alignmentEnd = bundle.indexOf('// utils/helpers.js', alignmentStart);
  const rangeStart = bundle.indexOf('// utils/voice-dom-range.js');
  const rangeEnd = bundle.indexOf('function resolveMainSfxConfigTextForPlayback', rangeStart);
  assert.ok(alignmentStart >= 0 && alignmentEnd > alignmentStart);
  assert.ok(rangeStart >= 0 && rangeEnd > rangeStart);
  const code = `${bundle.slice(alignmentStart, alignmentEnd)}\n${bundle.slice(rangeStart, rangeEnd)}`;
  const run = (definitions) => {
    for (const initialize of Object.values(definitions)) {
      if (typeof initialize === 'function') initialize();
    }
  };
  return new Function('__esm', `${code}\nreturn { alignAndBuildSourceToDom, resolveRenderedVoiceRange };`)(run);
}

const { alignAndBuildSourceToDom, resolveRenderedVoiceRange } = loadHelpers();

function hide(source, map, phrase) {
  const start = source.indexOf(phrase);
  assert.ok(start >= 0, 'test phrase must exist');
  const end = start + phrase.length;
  for (let i = start; i < end; i++) map[i] = -1;
  return { start, end };
}

test('a voice inside a folded details block is non-rendered, not a mapping failure', () => {
  const visible = '开场对白。正常叙述继续。结尾对白。';
  const hidden = '折叠面板里的内心独白。';
  const source = `${visible.slice(0, 9)}\n${hidden}\n${visible.slice(9)}`;
  const map = alignAndBuildSourceToDom(visible, source);
  assert.ok(Array.isArray(map));
  const start = source.indexOf(hidden);
  assert.equal(map.slice(start, start + hidden.length).filter((value) => value >= 0).length, 0);
  const result = resolveRenderedVoiceRange(visible, source, start, start + hidden.length, map);
  assert.equal(result.status, 'not-rendered');
  assert.equal(result.range, null);
});

test('a visible span omitted by bulk mapping is recovered at its exact DOM position', () => {
  const phrase = '乙独白。';
  const prefix = '甲对白。';
  const suffix = '丙对白。';
  const source = `${prefix}\n${phrase}\n${suffix}`;
  const dom = `${prefix}${phrase}${suffix}`;
  const map = alignAndBuildSourceToDom(dom, source);
  const hidden = hide(source, map, phrase);
  const result = resolveRenderedVoiceRange(dom, source, hidden.start, hidden.end, map);
  assert.equal(result.status, 'mapped');
  assert.equal(dom.slice(result.range.start, result.range.end), phrase);
});

test('rendered punctuation and decorations are matched using normalized text', () => {
  const dom = '前文。“只有我听见了！”后文。';
  const source = '前文。**“只有我听见了！”**后文。';
  const start = source.indexOf('“只有我听见了！”');
  const end = start + '“只有我听见了！”'.length;
  const map = source.split('').map((char, i) => {
    const at = dom.indexOf(char);
    return i >= start && i < end ? -1 : at;
  });
  const result = resolveRenderedVoiceRange(dom, source, start - 2, end + 2, map);
  assert.equal(result.status, 'mapped');
  assert.equal(dom.slice(result.range.start, result.range.end), '“只有我听见了！”');
});

test('a hidden duplicate never steals a button from an identical visible line', () => {
  const phrase = '同一句对白。';
  const source = `${phrase}\n中间隐藏叙述。\n${phrase}`;
  const dom = phrase + '中间隐藏叙述。';
  const map = alignAndBuildSourceToDom(dom, source);
  const second = source.lastIndexOf(phrase);
  for (let i = second; i < second + phrase.length; i++) map[i] = -1;
  const result = resolveRenderedVoiceRange(dom, source, second, second + phrase.length, map);
  assert.equal(result.status, 'not-rendered');
  assert.equal(result.range, null);
});

test('a single visible occurrence is still chosen when its neighbours alone identify the gap', () => {
  const phrase = '唯一对白。';
  const source = `前序${phrase}尾记`;
  const dom = `别处重复提到“${phrase}”一次，前序${phrase}尾记。`;
  const map = source.split('').map((char, i) => {
    const inPhrase = i >= 2 && i < 2 + phrase.length;
    return inPhrase ? -1 : dom.indexOf(char);
  });
  // A visible phrase may occur elsewhere in the message; mapped neighbours isolate the right gap.
  const result = resolveRenderedVoiceRange(dom, source, 2, 2 + phrase.length, map);
  assert.equal(result.status, 'mapped');
  assert.equal(dom.slice(result.range.start, result.range.end), phrase);
  assert.equal(result.range.start, dom.lastIndexOf(phrase));
});

test('multiple candidates in the same unmapped gap remain ambiguous instead of guessing', () => {
  const phrase = '重复对白。';
  const source = `前文${phrase}后文`;
  const dom = `前文${phrase}${phrase}后文`;
  const map = source.split('').map((char, i) => {
    if (i >= 2 && i < 2 + phrase.length) return -1;
    return i < 2 ? i : dom.lastIndexOf(char);
  });
  const result = resolveRenderedVoiceRange(dom, source, 2, 2 + phrase.length, map);
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.range, null);
});

test('the shipped dialogue paths use the rendered-range guard for both anchor styles', () => {
  assert.match(bundle, /function resolveRenderedVoiceRange\(/);
  assert.equal((bundle.match(/const voiceMapping = mapVoiceRangeToDom\(trimmed\.start, trimmed\.end\);/g) || []).length, 2);
  assert.equal((bundle.match(/if \(voiceMapping\.status === "not-rendered"\)/g) || []).length, 2);
  assert.match(bundle, /skippedNonRenderedVoices\.push\(\{ at: music\.at \|\| music\.start \|\| "", via: "id" \}\);/);
  assert.match(bundle, /skippedNonRenderedVoices\.push\(\{ at: music\.at \|\| music\.regex \|\| "", via: "regex" \}\);/);
});
