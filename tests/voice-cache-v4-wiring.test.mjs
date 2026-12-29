import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = readFileSync(path.join(root, 'index.js'), 'utf8');
const styles = readFileSync(path.join(root, 'style.css'), 'utf8');
const once = (source, needle, label) => {
    const at = source.indexOf(needle);
    assert.ok(at >= 0, `${label}: missing ${needle}`);
    assert.equal(source.indexOf(needle, at + needle.length), -1, `${label}: expected exactly one occurrence`);
    return at;
};

test('v4 keeps the existing cache tab and mounts the additive Voice panel over it', () => {
    const html = readFileSync(path.join(root, 'html/settings/cache.html'), 'utf8');
    assert.ok(html.includes('id="st-is-tab-cache"'));
    assert.ok(bundle.includes('import { initVoiceCacheManagement as _vcInitUi } from "./utils/voice-cache-ui.js";'));
    assert.ok(existsSync(path.join(root, 'utils/voice-cache-ui.js')));
    assert.ok(existsSync(path.join(root, 'utils/voice-cache-display.js')));
    assert.ok(styles.includes('/* Persistent Voice cache (separate from the legacy SFX / Music / Ambience cache) */'));
    assert.equal(styles.split('.vc-panel {').length - 1, 1, 'the self-contained panel styles are appended once');
    assert.ok(styles.includes('.vc-row-actions {'));
});

test('new TTS results are archived and cold memory misses hydrate from disk', () => {
    const updateAt = once(bundle, 'function addOrUpdateTtsItem(cacheKey, data) {', 'update point');
    const updateEnd = bundle.indexOf('\n}', updateAt);
    const updateBody = bundle.slice(updateAt, updateEnd);
    assert.ok(updateBody.indexOf('_vcTrackItem(cacheKey, updatedItem, data);') > 0);
    assert.ok(updateBody.indexOf('_vcTrackItem(cacheKey, updatedItem, data);') < updateBody.indexOf('TtsCacheEmitter.dispatchEvent'));

    const requestAt = once(bundle, 'async function initiateTtsRequest(requestData, force_regenerate = false) {', 'request');
    const requestEnd = bundle.indexOf('\n}', requestAt);
    const requestBody = bundle.slice(requestAt, requestEnd);
    const restoreAt = once(requestBody, 'const restoredFromDisk = await _vcRestoreAudioItem(cacheKey, addOrUpdateTtsItem);', 'request');
    const forceLogAt = once(requestBody, 'if (force_regenerate) {\n    console.log(`[TTS Cache] Force regenerating', 'request');
    assert.ok(restoreAt < forceLogAt, 'hydrate only runs on a non-forced memory miss');
    assert.ok(requestBody.includes('return { ...restoredFromDisk, metadata: { ...restoredFromDisk.metadata, ...metadata } };'));
    assert.ok(requestBody.includes('addOrUpdateTtsItem(cacheKey, {'), 'synthesis still starts on a miss');
});

test('LLM directives persist to disk, restore raw and DOM-keyed records, and force-regenerate clears disk data', () => {
    const logicAt = once(bundle, 'async function runPlaybackLogic(info, preciseText, options = {}) {', 'logic');
    const logicEnd = bundle.indexOf('\n}', logicAt);
    const logic = bundle.slice(logicAt, logicEnd);
    const forceAt = once(logic, '  if (forceLlm) {\n    console.log("[Cache] Force LLM: Clearing caches.");\n    clear();', 'force');
    const clearAllAt = once(logic, '    _vcClearAll();', 'force disk clear');
    const keysAt = once(logic, 'const cacheLookupKeys = Array.from(new Set([cacheKey, domMesText].filter((key) => typeof key === "string" && key.length > 0)));', 'lookup keys');
    const restoreAt = once(logic, 'const restoredDirective = await _vcRestoreDirective(candidateKey);', 'restore');
    const hitAt = once(logic, '  if (!forceLlm && matchedCacheKey) {', 'hit');
    const rememberAt = once(logic, '_vcRememberDirective(cacheKey, next_promt, {', 'remember');
    assert.ok(keysAt < forceAt && forceAt < clearAllAt && clearAllAt < restoreAt && restoreAt < hitAt && hitAt < rememberAt);
    assert.ok(logic.includes('const cachedPromt = get(matchedCacheKey);'));
    assert.ok(logic.includes('if (!forceLlm) {\n    for (const candidateKey of cacheLookupKeys) {'));
    assert.ok(logic.includes('if (has(candidateKey)) {'));
    assert.ok(logic.includes('_vcRememberDirective(cacheKey, cachedPromt, {'), 'a legacy render-key hit is persisted under the raw key');
    assert.ok(logic.includes('set(cacheKey, cachedPromt);'));
    assert.ok(logic.includes('fullMesText: domMesText,'));
    assert.ok(logic.includes('rawMesText: preciseText,'));
    assert.ok(logic.includes('cleanedMesText: cleanedMessage,'));
    assert.ok(logic.includes('removedRanges,'));
});

test('cache UI eviction also clears the page-side stores without changing upstream playback or Fish wiring', () => {
    const initAt = once(bundle, 'async function initUI(callbacks = {}) {', 'initUI');
    const tail = bundle.slice(initAt, bundle.indexOf('// index.js\ninit_playback();', initAt));
    assert.ok(tail.includes('initUpdateCheck(settingsModal);\n  _vcConfigureRuntime({'));
    assert.ok(tail.includes('ttsCache.delete(key);'));
    assert.ok(tail.includes('try { clearTtsCache(); }'));
    assert.ok(tail.includes('try { requestCache.clear(); }'));
    assert.ok(tail.includes('_vcInitUi();\n}'));
    assert.ok(bundle.includes('configureFishDispatch as __configureFishDispatch'));
    assert.ok(bundle.includes('__configureFishDispatch({'));
    assert.ok(bundle.includes('init_playback();'));
});

