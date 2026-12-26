/**
 * 歌词/台词播放器的说话人标签。
 * 只用于界面展示：不修改 TTS 文本、音频缓存键或上下文。
 */

const ENGINE_PREFIX = /^(?:fish|fish[-_ ]?audio|edge|edge[-_ ]?tts|minimax|nimo|mimo|doubao|azure|openai|elevenlabs|google|gemini)\s*:/i;
const GENERIC_SPEAKERS = new Set(['fish', 'fish audio', 'default', 'unknown', 'system', '未知', '未知说话人', '默认', '系统', '音效等待']);
const VOICE_ID_LIKE = /^(?:[0-9a-f]{24,}|[0-9a-f]{8}-[0-9a-f-]{27,}|\d+)$/i;
const MAX_SPEAKER_LABEL_CHARS = 64;

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 取得 VOICE 对白的展示用说话人名。
 * - 旁白、SFX_WAIT、引擎内部标识（fish:<voiceId>）及音色 ID 不作为人名。
 * - 正文已经以「角色名：」开头时不重复添加。
 * @param {object} segment musicList 中的条目
 * @param {string} [displayText] 当前要展示的对白文本
 * @returns {string}
 */
export function getLyricsSpeakerLabel(segment, displayText = '') {
    if (!segment || typeof segment !== 'object') return '';
    if (String(segment.type || '').toLowerCase() !== 'voice' || segment.isNarration === true) return '';

    const candidates = [
        segment.speaker_name,
        segment.metadata?.speaker_name,
        segment.speaker,
        segment.metadata?.speaker,
    ];
    let raw = '';
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        const value = candidate.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!value || ENGINE_PREFIX.test(value) || GENERIC_SPEAKERS.has(value.toLowerCase()) || VOICE_ID_LIKE.test(value)) continue;
        raw = value;
        break;
    }
    if (!raw) return '';
    const characters = Array.from(raw);
    if (characters.length > MAX_SPEAKER_LABEL_CHARS) raw = `${characters.slice(0, MAX_SPEAKER_LABEL_CHARS - 1).join('')}…`;

    const text = typeof displayText === 'string' ? displayText.trimStart() : '';
    if (text && new RegExp(`^[\\s"'“”‘’「」『』【】\\[\\]（）()]*${escapeRegExp(raw)}[\\s"'“”‘’」』】）)\\]》〉]*(?:[（(][^）)]{1,24}[）)])?\\s*[：:]`).test(text)) return '';
    return raw;
}

/** 返回不依赖 DOM 的展示片段，供歌词播放器构建节点。 */
export function buildLyricsLineParts(text, speakerLabel) {
    const body = typeof text === 'string' && text.length ? text : '\u00a0';
    return speakerLabel ? [{ type: 'speaker', text: `${speakerLabel}：` }, { type: 'text', text: body }] : [{ type: 'text', text: body }];
}
