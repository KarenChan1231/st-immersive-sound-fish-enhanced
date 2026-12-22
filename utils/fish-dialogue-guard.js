/**
 * Dialogue ownership guard for the Fish + narration hybrid pipeline.
 *
 * The TTS planning model is good at choosing voices, but it is allowed to miss
 * a line.  A missed line used to fall through to the narration (MiMo) pass.
 * This module only finds *speech* in the already-cleaned story text and hands
 * uncovered lines to the normal Fish request builder.  It does not call any
 * API, touch settings, or decide which installed voice to use.
 */

const QUOTE_CLOSERS = new Map([
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
]);
const ALL_CLOSERS = new Set(['”', '」', '』', '"']);
const TERMINAL_PUNCTUATION = /[。！？!?…～~]$/u;
const EDGE_PUNCTUATION = /^[\s，,。；;：:、.!！?？…～~—\-）)\]】]+/u;

// Longest alternatives first.  Bare action characters such as 道/笑 are
// deliberately absent: they occur in far too many non-speech compounds.
const VERBS = [
  '低声说道', '沉声说道', '轻声说道', '厉声说道', '柔声说道', '笑着说道',
  '冷冷道', '淡淡道', '缓缓道', '轻笑道', '冷哼道', '嗤笑道', '笑着道',
  '淡淡地说', '冷冷地说', '轻声细语道', '慢条斯理道', '不紧不慢道',
  '低声说', '沉声说', '低声问', '沉声问', '轻声说', '厉声说', '柔声说',
  '低声喝道', '沉声喝道', '冷声喝道', '厉声喝道', '大声喝道', '低喝', '沉喝',
  '冷喝', '大喝', '高喝', '怒喝', '厉喝', '暴喝', '低吼', '怒吼', '咆哮',
  '低声道', '沉声道', '轻声道', '厉声道', '柔声道', '颤声道', '哽咽道',
  '怒声道', '冷声道', '大声道', '高声说', '高声喊', '高声叫',
  '笑着说道', '笑着说', '冷笑着道', '冷笑道', '苦笑道', '微笑道', '淡笑道', '轻笑道', '开口道', '回答说', '补充道', '反问道', '追问道', '解释道',
  '提醒道', '低语', '呢喃', '嘀咕', '喃喃', '咆哮', '怒吼', '惊呼',
  '大喊', '高喊', '说道', '问道', '喊道', '吼道', '叫道', '嚷道',
  '喝道', '骂道', '答道', '念道', '读道', '叹道', '叹了一声',
  '吩咐', '命令', '嘱咐', '宣布', '提醒', '解释', '开口', '张口',
  '回应', '反问', '追问', '补充', '声称', '宣称', '直言', '警告',
  '要求', '建议', '吐槽', '说', '问', '喊', '吼', '叫', '嚷', '喝',
  '骂', '答', '念', '读', '叹', '笑',
].sort((a, b) => b.length - a.length);
const VERB_SOURCE = VERBS.join('|');
const ACTION_SUFFIX = '(?:着|了|道|出|过)?(?:一句|一声|一个字?|几个字|[两三四五几]个字|两句)?';
const END_ACTION_RE = new RegExp(`(?:${VERB_SOURCE})${ACTION_SUFFIX}$`, 'u');

const DESCRIPTORS = [
  '压低声音', '放低声音', '提高声音', '轻轻地', '轻声地', '低声地', '冷冷地',
  '淡淡地', '缓缓地', '慢慢地', '不耐烦地', '疑惑地', '惊讶地', '微笑着',
  '冷笑着', '笑着说', '哭着说', '低声', '沉声', '冷声', '轻声', '高声',
  '大声', '厉声', '柔声', '颤声', '冷冷', '淡淡', '缓缓', '轻轻',
  '低声说', '沉声说', '冷笑道', '笑着说',
].sort((a, b) => b.length - a.length);
const DESCRIPTOR_SOURCE = `(?:${DESCRIPTORS.join('|')})?`;