test('from-start playback reuses raw directives and migrates legacy rendered-text hits without an LLM call', async () => {
    const logicAt = once(bundle, 'async function runPlaybackLogic(info, preciseText, options = {}) {', 'logic');
    const logicEnd = bundle.indexOf('\n}', logicAt);
    const logic = bundle.slice(logicAt, logicEnd);
    const extensionName = 'st-immersive-sound';
    const makeHarness = ({ memory = new Map(), disk = new Map() } = {}) => {
        const calls = { llm: 0, generation: 0, remembered: [], emitted: [], saved: [] };
        const window = {};
        const extension_settings45 = { [extensionName]: { regexTestMode: false, llmTestMode: false } };
        const toastr = { info() {}, success() {}, error() {} };
        const floatBallStateManager = { startLoading() {}, stopLoading() {} };
        const logManager = { add() {}, clear() {} };
        class CharacterReadingMarker {
            constructor() {}
            getCollectedText() { return 'Rendered first greeting.'; }
            collectCharacterPositions() {}
            destroy() {}
        }
        const llm = async () => {
            calls.llm++;
            return 'new-directive';
        };
        const run = new Function(
            'info', 'preciseText', 'options', 'window', 'CharacterReadingMarker', 'cacheKey', 'domMesText',
            'has', 'get', 'set', 'clear', '_vcRememberDirective', '_vcRestoreDirective', '_vcClearAll',
            'toastr', 'floatBallStateManager', 'logManager', 'extension_settings45', 'extensionName',
            'GENERATION_audio', 'mapRawRangesToDom', 'saveMainSfxConfigSession', 'eventSource9',
            'LLM_EXECUTE', 'console', 'Map',
            '__dialogueSnapshotsEnabled', '__isDialogueMessageStable', '__dialogueSnapshotStore',
            'getDialogueMessageIdentity', '__restoreDialogueDirectiveFromSnapshot', 'init_tts_cache', 'tts_cache_exports',
            'init_recent_sfx_cache', 'recent_sfx_cache_exports',
            `${logic}\n}\nreturn runPlaybackLogic(info, preciseText, options);`,
        );
        const invoke = (raw, options = {}) => run(
            { container: {}, charInfo: null }, raw, options, window, CharacterReadingMarker, raw, 'Rendered first greeting.',
            key => memory.has(key), key => memory.get(key), (key, value) => memory.set(key, value), () => memory.clear(),
            (...args) => { calls.remembered.push(args); disk.set(args[0], args[1]); return Promise.resolve(); },
            async key => disk.get(key) ?? null, () => { memory.clear(); disk.clear(); },
            toastr, floatBallStateManager, logManager, extension_settings45, extensionName,
            async () => { calls.generation++; return { promt: 'new-directive', removedRanges: [], cleanedMessage: 'Rendered first greeting.' }; },
            () => [], (...args) => calls.saved.push(args), { emit: (...args) => calls.emitted.push(args) },
            llm, { log() {}, warn() {}, error() {} }, Map,
            () => false, () => true, { async removeIdentity() {} }, () => null, async () => null,
            () => {}, { clearTtsCache() {} }, () => {}, { clearRecentSfxCache() {} },
        );
        return { calls, invoke, memory, disk };
    };
    const raw = '<details><summary>Long hidden context</summary>secret</details>Opening greeting spoken aloud.';
    const dom = 'Rendered first greeting.';
    const directive = 'VOICE: first';

    const cold = makeHarness({ disk: new Map([[raw, directive]]) });
    await cold.invoke(raw);
    assert.equal(cold.calls.llm, 0, 'a cold raw-key hit must never call the directive LLM');
    assert.equal(cold.calls.generation, 1, 'ranges are recalculated locally from the raw message');
    assert.equal(cold.calls.emitted.length, 1);
    assert.equal(cold.calls.emitted[0][1].rawMesText, raw);
    assert.equal(cold.calls.emitted[0][1].mestxt, directive);

    const legacyMemory = makeHarness({ memory: new Map([[dom, directive]]) });
    await legacyMemory.invoke(raw);
    assert.equal(legacyMemory.calls.llm, 0, 'an old rendered-text memory hit is reusable');
    assert.equal(legacyMemory.memory.get(raw), directive);
    assert.equal(legacyMemory.calls.remembered.length, 1);
    assert.equal(legacyMemory.calls.remembered[0][0], raw);
    assert.equal(legacyMemory.calls.remembered[0][1], directive);
    assert.equal(legacyMemory.calls.remembered[0][2].rawMesText, raw);

    const legacyDisk = makeHarness({ disk: new Map([[dom, directive]]) });
    await legacyDisk.invoke(raw);
    assert.equal(legacyDisk.calls.llm, 0, 'an old rendered-text disk hit is reusable after reload');
    assert.equal(legacyDisk.disk.get(raw), directive, 'the old record is also persisted under the stable key');
    assert.equal(legacyDisk.memory.get(raw), directive);
    assert.equal(legacyDisk.calls.emitted.length, 1);

    const changed = makeHarness({ memory: new Map([[raw, directive]]), disk: new Map([[raw, directive]]) });
    await changed.invoke(`${raw} Edited by the user.`);
    assert.equal(changed.calls.llm, 1, 'a genuinely changed message must still generate a fresh directive');
});
