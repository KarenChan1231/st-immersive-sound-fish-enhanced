/**
 * Fish-only expressive delivery for immersive-sound dialogue.
 *
 * Modern Fish profiles (S3 Pro and Drama 3) accept natural-language directions
 * in square brackets and seven paired scoped delivery tags. The planner writes
 * those annotations into a dedicated VOICE attribute (`fish_text`); the story
 * and every other TTS provider remain untouched.
 *
 * Official references:
 * https://docs.fish.audio/developer-guide/core-features/emotions
 * https://docs.fish.audio/features/text-to-speech/drama-3
 * https://docs.fish.audio/developer-guide/models-pricing/models/s3-pro
 */

/** Official Fish cue vocabulary for the modern S3 Pro / Drama 3 API. */
export const FISH_EXPRESSION_TAG_GROUPS = Object.freeze([
    {
        name: '基础情绪',
        tags: Object.freeze(['happy', 'sad', 'angry', 'excited', 'calm', 'nervous', 'confident', 'surprised',
            'satisfied', 'delighted', 'scared', 'worried', 'upset', 'frustrated', 'depressed', 'empathetic',
            'embarrassed', 'disgusted', 'moved', 'proud', 'relaxed', 'grateful', 'curious', 'sarcastic']),
    },
    {
        name: '细分情绪',
        tags: Object.freeze(['disdainful', 'unhappy', 'anxious', 'hysterical', 'indifferent', 'uncertain', 'doubtful',
            'confused', 'disappointed', 'regretful', 'guilty', 'ashamed', 'jealous', 'envious', 'hopeful', 'optimistic',
            'pessimistic', 'nostalgic', 'lonely', 'bored', 'contemptuous', 'sympathetic', 'compassionate',
            'determined', 'resigned']),
    },
    {
        name: '语气与强度',
        tags: Object.freeze(['in a hurry tone', 'shouting', 'screaming', 'whispering', 'soft tone', 'emphasis']),
    },
    {
        name: '声音效果',
        tags: Object.freeze(['laughing', 'chuckling', 'sobbing', 'crying loudly', 'sighing', 'groaning', 'panting',
            'gasping', 'yawning', 'snoring', 'clear throat']),
    },
    {
        name: '场景声与停顿',
        tags: Object.freeze(['audience laughing', 'background laughter', 'crowd laughing', 'break', 'long-break']),
    },
]);

/** Paired tags supported by both S3 Pro and Drama 3. These change only the wrapped words. */
export const FISH_SCOPED_TAGS = Object.freeze(['whisper', 'emphasis', 'soft', 'fast', 'slow', 'stress', 'forceful']);

