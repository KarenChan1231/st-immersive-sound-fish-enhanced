import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { getFishEmotionGuidance, parseFishVoiceEntries } from '../utils/fish-emotion.js';
import { FISH_SETTINGS_KEY, ensureFishSettings, getFishUnboundGuidance } from '../utils/fish-core.js';

const bundle = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

// Load the parser functions from the actual shipped bundle. They only depend on
// console and unwrapHiddenTags, so no browser/DOM stub or TTS request is needed.
function loadBundleParser() {
    const start = bundle.indexOf('function unwrapHiddenTags(text2) {');
    const end = bundle.indexOf('\nfunction computeSkipRangesByDiff', start);
    assert.ok(start >= 0 && end > start, 'parser source is present in the bundle');
    const source = bundle.slice(start, end);
    const quietConsole = { log() {}, warn() {}, error() {} };
    return new Function('console', '__forkParseFishVoiceEntries', `${source}\nreturn parseBGMContent;`)(quietConsole, parseFishVoiceEntries);
}

const parseBGMContent = loadBundleParser();
const nestedSpeech = '[sad][whispering]“别走……<soft>求你</soft>”';
const anchoredVoice = `[speaker=凯尔,voice_tier=brother,context_texts=吸气,ir_description=小房间,special_effects=无,spatial=身前,loop=false,at=S65,fish_text=${nestedSpeech}]`;

test('bundled parser keeps nested Fish direction tags attached to their VOICE entry', () => {
    const parsed = parseBGMContent(`<BGM><VOICE>${anchoredVoice}</VOICE></BGM>`);
    assert.equal(parsed.VOICE.length, 1);
    const [voice] = parsed.VOICE;
    assert.equal(voice.speaker, '凯尔');
    assert.equal(voice.at, 'S65');
    assert.equal(voice.loop, false);
    assert.equal(voice.spatial, '身前');
    assert.equal(voice.fish_text, nestedSpeech);
    assert.equal(voice.tags, undefined, 'tags inside fish_text must not become VOICE attributes');
});

test('bundled parser handles several VOICE entries, with or without Fish delivery tags', () => {
    const plain = '[speaker=艾尔莎,context_texts=轻声,ir_description=小房间,special_effects=无,spatial=身前,loop=false,at=S66]';
    const tagged = '[speaker=艾尔莎,voice_tier=sister,context_texts=呼吸,ir_description=小房间,special_effects=无,spatial=身后,loop=false,at=S67,fish_text=[soft tone][break]好……<slow>我在这</slow>]';
    const parsed = parseBGMContent(`<BGM><VOICE>${anchoredVoice} ${tagged} ${plain}</VOICE></BGM>`);
    assert.deepEqual(parsed.VOICE.map(voice => voice.at), ['S65', 'S67', 'S66']);
    assert.deepEqual(parsed.VOICE.map(voice => voice.speaker), ['凯尔', '艾尔莎', '艾尔莎']);
    assert.equal(parsed.VOICE[1].fish_text, '[soft tone][break]好……<slow>我在这</slow>');
    assert.equal(parsed.VOICE[1].voice_tier, 'sister');
    assert.equal(parsed.VOICE[2].fish_text, undefined);
});

test('Fish speech reaches dispatch separately from original dialogue used for display', () => {
    assert.match(bundle, /parseFishVoiceEntries as __forkParseFishVoiceEntries/);
    assert.match(bundle, /VOICE: __forkParseFishVoiceEntries\(VOICEMatch \? VOICEMatch\[1\] : "", universalParser\)/);
    assert.match(bundle, /speechText: music\.fish_text \?\? music\.fishText/);
    assert.match(bundle, /text: music\.context, context_texts: contextTexts/);
});

test('Fish guidance asks for a complete VOICE template rather than a shorthand example', () => {
    const emotion = getFishEmotionGuidance('s3-pro');
    assert.match(emotion, /原配置里的 speaker、context_texts、ir_description、special_effects、spatial、loop、at 等通用字段一个都不能省/);
    assert.match(emotion, /at=S02,fish_text=\[sad\]\[whispering\]/);
    assert.doesNotMatch(emotion, /示例：\[speaker=角色名,context_texts=原有内容,fish_text=/);

    const root = { [FISH_SETTINGS_KEY]: { unboundMode: 'tier', defaultVoice: 'synthetic-voice-id', savedApiKey: 'synthetic-test-key' } };
    ensureFishSettings(root);
    const tier = getFishUnboundGuidance(root);
    assert.match(tier, /voice_tier 是追加项，不是精简 VOICE 模板的理由/);
    assert.match(tier, /不能因此省略 speaker、context_texts、ir_description、special_effects、spatial、loop、at 等原字段/);
    assert.doesNotMatch(tier, /格式例（仅示意格式）/);
    assert.doesNotMatch(tier, /…,at=/);
});
