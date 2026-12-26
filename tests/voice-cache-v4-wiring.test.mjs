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

test('LLM directives persist to disk, restore before the memory hit, and force-regenerate clears disk data', () => {
    const logicAt = once(bundle, 'async function runPlaybackLogic(info, preciseText, options = {}) {', 'logic');
    const logicEnd = bundle.indexOf('\n}', logicAt);
    const logic = bundle.slice(logicAt, logicEnd);
    const forceAt = once(logic, '    clear();\n    _vcClearAll();', 'force');
    const restoreAt = once(logic, 'const restoredDirective = await _vcRestoreDirective(cacheKey);', 'restore');
    const hitAt = once(logic, '  if (!forceLlm && has(cacheKey)) {', 'restore');
    const rememberAt = once(logic, '_vcRememberDirective(cacheKey, next_promt, {', 'remember');
    assert.ok(forceAt < restoreAt && restoreAt < hitAt && hitAt < rememberAt);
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