/** Technical ceiling per synthesized utterance; the prompt recommends at most one main emotion per sentence. */
export const FISH_MAX_EXPRESSION_TAGS = 10;
/** A natural-language direction is a short phrase, e.g. the official seven-word Drama 3 example. */
export const FISH_MAX_FREEFORM_TAG_WORDS = 12;
export const FISH_MAX_DIRECTION_WORDS = FISH_MAX_FREEFORM_TAG_WORDS;
export const FISH_MAX_DIRECTION_CHARS = 64;
const MAX_TAG_CONTENT_CHARS = FISH_MAX_DIRECTION_CHARS;
const CANONICAL_TAGS = new Set(FISH_EXPRESSION_TAG_GROUPS.flatMap(group => group.tags));
const SCOPED_TAGS = new Set(FISH_SCOPED_TAGS);
// Latin directions are accepted by both profiles. Drama 3 additionally
// documents directions in the reader's own language (including Chinese).
const LATIN_DIRECTION = /^[\p{Script=Latin}\p{M}][\p{Script=Latin}\p{M}\p{N}'’,\- ]*$/u;
const ANY_LANGUAGE_DIRECTION = /^[\p{L}\p{M}][\p{L}\p{M}\p{N}'’,\-，、 ]*$/u;
// Brackets inside one utterance; paired tags are matched separately below.
const INLINE_TAG = /\[([^\[\]\r\n]{1,64})\]/g;
const ANNOTATION = /\[([^\[\]\r\n]{1,64})\]|<(\/?)([A-Za-z]+)>/g;
const OUTER_QUOTES = [['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』']];

/**
 * Extract the top-level `[attribute=value, ...]` entries inside <VOICE>.
 * Unlike a flat regex, this keeps inline Fish tags nested in `fish_text`
 * attached to their owning VOICE entry. Flat entries keep their old spans.
 *
 * @param {string} inner text between <VOICE> and </VOICE>
 * @param {(entry:string)=>object} parseEntry existing attribute parser
 * @returns {object[]}
 */
export function parseFishVoiceEntries(inner, parseEntry) {
    if (typeof inner !== 'string' || !inner || typeof parseEntry !== 'function') return [];
    const entries = [];
    let depth = 0;
    let start = -1;
    for (let index = 0; index < inner.length; index++) {
        const char = inner[index];
        if (char === '[') {
            if (depth === 0) start = index;
            depth++;
        } else if (char === ']' && depth > 0) {
            depth--;
            if (depth === 0 && start >= 0) {
                entries.push(parseEntry(inner.slice(start, index + 1)));
                start = -1;
            }
        }
    }
    if (depth !== 0) console.warn('[Fish] 忽略未闭合的 VOICE 配置片段');
    return entries;
}

function collapseSpace(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function fishModel(options) {
    const raw = typeof options === 'string' ? options : options?.model;
    return String(raw ?? '').trim().toLowerCase() === 'drama-3' ? 'drama-3' : 's3-pro';
}

/**
 * Normalize one inline square-bracket direction.
 * - Official cues are canonical lowercase.
 * - Short natural-language descriptions keep their wording/case.
 * - Drama 3 also accepts equivalent directions written in Chinese.
 * Anything else is ordinary bracketed text and remains spoken.
 */
export function normalizeFishExpressionTag(content, options = {}) {
    const text = collapseSpace(content);
    if (!text || Array.from(text).length > MAX_TAG_CONTENT_CHARS) return '';
    const lower = text.toLowerCase();
    if (CANONICAL_TAGS.has(lower)) return lower;
    const words = text.split(' ').filter(Boolean);
    if (!words.length || words.length > FISH_MAX_DIRECTION_WORDS) return '';
    const pattern = fishModel(options) === 'drama-3' ? ANY_LANGUAGE_DIRECTION : LATIN_DIRECTION;
    return pattern.test(text) ? text : '';
}

/**
 * Tokenize recognized Fish annotations while retaining literal brackets.
 * `plain` is the spoken text with all recognized annotations removed. The
 * token stream lets multi-utterance normalization keep paired tags attached
 * to the right utterance.
 */
function scanFishAnnotations(source, options = {}) {
    const raw = typeof source === 'string' ? source : '';
    const maxTags = Math.max(0, Number.isInteger(options.maxTags) ? options.maxTags : FISH_MAX_EXPRESSION_TAGS);
    const literalBrackets = options.literalBrackets instanceof Set ? options.literalBrackets : null;
    const tags = [];
    const scopedTags = [];
    const tokens = [];
    const stack = [];
    let text = '';
    let plain = '';
    let last = 0;
    let afterTag = false;
    let balanced = true;
    ANNOTATION.lastIndex = 0;
    for (const match of raw.matchAll(ANNOTATION)) {
        const before = raw.slice(last, match.index);
        if (match[1] !== undefined) {
            if (literalBrackets?.has(match[0]) || !normalizeFishExpressionTag(match[1], options)) continue;
            const tag = normalizeFishExpressionTag(match[1], options);
            plain += before;
            let beforeText = before;
            if (afterTag) {
                // A cue modifies the following words; canonicalize optional
                // formatting spaces between the cue and its target away.
                beforeText = beforeText.replace(/^[ \t]+/, '');
                if (beforeText) afterTag = false;
            }
            text += beforeText;
            if (beforeText) tokens.push({ type: 'text', value: beforeText });
            if (tags.length < maxTags) {
                const value = `[${tag}]`;
                text += value;
                tags.push(tag);
                tokens.push({ type: 'direction', name: tag, value });
                afterTag = true;
            }
        } else {
            const name = match[3].toLowerCase();
            if (!SCOPED_TAGS.has(name)) continue; // Unknown angle markup is literal spoken text.
            const closing = match[2] === '/';
            plain += before;
            let beforeText = before;
            if (afterTag) {
                beforeText = beforeText.replace(/^[ \t]+/, '');
                if (beforeText) afterTag = false;
            }
            text += beforeText;
            if (beforeText) tokens.push({ type: 'text', value: beforeText });
            if (!closing) {
                const keep = tags.length < maxTags;
                stack.push({ name, keep });
                if (keep) {
                    const value = `<${name}>`;
                    tags.push(`<${name}>`);
                    scopedTags.push(name);
                    text += value;
                    tokens.push({ type: 'open', name, value });
                }
            } else {
                const opened = stack.pop();
                if (!opened || opened.name !== name) {
                    balanced = false;
                } else if (opened.keep) {
                    const value = `</${name}>`;
                    text += value;
                    tokens.push({ type: 'close', name, value });
                }
            }
            afterTag = false;
        }
        last = match.index + match[0].length;
    }
    let tail = raw.slice(last);
    if (afterTag) tail = tail.replace(/^[ \t]+/, '');
    text += tail;
    plain += tail;
    if (tail) tokens.push({ type: 'text', value: tail });
    if (stack.length) balanced = false;
    return { text, plain, tags, scopedTags, tokens, balanced };
}

/** Remove recognized Fish delivery annotations; ordinary bracketed words stay intact. */
export function stripFishExpressionTags(text, options = {}) {
    return scanFishAnnotations(text, options).plain;
}

/** True only for items synthesized by the Fish provider (including restored caches). */
export function isFishSpeechSegment(segment) {
    return Boolean(segment && typeof segment === 'object'
        && (segment.engine === 'fish' || segment.metadata?.engine === 'fish'
            || /^fish:/i.test(String(segment.speaker || segment.metadata?.speaker || ''))));
}

/** Display text for the lyrics player. Non-Fish lines pass through unchanged. */
export function getFishDisplayText(segment, fallbackText = '') {
    const fallback = typeof fallbackText === 'string' ? fallbackText : '';
    if (!isFishSpeechSegment(segment)) return fallback;
    const originals = [segment.displayText, segment.metadata?.displayText, segment.metadata?.originalText, segment.originalText];
    for (const candidate of originals) {
        if (typeof candidate === 'string' && candidate.trim()) return candidate;
    }
    const raw = typeof segment.text === 'string' && segment.text ? segment.text : fallback;
    const model = segment.metadata?.model || segment.model || segment.voiceModel || 's3-pro';
    return stripFishExpressionTags(raw, { model }).trim() || raw;
}

function stripOuterQuotes(value) {
    let text = value.trim();
    for (;;) {
        const pair = OUTER_QUOTES.find(([open, close]) => text.length >= 2 && text.startsWith(open) && text.endsWith(close));
        if (!pair) return text;
        // Do not remove quotes that belong to separate quoted spans.
        const inner = text.slice(pair[0].length, -pair[1].length);
        if (inner.includes(pair[0]) && inner.includes(pair[1])) return text;
        text = inner.trim();
    }
}

/** Compare the words a model copied against the real message, ignoring formatting only. */
function comparableSpeech(value) {
    // Fish 的表演标注可能由另一轮模型生成，句号、逗号、引号或省略号
    // 在原句中可能是中文标点、在标注中变成 ASCII 标点。它们不影响朗读
    // 内容，不能因此丢掉整句情绪；只比较实际发声的字母、数字与组合记号，
    // 标点仍保留在最终发送给 Fish 的标注文本中。
    return String(value ?? '')
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}\p{M}]/gu, '');
}

