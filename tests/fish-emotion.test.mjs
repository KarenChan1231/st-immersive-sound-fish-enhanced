import assert from 'node:assert/strict';
import {
    FISH_EXPRESSION_TAG_GROUPS, FISH_SCOPED_TAGS, FISH_MAX_EXPRESSION_TAGS,
    normalizeFishExpressionTag, normalizeFishSpeechText, normalizeFishSpeechParts,
    stripFishExpressionTags, getFishDisplayText, getFishEmotionGuidance, parseFishVoiceEntries,
} from '../utils/fish-emotion.js';
import { configureFishDispatch, initiateFishRequest } from '../utils/fish-dispatch.js';
import {
    FISH_SETTINGS_KEY, FISH_MODELS, FISH_DEFAULT_MODEL, FISH_LATENCY_MODES,
    createFishCacheKey, splitFishText, buildFishRequest, getFishSettings, normalizeFishModel, normalizeFishLatency,
} from '../utils/fish-core.js';

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log('ok', passed, name); }
const balancedTags = text => {
    const stack = [];
    for (const match of text.matchAll(/<(\/?)([A-Za-z]+)>/g)) {
        if (!match[1]) stack.push(match[2]);
        else if (stack.pop() !== match[2]) return false;
    }
    return stack.length === 0;
};

await test('modern vocabulary is exactly the official S3 Pro / Drama 3 cue set', () => {
    assert.deepEqual(FISH_MODELS, ['s3-pro', 'drama-3']);
    assert.equal(FISH_DEFAULT_MODEL, 's3-pro');
    assert.deepEqual(FISH_LATENCY_MODES, ['balanced', 'low']);
    assert.deepEqual(FISH_SCOPED_TAGS, ['whisper', 'emphasis', 'soft', 'fast', 'slow', 'stress', 'forceful']);
    assert.deepEqual(FISH_EXPRESSION_TAG_GROUPS.map(group => group.tags.length), [24, 25, 6, 11, 5]);
    const tags = FISH_EXPRESSION_TAG_GROUPS.flatMap(group => group.tags);
    for (const tag of ['happy', 'calm', 'confident', 'delighted', 'empathetic', 'nostalgic', 'determined', 'in a hurry tone', 'soft tone', 'emphasis', 'laughing', 'crying loudly', 'clear throat', 'panting', 'background laughter', 'long-break']) {
        assert.ok(tags.includes(tag), tag);
    }
    assert.equal(new Set(tags).size, tags.length);
    for (const retired of ['mumbling', 'monotone', 'pitch up', 'singing', 'slight pause', 'laughter', 'cough', 'clears throat']) {
        assert.equal(tags.includes(retired), false, retired);
    }
});

