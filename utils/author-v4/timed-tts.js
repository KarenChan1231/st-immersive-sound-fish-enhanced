/* Ported from upstream st-immersive-sound-fish-enhanced v4.0.1 (22ec303)
 * Original bundled module: utils/timed-tts.js. Adapted only for standalone ESM imports/exports.
 */

const DEFAULT_SAMPLE_RATE = 44100;
const MIN_DURATION_SEC = 0.05;
const MAX_DURATION_SEC = 120;
const EDGE_FADE_SEC = 2e-3;
const TIMED_TAG_REGEX = /(?<!\{)\{\s*(?:["“'‘]([^"”'’{}\r\n]*?)["”'’]\s*[,，]\s*(\d+(?:\.\d+)?)\s*(?:s|S|秒)?|(\d+(?:\.\d+)?)\s*(?:s|S|秒)?)\s*\}(?!\})/g;
const DIRECTOR_COMMENT_REGEX = /<[!！][\s\S]*?>/g;
function hasDirectorComments(rawText) {
  const str = String(rawText ?? "");
  if (!str.includes("<")) return false;
  DIRECTOR_COMMENT_REGEX.lastIndex = 0;
  return DIRECTOR_COMMENT_REGEX.test(str);
}
function stripDirectorComments(rawText) {
  const str = String(rawText ?? "");
  if (!str.includes("<")) return str.trim();
  return str.replace(DIRECTOR_COMMENT_REGEX, "").replace(/[ \t]+\r?\n/g, "\n").replace(/(\r?\n){3,}/g, "\n\n").trim();
}
function findDirectorCommentRanges(fullText) {
  const text2 = String(fullText ?? "");
  if (!text2.includes("<")) return [];
  const rawRanges = [];
  DIRECTOR_COMMENT_REGEX.lastIndex = 0;
  let match;
  while ((match = DIRECTOR_COMMENT_REGEX.exec(text2)) !== null) {
    const matchStart = match.index;
    const matchEnd = DIRECTOR_COMMENT_REGEX.lastIndex;
    let lineStart = matchStart;
    while (lineStart > 0 && text2[lineStart - 1] !== "\n" && text2[lineStart - 1] !== "\r") {
      lineStart -= 1;
    }
    let lineEnd = matchEnd;
    while (lineEnd < text2.length && text2[lineEnd] !== "\n" && text2[lineEnd] !== "\r") {
      lineEnd += 1;
    }
    const beforeOnLine = text2.slice(lineStart, matchStart);
    const afterOnLine = text2.slice(matchEnd, lineEnd);
    const isStandaloneLine = /^[ \t]*$/.test(beforeOnLine) && /^[ \t]*$/.test(afterOnLine);
    if (isStandaloneLine) {
      let rangeStart = lineStart;
      let rangeEnd = lineEnd;
      const trailingNewlinesMatch = text2.slice(rangeEnd).match(/^(?:\r?\n[ \t]*)+/);
      if (trailingNewlinesMatch) {
        const leadingChunk = text2.slice(0, rangeStart);
        const isAtDocumentStart = !leadingChunk.trim() || rawRanges.length > 0 && rawRanges[rawRanges.length - 1].end >= rangeStart && !text2.slice(0, rawRanges[0].start).trim();
        const hasBlankLineBefore = /\r?\n[ \t]*\r?\n[ \t]*$/.test(leadingChunk);
        if (isAtDocumentStart || hasBlankLineBefore) {
          rangeEnd += trailingNewlinesMatch[0].length;
        } else {
          const singleNl = text2.slice(rangeEnd).match(/^\r?\n/);
          if (singleNl) rangeEnd += singleNl[0].length;
        }
      } else if (rangeStart > 0) {
        const leadingNewlines = text2.slice(0, rangeStart).match(/(?:\r?\n[ \t]*)+$/);
        if (leadingNewlines) {
          rangeStart -= leadingNewlines[0].length;
        }
      }
      rawRanges.push({ start: rangeStart, end: rangeEnd });
    } else {
      rawRanges.push({ start: matchStart, end: matchEnd });
    }
  }
  if (rawRanges.length <= 1) return rawRanges;
  rawRanges.sort((a, b) => a.start - b.start);
  const merged = [rawRanges[0]];
  for (let i = 1; i < rawRanges.length; i++) {
    const last = merged[merged.length - 1];
    const curr = rawRanges[i];
    if (curr.start <= last.end) {
      last.end = Math.max(last.end, curr.end);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}
function hasSpeakableContent(text2) {
  const str = String(text2 || "").trim();
  if (!str) return false;
  return /[\p{L}\p{N}]/u.test(str);
}
function parseDurationSeconds(raw) {
  const val = Number.parseFloat(String(raw ?? ""));
  if (!Number.isFinite(val) || val < MIN_DURATION_SEC) return 0;
  return Math.min(val, MAX_DURATION_SEC);
}
function cleanPlainSegment(text2, isAfterTag) {
  let s = String(text2 || "").trim();
  if (isAfterTag) {
    s = s.replace(/^[，,。．.、；;：:！？!?…\s]+/, "").trim();
  }
  return s;
}
function parseTimedSpeechSegments(rawText) {
  const text2 = stripDirectorComments(rawText);
  if (!text2.includes("{")) {
    return {
      hasTimingTags: false,
      segments: text2 ? [{ type: "text", text: text2 }] : [],
      timedTagCount: 0,
      silenceTagCount: 0,
      totalMinDuration: 0
    };
  }
  const segments = [];
  let lastIndex = 0;
  let hasTimingTags = false;
  let timedTagCount = 0;
  let silenceTagCount = 0;
  let totalMinDuration = 0;
  TIMED_TAG_REGEX.lastIndex = 0;
  let match;
  while ((match = TIMED_TAG_REGEX.exec(text2)) !== null) {
    const matchStart = match.index;
    const matchEnd = TIMED_TAG_REGEX.lastIndex;
    if (matchStart > lastIndex) {
      const plain = cleanPlainSegment(text2.slice(lastIndex, matchStart), lastIndex > 0);
      if (hasSpeakableContent(plain)) {
        segments.push({ type: "text", text: plain });
      }
    }
    const quotedText = match[1];
    const timedDurRaw = match[2];
    const silenceDurRaw = match[3];
    if (timedDurRaw !== void 0) {
      const spoken = String(quotedText || "").trim();
      const minDuration = parseDurationSeconds(timedDurRaw);
      hasTimingTags = true;
      if (hasSpeakableContent(spoken)) {
        if (minDuration > 0) {
          segments.push({ type: "timed_text", text: spoken, minDuration });
          timedTagCount += 1;
          totalMinDuration += minDuration;
        } else {
          segments.push({ type: "text", text: spoken });
        }
      } else if (minDuration > 0) {
        segments.push({ type: "silence", duration: minDuration });
        silenceTagCount += 1;
        totalMinDuration += minDuration;
      }
    } else if (silenceDurRaw !== void 0) {
      const duration = parseDurationSeconds(silenceDurRaw);
      hasTimingTags = true;
      if (duration > 0) {
        segments.push({ type: "silence", duration });
        silenceTagCount += 1;
        totalMinDuration += duration;
      }
    }
    lastIndex = matchEnd;
  }
  if (!hasTimingTags) {
    return {
      hasTimingTags: false,
      segments: text2.trim() ? [{ type: "text", text: text2.trim() }] : [],
      timedTagCount: 0,
      silenceTagCount: 0,
      totalMinDuration: 0
    };
  }
  if (lastIndex < text2.length) {
    const tail = cleanPlainSegment(text2.slice(lastIndex), true);
    if (hasSpeakableContent(tail)) {
      segments.push({ type: "text", text: tail });
    }
  }
  return {
    hasTimingTags: true,
    segments,
    timedTagCount,
    silenceTagCount,
    totalMinDuration: Math.round(totalMinDuration * 100) / 100
  };
}
function hasTimedSpeechTags(rawText) {
  return parseTimedSpeechSegments(rawText).hasTimingTags;
}
function formatTimedSpeechBadge(rawText) {
  const parsed = parseTimedSpeechSegments(rawText);
  if (!parsed.hasTimingTags) return "";
  const count = parsed.timedTagCount + parsed.silenceTagCount;
  if (count <= 0) return "";
  return `\u23F1\uFE0F${count}\u5904/\u2265${parsed.totalMinDuration}s`;
}
function resampleChannelLinear(input, fromRate, toRate) {
  if (!input || input.length === 0 || fromRate === toRate) {
    return input;
  }
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outLength);
  const lastIdx = input.length - 1;
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(idx0 + 1, lastIdx);
    const frac = srcPos - idx0;
    output[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return output;
}
function assembleTimedPcmSegments(items, options = {}) {
  const defaultSampleRate = options.defaultSampleRate || DEFAULT_SAMPLE_RATE;
  const edgeFadeSec = options.edgeFadeSec ?? EDGE_FADE_SEC;
  let targetSampleRate = defaultSampleRate;
  let targetChannels = 1;
  let foundAudio = false;
  for (const item of items || []) {
    if (item?.type === "audio" && Array.isArray(item.channels) && item.channels.length > 0) {
      if (!foundAudio && Number.isFinite(item.sampleRate) && item.sampleRate > 0) {
        targetSampleRate = item.sampleRate;
        foundAudio = true;
      }
      targetChannels = Math.max(targetChannels, item.channels.length);
    }
  }
  const prepared = [];
  let totalFrames = 0;
  for (const item of items || []) {
    if (item?.type === "silence") {
      const frames = Math.max(0, Math.round((Number(item.duration) || 0) * targetSampleRate));
      if (frames > 0) {
        prepared.push({ kind: "silence", frames });
        totalFrames += frames;
      }
      continue;
    }
    if (item?.type === "audio" && Array.isArray(item.channels) && item.channels.length > 0) {
      const srcRate = Number.isFinite(item.sampleRate) && item.sampleRate > 0 ? item.sampleRate : targetSampleRate;
      const resampled = item.channels.map(
        (ch) => srcRate === targetSampleRate ? ch : resampleChannelLinear(ch, srcRate, targetSampleRate)
      );
      const audioFrames = resampled[0]?.length || 0;
      const minFrames = item.minDuration > 0 ? Math.round(item.minDuration * targetSampleRate) : 0;
      const padFrames = Math.max(0, minFrames - audioFrames);
      prepared.push({
        kind: "audio",
        channels: resampled,
        audioFrames,
        padFrames
      });
      totalFrames += audioFrames + padFrames;
    }
  }
  if (totalFrames <= 0) {
    totalFrames = Math.round(0.1 * targetSampleRate);
  }
  const outChannels = Array.from({ length: targetChannels }, () => new Float32Array(totalFrames));
  const maxFadeFrames = Math.max(0, Math.floor(edgeFadeSec * targetSampleRate));
  let writeOffset = 0;
  for (const part of prepared) {
    if (part.kind === "silence") {
      writeOffset += part.frames;
      continue;
    }
    const { channels, audioFrames, padFrames } = part;
    const fadeFrames = Math.min(maxFadeFrames, Math.floor(audioFrames * 0.1));
    for (let ch = 0; ch < targetChannels; ch++) {
      const src = channels[Math.min(ch, channels.length - 1)];
      const dst = outChannels[ch];
      dst.set(src, writeOffset);
      for (let f = 0; f < fadeFrames; f++) {
        const gain = f / fadeFrames;
        dst[writeOffset + f] *= gain;
        dst[writeOffset + audioFrames - 1 - f] *= gain;
      }
    }
    writeOffset += audioFrames + padFrames;
  }
  return {
    channels: outChannels,
    sampleRate: targetSampleRate,
    totalFrames,
    duration: totalFrames / targetSampleRate
  };
}
function encodePcmChannelsToWavArrayBuffer(channels, sampleRate) {
  const numChannels = Math.max(1, channels?.length || 1);
  const frameCount = channels?.[0]?.length || 0;
  const dataByteLength = frameCount * numChannels * 2;
  const totalLength = 44 + dataByteLength;
  const arrayBuffer = new ArrayBuffer(totalLength);
  const view = new DataView(arrayBuffer);
  let pos = 0;
  const setUint16 = (val) => {
    view.setUint16(pos, val, true);
    pos += 2;
  };
  const setUint32 = (val) => {
    view.setUint32(pos, val, true);
    pos += 4;
  };
  setUint32(1179011410);
  setUint32(totalLength - 8);
  setUint32(1163280727);
  setUint32(544501094);
  setUint32(16);
  setUint16(1);
  setUint16(numChannels);
  setUint32(sampleRate);
  setUint32(sampleRate * numChannels * 2);
  setUint16(numChannels * 2);
  setUint16(16);
  setUint32(1635017060);
  setUint32(dataByteLength);
  for (let i = 0; i < frameCount; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const raw = channels[ch][i] || 0;
      const clamped = Math.max(-1, Math.min(1, raw));
      const int16 = (clamped < 0 ? clamped * 32768 : clamped * 32767) | 0;
      view.setInt16(pos, int16, true);
      pos += 2;
    }
  }
  return arrayBuffer;
}
async function decodeAudioBlobToPcm(blob, targetSampleRate = DEFAULT_SAMPLE_RATE) {
  if (!blob) {
    throw new Error("\u65E0\u6CD5\u89E3\u7801\u7A7A\u7684\u97F3\u9891 Blob");
  }
  const rawArrayBuffer = await blob.arrayBuffer();
  const copy = rawArrayBuffer.slice(0);
  const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  let audioBuffer;
  if (OfflineCtx) {
    const ctx = new OfflineCtx(1, 1, targetSampleRate);
    audioBuffer = await ctx.decodeAudioData(copy);
  } else if (AudioCtx) {
    const ctx = new AudioCtx();
    try {
      audioBuffer = await ctx.decodeAudioData(copy);
    } finally {
      try {
        await ctx.close();
      } catch (_) {
      }
    }
  } else {
    throw new Error("\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301 Web Audio API \u89E3\u7801");
  }
  const channels = [];
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    channels.push(new Float32Array(audioBuffer.getChannelData(ch)));
  }
  return {
    channels,
    sampleRate: audioBuffer.sampleRate,
    duration: audioBuffer.duration
  };
}
function throwIfSignalAborted(signal) {
  if (signal?.aborted) {
    const err = new Error("Aborted");
    err.name = "AbortError";
    throw err;
  }
}
function getPreferredSampleRate() {
  const runtimeRate = Number(globalThis?.__ST_IS_AUDIO_SAMPLE_RATE__);
  if (Number.isFinite(runtimeRate) && runtimeRate >= 16e3 && runtimeRate <= 96e3) {
    return runtimeRate;
  }
  return DEFAULT_SAMPLE_RATE;
}
async function synthesizeTimedSpeechAudio(rawText, fetchTtsFn, options = {}) {
  const { signal, sampleRate = getPreferredSampleRate(), createObjectUrl = true } = options;
  const cleanText = stripDirectorComments(rawText);
  const parsed = parseTimedSpeechSegments(cleanText);
  if (!parsed.hasTimingTags) {
    throwIfSignalAborted(signal);
    return await fetchTtsFn(cleanText);
  }
  const segmentPcmCache = /* @__PURE__ */ new Map();
  const resolveSegmentPcm = async (spokenText) => {
    if (segmentPcmCache.has(spokenText)) {
      return segmentPcmCache.get(spokenText);
    }
    throwIfSignalAborted(signal);
    const audio = await fetchTtsFn(spokenText);
    throwIfSignalAborted(signal);
    let blob = audio?.blob;
    if (!blob && audio?.blobUrl) {
      const resp = await fetch(audio.blobUrl);
      blob = await resp.blob();
      throwIfSignalAborted(signal);
    }
    if (!blob) {
      throw new Error(`\u5B9A\u65F6\u7247\u6BB5 TTS \u8FD4\u56DE\u7A7A\u97F3\u9891: "${spokenText}"`);
    }
    const pcm = await decodeAudioBlobToPcm(blob, sampleRate);
    segmentPcmCache.set(spokenText, pcm);
    return pcm;
  };
  const assemblyItems = [];
  for (const seg of parsed.segments) {
    throwIfSignalAborted(signal);
    if (seg.type === "silence") {
      assemblyItems.push({ type: "silence", duration: seg.duration });
    } else if (seg.type === "text") {
      const pcm = await resolveSegmentPcm(seg.text);
      assemblyItems.push({
        type: "audio",
        channels: pcm.channels,
        sampleRate: pcm.sampleRate
      });
    } else if (seg.type === "timed_text") {
      const pcm = await resolveSegmentPcm(seg.text);
      assemblyItems.push({
        type: "audio",
        channels: pcm.channels,
        sampleRate: pcm.sampleRate,
        minDuration: seg.minDuration
      });
    }
  }
  throwIfSignalAborted(signal);
  const assembled = assembleTimedPcmSegments(assemblyItems, { defaultSampleRate: sampleRate });
  const wavArrayBuffer = encodePcmChannelsToWavArrayBuffer(assembled.channels, assembled.sampleRate);
  const wavBlob = new Blob([wavArrayBuffer], { type: "audio/wav" });
  const blobUrl = createObjectUrl ? URL.createObjectURL(wavBlob) : "";
  console.log(
    `[TimedTTS] \u5DF2\u62FC\u63A5\u542B\u5B9A\u65F6\u6807\u8BB0\u6BB5\u843D: ${parsed.segments.length} \u4E2A\u7247\u6BB5 (\u5B9A\u65F6\u8BED\u97F3\xD7${parsed.timedTagCount}, \u7EAF\u9759\u97F3\xD7${parsed.silenceTagCount}), \u6700\u7EC8\u65F6\u957F ${assembled.duration.toFixed(2)}s`
  );
  return {
    blob: wavBlob,
    blobUrl,
    duration: assembled.duration,
    hasTimingTags: true,
    segmentCount: parsed.segments.length,
    timedTagCount: parsed.timedTagCount,
    silenceTagCount: parsed.silenceTagCount
  };
}
export {
  DEFAULT_SAMPLE_RATE, MIN_DURATION_SEC, MAX_DURATION_SEC, EDGE_FADE_SEC,
  hasDirectorComments, stripDirectorComments, findDirectorCommentRanges, hasSpeakableContent,
  parseTimedSpeechSegments, hasTimedSpeechTags, formatTimedSpeechBadge,
  resampleChannelLinear, assembleTimedPcmSegments, encodePcmChannelsToWavArrayBuffer,
  decodeAudioBlobToPcm, synthesizeTimedSpeechAudio,
};
