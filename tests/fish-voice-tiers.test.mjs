import assert from 'node:assert/strict';
const core = await import(new URL('../utils/fish-core.js', import.meta.url).href);
const {
    FISH_SETTINGS_KEY, FISH_MAX_CUSTOM_TIERS, FISH_CUSTOM_TIER_LABEL_MAX, FISH_VOICE_TIERS, normalizeCustomVoiceTiers,
    normalizeFishVoiceTier, getFishVoiceTier, getFishVoiceTierCatalog, getFishSettings, ensureFishSettings,
    getFishUnboundGuidance, getFishSpeakerList, resolveFishVoice,
} = core;
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok', passed, name); };
const settings = raw => ({ [FISH_SETTINGS_KEY]: structuredClone(raw) });
const cardA = { avatar: 'a.png', name: '卡A', characters: [] };
const cardB = { avatar: 'b.png', name: '卡B', characters: [] };
const tiers = {
    ...Object.fromEntries(FISH_VOICE_TIERS.map(t => [t.id, `builtin-${t.id}`])),
    custom_villain: 'fish-villain', custom_fat: 'fish-fat', custom_empty: '', custom_fallback: '',
};
const custom = [
    { id: 'custom_villain', label: '男性中年反派' },
    { id: 'custom_fat', label: '男性胖子' },
    { id: 'custom_empty', label: '没有配声线的档' },
    { id: 'custom_fallback', label: '只有兜底默认的档' },
];

test('defaults keep built-ins and start with no custom tiers', () => {
    const s = getFishSettings({});
    assert.equal(s.customVoiceTiers.length, 0);
    assert.equal(Object.keys(s.voiceTiers).length, 6);
    assert.equal(typeof s.hasVoiceGroups, 'boolean');
    assert.equal(s.hasVoiceGroups, false);
});

test('custom tiers are normalized, filtered and capped at 24', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `custom_n${i}`, label: `类型${i}` }));
    const normalized = normalizeCustomVoiceTiers([
        { id: ' CUSTOM_GOOD ', label: '  男性   中年反派\n ' },
        { id: 'young_male', label: '重复内置ID' }, { id: 'bad', label: '坏ID' },
        { id: 'custom_alias', label: '年轻男性' }, { id: 'custom_good', label: '重复ID' },
        { id: 'custom_dup', label: ' 男性 中年反派 ' }, { id: 'custom_blank', label: '  ' },
        { id: 'custom_trim', label: '一'.repeat(40) }, null, ...many,
    ]);
    assert.equal(normalized.length, FISH_MAX_CUSTOM_TIERS);
    assert.deepEqual(normalized[0], { id: 'custom_good', label: '男性 中年反派' });
    assert.equal(Array.from(normalized[1].label).length, FISH_CUSTOM_TIER_LABEL_MAX);
    assert.equal(new Set(normalized.map(x => x.id)).size, 24);
    assert.equal(new Set(normalized.map(x => x.label)).size, 24);
});

test('custom IDs, labels, spacing and NFKC all resolve to the same canonical tier', () => {
    for (const input of ['custom_villain', '男性中年反派', '  男性中年反派 ', 'tier=custom_villain', '#custom_villain', '[custom_villain]']) {
        assert.equal(normalizeFishVoiceTier(input, custom), 'custom_villain', input);
    }
    const latin = [{ id: 'custom_latin', label: 'Ｓｍａｒｔ　Ｂｏｓｓ' }];
    for (const input of ['smart boss', '  smart   boss ', 'SMART BOSS']) assert.equal(normalizeFishVoiceTier(input, latin), 'custom_latin');
    assert.equal(normalizeFishVoiceTier('年轻男性'), 'young_male');
    assert.equal(normalizeFishVoiceTier('不存在的档位', custom), '');
    assert.equal(getFishVoiceTier('男性胖子', custom).voiceId, undefined);
    assert.equal(getFishVoiceTier('男性胖子', custom).label, '男性胖子');
    assert.equal(getFishVoiceTier('nope', custom), null);
});

test('catalog includes custom IDs in configured custom order with no raw secrets', () => {
    const ext = settings({ voices: {}, voiceTiers: tiers, customVoiceTiers: custom });
    const catalog = getFishVoiceTierCatalog(ext);
    assert.equal(catalog.length, 10);
    assert.equal(catalog.filter(x => x.custom).length, 4);
    assert.deepEqual(catalog.slice(6).map(x => [x.id, x.label, x.voiceId]), [
        ['custom_villain', '男性中年反派', 'fish-villain'], ['custom_fat', '男性胖子', 'fish-fat'],
        ['custom_empty', '没有配声线的档', ''], ['custom_fallback', '只有兜底默认的档', ''],
    ]);
    assert.ok(catalog.every(x => !('savedApiKey' in x)));
});

