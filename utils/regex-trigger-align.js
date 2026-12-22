/**
 * Locate a TTS trigger when the model did not copy the story text byte-for-byte.
 *
 * Coordinates always refer to the supplied searchText.  The fallback is
 * deliberately deterministic: it first ignores only presentation differences
 * (case, width, whitespace, punctuation and quoting), then allows a small,
 * bounded edit distance.  It never calls an LLM or changes the story text.
 */
import { alignCleanedToDom, mapCleanRangeToDom } from './text-alignment.js';

const SOFT_SYMBOLS = new Set(['~', '～', '〜', '≈']);
const QUOTES = new Set(['"', "'", '`', '“', '”', '‘', '’', '「', '」', '『', '』', '«', '»', '‹', '›']);
const canonicalCache = new Map();

function isSoft(codePoint, ch) {
    if (SOFT_SYMBOLS.has(ch) || /\s/u.test(ch)) return true;
    return /[\p{P}\p{C}]/u.test(ch);
}

/**
 * Build a comparison view while retaining a map back to every original
 * UTF-16 position.  Punctuation/control/whitespace is dropped, compatibility
 * forms are folded, and case is ignored.  Chinese ideographs are unchanged.
 */
export function buildSoftCanonical(text) {
    const value = typeof text === 'string' ? text : '';
    const cached = canonicalCache.get(value);
    if (cached) return cached;

    const chars = [];
    const starts = [];
    const ends = [];
    for (let i = 0; i < value.length;) {
        const cp = value.codePointAt(i);
        const width = cp > 0xffff ? 2 : 1;
        const normalized = value.slice(i, i + width).normalize('NFKC').toLowerCase();
        for (const ch of normalized) {
            if (!isSoft(ch.codePointAt(0), ch)) {
                chars.push(ch);
                for (let k = 0; k < ch.length; k++) {
                    starts.push(i);
                    ends.push(i + width);
                }
            }
        }
        i += width;
    }
    const result = { raw: value, text: chars.join(''), starts, ends };
    // A message is searched for several missing triggers in a row.
    canonicalCache.set(value, result);
    if (canonicalCache.size > 6) canonicalCache.delete(canonicalCache.keys().next().value);
    return result;
}

function overlaps(range, occupiedRanges) {
    return occupiedRanges.some(range2 =>
        Number.isFinite(range2?.start) && Number.isFinite(range2?.end)
        && range.start < range2.end && range.end > range2.start);
}

/** Include punctuation inside/bordering the hit, but leave quote expansion to Wv. */
function expandSoftEdges(text, start, end) {
    let from = start;
    let to = end;
    while (from > 0) {
        const ch = String.fromCodePoint(text.codePointAt(from - 1));
        if (QUOTES.has(ch) || !isSoft(ch.codePointAt(0), ch)) break;
        from--;
    }
    while (to < text.length) {
        const ch = String.fromCodePoint(text.codePointAt(to));
        if (QUOTES.has(ch) || !isSoft(ch.codePointAt(0), ch)) break;
        to += ch.length;
    }
    return { start: from, end: to };
}

function locateCanonicalExact(search, needle, occupied) {
    if (!needle) return null;
    for (let at = search.text.indexOf(needle); at >= 0; at = search.text.indexOf(needle, at + 1)) {
        const range = expandSoftEdges(search.raw, search.starts[at], search.ends[at + needle.length - 1]);
        if (!overlaps(range, occupied)) return range;
    }
    return null;
}

function normalizeDistanceLimit(needleLength, maxDistance) {
    if (!Number.isFinite(maxDistance) || maxDistance <= 0) return 0;
    const fraction = maxDistance < 1 ? maxDistance : 0.12;
    return Math.floor(needleLength * fraction);
}

/**
 * Semi-global Levenshtein search.  A substring may start/end anywhere in the
 * haystack; only edits inside that substring are charged.  Two rows suffice
 * because each cell also carries the start of its current candidate.
 */