function literalBracketSet(text) {
    return new Set(typeof text === 'string' ? (text.match(INLINE_TAG) || []) : []);
}

/**
 * Build the Fish request text from the planner's dedicated `fish_text` value.
 * The spoken words must equal the original dialogue modulo whitespace,
 * wrapping quotes and ellipsis style. Official bracket directions and paired
 * scoped tags are allowed; rewritten/truncated/hallucinated planner output is
 * rejected and the original dialogue is sent without annotations.
 * `allowRewrite` is reserved for an explicit human edit in audio preview:
 * annotations are still validated, but the edited words are kept.
 *
 * @param {unknown} rawTagged value of the VOICE attribute `fish_text`
 * @param {string} originalText original dialogue from the message (display text)
 * @param {{model?:string, allowRewrite?:boolean}} [options] selected Fish model; allowRewrite is only for manual preview edits
 * @returns {{text:string, displayText:string, tags:string[], scopedTags:string[], tagged:boolean, accepted:boolean}}
 */
export function normalizeFishSpeechText(rawTagged, originalText = '', options = {}) {
    const actualOptions = typeof options === 'string' ? { model: options } : (options || {});
    const original = typeof originalText === 'string' ? originalText : '';
    const rejected = { text: original, displayText: original, tags: [], scopedTags: [], tagged: false, accepted: false };
    if (typeof rawTagged !== 'string' || !rawTagged.trim() || !original.trim()) return rejected;
    let raw = rawTagged.replace(/[\r\n]+/g, ' ').replace(/\t/g, ' ').trim();
    raw = stripOuterQuotes(raw);
    // Models occasionally mirror XML/JSON escaping around inner quotes.
    raw = raw.replace(/\\"/g, '"').replace(/\\'/g, "'");
    if (!raw || raw.length > 2600) return rejected;
    const scanned = scanFishAnnotations(raw, { ...actualOptions, literalBrackets: literalBracketSet(original) });
    if (!scanned.balanced) return rejected;
    if (actualOptions.allowRewrite !== true
        && comparableSpeech(scanned.plain) !== comparableSpeech(original)) return rejected;
    const text = scanned.text.trim();
    if (!text) return rejected;
    return {
        text, displayText: original, tags: scanned.tags, scopedTags: scanned.scopedTags,
        tagged: scanned.tags.length > 0, accepted: true,
    };
}