test('AI prompt exposes only configured built-ins and custom tiers, with semantic short descriptions', () => {
    const ext = settings({ unboundMode: 'tier', defaultVoice: '', voiceTiers: { young_male: 'young-voice', custom_villain: 'villain-voice', custom_empty: '' }, customVoiceTiers: custom });
    const prompt = getFishUnboundGuidance(ext);
    assert.match(prompt, /voice_tier=young_male：年轻男性/);
    assert.match(prompt, /voice_tier=custom_villain：男性中年反派（自定义档位：按这段短描述判断人物/);
    assert.doesNotMatch(prompt, /voice_tier=custom_empty/);
    assert.doesNotMatch(prompt, /voice_tier=custom_fat/);
    assert.doesNotMatch(prompt, /voice_tier=older_male/);
    assert.doesNotMatch(prompt, /young-voice|villain-voice/);
    assert.match(prompt, /体型、职业、善恶立场/);
    assert.match(prompt, /追加 voice_tier=custom_villain/);
    assert.doesNotMatch(prompt, /\[speaker=受伤的商贩,voice_tier=custom_villain,context_texts=痛苦的呻吟或对白\]/);
});

test('global default makes unconfigured tiers available to AI without exposing IDs', () => {
    const ext = settings({ unboundMode: 'tier', defaultVoice: 'GLOBAL-SECRET-ID', voiceTiers: { custom_villain: 'villain-voice' }, customVoiceTiers: custom });
    const prompt = getFishUnboundGuidance(ext);
    for (const builtin of FISH_VOICE_TIERS) assert.match(prompt, new RegExp(`voice_tier=${builtin.id}：`));
    for (const entry of custom) assert.ok(prompt.includes(`voice_tier=${entry.id}：${entry.label}`));
    assert.ok(!prompt.includes('GLOBAL-SECRET-ID'));
    assert.ok(!prompt.includes('villain-voice'));
});

test('no configured usable tier falls back to bound-only prompt', () => {
    const ext = settings({ unboundMode: 'tier', defaultVoice: '', voiceTiers: {}, customVoiceTiers: custom });
    const prompt = getFishUnboundGuidance(ext);
    assert.match(prompt, /当前尚无可用档位音色或默认音色/);
    assert.doesNotMatch(prompt, /voice_tier=custom_villain：/);
});

test('default mode returns no tier prompt; bound_only forbids unbound VOICE', () => {
    assert.equal(getFishUnboundGuidance(settings({ unboundMode: 'default', customVoiceTiers: custom })), '');
    assert.match(getFishUnboundGuidance(settings({ unboundMode: 'bound_only' })), /只为上方绑定名单里的角色输出 VOICE/);
});

test('custom tier resolves by short label and by explicit symbolic id', () => {
    const ext = settings({ unboundMode: 'tier', defaultVoice: 'fallback-voice', voiceTiers: tiers, customVoiceTiers: custom });
    assert.deepEqual(resolveFishVoice(ext, { speaker: '刀疤商人', voiceTier: '男性中年反派' }), { voiceId: 'fish-villain', source: 'tier', speaker: '刀疤商人', tierId: 'custom_villain', tierLabel: '男性中年反派' });
    assert.equal(resolveFishVoice(ext, { speaker: 'Boss', voiceTier: 'custom_fat' }).voiceId, 'fish-fat');
    assert.equal(resolveFishVoice(ext, { speaker: '路人', voiceTier: '胖子' }).source, 'default');
    assert.equal(resolveFishVoice(ext, { speaker: '路人', voiceTier: '胖子' }).voiceId, 'fallback-voice');
});

test('empty custom tier or unknown tier falls back to global default; empty default is skipped as unconfigured', () => {
    const ext = settings({ unboundMode: 'tier', defaultVoice: 'fallback-voice', voiceTiers: tiers, customVoiceTiers: custom });
    assert.equal(resolveFishVoice(ext, { speaker: '路人', voiceTier: 'custom_empty' }).voiceId, 'fallback-voice');
    assert.equal(resolveFishVoice(ext, { speaker: '路人', voiceTier: 'custom_empty' }).source, 'default');
    assert.equal(resolveFishVoice(ext, { speaker: '路人', voiceTier: 'random' }).voiceId, 'fallback-voice');
    const noDefault = settings({ unboundMode: 'tier', defaultVoice: '', voiceTiers: tiers, customVoiceTiers: custom });
    assert.deepEqual(noDefault[FISH_SETTINGS_KEY].customVoiceTiers.length, 4);
    assert.equal(resolveFishVoice(noDefault, { speaker: '路人', voiceTier: 'custom_empty' }).voiceId, '');
    assert.equal(resolveFishVoice(noDefault, { speaker: '路人', voiceTier: 'custom_empty' }).source, 'unconfigured');
});