function locateCanonicalApprox(search, needle, occupied, maxDistance) {
    const hay = search.text;
    const m = needle.length;
    if (m < 12 || !hay || hay.length * m > 24_000_000) return null;
    const limit = normalizeDistanceLimit(m, maxDistance);
    if (limit < 1) return null;
    const n = hay.length;
    let previous = new Int32Array(m + 1);
    let current = new Int32Array(m + 1);
    let previousStart = new Int32Array(m + 1);
    let currentStart = new Int32Array(m + 1);
    for (let j = 0; j <= m; j++) previous[j] = j;

    const candidates = [];
    for (let i = 1; i <= n; i++) {
        current[0] = 0;
        currentStart[0] = i;
        const ch = hay.charCodeAt(i - 1);
        for (let j = 1; j <= m; j++) {
            const substitution = previous[j - 1] + (ch === needle.charCodeAt(j - 1) ? 0 : 1);
            const deletion = previous[j] + 1;
            const insertion = current[j - 1] + 1;
            if (substitution <= deletion && substitution <= insertion) {
                current[j] = substitution;
                currentStart[j] = previousStart[j - 1];
            } else if (deletion <= insertion) {
                current[j] = deletion;
                currentStart[j] = previousStart[j];
            } else {
                current[j] = insertion;
                currentStart[j] = currentStart[j - 1];
            }
        }
        if (current[m] <= limit && currentStart[m] < i) {
            candidates.push({ distance: current[m], start: currentStart[m], end: i });
        }
        [previous, current] = [current, previous];
        [previousStart, currentStart] = [currentStart, previousStart];
    }
    candidates.sort((a, b) =>
        a.distance - b.distance
        || Math.abs((a.end - a.start) - m) - Math.abs((b.end - b.start) - m)
        || a.start - b.start);
    for (const hit of candidates) {
        const range = expandSoftEdges(search.raw, search.starts[hit.start], search.ends[hit.end - 1]);
        if (!overlaps(range, occupied)) return { ...range, distance: hit.distance };
    }
    return null;
}

function alignAlternate(alternate, searchText) {
    try {
        const aligned = alignCleanedToDom(alternate, searchText, { checkRatio: false });
        return aligned?.cleanToDom?.length === alternate.length ? aligned.cleanToDom : null;
    } catch { return null; }
}

function locateThroughAlternate(alternate, original, trigger, occupied, maxDistance) {
    if (!alternate || alternate === original || !trigger) return null;
    const sourceToTarget = alignAlternate(alternate, original);
    if (!sourceToTarget) return null;
    const search = buildSoftCanonical(alternate);
    const needle = buildSoftCanonical(trigger).text;
    if (needle.length < 2) return null;
    const attempts = [];
    const exact = locateCanonicalExact(search, needle, []);
    if (exact) attempts.push({ ...exact, distance: 0 });
    const approx = locateCanonicalApprox(search, needle, [], maxDistance);
    if (approx) attempts.push(approx);
    for (const hit of attempts) {
        // These are UTF-16 positions in `alternate`; map endpoints through
        // the monotonic cleaned→original character mapping.
        const mapped = mapCleanRangeToDom(sourceToTarget, hit.start, hit.end);
        if (!mapped) continue;
        const target = expandSoftEdges(original, mapped.start, mapped.end);
        if (!overlaps(target, occupied)) return { ...hit, ...target };
    }
    return null;
}

/**
 * @param {object} options
 * @param {string} options.searchText Text in which returned offsets are indexed.
 * @param {string} options.triggerText Trigger emitted by the analysis model.
 * @param {{start:number,end:number}[]} [options.occupiedRanges] Already-used spans.
 * @param {string} [options.alternateText] Regex-cleaned text, for karaoke mode.
 * @param {number} [options.maxDistance=0.12] Fractional edit budget for fuzzy matches.
 * @returns {null|{start:number,end:number,method:string,distance:number}}
 */
export function locateRegexTrigger({
    searchText,
    triggerText,
    occupiedRanges = [],
    alternateText = '',
    maxDistance = 0.12,
} = {}) {
    if (typeof searchText !== 'string' || !searchText || typeof triggerText !== 'string') return null;
    const occupied = Array.isArray(occupiedRanges) ? occupiedRanges : [];
    const search = buildSoftCanonical(searchText);
    const needle = buildSoftCanonical(triggerText).text;
    if (needle.length < 2) return null;

    let hit = locateCanonicalExact(search, needle, occupied);
    if (hit) return { ...hit, method: 'canonical', distance: 0 };

    hit = locateThroughAlternate(alternateText, searchText, triggerText, occupied, maxDistance);
    if (hit) return { ...hit, method: hit.distance === 0 ? 'alternate-canonical' : 'alternate-fuzzy' };

    hit = locateCanonicalApprox(search, needle, occupied, maxDistance);
    if (hit) return { ...hit, method: 'canonical-fuzzy' };
    return null;
}
