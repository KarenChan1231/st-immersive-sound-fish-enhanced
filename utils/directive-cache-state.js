// @ts-nocheck
/**
 * Pure mapping between a persisted directive record and the existing main-SFX
 * editor state. Kept separate from ST/DOM so restoring can be regression-tested.
 */

export function hasDirectiveReplayContext(state = {}) {
    return ['fullMesText', 'rawMesText', 'cleanedMesText'].some(field => typeof state[field] === 'string' && state[field].trim().length > 0);
}

export function hasEditedDirectiveText(state = {}) {
    const raw = typeof state.rawConfigText === 'string' ? state.rawConfigText : '';
    const edited = typeof state.editedConfigText === 'string' ? state.editedConfigText : '';
    return Boolean(raw) && edited !== raw;
}

/**
 * Older records only contain the directive text. Do not borrow replay context
 * from another message: that could associate edited audio with the wrong story.
 */
export function buildRestoredDirectivePatch(record) {
    if (!record || typeof record !== 'object' || typeof record.text !== 'string' || !record.text.trim()) return null;
    const source = record.context && typeof record.context === 'object' && !Array.isArray(record.context) ? record.context : null;
    const fullMesText = typeof source?.fullMesText === 'string' ? source.fullMesText : '';
    const rawMesText = typeof source?.rawMesText === 'string' ? source.rawMesText : '';
    const cleanedMesText = typeof source?.cleanedMesText === 'string' ? source.cleanedMesText : '';
    const canReplay = hasDirectiveReplayContext({ fullMesText, rawMesText, cleanedMesText });
    const removedRanges = canReplay && Array.isArray(source?.removedRanges)
        ? source.removedRanges.filter(range => range && Number.isInteger(range.start) && Number.isInteger(range.end) && range.start >= 0 && range.end >= range.start)
            .map(range => ({ start: range.start, end: range.end }))
        : [];
    const savedAt = Number(record.updatedAt) || Number(record.createdAt) || 0;
    const capturedAt = Number(source?.updatedAt) || savedAt || Date.now();
    return {
        rawConfigText: record.text,
        editedConfigText: record.text,
        fullMesText: canReplay ? fullMesText : '',
        rawMesText: canReplay ? rawMesText : '',
        cleanedMesText: canReplay ? cleanedMesText : '',
        removedRanges,
        parseIssues: [],
        mesTextElement: null,
        updatedAt: capturedAt,
        isReparsing: false,
        lastError: '',
        restoredFromDisk: true,
        cacheSavedAt: savedAt,
        cacheHasContext: canReplay,
        cacheRecordKey: typeof record.key === 'string' ? record.key : '',
    };
}

export function formatDirectiveCacheStatus(state = {}, formatTimestamp = value => String(value)) {
    if (!state.restoredFromDisk) return '';
    const stamp = formatTimestamp(state.cacheSavedAt || state.updatedAt);
    if (state.cacheHasContext) return `已读取磁盘缓存（${stamp}），可编辑后重新解析。`;
    return `已读取磁盘缓存（${stamp}），已恢复指令文本；旧记录未保存原正文上下文，暂不能重新解析。`;
}