// Used only to disambiguate a colon-led label ("守卫：…") from prose headings.
const NON_SPEAKER_LABEL = /^(?:注意|提示|说明|规则|例如|示例|举例|格式|答案|意思|所谓|标题|备注|警告语|标签|关键词|口令词|正文|内容|结论|定义|问题|结果|特点|优点|缺点|作用|目的|原因|方法|方式|总结|注释|译名|名字|名字是|意思是|叫做|称为|写着|显示|标注|注明|屏幕上|系统|任务栏|状态栏|面板|菜单|选项|设置|UI|这里|下面|如下|上述|以上|以下|第[一二三四五六七八九十百千0-9]+[章节条款步项种个]?)/u;
const COGNITION_LABEL = /(?:心想|暗想|暗道|心想道|心里想|心中想|脑海里|脑海中|内心想|心里|暗自想|琢磨着|回忆着)/u;
const AFTER_COGNITION = /^(?:他|她|它|我|你|他们|她们|我们|你们)?(?:心中|心里|内心|脑海|暗自|暗暗)?(?:暗道|心想|暗想|想道|琢磨|回忆|盘算)/u;
const WRITTEN_LABEL = /(?:写道|写着|写有|题着|刻着|印着|标注|注明|显示着?|屏幕上|信上|纸上|书上|碑上|牌子上|标签上)[:：]?$/u;
const AT_START_REJECT = /^(?:他|她|它|我|你|他们|她们|我们|你们|咱们|大家|众人|所有人|对方|自己|别人|这|那|这里|那里|这里头|其中|内心|心中|心里|脑海)/u;
const OBJECT_MARKERS = ['看着', '望着', '盯着', '对着', '看向', '望向', '走近', '走到', '靠近', '冲向', '对着', '搂着', '抱着', '牵着', '按住', '扶住', '对', '向', '朝', '冲', '给', '把', '将', '被', '和', '与', '跟', '同', '让', '叫'];
const LEADING_NOISE = /^(?:只见|随后|然后|于是|接着|便见|忽然|突然|这时|此时|而|但|可|只听|只闻|却|又|便|就)/u;
const LEADING_QUANTITY = /^(?:一个|一位|一名|那名|那个|这名|这个|两个|两名)/u;

/**
 * Normalise only the distinctions that matter to the routing model.  This is
 * intentionally close to Wv's R() normaliser, so an entry that this function
 * considers covered is also one the router will look for.
 */
export function normalizeDialogueForMatch(value) {
  if (typeof value !== 'string') return value;
  // Keep this in lock-step with R() in the installed router.  In particular,
  // whitespace and inline markup are significant because lookup is indexOf().
  return String(value ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’'`]/g, '"')
    .replace(/？/g, '?')
    .replace(/！/g, '!')
    .replace(/[…]+/g, '...')
    .replace(/：/g, ':')
    .replace(/；/g, ';')
    .replace(/，/g, ',')
    .replace(/。/g, '.');
}

/** Remove only paired delimiters on the outside of a complete quote. */
export function stripOuterQuoteDelimiters(value) {
  let s = String(value ?? '').trim();
  for (let changed = true; changed;) {
    changed = false;
    if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
      s = s.slice(1, -1).trim();
      changed = true;
    }
    for (const [open, close] of QUOTE_CLOSERS) {
      if (s.startsWith(open) && s.endsWith(close) && s.length >= 2) {
        s = s.slice(open.length, s.length - close.length).trim();
        changed = true;
      }
    }
  }
  return s;
}

function withoutMarkup(value) {
  return String(value ?? '')
    .replace(/<\/?[A-Za-z][^>\n]*>/gu, '')
    .replace(/<br\s*\/?>/giu, '')
    .replace(/[*_`>]/gu, '');
}

/**
 * Visible words inside a quoted span.  Inline styling is common in real cards
 * ("<font size=\"4\">…</font>"), but it must never reach Fish as markup.  The
 * raw span is still retained separately as the indexOf-safe lookup literal.
 */
export function cleanSpeechText(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?\s*>/giu, '\n')
    .replace(/<\/?[A-Za-z][^>\n]*>/gu, '')
    .replace(/&nbsp;/giu, ' ')
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'")
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&amp;/giu, '&')
    .replace(/[*_`]/gu, '')
    .replace(/[ \t]+/gu, ' ')
    .replace(/\s*\n\s*/gu, '\n')
    .trim();
}

// Model scratchpads/state cards occasionally live in the same story field.
// Their quoted examples must stay with the model, not become Fish requests.
const NON_SPEECH_BLOCK = /^(?:think|thinking|BgmThink|analysis|reasoning|summary|comment|StatusBlock|status|option|options|details|recap|prompt|instructions|UpdateVariable|JSONPatch|variable|variables|tool_call|tool_calls|function_calls|script|style|code|pre)$/iu;

