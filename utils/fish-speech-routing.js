/**
 * Fish reads spoken words, not the prose between them.
 *
 * A planner VOICE entry often spans a whole story paragraph that also contains
 * action beats and reporting clauses. Sending that whole context to Fish makes
 * a character narrate their own actions. This helper keeps the existing
 * behaviour for pure dialogue and splits only contexts that demonstrably mix
 * quoted speech with narration. Narration is handled separately by the sound
 * pipeline's protected dialogue ranges.
 */

import { cleanSpeechText, findDirectSpeechSpans } from './fish-dialogue-guard.js';
import { normalizeFishSpeechParts } from './fish-emotion.js';

/**
 * A planner regex that covers protected speech plus surrounding prose describes
 * a mixed paragraph, not an exclusively spoken range. Narration should leave
 * only the protected utterances out and may read the remaining prose.
 */
export function isNarrationMixedContextRange(located, protectedDialogueRanges = []) {
    if (!located || !Number.isFinite(located.start) || !Number.isFinite(located.end)
        || located.end <= located.start || !Array.isArray(protectedDialogueRanges)) return false;
    const protectedSpans = protectedDialogueRanges.filter(span =>
        Number.isFinite(span?.start) && Number.isFinite(span?.end) && span.end > span.start);
    const containsSpeech = protectedSpans.some(span => span.start >= located.start && span.end <= located.end);
    if (!containsSpeech) return false;
    // If the planner's range is itself only the utterance(s), keep the old
    // whole-range exclusion. Any gap or outer prose means the raw range also
    // describes narration, which must return to the narration planner.
    let cursor = located.start;
    for (const span of protectedSpans.slice().sort((a, b) => a.start - b.start)) {
        if (span.end <= cursor || span.start >= located.end) continue;
        if (span.start > cursor) return true;
        cursor = Math.max(cursor, span.end);
        if (cursor >= located.end) return false;
    }
    return cursor < located.end;
}

/**
 * @param {unknown} rawText original DOM text covered by the VOICE entry
 * @param {unknown} rawTagged the planner's fish_text annotation, if any
 * @param {Array<{name:string}|string>} knownSpeakers bound character names
 * @param {{model?:string}} [options] selected modern Fish profile
 * @returns {{mixed:boolean,parts:Array<{start:number,end:number,text:string,speech:object}>}}
 */
export function splitFishSpeechContext(rawText, rawTagged = '', knownSpeakers = [], options = {}) {
    const raw = typeof rawText === 'string' ? rawText : '';
    if (!raw.trim()) return { mixed: false, parts: [] };
    let spans;
    try {
        spans = findDirectSpeechSpans(raw, Array.isArray(knownSpeakers) ? knownSpeakers : []);
    } catch {
        return { mixed: false, parts: [] };
    }
    if (!spans.length) return { mixed: false, parts: [] };

    // Everything outside the utterances must be narration. Formatting,
    // whitespace and isolated punctuation alone do not justify splitting a
    // pure dialogue entry into several requests.
    let outside = '';
    let cursor = 0;
    for (const span of spans) {
        outside += raw.slice(cursor, span.start) + ' ';
        cursor = span.end;
    }
    outside += raw.slice(cursor);
    const narration = cleanSpeechText(outside).replace(/[\p{P}\p{S}\s]/gu, '');
    if (!narration) return { mixed: false, parts: [] };

    const parts = spans.map(span => {
        const slice = raw.slice(span.start, span.end);
        return {
            start: span.start,
            end: span.end,
            text: cleanSpeechText(slice),
        };
    }).filter(part => /[\p{L}\p{N}]/u.test(part.text));
    if (!parts.length) return { mixed: false, parts: [] };
    const normalized = normalizeFishSpeechParts(rawTagged, parts.map(part => part.text), options);
    const annotationsRequested = typeof rawTagged === 'string' && rawTagged.trim().length > 0;
    const trusted = !annotationsRequested || normalized.every(result => result?.accepted === true);
    return {
        mixed: true,
        trusted,
        parts: parts.map((part, index) => ({ ...part, speech: normalized[index] })),
    };
}
