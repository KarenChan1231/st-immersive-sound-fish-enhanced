/* Ported from upstream st-immersive-sound-fish-enhanced v4.0.1 (22ec303)
 * Original bundled module: utils/segment-anchor.js. Adapted only for standalone ESM imports/exports.
 */

const OPEN_TO_CLOSE = { "“": "”", "「": "」", "『": "』", "‘": "’", "（": "）", "(": ")", "【": "】", "〈": "〉", "{": "}", "〝": "〞" };
const SYMMETRIC_DELIMS = new Set(['"', "'", "＂", "”", "〞"]);
const CLAUSE_BREAK_CHARS = new Set(["。", "！", "？", "；", "，", "!", "?", ";", ","]);
const MIN_NARRATION_CHUNK_LEN = 2;
function normalizeForLocalSearch(text2) {
  if (typeof text2 !== "string") return "";
  return text2.replace(/[“”„‟«»「」『』＂〝〞]/g, '"').replace(/[‘’‚‛‹›'`]/g, "'").replace(/？/g, "?").replace(/！/g, "!").replace(/：/g, ":").replace(/；/g, ";").replace(/，/g, ",").replace(/。/g, ".");
}
function splitByProtectedSpans(text2) {
  const raw = [];
  const n = text2.length;
  let i = 0;
  let plainStart = 0;
  const flushPlain = (end) => {
    if (end > plainStart) {
      raw.push({ start: plainStart, end, isProtected: false });
    }
  };
  while (i < n) {
    const ch = text2[i];
    if (ch === "\n" || ch === "\r") {
      flushPlain(i);
      const nlEnd = ch === "\r" && text2[i + 1] === "\n" ? i + 2 : i + 1;
      plainStart = nlEnd;
      i = nlEnd;
      continue;
    }
    if (ch === "<" && text2[i + 1] === "!") {
      let j = i + 2;
      let closedAt = -1;
      while (j < n && text2[j] !== "\n" && text2[j] !== "\r") {
        if (text2[j] === ">") {
          closedAt = j + 1;
          break;
        }
        j++;
      }
      if (closedAt !== -1) {
        flushPlain(i);
        raw.push({ start: i, end: closedAt, isProtected: true });
        i = closedAt;
        plainStart = i;
        continue;
      }
      i++;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(OPEN_TO_CLOSE, ch)) {
      const stack = [OPEN_TO_CLOSE[ch]];
      let j = i + 1;
      let closedAt = -1;
      while (j < n && text2[j] !== "\n" && text2[j] !== "\r") {
        const c = text2[j];
        const expectedClose = stack[stack.length - 1];
        if (c === expectedClose) {
          stack.pop();
          if (stack.length === 0) {
            closedAt = j + 1;
            break;
          }
        } else if (Object.prototype.hasOwnProperty.call(OPEN_TO_CLOSE, c)) {
          stack.push(OPEN_TO_CLOSE[c]);
        } else if (SYMMETRIC_DELIMS.has(c) && expectedClose !== c && c === '"') {
          const nextQ = text2.indexOf('"', j + 1);
          const nextNl = text2.indexOf("\n", j + 1);
          if (nextQ !== -1 && (nextNl === -1 || nextQ < nextNl)) {
            j = nextQ + 1;
            continue;
          }
        }
        j++;
      }
      if (closedAt !== -1) {
        flushPlain(i);
        raw.push({ start: i, end: closedAt, isProtected: true });
        i = closedAt;
        plainStart = i;
        continue;
      }
      i++;
      continue;
    }
    if (SYMMETRIC_DELIMS.has(ch)) {
      if (ch === "'" && i > 0 && i + 1 < n && /[A-Za-z0-9]/.test(text2[i - 1]) && /[A-Za-z0-9]/.test(text2[i + 1])) {
        i++;
        continue;
      }
      let j = i + 1;
      let closedAt = -1;
      while (j < n && text2[j] !== "\n" && text2[j] !== "\r") {
        if (text2[j] === ch) {
          if (ch === "'" && j + 1 < n && /[A-Za-z0-9]/.test(text2[j - 1]) && /[A-Za-z0-9]/.test(text2[j + 1])) {
            j++;
            continue;
          }
          closedAt = j + 1;
          break;
        }
        j++;
      }
      if (closedAt !== -1 && closedAt - i >= 2) {
        flushPlain(i);
        raw.push({ start: i, end: closedAt, isProtected: true });
        i = closedAt;
        plainStart = i;
        continue;
      }
      i++;
      continue;
    }
    i++;
  }
  flushPlain(n);
  return raw;
}
function splitPlainSpanIntoClauses(text2, spanStart, spanEnd) {
  const out = [];
  let segStart = spanStart;
  let i = spanStart;
  while (i < spanEnd) {
    const ch = text2[i];
    if (CLAUSE_BREAK_CHARS.has(ch)) {
      let end = i + 1;
      while (end < spanEnd && (CLAUSE_BREAK_CHARS.has(text2[end]) || text2[end] === "\u2026" || text2[end] === ".")) {
        end++;
      }
      out.push({ start: segStart, end, isProtected: false });
      segStart = end;
      i = end;
      continue;
    }
    i++;
  }
  if (segStart < spanEnd) {
    out.push({ start: segStart, end: spanEnd, isProtected: false });
  }
  return out;
}
function trimSpan(text2, start, end) {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text2[s])) s++;
  while (e > s && /\s/.test(text2[e - 1])) e--;
  return s < e ? { start: s, end: e } : null;
}
function isPurePunctuationOrShort(text2, start, end) {
  const slice = text2.slice(start, end);
  const stripped = slice.replace(/[\s，。！？；：、,.!?;:…—\-~]/g, "");
  return stripped.length === 0 || slice.length <= MIN_NARRATION_CHUNK_LEN;
}
function formatSegId(indexOneBased) {
  return `S${String(indexOneBased).padStart(2, "0")}`;
}
function buildAnchoredSegments(text2) {
  if (typeof text2 !== "string" || !text2.trim()) return [];
  const coarse = splitByProtectedSpans(text2);
  const fine = [];
  for (const span of coarse) {
    if (span.isProtected) {
      const trimmed = trimSpan(text2, span.start, span.end);
      if (trimmed) fine.push({ ...trimmed, isProtected: true });
    } else {
      const clauses = splitPlainSpanIntoClauses(text2, span.start, span.end);
      for (const c of clauses) {
        const trimmed = trimSpan(text2, c.start, c.end);
        if (trimmed) fine.push({ ...trimmed, isProtected: false });
      }
    }
  }
  const merged = [];
  for (const seg of fine) {
    const prev = merged[merged.length - 1];
    const sameLine = prev && !text2.slice(prev.end, seg.start).includes("\n");
    if (prev && sameLine && !prev.isProtected && !seg.isProtected && (isPurePunctuationOrShort(text2, seg.start, seg.end) || isPurePunctuationOrShort(text2, prev.start, prev.end))) {
      prev.end = seg.end;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged.map((seg, i) => ({
    id: formatSegId(i + 1),
    index: i + 1,
    start: seg.start,
    end: seg.end,
    text: text2.slice(seg.start, seg.end)
  }));
}
function formatSegmentsForPrompt(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return "";
  return segments.map((s) => `[${s.id}] ${s.text}`).join("\n");
}
function parseSegmentId(raw) {
  if (raw === null || raw === void 0) return -1;
  const str = String(raw).trim().replace(/^\[|\]$/g, "");
  const m = str.match(/^S?0*(\d+)$/i);
  if (!m) return -1;
  const num = parseInt(m[1], 10);
  return Number.isFinite(num) && num >= 1 ? num : -1;
}
function parseSegmentRangePair(rawRange) {
  if (!rawRange) return null;
  const str = String(rawRange).trim().replace(/^\[|\]$/g, "");
  const parts = str.split(/\s*[-~～–—到至]+\s*/);
  if (parts.length === 2) {
    const a = parseSegmentId(parts[0]);
    const b = parseSegmentId(parts[1]);
    if (a !== -1 && b !== -1) return [a, b];
  } else if (parts.length === 1) {
    const a = parseSegmentId(parts[0]);
    if (a !== -1) return [a, a];
  }
  return null;
}
function hasSegmentAnchor(item) {
  if (!item || typeof item !== "object") return false;
  return Boolean(
    item.at !== void 0 && String(item.at).trim() !== "" || item.start !== void 0 && String(item.start).trim() !== "" || item.end !== void 0 && String(item.end).trim() !== "" || item.range !== void 0 && String(item.range).trim() !== ""
  );
}
function findKeywordInsideSegment(fullText, segStart, segEnd, rawKeyword) {
  if (!rawKeyword || typeof rawKeyword !== "string") return null;
  let kw = rawKeyword.trim();
  if (kw.startsWith("/") && kw.endsWith("/") && kw.length >= 2) {
    kw = kw.slice(1, -1).trim();
  }
  kw = kw.replace(/^["“”'‘’]+|["“”'‘’]+$/g, "").trim();
  if (!kw) return null;
  const segSlice = fullText.slice(segStart, segEnd);
  const normSeg = normalizeForLocalSearch(segSlice);
  const normKw = normalizeForLocalSearch(kw);
  let localIdx = normSeg.indexOf(normKw);
  let matchedLen = normKw.length;
  if (localIdx === -1) {
    const alt1 = normKw.replace(/…/g, "...");
    localIdx = normSeg.indexOf(alt1);
    if (localIdx !== -1) matchedLen = alt1.length;
  }
  if (localIdx === -1) {
    const alt2 = normKw.replace(/\.\.\./g, "\u2026");
    localIdx = normSeg.indexOf(alt2);
    if (localIdx !== -1) matchedLen = alt2.length;
  }
  if (localIdx === -1) return null;
  return {
    start: segStart + localIdx,
    end: Math.min(segEnd, segStart + localIdx + Math.max(1, matchedLen))
  };
}
function resolveSegmentRange(item, segments, fullText, opts = {}) {
  if (!hasSegmentAnchor(item)) return null;
  if (!Array.isArray(segments) || segments.length === 0) {
    return { error: `\u97F3\u9891\u300A${item.src || "VOICE"}\u300B\u65E0\u6CD5\u4F7F\u7528 ID \u951A\u5B9A\uFF1A\u5F53\u524D\u6587\u672C\u5206\u6BB5\u4E3A\u7A7A\u3002` };
  }
  const {
    isLoop = false,
    isMusic = false,
    isFirstMusic = false,
    lastMusicEnd = -1,
    settings: settings4 = {}
  } = opts;
  const maxIdx = segments.length;
  let startIdx = -1;
  let endIdx = -1;
  if (item.range) {
    const pair = parseSegmentRangePair(item.range);
    if (pair) [startIdx, endIdx] = pair;
  }
  if (startIdx === -1 && item.start !== void 0) startIdx = parseSegmentId(item.start);
  if (endIdx === -1 && item.end !== void 0) endIdx = parseSegmentId(item.end);
  if (startIdx === -1 && endIdx === -1 && item.at !== void 0) {
    const atIdx = parseSegmentId(item.at);
    if (atIdx !== -1) {
      startIdx = atIdx;
      endIdx = atIdx;
    }
  }
  if (startIdx !== -1 && endIdx === -1) endIdx = startIdx;
  if (endIdx !== -1 && startIdx === -1) startIdx = endIdx;
  if (startIdx === -1 || endIdx === -1) {
    return {
      error: `\u97F3\u9891\u300A${item.src || "VOICE"}\u300B\u5206\u6BB5 ID \u65E0\u6548 (at=${item.at}, start=${item.start}, end=${item.end}, range=${item.range})`
    };
  }
  if (startIdx > maxIdx && endIdx > maxIdx) {
    return {
      error: `\u97F3\u9891\u300A${item.src || "VOICE"}\u300B\u5206\u6BB5 ID \u8D85\u51FA\u8303\u56F4 (${startIdx}-${endIdx} > S${String(maxIdx).padStart(2, "0")})`
    };
  }
  startIdx = Math.min(maxIdx, Math.max(1, startIdx));
  endIdx = Math.min(maxIdx, Math.max(1, endIdx));
  if (endIdx < startIdx) {
    [startIdx, endIdx] = [endIdx, startIdx];
  }
  const startSeg = segments[startIdx - 1];
  const endSeg = segments[endIdx - 1];
  let start = startSeg.start;
  let end = endSeg.end;
  let mode = "id";
  if (isLoop && isMusic) {
    if (settings4.musicStartsWithParagraph && isFirstMusic) {
      start = 0;
    } else if (lastMusicEnd !== -1 && settings4.seamlessMusic && !isFirstMusic) {
      start = lastMusicEnd;
    }
    if (end <= start) {
      end = Math.min(fullText.length, startSeg.end);
    }
  } else if (!isLoop && item.kw) {
    const kwHit = findKeywordInsideSegment(fullText, start, end, item.kw);
    if (kwHit) {
      start = kwHit.start;
      end = kwHit.end;
      mode = "id+kw";
    } else {
      mode = "id-fallback";
    }
  }
  return {
    start,
    end,
    matchedText: fullText.slice(start, end),
    mode,
    startSegId: startSeg.id,
    endSegId: endSeg.id
  };
}
export {
  normalizeForLocalSearch, splitByProtectedSpans, splitPlainSpanIntoClauses,
  buildAnchoredSegments, formatSegmentsForPrompt, parseSegmentId, parseSegmentRangePair,
  hasSegmentAnchor, findKeywordInsideSegment, resolveSegmentRange,
};