// A quoted sound can be a complete "sentence" ("咕……咚！！") even though it
// is not somebody speaking. Build a small lexicon of onomatopoeic morphemes
// instead of treating every exclamation as dialogue. The whole quotation must
// consist of these tokens: one ordinary word ("眼睛", "快退") is enough to keep
// it as speech. Longer entries also cover common AABB / ABAB / 里 constructions.
const SONIC_TOKENS = Object.freeze([...new Set([
  // Existing inventory and unambiguous single-syllable sound stems.
  '嗡', '轰', '砰', '怦', '嘭', '咚', '铛', '咔', '哗', '哐', '叮', '滋', '嗞', '呲',
  '啪', '噼', '滴', '嘀', '沙', '簌', '呼', '咻', '嗖', '噗', '啵', '嚓', '哧', '嗤',
  '嘶', '唰', '咕', '隆', '哒', '嗒', '吱', '嘎', '咣', '锵', '铮', '琤', '啦', '碎',
  // Impacts, rustling, broken glass / sparks and splashes.
  '滋啦', '嗞啦', '呲啦', '刺啦', '嘶啦', '嗤啦', '哧啦', '滋噼', '噼啪', '劈啪',
  '噼里啪啦', '劈里啪啦', '噼里啪啦', '噼噼啪啪', '噼噼啪啦', '啪啦', '啪嗒', '啪嗒啪嗒',
  '咔嚓', '咔哒', '咔嗒', '咔吧', '咔叽', '咔啷', '咔嚓咔嚓', '嘎吱', '嘎哒', '嘎嗒',
  '嘎吱嘎吱', '吱呀', '吱嘎', '叽嘎', '吱扭', '吱吱', '吱吱嘎嘎',
  '叮当', '叮咚', '叮铃', '叮铃铃', '叮当叮当', '叮叮当当', '叮叮咚咚', '叮铃叮铃',
  '哐当', '哐啷', '哐锵', '铛啷', '铛铛', '当啷', '当啷啷', '咣当', '锵锵', '咚咚锵',
  '刷啦', '唰啦', '呼啦', '呼啦啦', '哗啦', '哗啦啦', '稀里哗啦', '淅沥', '淅淅沥沥',
  '滴答', '嘀嗒', '滴滴答答', '滴答滴答', '嘀嘀嗒嗒', '嘀嗒嘀嗒', '滴沥',
  '沙啦', '沙沙', '簌簌', '瑟瑟', '窸窣', '窸窸窣窣', '悉窣', '悉悉索索',
  // Hollow rumbles, bubbling liquids, heartbeats, thuds and bubbling breaths.
  '轰隆', '轰隆隆', '轰隆轰隆', '咕隆', '咕隆隆', '咕咚', '咕噜', '咕噜噜', '咕嘟嘟',
  '咕噜咕噜', '咕嘟咕嘟', '咕叽', '咕唧', '咕叽咕叽', '叽里咕噜',
  '扑通', '噗通', '扑腾', '噗腾', '噗嗤', '扑哧', '噗哧', '噗噜', '噗噜噜',
  '呼哧', '呼噜', '呼噜噜', '呼哧呼哧',
])].sort((a, b) => b.length - a.length));

function isNonSpeechSonic(visible) {
  const compact = String(visible ?? '').replace(/[\s，,。；;：:、.!！?？…⋯～~〜—\-－‒–♡♥]+/gu, '');
  if (!compact) return true;
  // Whole quotation must be segmentable into sound tokens. This deliberately
  // does not strip arbitrary words such as 啊/好/快 or just match a single
  // sound character at the beginning: “啊——！！我的眼睛！” remains speech.
  const reachable = new Uint8Array(compact.length + 1);
  reachable[0] = 1;
  for (let at = 0; at < compact.length; at += 1) {
    if (!reachable[at]) continue;
    for (const token of SONIC_TOKENS) {
      if (token.length > compact.length - at) continue;
      if (compact.startsWith(token, at)) reachable[at + token.length] = 1;
    }
  }
  return reachable[compact.length] === 1;
}

function paragraphAt(text, index) {
  let start = index;
  while (start > 0 && text[start - 1] !== '\n' && text[start - 1] !== '\r') start -= 1;
  let end = index;
  while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end += 1;
  return { start, end };
}

/**
 * Locate balanced top-level quotes.  Nested quotes remain part of the outer
 * utterance.  Tags are skipped so an attribute value can never become a line
 * of dialogue.
 */
