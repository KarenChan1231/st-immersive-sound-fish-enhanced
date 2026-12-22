/**
 * Pick the actual text sent to Fish so saved performances can be inspected
 * without changing the clean dialogue shown by the player or the card title.
 * Only Fish entries carry Fish-native performance annotations.
 */
export function getFishPerformanceDisplay(item, metadata = {}) {
    if (!item || typeof item !== 'object') return null;
    const meta = metadata && typeof metadata === 'object' ? metadata : {};
    const engine = String(meta.engine || item.engine || (meta.voiceId || item.voiceId ? 'fish' : 'tts')).toLowerCase();
    if (engine !== 'fish') return null;
    const candidates = [item.speechText, meta.speechText];
    const text = candidates.find(value => typeof value === 'string' && value.trim().length > 0);
    if (!text) return null;
    const shownText = [item.originalText, meta.originalText, item.text, item.speechText]
        .find(value => typeof value === 'string' && value.trim().length > 0) || '';
    return {
        text,
        hasAnnotations: /\[[^\]\r\n]+\]|<[A-Za-z][^>\r\n]*>/.test(text),
        sameAsDisplay: text.trim() === shownText.trim(),
    };
}

/** Narration is an explicit flag. A dialogue engine or the label “画外音” is not enough to classify a row. */
export function isVoiceCacheNarration(record) {
    const item = record?.item || record || {};
    const meta = item.metadata || {};
    return item.isNarration === true || meta.isNarration === true;
}

export function filterVoiceCacheByKind(records, kind = 'all') {
    const source = Array.isArray(records) ? records : [];
    if (kind === 'narration') return source.filter(isVoiceCacheNarration);
    if (kind === 'dialogue') return source.filter(record => !isVoiceCacheNarration(record));
    return [...source];
}