await test('guidance is selected by the active modern model and teaches official annotation syntax', () => {
    const s3 = getFishEmotionGuidance({ model: 's3-pro' });
    const drama = getFishEmotionGuidance('drama-3');
    const free = getFishEmotionGuidance({ model: 's3-pro-free' });
    assert.match(s3, /Fish 对白表演规则｜S3 Pro｜仅 Fish 音声/);
    assert.match(s3, /model=s3-pro/);
    assert.match(drama, /Fish 对白表演规则｜Drama 3｜仅 Fish 音声/);
    assert.match(drama, /model=drama-3/);
    assert.match(free, /Fish 对白表演规则｜S3 Pro｜仅 Fish 音声/);
    assert.match(free, /model=s3-pro/);
    assert.doesNotMatch(free, /model=s3-pro-free|model=totally-custom|mumbling|monotone/);
    assert.match(drama, /\[sad\].*\[whispering\]/);
    for (const guidance of [s3, drama]) {
        assert.match(guidance, /fish_text/);
        assert.match(guidance, /每句 1 个主情绪.*不超过 3 个/);
        assert.match(guidance, /\[break\].*\[long-break\]/s);
        for (const tag of ['happy', 'sarcastic', 'nostalgic', 'resigned', 'in a hurry tone', 'soft tone', 'laughing', 'crying loudly', 'clear throat', 'background laughter', 'long-break']) {
            assert.ok(guidance.includes(`[${tag}]`), tag);
        }
        for (const tag of ['whisper', 'emphasis', 'soft', 'fast', 'slow', 'stress', 'forceful']) {
            assert.ok(guidance.includes(`<${tag}>…</${tag}>`), tag);
        }
        assert.match(guidance, /只包含这句对白原话/);
        assert.match(guidance, /去掉全部标注后必须与原对白逐字一致/);
        assert.match(guidance, /不要把强烈悲痛、惊恐或暴怒一律降成 \[whispering\]/);
        assert.match(guidance, /不自行净化/);
        assert.doesNotMatch(guidance, /<Talk-Emo>|<\/Talk-Emo>|Fish 对话音声 world book/);
    }
    assert.match(s3, /优先选用下面的官方 \[标签\]/);
    assert.match(s3, /简短的英文自然语言/);
    assert.doesNotMatch(s3, /像是|语速渐快/);
    assert.match(drama, /用自然语言/);
    assert.match(drama, /可写英文也可直接用中文/);
    assert.match(drama, /\[像是在强忍着眼泪，却努力笑着\]原话/);
    assert.match(drama, /\[shaky breath\]原话\[sigh\]原话/);
    // Every concrete bracketed example in the model guidance must pass its own validator.
    for (const [model, guidance] of [['s3-pro', s3], ['drama-3', drama]]) {
        for (const match of guidance.matchAll(/\[([^\[\]\r\n]{1,64})\]/g)) {
            if (/^speaker=|^fish_text|^标签$|^break$|^long-break$|^sad$|^whispering$|^angry$|^shouting$|^sobbing$|^crying loudly$|^panting$|^scared$|^soft tone$|^cold and mocking tone$|^trembling voice$|^voice shaking$|^disappointed$|^depressed$|^frustrated$|^screaming$|^nervous$|^satisfied$|^happy$|^delighted$|^surprised$|^laughing$|^chuckling$|^sighing$|^gasping$|^clear throat$|^slightly sad$|^very excited$|^pitch down$|^sad$/.test(match[1])) continue;
            const normalized = normalizeFishExpressionTag(match[1], { model });
            if (!normalized) throw new Error(`guidance example rejected by ${model}: ${match[0]}`);
        }
    }
});

await test('planner annotations survive equivalent Chinese and ASCII punctuation without allowing rewritten speech', () => {
    const original = '“先等一下,我需要确认出口——然后我们马上走!”';
    const planner = '[nervous][whispering]先等一下，我需要确认出口——[break]然后我们马上走！[long-break]';
    const normalized = normalizeFishSpeechText(planner, original, { model: 's3-pro' });
    assert.equal(normalized.accepted, true);
    assert.deepEqual(normalized.tags, ['nervous', 'whispering', 'break', 'long-break']);
    assert.match(normalized.text, /^\[nervous\]\[whispering\]/);
    // 表演标注沿用 planner 的标点，播放器展示仍应是故事原文。
    assert.equal(getFishDisplayText(normalized, original), original);
    for (const changed of [
        '[sad]先等一下，我需要确认入口——然后我们马上走！',
        '[sad]先等一下，我需要确认出口——然后我们马上离开！',
        '[sad]先等一等，我需要确认出口——然后我们马上走！',
    ]) {
        const rejected = normalizeFishSpeechText(changed, original, { model: 's3-pro' });
        assert.equal(rejected.accepted, false, changed);
        assert.equal(rejected.text, original);
    }
});