/**
 * Normalize Fish annotations for several utterances extracted from one VOICE
 * context. Directions are assigned to the utterance they modify; a scoped tag
 * must stay inside one utterance (a cross-utterance scope falls back safely).
 * If annotations cannot be matched unambiguously, every line falls back to
 * its original, unannotated speech.
 *
 * @param {unknown} rawTagged value of the VOICE attribute `fish_text`
 * @param {string[]} originalTexts clean, separate spoken utterances
 * @param {{model?:string}} [options] selected modern Fish model
 */
export function normalizeFishSpeechParts(rawTagged, originalTexts = [], options = {}) {
    const actualOptions = typeof options === 'string' ? { model: options } : (options || {});
    const originals = Array.isArray(originalTexts)
        ? originalTexts.filter(text => typeof text === 'string' && text.trim())
        : [];
    const plainFallback = () => originals.map(original => normalizeFishSpeechText('', original, actualOptions));
    if (!originals.length || typeof rawTagged !== 'string' || !rawTagged.trim()) return plainFallback();
    if (originals.length === 1) return [normalizeFishSpeechText(rawTagged, originals[0], actualOptions)];

    const speechLetters = value => comparableSpeech(String(value ?? ''))
        .toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    let raw = rawTagged.replace(/[\r\n]+/g, ' ').replace(/\t/g, ' ').trim();
    raw = stripOuterQuotes(raw).replace(/\\"/g, '"').replace(/\\'/g, "'");
    if (!raw || raw.length > 2600) return plainFallback();
    const literals = new Set();
    for (const original of originals) for (const literal of literalBracketSet(original)) literals.add(literal);
    const scanned = scanFishAnnotations(raw, {
        ...actualOptions, maxTags: FISH_MAX_EXPRESSION_TAGS * originals.length, literalBrackets: literals,
    });
    if (!scanned.balanced) return plainFallback();
    const targets = originals.map(original => speechLetters(original));
    if (targets.some(key => !key) || targets.join('') !== speechLetters(scanned.plain)) return plainFallback();

    const ends = [];
    let total = 0;
    for (const target of targets) { total += target.length; ends.push(total); }
    const partContainingNext = offset => {
        const index = ends.findIndex(end => offset < end);
        return index < 0 ? targets.length - 1 : index;
    };
    const partContainingPrevious = offset => {
        if (offset <= 0) return 0;
        const index = ends.findIndex(end => offset <= end);
        return index < 0 ? targets.length - 1 : index;
    };

    const buffers = [''];
    const scopes = [];
    let part = 0;
    let seen = 0;
    let matched = '';
    let completed = false;
    let pending = '';
    for (const token of scanned.tokens) {
        if (token.type !== 'text') {
            let owner;
            if (token.type === 'close') owner = partContainingPrevious(seen);
            else owner = partContainingNext(seen);
            if (token.type === 'open') scopes.push({ name: token.name, owner });
            if (token.type === 'close') {
                const opened = scopes.pop();
                if (!opened || opened.name !== token.name || opened.owner !== owner) return plainFallback();
            }
            if (completed && part < targets.length - 1 && owner > part) pending += token.value;
            else buffers[owner] += token.value;
            continue;
        }
        const value = token.value;
        const piece = speechLetters(value);
        if (piece) {
            if (completed) {
                if (part + 1 >= targets.length) return plainFallback();
                part += 1;
                buffers[part] = pending;
                pending = '';
                matched = '';
                completed = false;
            }
            matched += piece;
            if (!targets[part].startsWith(matched)) return plainFallback();
            buffers[part] += value;
            seen += piece.length;
            if (matched === targets[part]) completed = true;
        } else if (completed && part < targets.length - 1
            && (/^\s*$/u.test(value) || /^\s*[“‘「『«]$/u.test(value))) {
            // Whitespace and a new opening quote precede the next utterance;
            // sentence punctuation and closing quotes stay with this one.
            pending += value;
        } else {
            buffers[part] += value;
        }
    }
    if (!completed || part !== targets.length - 1 || scopes.length) return plainFallback();
    const results = originals.map((original, index) => normalizeFishSpeechText(buffers[index].trim(), original, actualOptions));
    if (results.some(result => !result.accepted)) return plainFallback();
    return results;
}

