// @ts-nocheck
/**
 * 纯时间线计算：把各段已经观测到的真实音频时长汇总成播放器时间轴。
 *
 * 尚未播放的片段没有“真实时长”，只能按已经观测到的「秒/字符」估算。
 * 真实的计时值始终来自已播放的片段；估算仅用于补齐总时长和拖动定位，
 * 不参与当前时间刻度，避免字符比例被误当成音频时长。
 */

function segmentChars(segment) {
    return Math.max(1, String(segment?.text || '').length);
}

function positiveSeconds(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * @param {Array} segments VOICE / SFX_WAIT 主时间线片段
 * @param {Map<number, number>|Object} observed 已观测到的每段真实音频时长（秒）
 * @param {number} currentIndex 正在播放或选中的片段下标
 * @param {number} currentElapsed 当前片段已经播放的秒数
 */
export function buildPlaybackTimeline(segments, observed, currentIndex = -1, currentElapsed = 0) {
    const list = Array.isArray(segments) ? segments : [];
    const known = new Map();
    let observedSeconds = 0;
    let observedChars = 0;

    const source = observed instanceof Map ? observed.entries() : Object.entries(observed || {});
    for (const [rawIndex, rawDuration] of source) {
        const index = Number(rawIndex);
        const duration = positiveSeconds(rawDuration);
        if (!Number.isInteger(index) || index < 0 || index >= list.length || duration <= 0) continue;
        known.set(index, duration);
        observedSeconds += duration;
        observedChars += segmentChars(list[index]);
    }

    const secondsPerChar = observedSeconds > 0 && observedChars > 0 ? observedSeconds / observedChars : 0;
    let cursor = 0;
    const entries = list.map((segment, index) => {
        const chars = segmentChars(segment);
        const actual = known.has(index) ? known.get(index) : null;
        const duration = actual ?? chars * secondsPerChar;
        const start = cursor;
        cursor += duration;
        return { index, chars, actual, duration, start, end: cursor };
    });

    let currentSeconds = 0;
    if (Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < entries.length) {
        for (let index = 0; index < currentIndex; index++) currentSeconds += entries[index].duration;
        const currentActual = entries[currentIndex].actual ?? 0;
        if (currentActual > 0) {
            const elapsed = Number.isFinite(currentElapsed) ? Math.max(0, currentElapsed) : 0;
            currentSeconds += Math.min(currentActual, elapsed);
        }
    }

    return {
        entries,
        totalSeconds: cursor,
        currentSeconds: Math.min(cursor, Math.max(0, currentSeconds)),
        observedSeconds,
    };
}

/** 把进度条上的秒数定位到对应片段（片段起点为闭区间，终点归下一段）。 */
export function locatePlaybackSegment(entries, seconds) {
    if (!Array.isArray(entries) || entries.length === 0) return -1;
    const total = entries[entries.length - 1].end;
    if (!(total > 0) || !Number.isFinite(seconds)) return 0;
    if (seconds >= total) return entries[entries.length - 1].index;
    const target = Math.max(0, seconds);
    const hit = entries.find(entry => target < entry.end);
    return hit ? hit.index : entries[entries.length - 1].index;
}