export function scanDialogueSpans(text) {
  const source = String(text ?? '');
  const stack = [];
  const spans = [];
  let muted = 0;
  const fences = [];
  let fenceStart = -1;
  for (const m of source.matchAll(/(^|\n)[ \t]*(```|~~~)/g)) {
    const at = m.index + m[1].length;
    if (fenceStart < 0) fenceStart = at;
    else {
      fences.push([fenceStart, at + m[2].length]);
      fenceStart = -1;
    }
  }
  if (fenceStart >= 0) fences.push([fenceStart, source.length]);
  let fenceIndex = 0;
  for (let i = 0; i < source.length; i += 1) {
    while (fenceIndex < fences.length && i >= fences[fenceIndex][1]) fenceIndex += 1;
    if (fenceIndex < fences.length && i >= fences[fenceIndex][0]) {
      i = fences[fenceIndex][1] - 1;
      continue;
    }
    const ch = source[i];
    if (ch === '<' && /[A-Za-z/!]/.test(source[i + 1] || '')) {
      const tagEnd = source.indexOf('>', i + 1);
      if (tagEnd !== -1 && tagEnd - i < 400) {
        const tag = source.slice(i + 1, tagEnd);
        const name = tag.match(/^\s*(\/?)\s*([A-Za-z][\w:-]*)/u);
        if (name && NON_SPEECH_BLOCK.test(name[2])) {
          if (tag.trimEnd().endsWith('/')) { /* self closing */ }
          else if (name[1]) muted = Math.max(0, muted - 1);
          else muted += 1;
        }
        i = tagEnd;
        continue;
      }
    }
    if (muted > 0) continue;
    const top = stack[stack.length - 1];
    if (top && ch === top.close) {
      stack.pop();
      if (stack.length === 0 && top.kind !== 'single') {
        const { end } = paragraphAt(source, top.start);
        spans.push({
          opener: top.open,
          start: top.start,
          end: i + 1,
          innerStart: top.start + 1,
          innerEnd: i,
          innerText: source.slice(top.start + 1, i).replace(/^[\s]+|[\s]+$/gu, ''),
          paragraphStart: top.paragraphStart,
          paragraphEnd: end,
        });
      }
      continue;
    }
    // A single curly quote is a nesting only inside a dialogue quote.  This
    // covers ‘…’ inside “…” without treating normal apostrophes as speech.
    if (ch === '‘' && top) {
      stack.push({ kind: 'single', open: ch, close: '’', start: i });
      continue;
    }
    if (top && top.kind === 'single') continue;
    const close = QUOTE_CLOSERS.get(ch);
    if (!close) continue;
    if (ch === '"' && top) {
      stack.push({ kind: 'ascii', open: ch, close, start: i });
      continue;
    }
    if (stack.length === 0) {
      stack.push({ kind: 'outer', open: ch, close, start: i, paragraphStart: paragraphAt(source, i).start });
    } else {
      stack.push({ kind: 'ascii', open: ch, close, start: i });
    }
    // An unclosed paragraph quote must not swallow the rest of a long story.
    if (i - stack[stack.length - 1].start > 4000) stack.length = 0;
  }
  return spans;
}

function tailAfterLastClosingQuote(before) {
  let cut = -1;
  for (let i = before.length - 1; i >= 0; i -= 1) {
    if (ALL_CLOSERS.has(before[i])) { cut = i; break; }
  }
  return before.slice(cut + 1);
}

function clauseTail(value) {
  const s = value.trim();
  const m = s.match(/(?:[。！？!?；;\n]|\.(?!\.))([^。！？!?；;\n]*)$/u);
  return (m ? m[1] : s).trim();
}

function hasEndAction(value) {
  const core = value.replace(/[，,：:、]\s*$/u, '').trim();
  if (END_ACTION_RE.test(core)) return true;
  return /(?:回|答|吐|说|喊|叫|嚷|念|骂|吼|喝|挤出|吐出)(?:了|出)?(?:一?[个句声]|[两三四五几]个字?|几句|一声|两句话|一句话)(?:话|字)?$/u.test(core);
}

function stripTrailingDescriptors(value) {
  let s = value;
  for (let changed = true; changed;) {
    changed = false;
    for (const d of DESCRIPTORS) {
      if (s.endsWith(d)) {
        s = s.slice(0, -d.length);
        changed = true;
        break;
      }
    }
  }
  return s;
}

function cleanSpeakerCandidate(raw) {
  let s = raw.trim().replace(/[，,：:、。.!！?？\s]+$/u, '');
  s = s.replace(LEADING_NOISE, '').replace(LEADING_QUANTITY, '');
  s = stripTrailingDescriptors(s);
  s = s.replace(/(?:跟着|接着|继续|连忙|急忙|立刻|马上|随即|随后|猛地|忽然|突然|轻声|也|又|便|就|才)+$/u, '');
  s = s.replace(/(?:看着|望着|盯着|对着|走向|走到|靠近|冲向|按住|扶住).*$/u, '');
  for (const marker of ['对', '向', '朝', '冲', '给', '把', '将', '被', '和', '与', '跟', '同', '让', '叫']) {
    const at = s.indexOf(marker, 1);
    if (at > 0) s = s.slice(0, at);
  }
  s = s.replace(new RegExp(`(?:${VERB_SOURCE})$`, 'u'), '');
  s = stripTrailingDescriptors(s);
  if (!s || s.length > 12 || !/^[\p{L}\p{N}·.\-]+$/u.test(s)) return '';
  if (AT_START_REJECT.test(s) || NON_SPEAKER_LABEL.test(s) || COGNITION_LABEL.test(s)) return '';
  if (DESCRIPTORS.includes(s) || VERBS.includes(s)) return '';
  return s;
}

function speakerNames(known) {
  const names = new Set();
  for (const item of known || []) {
    const name = typeof item === 'string' ? item : item?.name;
    if (typeof name === 'string' && name.trim()) names.add(name.trim());
  }
  return [...names].sort((a, b) => b.length - a.length);
}

function validKnownAt(value, index) {
  const before = value.slice(Math.max(0, index - 6), index);
  return !OBJECT_MARKERS.some(marker => before.endsWith(marker));
}

const SPEAKER_TAIL_RE = new RegExp(
  `^(.*?)${DESCRIPTOR_SOURCE}(?:${VERB_SOURCE})${ACTION_SUFFIX}$`,
  'u',
);

function speakerBefore(beforeTail, names) {
  const cleaned = withoutMarkup(beforeTail).replace(/^[\s，,、；;]+/u, '').trim();
  if (!cleaned) return '';
  const noColon = cleaned.replace(/[:：]\s*$/u, '').trim();
  const clauses = noColon.split(/[，,。！？!?；;]/u).map(s => s.trim()).filter(Boolean);
  // Walk back through short action clauses until the subject clause is found.
  for (let i = clauses.length - 1; i >= 0; i -= 1) {
    const clause = clauses[i];
    for (const name of names) {
      let from = 0;
      while (from <= clause.length - name.length) {
        const at = clause.indexOf(name, from);
        if (at === -1) break;
        if (validKnownAt(clause, at)) return name;
        from = at + Math.max(1, name.length);
      }
    }
  }
  // Explicit speaker label followed by a colon ("守卫长：……").
  if (/[:：]\s*$/u.test(cleaned) && !COGNITION_LABEL.test(noColon)) {
    return cleanSpeakerCandidate(noColon);
  }
  // Speech verb after the subject ("年轻守卫低声说……").
  for (let i = clauses.length - 1; i >= 0; i -= 1) {
    const m = clauses[i].match(SPEAKER_TAIL_RE);
    if (!m) continue;
    let candidate = m[1];
    // Drop any action/object phrase that follows the grammatical subject.
    candidate = candidate.replace(/(?:看着|望着|盯着|对着|看向|望向|走向|走到|靠近|冲向|按住|扶住).*$/u, '').trim();
    const name = cleanSpeakerCandidate(candidate);
    if (name) return name;
  }
  return '';
}

function speakerAfter(afterLead, names) {
  const cleaned = withoutMarkup(afterLead).replace(EDGE_PUNCTUATION, '').trim();
  if (!cleaned) return '';
  const firstClause = cleaned.split(/[，,。！？!?；;\n]/u)[0] || '';
  const scope = firstClause.trim();
  if (!scope) return '';
  const firstSentence = cleaned.split(/[。！？!?\n]/u)[0].slice(0, 100);
  for (const name of names) {
    const at = firstSentence.indexOf(name);
    if (at >= 0 && validKnownAt(firstSentence, at) && hasEndAction(firstSentence.slice(at + name.length).split(/[，,；;]/u)[0])) return name;
  }
  const tail = scope.match(SPEAKER_TAIL_RE);
  if (tail) {
    const name = cleanSpeakerCandidate(tail[1]);
    if (name) return name;
  }
  return '';
}

function hasAttributionAfter(afterLead, names) {
  const cleaned = withoutMarkup(afterLead).replace(EDGE_PUNCTUATION, '').trim();
  if (!cleaned) return false;
  if (/^(?:的|之)?(?:喊声|叫声|吼声|喝声|骂声|笑声|声音|回声|余音|话音|这句话|那句话|这几个字|这两个字|这个词|这个念头)/u.test(cleaned)) return false;
  const firstSentence = cleaned.split(/[。！？!?\n]/u)[0].slice(0, 32);
  if (speakerAfter(afterLead, names)) return true;
  // Subjectless reaction tags: "，他苦笑着说。" / "，喝道。"
  return hasEndAction(firstSentence.split(/[，,；;]/u)[0]);
}

/**
 * A reporting verb must end the introductory clause, not merely occur in it.
 * For example "他说的“规矩”" or "他画了一个“危”字" are references/objects,
 * while "他低声说：“快走。”" introduces speech. A narrative action followed
 * by a colon ("她指了指门：“出去。”") also introduces direct speech, except
 * when it is a label, thought, or visible writing.
 */
function hasSpeechCueBefore(before) {
  const tail = clauseTail(before);
  if (!tail) return false;
  const colonEnded = /[:：]\s*$/u.test(tail);
  const core = tail.replace(/[:：]\s*$/u, '').trim();
  if (!core || COGNITION_LABEL.test(core) || WRITTEN_LABEL.test(core) || NON_SPEAKER_LABEL.test(core)) return false;
  if (hasEndAction(core)) return true;
  if (DESCRIPTORS.some(descriptor => core.endsWith(descriptor))) return true;
  if (colonEnded && !/(?:说的|写的|画的|提到的|所谓的|叫做|称为)$/u.test(core)) return true;
  return false;
}

function classifySpan(text, span, names) {
  const beforeParagraph = text.slice(span.paragraphStart, span.start);
  const afterParagraph = text.slice(span.end, span.paragraphEnd);
  const before = withoutMarkup(tailAfterLastClosingQuote(beforeParagraph))
    .replace(/^[\s>*_#\-–—→]*/u, '').trim();
  const after = withoutMarkup(afterParagraph);
  const lead = after.replace(EDGE_PUNCTUATION, '').trimStart();
  const visible = cleanSpeechText(span.innerText);
  const innerLetters = (visible.match(/[\p{L}\p{N}]/gu) || []).length;
  if (innerLetters === 0 || visible.length > 1800 || isNonSpeechSonic(visible)) return null;
  // These explicitly frame the quote as a thought/term rather than speech,
  // even when the quoted fragment itself ends in an ellipsis or exclamation.
  if (/^(?:[这那]个?(?:念头|想法)|[这那]句话|这两个字|这几个字|这个词|这几个词|字样|术语|标语|标题|名字)/u.test(lead)) return null;
  if (AFTER_COGNITION.test(lead)) return null;
  if (COGNITION_LABEL.test(before.slice(-16))) {
    const thoughtTail = before.replace(/[:：]\s*$/u, '').trimEnd();
    if (COGNITION_LABEL.test(thoughtTail.slice(-12))) return null;
  }
  // A quote may open a new paragraph or a new sentence after narration inside
  // the same paragraph ("寒风穿过树林。“快走！”远处...").  In both cases the
  // material since the previous sentence boundary is empty.
  const startsParagraph = before.length === 0 || clauseTail(before).length === 0;
  const afterHasAttribution = hasAttributionAfter(after, names);
  const beforeHasCue = before ? hasSpeechCueBefore(before) : false;
  const completeQuote = /[。！？!?…～~]$/u.test(visible);
  if (!startsParagraph && !beforeHasCue && !afterHasAttribution && !completeQuote) return null;
  if (startsParagraph) {
    // A term at the start of a sentence normally has no terminal punctuation
    // and flows straight into its grammatical continuation.  A reaction tag
    // can still establish speech for lines such as “滚”他喝道。
    if (innerTextEndsSentence(visible) || lead.length === 0 || !lead || afterHasAttribution) return 'speech';
    return null;
  }
  // Mid-sentence quote: require a real speech cue before it.  A known speaker
  // mentioned as the object ("对示例角色说") is handled by the attribution.
  if (beforeHasCue) return 'speech';
  // Mid-paragraph speech is not always introduced by one of our reporting
  // verbs ("她从牙缝里挤出“滚。”").  A complete sentence inside quotes is
  // conservatively sent to Fish rather than letting MiMo guess ownership.
  // Terms, thoughts and visible writing were already excluded above.
  if (completeQuote) {
    const intro = clauseTail(before).replace(/[:：]\s*$/u, '').trim();
    if (WRITTEN_LABEL.test(intro) || NON_SPEAKER_LABEL.test(intro) || COGNITION_LABEL.test(intro)) return null;
    return 'speech';
  }
  return null;
}

function innerTextEndsSentence(value) {
  return TERMINAL_PUNCTUATION.test(value.trim());
}

export function findDirectSpeechSpans(text, knownSpeakers = []) {
  const source = String(text ?? '');
  const names = speakerNames(knownSpeakers);
  const found = [];
  for (const span of scanDialogueSpans(source)) {
    if (classifySpan(source, span, names) !== 'speech') continue;
    const before = source.slice(span.paragraphStart, span.start);
    const after = source.slice(span.end, span.paragraphEnd);
    const speaker = speakerBefore(before, names) || speakerAfter(after, names) || '';
    found.push({ ...span, visibleText: cleanSpeechText(span.innerText), speaker });
  }
  return found;
}

function entryRegexRaw(entry) {
  if (!entry || typeof entry !== 'object') return '';
  const raw = entry.regex ?? entry.pattern ?? entry.text ?? '';
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Obtain the literal that the main VOICE loop will actually search for.
 * parseVoiceEntry strips only the slashes around a regex-like display value;
 * it does not execute it as a RegExp or decode regex escapes. Mirroring that
 * is important: calling `/你\.{3}走/` "covered" here while indexOf cannot find
 * it in the story would protect the line but never send it to Fish.
 */
function literalFromEntry(entry) {
  let raw = entryRegexRaw(entry);
  if (!raw) return '';
  raw = stripOuterQuoteDelimiters(raw);
  if (raw.length >= 2 && raw.startsWith('/') && raw.endsWith('/')) raw = raw.slice(1, -1).trim();
  return stripOuterQuoteDelimiters(raw);
}

// Even when the planning model explicitly emits VOICE for a sound ("碎！滋啦——"),
// it is still not an utterance. Filter these entries before Fish sees them;
// keeping them in orderedEntries would let the main loop synthesize them as a
// character. Ordinary dialogue containing a sound stem is untouched.
function isPureSonicVoiceEntry(entry) {
  const literal = literalFromEntry(entry);
  if (!literal) return false;
  const visible = cleanSpeechText(literal);
  return /[\p{L}\p{N}]/u.test(visible) && isNonSpeechSonic(visible);
}

function normEntry(value) {
  return normalizeDialogueForMatch(stripOuterQuoteDelimiters(String(value ?? ''))).toLocaleLowerCase();
}

function tierMapFromEntries(entries) {
    const map = new Map();
    for (const entry of entries || []) {
        const speaker = String(entry?.speaker ?? '').trim();
        const tier = String(entry?.voice_tier ?? entry?.voiceTier ?? entry?.tier ?? '').trim();
        if (speaker && tier) map.set(speaker, tier);
    }
    return map;
}

/**
 * The planning model often names a group as "外勤队员/守卫" or "侍卫甲乙".
 * Those are legitimate speaker aliases, but they are not bound character
 * cards, so the old recovery pass could not recognise them in the narration.
 * Map each short alias back to the planner's canonical speaker/tier.  Bound
 * card names always win in case a group label happens to repeat one.
 */
function speakerAliasMap(entries, knownSpeakers) {
    const map = new Map();
    for (const entry of entries || []) {
        const canonical = String(entry?.speaker ?? '').trim();
        if (!canonical || canonical === '画外音' || canonical === '旁白') continue;
        for (const raw of [canonical, ...canonical.split(/[\/／、|｜]/u)]) {
            const alias = raw.trim();
            if (alias.length < 2 || alias.length > 12) continue;
            if (!/^[\p{L}\p{N}·.\-]+$/u.test(alias)) continue;
            if (!map.has(alias)) map.set(alias, canonical);
        }
    }
    for (const item of knownSpeakers || []) {
        const name = (typeof item === 'string' ? item : item?.name)?.trim?.();
        if (name) map.set(name, name);
    }
    return map;
}

/**
 * Reconcile deterministic speech spans with the planner's existing entries.
 * Returns missing raw VOICE entries (compatible with pi()/Wv's VOICE shape)
 * plus the complete protected ranges in the supplied text.
 *
 * @param {string} text original, unnormalised story text for this render
 * @param {object[]} entries existing raw I.VOICE entries
 * @param {{knownSpeakers?: Array<{name:string}|string>, usedIndices?: Iterable<number>}} options
 */
export function planFishDialogueCoverage(text, entries = [], options = {}) {
  const source = String(text ?? '');
  const known = options.knownSpeakers || [];
  const available = Array.isArray(entries) ? entries.filter(Boolean) : [];
  const suppressedEntries = new Set(available.filter(isPureSonicVoiceEntry));
  const suppressedVoiceRegexes = [...suppressedEntries]
    .map(entry => typeof entry.regex === 'string' ? entry.regex : '')
    .filter(Boolean);
  const used = new Set(options.usedIndices || []);
  const aliases = speakerAliasMap(available, known);
  const matchNames = [...known, ...[...aliases.keys()].map(name => ({ name }))];
  const spans = findDirectSpeechSpans(source, matchNames);
  const tiers = tierMapFromEntries(available);
  const candidates = spans.map((span, index) => {
    const rawSpeaker = String(span.speaker || '').trim();
    return {
      ...span,
      speaker: aliases.get(rawSpeaker) || rawSpeaker,
      index,
      norm: normEntry(span.innerText),
      covered: false,
    };
  });
  // Two consecutive quote paragraphs with nothing but whitespace between them
  // are normally one character (or one group) continuing a shout.  Carry an
  // explicitly identified generic speaker forward, but never cross a line of
  // narration and never invent a speaker when the previous line was unknown.
  for (let index = 1; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (candidate.speaker) continue;
    const between = source.slice(candidates[index - 1].end, candidate.start);
    if (/^\s*$/u.test(between)) candidate.speaker = candidates[index - 1].speaker || '';
  }
  let cursorByEntry = new Map();
  const placementByEntry = new Map();
  for (let entryIndex = 0; entryIndex < available.length; entryIndex += 1) {
    if (used.has(entryIndex)) continue;
    const entry = available[entryIndex];
    const literal = literalFromEntry(entry);
    if (!literal) continue;
    const norm = normEntry(literal);
    if (!norm) continue;
    // Normally a planner literal is exactly the spoken sentence (optionally
    // wrapped in quotes or slashes). Requiring equality avoids claiming that a
    // short/garbled/partial regex found by the main loop covers every word of
    // a longer utterance. A literal equal to one utterance still covers only
    // one occurrence, so it cannot swallow two separately spoken identical
    // lines. A longer literal (for example, a whole in-character paragraph
    // containing speech, action, then more speech) covers every utterance it
    // actually contains. The Fish router splits that literal into those same
    // utterances; treating only the first as covered used to recover a
    // duplicate trigger that the occupied-range check then rejected.
    const cursor = cursorByEntry.get(entryIndex) || 0;
    const match = candidates.find(c => !c.covered && c.index >= cursor && c.norm === norm)
      || null;
    if (match) {
      match.covered = true;
      cursorByEntry.set(entryIndex, match.index + 1);
      placementByEntry.set(entryIndex, match.index);
      continue;
    }
    // Count occurrences inside the literal rather than inside the whole story:
    // only the repeated lines actually present in this VOICE entry belong to
    // it. Any identical line outside its literal remains recoverable.
    const remainingByUtterance = new Map();
    let firstCoveredIndex = null;
    for (const candidate of candidates) {
      if (candidate.covered || candidate.index < cursor || candidate.norm.length < 2 || !norm.includes(candidate.norm)) continue;
      let remaining = remainingByUtterance.get(candidate.norm);
      if (remaining === undefined) {
        remaining = norm.split(candidate.norm).length - 1;
        remainingByUtterance.set(candidate.norm, remaining);
      }
      if (remaining <= 0) continue;
      candidate.covered = true;
      remainingByUtterance.set(candidate.norm, remaining - 1);
      if (firstCoveredIndex === null) firstCoveredIndex = candidate.index;
    }
    if (firstCoveredIndex !== null) {
      cursorByEntry.set(entryIndex, firstCoveredIndex + 1);
      placementByEntry.set(entryIndex, firstCoveredIndex);
    }
  }
  const recovered = [];
  const recoveredById = new Map();
  for (const candidate of candidates) {
    if (candidate.covered) continue;
    const inferred = String(candidate.speaker || '').trim();
    const speaker = inferred || '画外音';
    const tier = inferred ? (tiers.get(inferred) || '') : '';
    const item = {
      regex: candidate.innerText,
      speaker,
      voice_tier: tier,
      fish_text: '',
      context_texts: [],
      // Private field consumed only by the Fish branch in index.js; removed
      // before any request metadata is created.
      // Raw innerText is the literal the router can actually find with
      // indexOf.  Inline styling is removed only from the words sent to Fish.
      __fishDirectSpeech: candidate.visibleText || cleanSpeechText(candidate.innerText),
      __fishRecovered: true,
    };
    recovered.push(item);
    recoveredById.set(candidate.index, item);
  }
  // The main router resolves literals in array order.  Keep planner entries at
  // the utterance they were reconciled against (so two speakers saying the
  // same words cannot swap timestamps/voices), and put a recovered literal in
  // its own position.  Unmatched planner entries keep their relative order at
  // the end, where their original lookup/fallback behaviour is unchanged.
  const placed = [...placementByEntry.entries()]
    .map(([entryIndex, order]) => ({ order, rank: 0, entryIndex }))
    .sort((a, b) => a.order - b.order || a.entryIndex - b.entryIndex);
  const orderedEntries = [];
  let placedIndex = 0;
  for (const candidate of candidates) {
    while (placedIndex < placed.length && placed[placedIndex].order <= candidate.index) {
      orderedEntries.push(available[placed[placedIndex].entryIndex]);
      placedIndex += 1;
    }
    if (recoveredById.has(candidate.index)) orderedEntries.push(recoveredById.get(candidate.index));
  }
  while (placedIndex < placed.length) {
    orderedEntries.push(available[placed[placedIndex].entryIndex]);
    placedIndex += 1;
  }
  for (let entryIndex = 0; entryIndex < available.length; entryIndex += 1) {
    const entry = available[entryIndex];
    if (!placementByEntry.has(entryIndex) && !suppressedEntries.has(entry)) orderedEntries.push(entry);
  }
  const plan = { spans: candidates, recovered, coveredCount: candidates.filter(c => c.covered).length, orderedEntries };
  // Optional field keeps the empty-plan shape backwards compatible.
  if (suppressedVoiceRegexes.length > 0) plan.suppressedVoiceRegexes = suppressedVoiceRegexes;
  return plan;
}

/**
 * Small pure helper used by narration tests and by any alternate planner.
 * The narration builder itself receives the ranges through opts.
 */
export function subtractDialogues(text, spans) {
  const list = [...(spans || [])].filter(s => s && s.end > s.start).sort((a, b) => a.start - b.start);
  const out = [];
  let at = 0;
  for (const s of list) {
    if (s.start > at) out.push({ start: at, end: s.start });
    at = Math.max(at, s.end);
  }
  if (at < text.length) out.push({ start: at, end: text.length });
  return out;
}