/** Select the rule profile: Drama 3 uses its own guidance; S3 Pro and its variants share the S3 Pro rules. */
function guidanceModel(value) {
    const raw = typeof value === 'string' ? value : value?.model;
    return String(raw ?? '').trim().toLowerCase() === 'drama-3' ? 'drama-3' : 's3-pro';
}

/**
 * Fish-only prompt supplement, tailored to the selected modern profile.
 * Appended after the bound-voice list so other providers never see it.
 */
export function getFishEmotionGuidance(modelOrSettings = {}) {
    const model = guidanceModel(modelOrSettings);
    const isDrama = model === 'drama-3';
    // 提示词与请求使用同一个规范模型名；旧名和自填名不得把已弃用的
    // profile 名称带回给模型（例如后台已迁移到 s3-pro，提示里仍是 free）。
    const configuredModel = model;
    const vocabulary = FISH_EXPRESSION_TAG_GROUPS
        .map(group => `${group.name}：${group.tags.map(tag => `[${tag}]`).join('')}`).join('；');
    const scoped = FISH_SCOPED_TAGS.map(tag => `<${tag}>…</${tag}>`).join('、');
    const profile = isDrama
        ? `当前模型是 Fish Drama 3（model=drama-3）。把它当作需要你现场指导的演员：方括号里的 direction 用自然语言写在它要影响的话之前，像给演员的简短表演提示，可写英文也可直接用中文描述情绪、意图、语速、气息或说话对象。例如 [像是在强忍着眼泪，却努力笑着]原话；[语速渐快，强装镇定]原话；[barely holding it together, forcing a smile]原话。需要叹气、发抖的呼吸、短促笑声或停顿时，把简短提示放在发生处，例如 [shaky breath]原话[sigh]原话；也可优先用稳定的官方英文标签。复杂、细腻或混合的情绪用简短自然语言最合适，别写成长段小说或重复描述剧情。`
        : `当前模型属于 Fish S3 Pro 系列（model=${configuredModel}）。优先选用下面的官方 [标签] 保证发声稳定、吐字清楚；官方集合没有精确描述时，也可以写简短的英文自然语言 direction，例如 [trembling voice]、[cold and mocking tone]、[a tired and numb tone]。自然语言提示同样放在作用点之前，短而具体，每次只表达一个主要意图。`;
    return `
【Fish 对白表演规则｜${model === 'drama-3' ? 'Drama 3' : 'S3 Pro'}｜仅 Fish 音声】
只为会交给 Fish 合成的 VOICE 对白添加表演标注，帮助角色自然、准确地演绎中文对白；不要改变正文、说话人、其他字段或通用格式，也不要输出模型名或 API 参数。
1. 在该 VOICE 的同一个方括号配置里增加 fish_text，放在最后。fish_text 只包含这句对白原话，不增删改写、不添加旁白或说话人姓名；官方方括号标注和成对标签插入原话中。**必须沿用完整 VOICE 模板：原配置里的 speaker、context_texts、ir_description、special_effects、spatial、loop、at 等通用字段一个都不能省，也不能另写一个只有 speaker/context_texts 的简写标签。** 例如原模板是 [speaker=角色名,context_texts=原有内容,ir_description=原有混响,special_effects=原有特效,spatial=原有空间,loop=false,at=S02]，则只把它写成 [speaker=角色名,context_texts=原有内容,ir_description=原有混响,special_effects=原有特效,spatial=原有空间,loop=false,at=S02,fish_text=[sad][whispering]原话……<soft>这几个字轻一点</soft>原话……]（若上方规则要求未绑定角色加 voice_tier，也保留该字段）。参数值仍须按原模板的合法选项填写，不可照抄“原有……”占位文字。
2. ${profile}
3. 官方情绪、语气与声音效果标签（英文照抄，放方括号里）：${vocabulary}。官方标签已区分强度：例如 [disappointed] 偏失望、[sad] 普通难过、[depressed] 很深沉的绝望；[frustrated] 偏挫败恼火、[angry] 愤怒、[screaming] 惊恐或失控的尖叫；[nervous] 紧张、[scared] 害怕；[satisfied] 满意、[happy] 开心、[delighted] 非常欣喜；[surprised] 惊讶。需要微调时可用 [slightly sad]、[very excited]、[barely holding back tears] 之类简短方向；不要同句堆叠互相冲突的情绪。
4. 句首或作用词前放一个主要情绪，通常每句 1 个主情绪，一句内叠加不超过 3 个情绪/语气标签；一段话有多句时，只在真正转折或需要声音效果的地方再标。声音效果与情绪分开：[laughing] 是笑、[chuckling] 是轻笑、[sobbing] 是抽泣、[crying loudly] 是明显大哭、[sighing] 是叹气、[panting] 是喘息、[gasping] 是倒吸气、[clear throat] 是清嗓；这些不是普通情绪的替代词。只在原文确有哭泣、笑、喘息、叹气、咳嗽或惊恐发声依据时使用，绝不凭空加戏。
5. 停顿写在需要停的地方：短停顿 [break]，明显、有情绪重量的停顿 [long-break]；不要每个逗号或句号都塞停顿，也不要把停顿标签插进英文单词中间。
6. 局部强调可用与 S3 Pro、Drama 3 都兼容的成对标签：${scoped}。例如“我没事，<soft>你走吧</soft>。”只改变被包住的原词，标签必须成对、不可跨两句；强调某个词可写 <stress>重点词</stress> 或 <emphasis>重点词</emphasis>；成对标签不要嵌套进方括号标注内部，不要发明 <sad> 之类标签，也不要使用圆括号 (sad) 这种已淘汰写法。不加方括号的普通正文不需要标注。
7. 先判断角色实际怎么发声，再决定是否标注。只有角色刻意压低音量、耳语、怕被听见或虚弱到只剩气声时才用 [whispering]/<whisper>；普通难过、委屈、紧张、告白、安慰或撒娇不等于耳语。压着哭意、声音发颤用 [sad] 加 [trembling voice]${isDrama ? ' 或中文提示 [声音发抖，强忍着眼泪]' : ''}；真正抽泣或大哭才用 [sobbing]/[crying loudly] 或 [sad][crying loudly]。克制的恼怒或冷嘲可用 [angry][soft tone]、[cold and mocking tone]${isDrama ? '，或中文提示 [低声，冷冷地，压着火]' : ''}；真正爆发、提高音量或斥责时才升级 [angry][shouting]，极端失控才 [screaming]。不要把强烈悲痛、惊恐或暴怒一律降成 [whispering]。
8. 同一段有情绪转折时在转折处重新标注，例如冷嘲转爆发：[cold and mocking tone]这就是你的计划？[break][angry][shouting]你拿所有人的命去赌，还敢把它叫计划！随后压回悲痛时可 [long-break][very sad, voice trembling]原来一直是你在骗我……；可用 [break]/[long-break] 控制节奏，不必每句都贴满标签。
9. 保留原文中对白的情绪色彩与表达力度，不自行净化或改成与原文不符的语气。根据文本中确实存在的紧张、激动、哭泣、喘息、低语或含混发声等表现选择标签；同时按真实强度选择，不要把所有情绪化台词都写成气声。表现激烈时可用 [panting][sobbing] 或 [panting][speaking quickly and out of breath]，低声呢喃时才用 [whispering]/<whisper>；只贴有原文依据的标注，不堆叠标签，不虚构剧情、称呼或对白。
10. 每个 fish_text 最多 ${FISH_MAX_EXPRESSION_TAGS} 个标注，方括号 direction 与成对标签各占一个额度；优先把额度留给真正改变听感的句首情绪、转折和关键发声，不重复贴同一标签。写在正文或其他属性里的英文方括号不会被朗读，也不要写到正文。无需标注的句子可不加 fish_text；若添加，去掉全部标注后必须与原对白逐字一致（空白和省略号风格除外），否则整条会安全回退为无表演原声。${isDrama ? 'Drama 3 只按这套现代语法输出，不使用旧模型圆括号或音素实验语法。' : 'S3 Pro 保持干净文本，不输出音素、说话人编号、Markdown 或舞台说明。'} `;
}
