import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const bundle = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

test('v4 uses the fork Fish core and playback planning identity', () => {
  assert.match(bundle, /initiateFishRequest as __fishDialogueRequest, configureFishDispatch as __configureFishDispatch/);
  assert.match(bundle, /cacheKey: __forkCreateFishCacheKey\(\{ text: music\.context, contextTexts, voiceId: forkResolution\.voiceId, speaker: forkResolution\.speaker \|\| "", \.\.\.__forkGetFishSettings\(__forkExtensionSettings\) \}\)/);
  assert.doesNotMatch(bundle, /cacheKey: generateFishCacheKey\(music\.context/);
  assert.match(bundle, /enqueueTtsRequest\(Promise\.resolve\(\)\.then\(\(\) => __fishDialogueRequest\(requestData2\)\), requestData2\.metadata, music\.context\)/);
});

test('v4 Fish previews use fork bindings and force a real regeneration', () => {
  assert.match(bundle, /function resolveFishVoiceId\(speakerName, item, isNarration = false\) \{[\s\S]*?__forkResolveFishVoice\(__forkExtensionSettings/);
  assert.match(bundle, /force: true, metadata: \{ \.\.\.metadata, engine: provider, voiceId, isNarration: narration \}/);
  assert.doesNotMatch(bundle, /speakers = listAllSpeakers4\(\);/);
  assert.doesNotMatch(bundle, /provider === "fish" \? listAllSpeakers4\(\)/);
});

test('v4 Fish prompts include fork speakers and expressive guidance even when no voice is bound', () => {
  assert.match(bundle, /if \(speakers && speakers\.length > 0 \|\| isFish\)/);
  assert.match(bundle, /const includeSpeaker = isEdge \|\| isNimo \|\| isFish \|\| characterMatchingProfile/);
  assert.match(bundle, /__forkFishUnboundGuidance\(__forkExtensionSettings\)/);
  assert.match(bundle, /__forkFishEmotionGuidance\(forkFishSettings\)/);
});

test('v4 narration Fish bypasses the legacy root and uses fork synthesis', () => {
  assert.match(bundle, /__forkSynthesizeFishAudio\(\{[\s\S]*?voiceId: forkVoice\.voiceId, latency: forkShared\.latency, text: text2/);
  assert.doesNotMatch(bundle, /const fh = opts\.fish \|\|/);
  assert.doesNotMatch(bundle, /const fhRoot = getRoot4\(\)/);
});

// Executable regression for the timing decoder used by the fork's Fish queue.
// The imported helper is the upstream file copied verbatim into this worktree.
test('upstream timed TTS parser is loadable alongside fork Fish', async () => {
  const timed = await import('../utils/author-v4/timed-tts.js');
  assert.equal(typeof timed.hasTimedSpeechTags, 'function');
  assert.equal(typeof timed.synthesizeTimedSpeechAudio, 'function');
});
