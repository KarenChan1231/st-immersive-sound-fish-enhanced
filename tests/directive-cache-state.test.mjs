import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildRestoredDirectivePatch, formatDirectiveCacheStatus, hasDirectiveReplayContext, hasEditedDirectiveText,
} from '../utils/directive-cache-state.js';
import { getMainSfxConfigState, saveMainSfxConfigSession, setMainSfxConfigState } from '../utils/main-sfx-config-state.js';

test('a saved directive with replay context restores text, story and ranges without sharing references', () => {
    const ranges = [{ start: 2, end: 8 }, { start: -1, end: 3 }, { start: 9, end: 4 }, { start: 10, end: 12 }];
    const record = {
        key: 'a'.repeat(64), text: 'LLM 指令正文', createdAt: 1800000000000, updatedAt: 1800000005000,
        context: { fullMesText: '完整正文', rawMesText: '原始正文', cleanedMesText: '清洗正文', removedRanges: ranges, updatedAt: 1800000004000 },
    };
    const patch = buildRestoredDirectivePatch(record);
    assert.equal(patch.rawConfigText, 'LLM 指令正文');
    assert.equal(patch.editedConfigText, 'LLM 指令正文');
    assert.equal(patch.fullMesText, '完整正文');
    assert.equal(patch.rawMesText, '原始正文');
    assert.equal(patch.cleanedMesText, '清洗正文');
    assert.equal(patch.mesTextElement, null);
    assert.deepEqual(patch.removedRanges, [{ start: 2, end: 8 }, { start: 10, end: 12 }]);
    assert.notEqual(patch.removedRanges, ranges);
    assert.equal(patch.updatedAt, 1800000004000);
    assert.equal(patch.cacheSavedAt, 1800000005000);
    assert.equal(patch.restoredFromDisk, true);
    assert.equal(patch.cacheHasContext, true);
});

test('a legacy text-only record restores safely without borrowing another message context', () => {
    setMainSfxConfigState({
        rawConfigText: '上一段正文的指令', editedConfigText: '上一段正文的指令（已改）',
        fullMesText: '上一段完整正文', rawMesText: '上一段原始正文', cleanedMesText: '上一段清洗正文',
        removedRanges: [{ start: 0, end: 99 }], mesTextElement: { marker: true },
    });
    const old = buildRestoredDirectivePatch({ key: 'b'.repeat(64), text: '旧指令文本', createdAt: 1700000000000 });
    assert.ok(old);
    assert.equal(old.rawConfigText, '旧指令文本');
    assert.equal(old.fullMesText, '');
    assert.equal(old.rawMesText, '');
    assert.equal(old.cleanedMesText, '');
    assert.deepEqual(old.removedRanges, []);
    assert.equal(old.mesTextElement, null);
    assert.equal(old.restoredFromDisk, true);
    assert.equal(old.cacheHasContext, false);
    setMainSfxConfigState(old);
    const state = getMainSfxConfigState();
    assert.equal(state.rawMesText, '');
    assert.equal(state.fullMesText, '');
    assert.equal(hasDirectiveReplayContext(state), false);
    assert.equal(formatDirectiveCacheStatus(state, () => '2023-11-14 22:13'), '已读取磁盘缓存（2023-11-14 22:13），已恢复指令文本；旧记录未保存原正文上下文，暂不能重新解析。');
});

test('a partially saved context retains only its real replay fields and shows the ready status', () => {
    const patch = buildRestoredDirectivePatch({
        key: 'c'.repeat(64), text: '指令', updatedAt: 1800000010000,
        context: { rawMesText: '仅原始正文', removedRanges: [{ start: 1, end: 3 }], updatedAt: 1800000009000 },
    });
    assert.equal(patch.fullMesText, '');
    assert.equal(patch.rawMesText, '仅原始正文');
    assert.equal(hasDirectiveReplayContext(patch), true);
    assert.deepEqual(patch.removedRanges, [{ start: 1, end: 3 }]);
    setMainSfxConfigState(patch);
    assert.match(formatDirectiveCacheStatus(getMainSfxConfigState(), () => 'T'), /^已读取磁盘缓存（T），可编辑后重新解析。$/);
});

test('invalid/empty records are ignored and edited text detection requires a changed value', () => {
    assert.equal(buildRestoredDirectivePatch(null), null);
    assert.equal(buildRestoredDirectivePatch({ key: 'x', text: '   ' }), null);
    assert.equal(buildRestoredDirectivePatch({ key: 'x' }), null);
    assert.equal(hasEditedDirectiveText({ rawConfigText: '原指令', editedConfigText: '原指令' }), false);
    assert.equal(hasEditedDirectiveText({ rawConfigText: '原指令', editedConfigText: '修订' }), true);
    assert.equal(hasEditedDirectiveText({ rawConfigText: '', editedConfigText: '刚输入' }), false);
    assert.equal(hasDirectiveReplayContext({ fullMesText: '   ', rawMesText: '', cleanedMesText: '' }), false);
});

test('new LLM generation/parse or explicit session reset clears the restored-from-disk marker', () => {
    setMainSfxConfigState(buildRestoredDirectivePatch({ key: 'd'.repeat(64), text: '磁盘指令', context: { rawMesText: '正文', updatedAt: 100 }, updatedAt: 200 }));
    assert.equal(getMainSfxConfigState().restoredFromDisk, true);
    setMainSfxConfigState({ updatedAt: Date.now() });
    assert.equal(getMainSfxConfigState().restoredFromDisk, false);
    assert.equal(getMainSfxConfigState().cacheHasContext, false);
    setMainSfxConfigState(buildRestoredDirectivePatch({ key: 'd'.repeat(64), text: '磁盘指令', context: { rawMesText: '正文', updatedAt: 100 }, updatedAt: 200 }));
    saveMainSfxConfigSession({ configText: '新生成指令', fullMesText: '新正文', rawMesText: '新原始正文' });
    assert.equal(getMainSfxConfigState().restoredFromDisk, false);
    assert.equal(getMainSfxConfigState().rawMesText, '新原始正文');
});