test('bound characters and explicit IDs always beat custom/auto tiers', () => {
    const ext = settings({ unboundMode: 'tier', defaultVoice: 'fallback-voice', voiceTiers: tiers, customVoiceTiers: custom,
        voiceGroups: [{ id: 'g', name: '卡A组', cardAvatar: 'a.png', enabled: true, voices: { '夏岚': 'elsa-fish', '空音色': '' } }, { id: 'g2', name: '卡B组', cardAvatar: 'b.png', enabled: true, voices: { '只属于B': 'b-only-voice' } }, { id: 'x', name: '通用', cardAvatar: '*', enabled: true, voices: { '路人甲': 'general-voice' } }] });
    assert.deepEqual(resolveFishVoice(ext, { speaker: '夏岚', voiceTier: 'custom_villain', context: cardA }), { voiceId: 'elsa-fish', source: 'bound', speaker: '夏岚', tierId: '', groupId: 'g' });
    assert.equal(resolveFishVoice(ext, { speaker: '夏岚', explicitVoiceId: 'fish:manual-voice', voiceTier: 'custom_villain', context: cardA }).voiceId, 'manual-voice');
    assert.equal(resolveFishVoice(ext, { speaker: '只属于B', voiceTier: 'custom_villain', context: cardA }).voiceId, 'fish-villain');
    assert.equal(resolveFishVoice(ext, { speaker: '空音色', voiceTier: 'custom_fat', context: cardA }).voiceId, 'fish-fat');
    assert.equal(resolveFishVoice(ext, { speaker: '路人甲', voiceTier: 'custom_fat', context: cardA }).source, 'bound');
});

test('bound_only skips unbound lines before any tier selection', () => {
    const ext = settings({ unboundMode: 'bound_only', defaultVoice: 'fallback', voiceTiers: tiers, customVoiceTiers: custom });
    assert.equal(resolveFishVoice(ext, { speaker: '临时NPC', voiceTier: 'custom_villain' }).voiceId, '');
    assert.equal(resolveFishVoice(ext, { speaker: '临时NPC', voiceTier: 'custom_villain' }).source, 'skipped');
    assert.equal(resolveFishVoice(ext, { speaker: '临时NPC', explicitVoiceId: 'manual' }).source, 'explicit');
});

test('default mode ignores symbolic tiers, legacy flat compat unaffected', () => {
    const ext = settings({ unboundMode: 'default', defaultVoice: 'fallback', voiceTiers: tiers, customVoiceTiers: custom, voices: { Old: 'old-voice' } });
    assert.equal(resolveFishVoice(ext, { speaker: '新人', voiceTier: 'custom_villain' }).voiceId, 'fallback');
    assert.equal(resolveFishVoice(ext, { speaker: 'Old', voiceTier: 'custom_villain' }).voiceId, 'old-voice');
    assert.equal(getFishSpeakerList(ext, cardA)[0].description, 'Fish 对话音声 · Fish 对话音声 · old-voice');
});

test('ensureFishSettings persists normalized custom metadata and drops orphan tier IDs on save', () => {
    const ext = settings({ voiceTiers: { ...tiers, custom_orphan: 'orphan' }, customVoiceTiers: [...custom.slice(0, 1), { id: 'custom_villain', label: '重复' }, { id: 'bad', label: '无效' }], unboundMode: 'tier' });
    const shared = ensureFishSettings(ext);
    assert.deepEqual(shared.customVoiceTiers, [{ id: 'custom_villain', label: '男性中年反派' }]);
    assert.equal(shared.voiceTiers.custom_villain, 'fish-villain');
    assert.equal(shared.voiceTiers.custom_orphan, undefined);
    assert.equal(shared.voiceTiers.young_male, 'builtin-young_male');
    assert.equal(shared.unboundMode, 'tier');
    assert.equal(JSON.stringify(shared).includes('bad'), false);
});

test('custom label tokens are not confused with voice IDs and prompt never reveals keys', () => {
    const ext = settings({ unboundMode: 'tier', defaultVoice: '', savedApiKey: 'fixture-only-value', voiceTiers: { custom_villain: 'fish-villain' }, customVoiceTiers: custom });
    const prompt = getFishUnboundGuidance(ext);
    assert.ok(!prompt.includes('fixture-only-value'));
    assert.ok(!prompt.includes('fish-villain'));
    // A custom label containing '=' or punctuation still guides only through exact label/id tokens.
    const weird = normalizeCustomVoiceTiers([{ id: 'custom_weird', label: '中年=反派 [BOSS]' }]);
    assert.equal(normalizeFishVoiceTier('中年=反派 [BOSS]', weird), 'custom_weird');
});

console.log(`\nPASS ${passed} tests`);