await test('guidance migrates former free/custom model names to canonical S3 Pro instead of teaching them', () => {
    for (const model of ['s3-pro-free', 'S3-PRO-FREE', 'custom/model']) {
        const guidance = getFishEmotionGuidance({ model });
        assert.match(guidance, /model=s3-pro（|model=s3-pro）/);
        assert.doesNotMatch(guidance, new RegExp(`model=${model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    }
});

await test('bracket normalization prefers official cues and accepts documented natural language per profile', () => {
    for (const official of ['  SAD ', 'In A Hurry Tone', 'Crying Loudly', 'Long-Break', 'Soft Tone']) {
        assert.equal(normalizeFishExpressionTag(official), official.trim().toLowerCase());
    }
    assert.equal(normalizeFishExpressionTag('barely holding it together, forcing a smile', { model: 'drama-3' }), 'barely holding it together, forcing a smile');
    assert.equal(normalizeFishExpressionTag('barely holding it together, forcing a smile', { model: 's3-pro' }), 'barely holding it together, forcing a smile');
    assert.equal(normalizeFishExpressionTag('Trembling voice'), 'Trembling voice');
    assert.equal(normalizeFishExpressionTag('shaky breath', { model: 'drama-3' }), 'shaky breath');
    // Retired tag spellings still work as short natural-language directions; they are not advertisement/canonical vocabulary.
    assert.equal(normalizeFishExpressionTag('crying'), 'crying');
    assert.equal(normalizeFishExpressionTag('Slight Pause'), 'Slight Pause');
    assert.equal(normalizeFishExpressionTag('像是在强忍着眼泪，却努力笑着', { model: 'drama-3' }), '像是在强忍着眼泪，却努力笑着');
    assert.equal(normalizeFishExpressionTag('像是在强忍着眼泪，却努力笑着', { model: 's3-pro' }), '');
    assert.equal(normalizeFishExpressionTag('one two three four five six seven eight nine ten eleven twelve thirteen'), '');
    assert.equal(normalizeFishExpressionTag('情绪', { model: 'drama-3' }), '情绪');
    assert.equal(normalizeFishExpressionTag('情绪'), '');
    assert.equal(normalizeFishExpressionTag('123'), '');
    assert.equal(normalizeFishExpressionTag(''), '');
    assert.equal(normalizeFishExpressionTag(`${'长'.repeat(65)}`, { model: 'drama-3' }), '');
});

await test('official bracket cues and scoped tags are canonicalized while display text stays byte-for-byte original', () => {
    const original = '“我没有怪你…… [注] 我只是想知道，你为什么连告别都不肯说？”';
    const raw = '[SAD][WHISPERING]我没有怪你…… [注] 我只是想知道，<soft>你为什么</soft>[break][crying]连告别都不肯说？';
    const result = normalizeFishSpeechText(raw, original);
    assert.equal(result.accepted, true);
    assert.equal(result.tagged, true);
    assert.equal(result.displayText, original);
    assert.equal(result.text, '[sad][whispering]我没有怪你…… [注] 我只是想知道，<soft>你为什么</soft>[break][crying]连告别都不肯说？');
    assert.deepEqual(result.tags, ['sad', 'whispering', '<soft>', 'break', 'crying']);
    assert.deepEqual(result.scopedTags, ['soft']);
    assert.equal(stripFishExpressionTags(result.text).replace(/\s/g, ''), original.replace(/[“”\s]/g, ''));
    assert.equal(getFishDisplayText({ engine: 'fish', metadata: { originalText: result.displayText }, text: result.text }, result.text), original);
    const adult = '嗯……慢一点……太、太深了……啊啊……别、别停……好奇怪……';
    const adultTagged = '[panting]嗯……慢一点……[scared][voice shaking]太、太深了……[sobbing]啊啊……[slurred, barely audible]别、别停……[whispering]好奇怪……';
    const adultResult = normalizeFishSpeechText(adultTagged, adult);
    assert.equal(adultResult.accepted, true);
    assert.deepEqual(adultResult.tags, ['panting', 'scared', 'voice shaking', 'sobbing', 'slurred, barely audible', 'whispering']);
    assert.equal(getFishDisplayText({ engine: 'fish', text: adult }, adultResult.text), adult);
});

await test('paired scoped tags support nested emphasis and reject orphaned, unknown-to-original or rewritten text', () => {
    const original = '我没事，你走吧。';
    const raw = '<soft><slow>我没事</slow></soft>，<stress>你走吧</stress>。';
    const nested = normalizeFishSpeechText(raw, original);
    assert.equal(nested.accepted, true);
    assert.equal(nested.text, raw);
    assert.deepEqual(nested.scopedTags, ['soft', 'slow', 'stress']);
    assert.deepEqual(nested.tags, ['<soft>', '<slow>', '<stress>']);
    assert.equal(stripFishExpressionTags(nested.text), original);
    for (const malformed of [
        '<soft>我没事，你走吧。', '我没事，你走吧。</soft>', '<soft>我没事，</slow>你走吧。',
        '<sad>我没事，你走吧。</sad>', '<soft>我没事，</soft>走吧。', '<soft>我没事，<slow>你</soft>走吧。</slow>', '[sad]<soft>我</sad>没事，你走吧。',
    ]) {
        const result = normalizeFishSpeechText(malformed, original);
        assert.equal(result.accepted, false, malformed);
        assert.equal(result.text, original, malformed);
    }
    // A valid scope may emphasize only part of the sentence; that is a direction, not a rewrite.
    assert.equal(normalizeFishSpeechText('<soft>我没事，你</soft>走吧。', original).accepted, true);
    // Drama 3 directions in Chinese never deform the spoken words or hint output.
    const zh = normalizeFishSpeechText('[像是在强忍着眼泪，却努力笑着]我没事，你走吧。', original, { model: 'drama-3' });
    assert.equal(zh.accepted, true);
    assert.equal(zh.tags[0], '像是在强忍着眼泪，却努力笑着');
    assert.equal(zh.displayText, original);
    assert.equal(normalizeFishSpeechText('[像是在强忍着眼泪，却努力笑着]我没事，你走吧。', original, { model: 's3-pro' }).accepted, false);
    assert.equal(stripFishExpressionTags(zh.text, { model: 'drama-3' }), original);
    assert.equal(getFishDisplayText({ engine: 'fish', model: 'drama-3', text: zh.text }, zh.text), original);
});

await test('Fish directions stay glued and the technical budget drops excess annotations without changing words', () => {
    const original = '我没事，别担心。';
    const result = normalizeFishSpeechText('[Force a smile]   我没事，<soft>  别担心。</soft>', original);
    assert.equal(result.accepted, true);
    assert.equal(result.text, '[Force a smile]我没事，<soft>  别担心。</soft>');
    const overflow = normalizeFishSpeechText('[ANGRY]'.repeat(11) + '   够了！', '够了！');
    assert.equal(overflow.tags.length, FISH_MAX_EXPRESSION_TAGS);
    assert.equal(overflow.text, '[angry]'.repeat(10) + '够了！');
    assert.equal(overflow.accepted, true);
    const plain = normalizeFishSpeechText('放松一点。', '放松一点。');
    assert.equal(plain.accepted, true);
    assert.equal(plain.tagged, false);
});

await test('wrapped quotes and legacy freeform cues remain safe; rewritten or padded words are rejected', () => {
    assert.equal(normalizeFishSpeechText('"[SAD]你好。"', '“你好。”').text, '[sad]你好。');
    assert.equal(normalizeFishSpeechText('[crying]你好。', '你好。').text, '[crying]你好。');
    assert.equal(normalizeFishSpeechText('[slight pause]你好。', '你好。').text, '[slight pause]你好。');
    for (const bad of ['[sad]你好，再见。', '夏岚：[sad]你好。', '[sad]您好。', '[sad]', '[真实情绪]你好。', '<soft>你好。</soft>坏蛋']) {
        const result = normalizeFishSpeechText(bad, '你好。');
        assert.equal(result.accepted, false, bad);
        assert.equal(result.tagged, false, bad);
        assert.equal(result.text, '你好。', bad);
        assert.deepEqual(result.tags, [], bad);
    }
    for (const value of ['', '  ', null, undefined, 42, '[未知中文标签]台词']) {
        const result = normalizeFishSpeechText(value, '原句。');
        assert.equal(result.text, '原句。');
        assert.equal(result.tagged, false);
        assert.deepEqual(result.tags, []);
    }
    assert.deepEqual(normalizeFishSpeechText(undefined, '').text, '');
});

await test('multi-utterance annotations keep directions and scoped tags with their own utterance', () => {
    const originals = ['“第一句。”', '“第二句！”'];
    const raw = '[SAD]“第一句。” <soft><slow>“第二句！”</slow></soft>';
    const result = normalizeFishSpeechParts(raw, originals, { model: 's3-pro' });
    assert.equal(result[0].accepted, true);
    assert.equal(result[1].accepted, true);
    assert.equal(result[0].text, '[sad]“第一句。”');
    assert.equal(result[1].text, '<soft><slow>“第二句！”</slow></soft>');
    assert.deepEqual(result[0].tags, ['sad']);
    assert.deepEqual(result[1].scopedTags, ['soft', 'slow']);
    assert.equal(result[0].displayText, originals[0]);
    assert.equal(result[1].displayText, originals[1]);

    const cross = normalizeFishSpeechParts('<soft>“第一句。” “第二句！”</soft>', originals);
    assert.ok(cross.every(part => !part.tagged && part.accepted === false));
    assert.deepEqual(cross.map(part => part.text), originals);

    const chinese = normalizeFishSpeechParts('[低声，压着火]“第一句。” [像是在强忍着眼泪，却努力笑着]“第二句！”', originals, { model: 'drama-3' });
    assert.equal(chinese[0].accepted, true);
    assert.equal(chinese[1].accepted, true);
    assert.deepEqual(chinese[0].tags, ['低声，压着火']);
    assert.deepEqual(chinese[1].tags, ['像是在强忍着眼泪，却努力笑着']);
    const wrongModel = normalizeFishSpeechParts('[低声，压着火]“第一句。” [像是在强忍着眼泪，却努力笑着]“第二句！”', originals, { model: 's3-pro' });
    assert.ok(wrongModel.every(part => !part.accepted));

    const original = '够了！';
    const capped = normalizeFishSpeechParts('[angry]'.repeat(11) + '够了！[sad]快走！', ['够了！', '快走！']);
    assert.ok(capped.every(part => part.accepted && part.tags.length <= FISH_MAX_EXPRESSION_TAGS));
    assert.equal(capped[0].tags.length, 10);
    assert.equal(capped[1].text, '[sad]快走！');
    assert.deepEqual(normalizeFishSpeechParts('', [original]), [normalizeFishSpeechText('', original)]);
    assert.deepEqual(normalizeFishSpeechParts('[angry]你好。', ['', null]), []);
});

await test('nested Fish tags remain nested inside their owning VOICE entry; flat parsing is unchanged', () => {
    const attr = /^\s*([a-zA-Z_]+)\s*[:=]\s*(\/(?:\\.|[^/])+\/|.*?(?=\s*,\s*[a-zA-Z_]+\s*[:=]|$))/;
    const parseEntry = entry => {
        const out = {};
        let text = entry.substring(1, entry.length - 1).trim();
        let match;
        while (text.length && (match = text.match(attr))) {
            out[match[1]] = match[2].trim();
            text = text.substring(match[0].length).trim().replace(/^,/, '').trim();
        }
        return out;
    };
    const inner = '[speaker=夏岚,context_texts=压抑的愤怒,fish_text=[angry][shouting]你拿所有人的命去赌！[long-break][angry]还敢把它叫计划？][speaker=守卫,context_texts=疑惑,fish_text=<soft>发生什么了？</soft>]\n[src=旧式配音,context_texts=普通条目]';
    const entries = parseFishVoiceEntries(inner, parseEntry);
    assert.equal(entries.length, 3);
    assert.equal(entries[0].fish_text, '[angry][shouting]你拿所有人的命去赌！[long-break][angry]还敢把它叫计划？');
    assert.equal(entries[1].fish_text, '<soft>发生什么了？</soft>');
    assert.equal(entries[2].src, '旧式配音');
    assert.deepEqual(parseFishVoiceEntries('', parseEntry), []);
});

await test('display defense strips only recognized Fish annotations and prefers saved original text', () => {
    const raw = '[sad][Trembling voice]别走……[slight pause][注: 行李]等一下。';
    assert.equal(stripFishExpressionTags(raw), '别走……[注: 行李]等一下。');
    const fish = { metadata: { engine: 'fish' }, text: raw };
    assert.equal(getFishDisplayText(fish, raw), '别走……[注: 行李]等一下。');
    assert.equal(getFishDisplayText({ metadata: { engine: 'fish', originalText: '原文 [sad] 保留' }, text: raw }, raw), '原文 [sad] 保留');
    assert.equal(getFishDisplayText({ metadata: { engine: 'edge' }, text: raw }, raw), raw);
    assert.equal(getFishDisplayText({ speaker: 'fish:some-voice', text: '[happy]好！<soft>真的</soft>。' }, ''), '好！真的。');
    assert.equal(getFishDisplayText({ metadata: { engine: 'fish', model: 'drama-3' }, text: '[轻声，压着火]好。' }, ''), '好。');
});

await test('only S3 Pro and Drama 3 are request targets; former and custom model names migrate to S3 Pro', () => {
    const base = { voiceId: 'voice-1', speaker: '夏岚', model: 's3-pro', baseUrl: 'https://api.fish.audio', latency: 'balanced' };
    const plain = createFishCacheKey({ ...base, text: '你好。' });
    const sad = createFishCacheKey({ ...base, text: '[sad]你好。' });
    const canonicalAgain = normalizeFishSpeechText('[SAD]你好。', '你好。').text;
    assert.notEqual(plain, sad);
    assert.equal(sad, createFishCacheKey({ ...base, text: canonicalAgain }));
    assert.notEqual(plain, createFishCacheKey({ ...base, model: 'drama-3', text: '你好。' }));
    assert.notEqual(plain, createFishCacheKey({ ...base, latency: 'low', text: '你好。' }));
    assert.equal(createFishCacheKey({ ...base, model: 's3-pro-free', text: '你好。' }), plain);
    // 旧模型名和旧延迟别名先归一到实际发送的 S3 Pro / balanced，再计算缓存键。
    assert.equal(createFishCacheKey({ ...base, model: 's3-pro-free', latency: 'normal', text: '[sad]你好。' }), sad);
    assert.equal(createFishCacheKey({ ...base, model: 'S3-PRO-FREE', latency: 'normal', text: '[sad]你好。' }), sad);
    assert.equal(normalizeFishModel('s3-pro-free'), 's3-pro');
    assert.equal(normalizeFishModel('S3-PRO-FREE'), 's3-pro');
    assert.equal(normalizeFishModel('s2.1-pro-free'), 's3-pro');
    assert.equal(normalizeFishModel('DRAMA-3'), 'drama-3');
    assert.equal(normalizeFishModel('drama_3'), 'drama-3');
    assert.equal(normalizeFishModel('private-gateway-model'), 's3-pro');
    assert.equal(normalizeFishLatency('normal'), 'balanced');
    assert.equal(normalizeFishLatency('LOW'), 'low');
    assert.equal(normalizeFishLatency('anything'), 'balanced');
    assert.deepEqual(
        (({ model, latency }) => ({ model, latency }))(getFishSettings({ [FISH_SETTINGS_KEY]: { model: 's3-pro-free', latency: 'normal' } })),
        { model: 's3-pro', latency: 'balanced' },
    );
});

await test('request builder sends only canonical S3 Pro or Drama 3 and normalized latency', () => {
    const input = { baseUrl: 'https://api.fish.audio', apiKey: 'fixture-text-value', voiceId: 'voice-1', text: '你好。', model: 's3-pro-free', latency: 'normal' };
    const s3 = buildFishRequest(input);
    assert.equal(s3.model, 's3-pro');
    assert.equal(s3.latency, 'balanced');
    assert.equal(s3.options.headers.model, 's3-pro');
    assert.deepEqual(JSON.parse(s3.options.body), { text: '你好。', reference_id: 'voice-1', format: 'mp3', latency: 'balanced' });
    const drama = buildFishRequest({ ...input, model: 'drama-3', latency: 'low' });
    assert.equal(drama.model, 'drama-3');
    assert.equal(drama.options.headers.model, 'drama-3');
    assert.equal(JSON.parse(drama.options.body).latency, 'low');
    const future = buildFishRequest({ ...input, model: 'totally-custom-model' });
    assert.equal(future.model, 's3-pro');
    assert.equal(future.options.headers.model, 's3-pro');
    const custom = buildFishRequest({ ...input, baseUrl: 'https://gateway.example.com', model: 'private-gateway-model', latency: 'normal' });
    assert.equal(custom.model, 's3-pro');
    assert.equal(custom.options.headers.model, 's3-pro');
    assert.equal(custom.latency, 'balanced');
});

await test('long Fish speech keeps bracket directions and reopens paired tags across safe chunk boundaries', () => {
    const original = '甲乙丙丁戊己庚辛壬癸'.repeat(2) + '我没事。';
    const raw = '[sad]甲乙丙丁戊己庚辛壬癸<soft><slow>甲乙丙丁戊己庚辛壬癸我没事。</slow></soft>';
    const normalized = normalizeFishSpeechText(raw, original);
    assert.equal(normalized.accepted, true);
    const limits = [4, 6, 9, 12, 20, 1800, 2000];
    for (const model of ['s3-pro', 'drama-3']) {
        for (const limit of limits) {
            const parts = splitFishText(normalized.text, limit, { model });
            assert.ok(parts.length > 0);
            for (const part of parts) {
                assert.equal(balancedTags(part), true, `unbalanced at ${model}/${limit}: ${part}`);
                assert.ok((part.match(/\[/g) || []).length === (part.match(/\]/g) || []).length, `broken bracket ${model}/${limit}`);
                assert.ok(Array.from(part).length <= Math.max(limit + 30, 65), `overhead too large ${model}/${limit}/${Array.from(part).length}`);
                const plain = stripFishExpressionTags(part, { model });
                const checked = normalizeFishSpeechText(part, plain, { model });
                assert.equal(checked.accepted, true, `invalid chunk ${model}/${limit}: ${part}`);
            }
            assert.equal(parts.map(part => stripFishExpressionTags(part, { model })).join('').replace(/\s/g, ''), original.replace(/\s/g, ''));
        }
    }
    const withDirections = normalizeFishSpeechText('[sad] 第一句。[break][whispering] 第二句……[long-break][crying loudly] 最后一句。', '第一句。第二句……最后一句。');
    for (const limit of [8, 12, 18, 25]) {
        const parts = splitFishText(withDirections.text, limit);
        assert.equal(parts.join(''), withDirections.text);
        assert.ok(parts.every(part => balancedTags(part) && (part.match(/\[/g) || []).length === (part.match(/\]/g) || []).length));
    }
    const chinese = normalizeFishSpeechText('[像是在强忍着眼泪，却努力笑着]这句话需要中文导演提示。', '这句话需要中文导演提示。', { model: 'drama-3' });
    const dramaParts = splitFishText(chinese.text, 9, { model: 'drama-3' });
    assert.ok(dramaParts.length > 1);
    assert.ok(dramaParts[0].startsWith('[像是在强忍着眼泪，却努力笑着]'));
    for (const part of dramaParts) {
        assert.equal(normalizeFishSpeechText(part, stripFishExpressionTags(part, { model: 'drama-3' }), { model: 'drama-3' }).accepted, true);
    }
    for (const plain of ['第一句。第二句……第三句！', 'There is no tag here. Just ordinary speech!', '短句']) {
        assert.equal(splitFishText(plain, 12).join('').replace(/\s/g, ''), plain.replace(/\s/g, ''));
    }
});

await test('Fish dispatch sends official annotated speech only to the API and keeps display/regeneration consistent', async () => {
    const items = new Map();
    const runtime = model => ({
        addOrUpdateTtsItem(key, patch) {
            const merged = { ...(items.get(key) || {}), ...patch };
            items.set(key, merged);
            return merged;
        },
        getTtsItem: key => items.get(key),
        getExtensionSettings: () => ({ [FISH_SETTINGS_KEY]: { baseUrl: 'https://api.fish.audio', model, savedApiKey: 'fixture-text-value', defaultVoice: 'voice-unit', latency: 'low' } }),
        getFishLatency: () => 'low',
        getFishTimeoutMs: () => 5000,
    });
    configureFishDispatch(runtime('s3-pro'));
    const requests = [];
    const realFetch = globalThis.fetch;
    const realCreate = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:fish-unit-test';
    globalThis.fetch = async (url, options) => {
        requests.push({ url, headers: options.headers, body: JSON.parse(options.body) });
        return new Response(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    };
    try {
        const original = '“我没有怪你……我只是想知道，[注]你为什么连告别都不肯说？”';
        const normalized = normalizeFishSpeechText('[SAD][whispering]我没有怪你……[break]我只是想知道，[注]<soft>你为什么</soft>[crying]连告别都不肯说？', original);
        assert.equal(normalized.accepted, true);
        const tagged = normalized.text;
        const first = await initiateFishRequest({
            cacheKey: createFishCacheKey({ text: tagged, voiceId: 'voice-unit', speaker: '夏岚', model: 's3-pro', latency: 'low' }),
            text: original, speechText: tagged, context_texts: '克制而受伤', speaker: '夏岚', voiceId: 'voice-unit',
            metadata: { engine: 'fish', voiceSource: 'default', voiceTier: '' },
        });
        assert.equal(requests.length, 1);
        assert.equal(requests[0].body.text, tagged);
        assert.equal(requests[0].body.reference_id, 'voice-unit');
        assert.equal(requests[0].body.latency, 'low');
        assert.equal(requests[0].headers.model, 's3-pro');
        assert.equal(requests[0].headers.Authorization, 'Bearer fixture-text-value');
        assert.equal(first.status, 'success');
        assert.equal(first.text, original);
        assert.equal(first.metadata.originalText, original);
        assert.equal(first.metadata.speechText, tagged);
        assert.equal(first.metadata.model, 's3-pro');
        assert.equal(first.metadata.latency, 'low');
        assert.deepEqual(first.metadata.expressionTags, ['sad', 'whispering', 'break', '<soft>', 'crying']);
        assert.equal(first.metadata.context_texts, '克制而受伤');
        assert.equal(getFishDisplayText(first, first.text), original);

        const regenerated = await initiateFishRequest({ ...first, metadata: { ...first.metadata }, voiceId: 'voice-unit', force: true });
        assert.equal(requests.length, 2);
        assert.equal(requests[1].body.text, tagged);
        assert.equal(regenerated.text, original);

        const edited = await initiateFishRequest({ cacheKey: 'edited-cache-key', text: '一句修改后的新原句。', speaker: '夏岚', voiceId: 'voice-unit', force: true, metadata: { ...first.metadata } });
        assert.equal(requests.length, 3);
        assert.equal(requests[2].body.text, '一句修改后的新原句。');
        assert.equal(edited.text, '一句修改后的新原句。');
        assert.equal(edited.metadata.expressionTagged, false);

        const rejected = await initiateFishRequest({ cacheKey: 'rejected-cache-key', text: '原句。', speechText: '[sad]被模型改写的句子。', speaker: '夏岚', voiceId: 'voice-unit', force: true });
        assert.equal(requests.length, 4);
        assert.equal(requests[3].body.text, '原句。');
        assert.equal(rejected.text, '原句。');
        assert.equal(rejected.metadata.expressionTagged, false);

        // Only the explicit preview override may change the spoken words. It
        // still gets the same official-format normalization before reaching Fish.
        const rewritten = normalizeFishSpeechText('[SAD] 人工作弊也改不回去。', '原句。', { allowRewrite: true });
        assert.equal(rewritten.accepted, true);
        assert.equal(rewritten.text, '[sad]人工作弊也改不回去。');
        assert.equal(normalizeFishSpeechText('[SAD] 人工作弊也改不回去。', '原句。').accepted, false);
        assert.equal(normalizeFishSpeechText('<soft>未闭合', '原句。', { allowRewrite: true }).accepted, false);

        const manual = await initiateFishRequest({
            cacheKey: 'manual-preview-cache-key',
            text: original,
            speechTextOverride: '[SAD][whispering]<stress>人工改写</stress>，只预览这一版。',
            allowSpeechRewrite: true,
            speaker: '夏岚', voiceId: 'voice-unit', force: true,
            metadata: { ...first.metadata },
        });
        assert.equal(requests.length, 5);
        assert.equal(requests[4].body.text, '[sad][whispering]<stress>人工改写</stress>，只预览这一版。');
        assert.equal(manual.text, original);
        assert.equal(manual.metadata.originalText, original);
        assert.equal(manual.metadata.speechText, requests[4].body.text);
        assert.equal(getFishDisplayText(manual, manual.text), original);

        const spoofed = await initiateFishRequest({
            cacheKey: 'planner-rewrite-must-fallback',
            text: '原句。',
            speechText: '[sad]模型仍不能偷改台词。',
            allowSpeechRewrite: false,
            speaker: '夏岚', voiceId: 'voice-unit', force: true,
            metadata: { ...first.metadata, allowSpeechRewrite: true },
        });
        assert.equal(requests.length, 6);
        assert.equal(requests[5].body.text, '原句。');
        assert.equal(spoofed.metadata.expressionTagged, false);

        configureFishDispatch(runtime('drama-3'));
        const dramaText = '[轻声，冷冷地，压着火]原句。<stress>重点</stress>';
        const drama = await initiateFishRequest({ cacheKey: 'drama-cache-key', text: '原句。重点', speechText: '[轻声，冷冷地，压着火]原句。<stress>重点</stress>', speaker: '夏岚', voiceId: 'voice-unit', force: true });
        assert.equal(requests.length, 7);
        assert.equal(requests[6].headers.model, 'drama-3');
        assert.equal(requests[6].body.text, dramaText);
        assert.equal(drama.metadata.model, 'drama-3');
        assert.deepEqual(drama.metadata.expressionTags, ['轻声，冷冷地，压着火', '<stress>']);
    } finally {
        globalThis.fetch = realFetch;
        URL.createObjectURL = realCreate;
    }
});

console.log(`\nPASS ${passed} tests`);
