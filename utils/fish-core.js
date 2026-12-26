/**
 * Fish Audio integration core for st-immersive-sound.
 *
 * Pure ESM: no SillyTavern or DOM imports, so the request builder, binding
 * resolver, cache key, text splitter and streaming synthesis can be unit-tested.
 * The shared settings live under Fish 对话音声's own extension_settings key.
 */

import { FISH_SCOPED_TAGS, normalizeFishExpressionTag, stripFishExpressionTags } from './fish-emotion.js';

export const FISH_SETTINGS_KEY = 'fish_dialogue_v1';
export const FISH_OFFICIAL_HOST = 'api.fish.audio';
export const FISH_DEFAULT_BASE_URL = 'https://api.fish.audio';
export const FISH_DEFAULT_MODEL = 's3-pro';
/** The two Fish models supported by the current performance-tag protocol. */
export const FISH_MODELS = Object.freeze(['s3-pro', 'drama-3']);
export const FISH_DEFAULT_LATENCY = 'balanced';
/** Official generation setting: balanced is the default; low reduces time to first audio. */
export const FISH_LATENCY_MODES = Object.freeze(['balanced', 'low']);
/** Migrate old or unknown names (including s3-pro-free) to the paid s3-pro default. */
export function normalizeFishModel(value) {
    const lower = typeof value === 'string' ? value.trim().toLowerCase().replace(/_/g, '-') : '';
    if (lower === 'drama-3' || lower === 'drama3') return 'drama-3';
    return FISH_DEFAULT_MODEL;
}

/** Old "normal" values map to the modern balanced default; only balanced/low are sent. */
export function normalizeFishLatency(value) {
    return String(value ?? '').trim().toLowerCase() === 'low' ? 'low' : FISH_DEFAULT_LATENCY;
}

export const FISH_MAX_TEXT_CHARS = 2000;
export const FISH_CHUNK_CHARS = 1800;
export const FISH_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const FISH_DEFAULT_TIMEOUT_MS = 120000;
export const FISH_DEFAULT_CONCURRENCY = 4;
export const FISH_DEFAULT_RATE_LIMIT_RETRIES = 2;

/** 429 means the server rejected admission before synthesis; a bounded retry is safe. */
export function fishRetryAfterMs(response, attempt = 0, baseMs = 1000, now = Date.now()) {
    const fallback = Math.max(0, Number(baseMs) || 0) * (2 ** Math.max(0, attempt));
    const header = String(response?.headers?.get?.('Retry-After') || '').trim();
    let wait = fallback;
    if (/^\d+(?:\.\d+)?$/.test(header)) wait = Math.max(wait, Number(header) * 1000);
    else if (header) {
        const date = Date.parse(header);
        if (Number.isFinite(date)) wait = Math.max(wait, date - now);
    }
    return Math.max(0, Math.min(30000, wait));
}
export const FISH_SETTINGS_EVENT = 'fish-dialogue:settings-changed';
export const FISH_GENERAL_CARD = '*';
export const FISH_UNBOUND_MODES = Object.freeze(['default', 'tier', 'bound_only']);
export const FISH_MAX_CUSTOM_TIERS = 24;
export const FISH_CUSTOM_TIER_LABEL_MAX = 32;
/** Stable tokens stored on VOICE items as `voice_tier`; labels are display-only. */
export const FISH_VOICE_TIERS = Object.freeze([
    { id: 'young_male', label: '年轻男性', description: '青年、少年感但不稚嫩的男性' },
    { id: 'young_female', label: '年轻女性', description: '青年女性、少女感但不稚嫩的女性' },
    { id: 'older_male', label: '年长男性', description: '中年或年长男性，声音更沉稳或粗粝' },
    { id: 'older_female', label: '年长女性', description: '中年或年长女性，声音更成熟或苍老' },
    { id: 'boy', label: '小男孩', description: '儿童男孩，孩童音色' },
    { id: 'girl', label: '小女孩', description: '儿童女孩，孩童音色' },
]);
const FISH_TIER_BY_ID = new Map(FISH_VOICE_TIERS.map(tier => [tier.id, tier]));
const FISH_BUILTIN_TIER_ALIASES = Object.freeze({
    年轻男性: 'young_male', 青年男性: 'young_male', 青年男声: 'young_male', 青年男: 'young_male',
    年轻女性: 'young_female', 青年女性: 'young_female', 青年女声: 'young_female', 青年女: 'young_female',
    年长男性: 'older_male', 中年男性: 'older_male', 老年男性: 'older_male', 年长男声: 'older_male',
    年长女性: 'older_female', 中年女性: 'older_female', 老年女性: 'older_female', 年长女声: 'older_female',
    小男孩: 'boy', 男孩: 'boy', 男童: 'boy', 小女孩: 'girl', 女孩: 'girl', 女童: 'girl',
});
const FISH_CUSTOM_TIER_ID_PATTERN = /^custom_[a-z0-9][a-z0-9_]{1,54}$/;
const FISH_RESERVED_TIER_LABELS = new Set([
    ...FISH_TIER_BY_ID.keys(),
    ...FISH_VOICE_TIERS.map(tier => tier.label.toLowerCase()),
    ...Object.keys(FISH_BUILTIN_TIER_ALIASES),
]);

const DEFAULTS = Object.freeze({
    baseUrl: FISH_DEFAULT_BASE_URL, model: FISH_DEFAULT_MODEL, latency: FISH_DEFAULT_LATENCY, language: 'zh', defaultVoice: '', voices: {},
    voiceGroups: [], voiceTiers: {}, customVoiceTiers: [], unboundMode: 'default',
});

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textValue(value, maxLength = 256) {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

/** Keep unknown/extra fields intact; only normalize the fields this integration owns. */
function normalizeVoiceGroups(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    return value.map((group, index) => {
        const source = isRecord(group) ? group : {};
        let id = textValue(source.id, 100);
        if (!id || seen.has(id)) id = `group-${index + 1}`;
        while (seen.has(id)) id += '-copy';
        seen.add(id);
        const voices = {};
        if (isRecord(source.voices)) {
            for (const [rawName, binding] of Object.entries(source.voices)) {
                const name = rawName.trim();
                if (!name) continue;
                if (typeof binding === 'string') {
                    // Blank bindings are deliberate roster placeholders. They are
                    // not speakers yet; at synthesis time they follow the unbound
                    // policy instead of silently disappearing from the roster.
                    voices[name] = binding.trim();
                } else if (isRecord(binding)) {
                    voices[name] = { ...binding };
                }
            }
        }
        return {
            ...source,
            id,
            name: textValue(source.name, 80) || `分组 ${index + 1}`,
            cardAvatar: textValue(source.cardAvatar, 512),
            cardName: textValue(source.cardName, 160),
            enabled: source.enabled !== false,
            voices,
        };
    });
}

function normalizeCustomTierLabel(value) {
    if (typeof value !== 'string') return '';
    const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    return Array.from(text).slice(0, FISH_CUSTOM_TIER_LABEL_MAX).join('').trim();
}

function tierLabelKey(value) {
    return typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase() : '';
}

/**
 * Custom voices are user-defined "short description → voice ID" entries.
 * Only their metadata lives here; the ID mapping stays in voiceTiers, which
 * keeps the shared settings readable by Fish 对话音声.
 */
export function normalizeCustomVoiceTiers(value) {
    if (!Array.isArray(value)) return [];
    const result = [];
    const seenIds = new Set(FISH_TIER_BY_ID.keys());
    const seenLabels = new Set(FISH_RESERVED_TIER_LABELS);
    for (const raw of value) {
        if (result.length >= FISH_MAX_CUSTOM_TIERS) break;
        if (!isRecord(raw)) continue;
        const id = typeof raw.id === 'string' ? raw.id.trim().toLowerCase() : '';
        if (!FISH_CUSTOM_TIER_ID_PATTERN.test(id) || seenIds.has(id)) continue;
        const label = normalizeCustomTierLabel(raw.label);
        const key = tierLabelKey(label);
        if (!label || !key || seenLabels.has(key)) continue;
        seenIds.add(id);
        seenLabels.add(key);
        result.push({ id, label });
    }
    return result;
}

function normalizeVoiceTiers(value, customTiers = []) {
    const tiers = {};
    for (const { id } of [...FISH_VOICE_TIERS, ...customTiers]) tiers[id] = isRecord(value) ? cleanLine(value[id], 256) : '';
    return tiers;
}

/** Normalize AI/user tokens (built-in or custom IDs, Chinese aliases, custom labels). */
export function normalizeFishVoiceTier(value, customTiers = []) {
    if (typeof value !== 'string') return '';
    const compact = value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
    const token = compact
        .replace(/^[@#]/, '')
        .replace(/^tier\s*[:=]\s*/i, '')
        .replace(/^[\[\(（【"'`]+|[\]\)）】"'`]+$/g, '')
        .trim();
    if (!token) return '';
    const normalizedCustom = normalizeCustomVoiceTiers(customTiers);
    const resolve = candidate => {
        if (!candidate) return '';
        if (FISH_TIER_BY_ID.has(candidate)) return candidate;
        if (FISH_BUILTIN_TIER_ALIASES[candidate]) return FISH_BUILTIN_TIER_ALIASES[candidate];
        return normalizedCustom.find(tier => tier.id === candidate || tierLabelKey(tier.label) === candidate)?.id || '';
    };
    // Prefer the cleaned token so @id, #id, tier=id and [id] wrappers work.
    // Also try the unwrapped label verbatim: a user-authored short description
    // may legitimately end with punctuation such as "[BOSS]" or quotes.
    return resolve(token) || resolve(compact);
}

export function getFishVoiceTier(tierId, customTiers = []) {
    const normalized = normalizeCustomVoiceTiers(customTiers);
    const id = normalizeFishVoiceTier(tierId, normalized);
    const builtin = FISH_TIER_BY_ID.get(id);
    if (builtin) return builtin;
    const custom = normalized.find(tier => tier.id === id);
    return custom ? { ...custom, description: '自定义声线档位' } : null;
}

/** Built-in + custom tiers with their currently saved voice IDs. */
export function getFishVoiceTierCatalog(extensionSettings) {
    const shared = getFishSettings(extensionSettings);
    return [...FISH_VOICE_TIERS, ...shared.customVoiceTiers].map(tier => ({
        ...tier, voiceId: shared.voiceTiers[tier.id] || '', custom: !FISH_TIER_BY_ID.has(tier.id),
    }));
}

/** Read-only merged view. Never mutates extension_settings. */
export function getFishSettings(extensionSettings) {
    const raw = isRecord(extensionSettings?.[FISH_SETTINGS_KEY]) ? extensionSettings[FISH_SETTINGS_KEY] : {};
    const customVoiceTiers = normalizeCustomVoiceTiers(raw.customVoiceTiers);
    return {
        ...DEFAULTS,
        ...raw,
        model: normalizeFishModel(raw.model),
        latency: normalizeFishLatency(raw.latency),
        voices: isRecord(raw.voices) ? raw.voices : {},
        voiceGroups: normalizeVoiceGroups(raw.voiceGroups),
        // `voiceGroups` being an array (even []) opts into card-scoped bindings.
        // Its absence identifies the original flat Fish 对话音声 layout.
        hasVoiceGroups: Array.isArray(raw.voiceGroups),
        customVoiceTiers,
        voiceTiers: normalizeVoiceTiers(raw.voiceTiers, customVoiceTiers),
        unboundMode: FISH_UNBOUND_MODES.includes(raw.unboundMode) ? raw.unboundMode : 'default',
    };
}

/** Return the shared object for editing; creates containers only when missing. */
export function ensureFishSettings(extensionSettings) {
    if (!isRecord(extensionSettings)) throw new Error('SillyTavern extension_settings 尚未就绪');
    let shared = extensionSettings[FISH_SETTINGS_KEY];
    if (!isRecord(shared)) shared = extensionSettings[FISH_SETTINGS_KEY] = {};
    if (!isRecord(shared.voices)) shared.voices = {};
    if (typeof shared.baseUrl !== 'string' || !shared.baseUrl.trim()) shared.baseUrl = FISH_DEFAULT_BASE_URL;
    shared.model = normalizeFishModel(shared.model);
    if (typeof shared.defaultVoice !== 'string') shared.defaultVoice = voiceIdFromBinding(shared.defaultVoice);
    if (typeof shared.savedApiKey !== 'string') shared.savedApiKey = '';
    if (Array.isArray(shared.voiceGroups)) shared.voiceGroups = normalizeVoiceGroups(shared.voiceGroups);
    shared.customVoiceTiers = normalizeCustomVoiceTiers(shared.customVoiceTiers);
    if (!isRecord(shared.voiceTiers)) shared.voiceTiers = {};
    shared.voiceTiers = normalizeVoiceTiers(shared.voiceTiers, shared.customVoiceTiers);
    if (!FISH_UNBOUND_MODES.includes(shared.unboundMode)) shared.unboundMode = 'default';
    return shared;
}

/**
 * Validate and normalize a Fish service root. Fish accepts a trailing /v1.
 * Credentials/query/hash are rejected, and plaintext HTTP is never accepted.
 */
export function normalizeFishBaseUrl(value) {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (!raw) throw new Error('请先在 Fish 设置中填写 Base URL');
    let url;
    try { url = new URL(raw); } catch { throw new Error('Fish Base URL 格式无效'); }
    // 仅为本机 Fish 代理放行明文 HTTP；远端服务仍必须使用 HTTPS，避免 API Key 明文出网。
    const localHttp = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname.toLowerCase());
    if (url.protocol !== 'https:' && !localHttp) {
        throw new Error('Fish Base URL 必须使用 HTTPS；HTTP 仅允许本机回环地址 127.0.0.1、localhost 或 [::1]');
    }
    if (!url.hostname || url.username || url.password || url.search || url.hash) {
        throw new Error('Fish Base URL 须为不含账号、查询参数或锚点的服务地址');
    }
    const path = url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/+$/, '');
    url.pathname = path + '/';
    return url.href;
}

function cleanLine(value, maxLength) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (/[\r\n]/.test(text) || text.length > maxLength) return '';
    return text;
}

/** Raw default of a Fish voice binding (strings, or the `default` key of a locale map). */
export function bindingDefaultVoice(binding) {
    if (typeof binding === 'string') return binding.trim();
    if (!isRecord(binding)) return '';
    return cleanLine(binding.default, 256);
}

/**
 * Effective voice, mirroring Fish 对话音声 core.mjs voiceFor():
 * locale override for the selected language, then `default`; null means fall
 * back to the shared defaultVoice. Plain strings ignore the language.
 */
export function voiceIdFromBinding(binding, language = '') {
    if (typeof binding === 'string') return binding.trim();
    if (!isRecord(binding)) return '';
    if (language) {
        const localized = cleanLine(binding[language], 256);
        if (localized) return localized;
    }
    return bindingDefaultVoice(binding);
}

/** Current SillyTavern card, read lazily so the pure core remains Node-testable. */
export function getFishRuntimeContext() {
    try {
        const context = globalThis.SillyTavern?.getContext?.();
        if (!context) return { characterId: null, avatar: '', name: '', characters: [] };
        const index = context.characterId;
        const character = index !== null && index !== undefined ? context.characters?.[index] : null;
        return {
            characterId: Number.isInteger(index) ? index : null,
            avatar: textValue(character?.avatar, 512),
            name: textValue(character?.name, 160),
            characters: Array.isArray(context.characters) ? context.characters : [],
        };
    } catch {
        return { characterId: null, avatar: '', name: '', characters: [] };
    }
}

export function fishGroupMatchesContext(group, context) {
    if (group.enabled === false) return false;
    if (group.cardAvatar === FISH_GENERAL_CARD) return true;
    if (!group.cardAvatar) return false;
    if (!context) return false;
    // Avatar is the stable card identity. The name snapshot is only a fallback
    // for old/imported settings that have no avatar available at all.
    if (context.avatar) return group.cardAvatar === context.avatar;
    return Boolean(context.name && group.cardName === context.name);
}

/** Ordered, effective bindings. Once voiceGroups exists, only groups for this card apply. */
export function listFishBindings(extensionSettings, context) {
    const shared = getFishSettings(extensionSettings);
    if (shared.hasVoiceGroups) {
        const active = context === undefined ? getFishRuntimeContext() : context;
        const rows = [];
        const seen = new Set();
        // Card-specific groups override general groups of the same speaker.
        // This lets "*" hold a baseline cast while a card adds its own voices.
        const matching = shared.voiceGroups
            .map((group, order) => ({ group, order }))
            .filter(({ group }) => fishGroupMatchesContext(group, active))
            .sort((a, b) => Number(a.group.cardAvatar === FISH_GENERAL_CARD) - Number(b.group.cardAvatar === FISH_GENERAL_CARD) || a.order - b.order)
            .map(({ group }) => group);
        for (const group of matching) {
            for (const [rawName, binding] of Object.entries(group.voices)) {
                const name = rawName.trim();
                if (!name || seen.has(name)) continue;
                seen.add(name);
                const voiceId = voiceIdFromBinding(binding, shared.language);
                const defaultVoice = bindingDefaultVoice(binding);
                const localized = isRecord(binding) ? Object.keys(binding).filter(key => key !== 'default' && cleanLine(binding[key], 256)) : [];
                rows.push({ name, voiceId, defaultVoice, localized, record: isRecord(binding) ? binding : null, groupId: group.id, groupName: group.name });
            }
        }
        return rows;
    }
    return Object.entries(shared.voices).map(([rawName, binding]) => {
        const name = String(rawName).trim();
        const voiceId = voiceIdFromBinding(binding, shared.language);
        const defaultVoice = bindingDefaultVoice(binding);
        const localized = isRecord(binding) ? Object.keys(binding).filter(key => key !== 'default' && cleanLine(binding[key], 256)) : [];
        return { name, voiceId, defaultVoice, localized, record: isRecord(binding) ? binding : null, groupId: '', groupName: 'Fish 对话音声' };
    }).filter(row => row.name);
}

export function getFishSpeakerList(extensionSettings, context) {
    return listFishBindings(extensionSettings, context)
        .filter(row => row.voiceId)
        .map(row => ({ name: row.name, description: `Fish 对话音声${row.groupName ? ` · ${row.groupName}` : ''} · ${row.voiceId}` }));
}

/**
 * Fish-only unbound policy used when assembling {{人声列表}}. Bound speakers
 * always win; the model emits a symbolic tier and never receives any API key.
 */
export function getFishUnboundGuidance(extensionSettings) {
    const shared = getFishSettings(extensionSettings);
    const mode = shared.unboundMode;
    const precedence = '这条规则只适用于 Fish，并且优先于上文提示词或示例里“从声音列表挑选/借用演员”的通用要求；上文示例仅用于展示 VOICE 格式，名单以上方系统提供的绑定角色为准，不要照抄示例角色。';
    if (mode === 'bound_only') {
        return '\n【Fish 未绑定角色策略：仅绑定角色】' + precedence + '只为上方绑定名单里的角色输出 VOICE，且 speaker 必须逐字使用名单中的名字。未列出的临时角色、路人、NPC、群演、画外音或旁白，无论戏份多少都不要输出 VOICE，也不要借用一个已绑定角色的名字或声线。不要输出 voice_tier。';
    }
    if (mode !== 'tier') return '';
    const defaultId = cleanLine(typeof shared.defaultVoice === 'string' ? shared.defaultVoice : voiceIdFromBinding(shared.defaultVoice, shared.language), 256);
    const available = [...FISH_VOICE_TIERS, ...shared.customVoiceTiers]
        .map(tier => ({ ...tier, custom: !FISH_TIER_BY_ID.has(tier.id) }))
        .filter(tier => shared.voiceTiers[tier.id] || defaultId);
    if (!available.length) {
        return '\n【Fish 未绑定角色策略】' + precedence + '当前尚无可用档位音色或默认音色。只为上方已绑定名单里的角色输出 VOICE，speaker 必须逐字使用名单中的名字；不要为任何未绑定角色输出 VOICE，也不要借用已绑定角色的名字。';
    }
    const choices = available.map(tier => `  - voice_tier=${tier.id}：${tier.label}${tier.custom ? '（自定义档位：按这段短描述判断人物是否属于此类，不必局限于性别或年龄）' : `（${tier.description}）`}`).join('\n');
    const exampleTier = available.find(tier => tier.custom)?.id || available[0].id;
    return '\n【Fish 未绑定角色策略：智能档位】' + precedence + '\n1. 说话人是上方绑定名单中的角色：必须使用 speaker=该角色名，沿用绑定音色；不要给该标签添加 voice_tier，也不要换用别的音色。\n2. 说话人不在绑定名单（包括临时出现的路人、NPC、群演、次抛角色或新角色）：根据原文中的性别、年龄、身份、气质、外形体型、职业、善恶立场与声线特征归类，speaker 仍填写原文中可辨识的真实称呼（用于显示是谁在说话；没有名字的旁白或画外音也要保留其身份），并在同一个 VOICE 标签里追加 voice_tier。系统会按档位选择 Fish 音色。不要因未绑定而省略这些对白，不要把他们改名为已绑定角色，也不要从绑定名单里借一个演员。\n3. 只有确实存在对白或明确发声时才输出 VOICE；纯动作、心理和环境描写不要凭空生成对白。\n4. voice_tier 是追加项，不是精简 VOICE 模板的理由：原模板里的 speaker、context_texts、ir_description、special_effects、spatial、loop、at 等通用字段仍必须完整保留。voice_tier 与 fish_text 都写在同一个完整 VOICE 方括号内。\n可选档位（既有通用声线档，也可能有创作者自定义的短描述档。请逐一比较下列标签和短描述，选最贴合该角色的一档；例如“男性中年反派”“男性胖子”这类自定义档，按语义判断即可。voice_tier 只能逐字取以下英文值）：\n' + choices + `\n档位字段写法：只展示 voice_tier 本身的格式，即在上方已经写完整的同一个 VOICE 方括号内、原有通用字段之间追加，例如追加 voice_tier=${exampleTier}。它不是独立标签，不能因此省略 speaker、context_texts、ir_description、special_effects、spatial、loop、at 等原字段；voice_tier 不带引号、不加方括号。不要输出任何 Fish 音色 ID 或 API Key。`;
}

/**
 * Single decision point for first-pass synthesis, regeneration and the
 * dispatcher. Precedence: explicit voice → bound speaker in current card →
 * unbound policy (default / AI tier / skip).
 */
export function resolveFishVoice(extensionSettings, options = {}) {
    const { speaker = '', explicitVoiceId = '', voiceTier = '', context } = options;
    const shared = getFishSettings(extensionSettings);
    const explicit = cleanLine(explicitVoiceId, 256).replace(/^fish:/i, '').trim();
    const wanted = typeof speaker === 'string' ? speaker.trim() : '';
    const fallbackId = cleanLine(typeof shared.defaultVoice === 'string' ? shared.defaultVoice : voiceIdFromBinding(shared.defaultVoice, shared.language), 256);
    if (explicit) return { voiceId: explicit, source: 'explicit', speaker: wanted, tierId: '' };
    if (wanted) {
        const bound = listFishBindings(extensionSettings, context).find(row => row.name === wanted && row.voiceId);
        if (bound) return { voiceId: bound.voiceId, source: 'bound', speaker: wanted, tierId: '', groupId: bound.groupId };
        // Manual regeneration accepts an already-resolved ID in the speaker slot.
        const byId = listFishBindings(extensionSettings, context).find(row => row.voiceId === wanted);
        if (byId) return { voiceId: byId.voiceId, source: 'bound', speaker: wanted, tierId: '' };
    }
    if (shared.unboundMode === 'bound_only') {
        return { voiceId: '', source: 'skipped', speaker: wanted, tierId: '' };
    }
    if (shared.unboundMode === 'tier') {
        // Only the explicit symbolic attribute selects a tier. A character
        // literally named e.g. "girl" is still an unbound speaker, not a hint.
        const tier = getFishVoiceTier(voiceTier, shared.customVoiceTiers);
        if (tier) {
            const tierVoice = shared.voiceTiers[tier.id] || fallbackId;
            return { voiceId: tierVoice, source: tierVoice ? (shared.voiceTiers[tier.id] ? 'tier' : 'default') : 'unconfigured', speaker: wanted, tierId: tier.id, tierLabel: tier.label };
        }
        return { voiceId: fallbackId, source: fallbackId ? 'default' : 'unconfigured', speaker: wanted, tierId: '' };
    }
    return { voiceId: fallbackId, source: fallbackId ? 'default' : 'unconfigured', speaker: wanted, tierId: '' };
}

/** Backward-compatible ID-only resolver. */
export function resolveFishVoiceId(extensionSettings, speaker = '', explicitVoiceId = '', context) {
    return resolveFishVoice(extensionSettings, { speaker, explicitVoiceId, context }).voiceId;
}

/**
 * Build a Fish POST /v1/tts request through SillyTavern's same-origin proxy.
 * Mirrors Fish 对话音声 browser-audio.mjs request shape and validation.
 */
export function buildFishRequest(input = {}) {
    const base = new URL(normalizeFishBaseUrl(input.baseUrl ?? FISH_DEFAULT_BASE_URL));
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey : '';
    if (!apiKey.trim() || /[\r\n]/.test(apiKey)) throw new Error('请先在 Fish 对话音声或「Fish 音声」设置中填写有效 API Key');
    const voiceId = cleanLine(input.voiceId, 256);
    if (!voiceId) throw new Error('请先为该角色绑定 Fish 音色 ID，或在 Fish 设置中填写默认音色 ID');
    const text = typeof input.text === 'string' ? input.text : '';
    const chars = Array.from(text).length;
    if (!text.trim() || chars > FISH_MAX_TEXT_CHARS) throw new Error(`Fish 语音文本须为 1–${FISH_MAX_TEXT_CHARS} 字符`);
    const model = normalizeFishModel(cleanLine(input.model, 128));
    if (!model) throw new Error('Fish 模型名称无效');
    const latency = normalizeFishLatency(input.latency);
    return {
        url: '/proxy/' + new URL('v1/tts', base).href,
        baseUrl: base.href,
        model,
        voiceId,
        latency,
        options: {
            method: 'POST',
            redirect: 'error',
            headers: {
                Authorization: 'Bearer ' + apiKey.trim(),
                model,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ text, reference_id: voiceId, format: 'mp3', latency }),
        },
    };
}

/**
 * Inline Fish directions are atomic with the following spoken character.
 * Spans use Unicode code-point offsets, in [start, end) form.
 */
function fishTagSpans(points, options = {}) {
    const spans = [];
    for (let i = 0; i < points.length; i++) {
        if (points[i] !== '[') continue;
        let j = i + 1;
        while (j < points.length && j - i <= 65 && points[j] !== '[' && points[j] !== ']'
            && points[j] !== '\n' && points[j] !== '\r') j++;
        if (j >= points.length || points[j] !== ']' || !normalizeFishExpressionTag(points.slice(i + 1, j).join(''), options)) continue;
        spans.push([i, Math.min(points.length, j + 2)]);
        i = j;
    }
    // Consecutive tags such as [long pause][crying]word are one indivisible
    // delivery instruction together with the word they modify.
    const merged = [];
    for (const [from, to] of spans) {
        const previous = merged[merged.length - 1];
        if (previous && from <= previous[1]) previous[1] = Math.max(previous[1], to);
        else merged.push([from, to]);
    }
    return merged;
}

/**
 * Locate balanced modern scoped tags. A tag wrapping a long phrase may cross a
 * chunk boundary; splitFishText closes it in one chunk and reopens it in the
 * next so every API request is independently valid.
 */
function fishScopedSpans(points) {
    const allowed = new Set(FISH_SCOPED_TAGS);
    const stack = [];
    const ranges = [];
    for (let i = 0; i < points.length; i++) {
        if (points[i] !== '<') continue;
        let cursor = i + 1;
        const closing = points[cursor] === '/';
        if (closing) cursor++;
        const nameStart = cursor;
        while (cursor < points.length && /[A-Za-z]/.test(points[cursor])) cursor++;
        const name = points.slice(nameStart, cursor).join('').toLowerCase();
        if (!allowed.has(name) || points[cursor] !== '>') continue;
        const end = cursor + 1;
        if (closing) {
            const opened = stack.pop();
            if (opened?.name === name) ranges.push({ ...opened, closeStart: i, closeEnd: end });
        } else {
            stack.push({ name, start: i, openEnd: end, closeStart: -1, closeEnd: -1 });
        }
        i = end - 1;
    }
    return { ranges, balanced: stack.length === 0 };
}

/**
 * Split long dialogue at natural boundaries without cutting bracket cues or
 * paired tags. Each chunk is non-blank and its original spoken slice is
 * <= maxChars code points; inserted closing/reopening scoped tags are small
 * protocol overhead and therefore may add a few characters to the wire text.
 */
export function splitFishText(text, maxChars = FISH_CHUNK_CHARS, options = {}) {
    if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > FISH_MAX_TEXT_CHARS) {
        throw new RangeError(`maxChars 须为 1–${FISH_MAX_TEXT_CHARS} 的整数`);
    }
    const actualOptions = typeof options === 'string' ? { model: options } : (options || {});
    const source = typeof text === 'string' ? text : '';
    const points = Array.from(source);
    if (!source.trim()) throw new Error('Fish 语音文本为空');
    const closers = new Set(Array.from('”’」』）)】》〉」』"\']'));
    const sentence = new Set(Array.from('。！？!?；;…\n'));
    const soft = new Set(Array.from('，,、：: \t\r'));
    const tagSpans = fishTagSpans(points, actualOptions);
    const { ranges: scopedRanges } = fishScopedSpans(points);
    // Keep each direction and scoped tag together with the next spoken code
    // point. Adjacent openers/closers merge into one protected span so a hard
    // limit can never start a chunk in the middle of a tag.
    const nextSpoken = from => {
        let cursor = from;
        while (cursor < points.length && /\s/.test(points[cursor])) cursor++;
        return Math.min(points.length, cursor + 1);
    };
    const atomicSpans = [];
    for (const span of tagSpans) atomicSpans.push([...span]);
    for (const range of scopedRanges) {
        atomicSpans.push([range.start, nextSpoken(range.openEnd)]);
        atomicSpans.push([range.closeStart, nextSpoken(range.closeEnd)]);
    }
    atomicSpans.sort((left, right) => left[0] - right[0]);
    const protectedSpans = [];
    for (const span of atomicSpans) {
        const previous = protectedSpans[protectedSpans.length - 1];
        if (previous && span[0] <= previous[1]) previous[1] = Math.max(previous[1], span[1]);
        else protectedSpans.push([...span]);
    }
    const cutsInsideTag = index => protectedSpans.some(([from, to]) => from < index && index < to);
    const chunks = [];
    let start = 0;
    while (start < points.length) {
        let end = Math.min(start + maxChars, points.length);
        if (end < points.length) {
            const floor = start + Math.floor(maxChars * 0.45);
            let sentenceBreak = -1;
            let softBreak = -1;
            for (let i = end - 1; i >= floor; i--) {
                const ch = points[i];
                if (sentence.has(ch) && !cutsInsideTag(i + 1)) { sentenceBreak = i + 1; break; }
                if (soft.has(ch) && softBreak < 0 && !cutsInsideTag(i)) softBreak = i;
            }
            if (sentenceBreak > start) {
                end = sentenceBreak;
                while (end < points.length && end - start < maxChars && closers.has(points[end])) end++;
            } else if (softBreak > start) {
                end = softBreak;
            }
        }
        // A hard boundary inside a direction/tag chain moves forward to the
        // end of its protected first spoken character. The extra bytes are
        // annotation overhead, never lost dialogue or mismatched markup.
        if (end < points.length && cutsInsideTag(end)) {
            const span = protectedSpans.find(([from, to]) => from < end && end < to);
            end = Math.max(end, span[1]);
        }
        // Only scopes opened before this chunk need to be reopened; a tag that
        // already starts this chunk is present in rawChunk verbatim.
        const reopened = scopedRanges
            .filter(range => range.start < start && start <= range.closeStart)
            .sort((left, right) => left.start - right.start);
        // Scopes still open at end must be closed in this chunk, including a
        // reopened scope whose original closing tag belongs to a later chunk.
        const activeAtEnd = scopedRanges
            .filter(range => range.start < end && end <= range.closeStart)
            .sort((left, right) => left.start - right.start);
        const prefix = reopened.map(range => `<${range.name}>`).join('');
        const suffix = activeAtEnd.slice().reverse().map(range => `</${range.name}>`).join('');
        const rawChunk = points.slice(start, end).join('');
        const chunk = (prefix + rawChunk + suffix).trim();
        // A boundary beside a closing-only tag chain can produce a valid but
        // silent chunk (for example "<soft></soft>"). It carries no speech
        // and must not become a billed Fish request.
        if (chunk && stripFishExpressionTags(chunk, actualOptions).trim()) chunks.push(chunk);
        start = end;
        while (start < points.length && /\s/.test(points[start])) start++;
    }
    if (!chunks.length) throw new Error('Fish 语音文本为空');
    return chunks;
}

/** Stable, dependency-free cache key; every synthesis-affecting field is included. */
export function createFishCacheKey(input = {}) {
    const text = String(input.text ?? '');
    const base = typeof input.baseUrl === 'string' && input.baseUrl.trim() ? input.baseUrl.trim() : FISH_DEFAULT_BASE_URL;
    const payload = JSON.stringify([
        'fish-tts-modern-v2', base, normalizeFishModel(input.model), normalizeFishLatency(input.latency),
        input.voiceId || '', input.speaker || '', text, String(input.contextTexts ?? ''),
    ]);
    let a = 0x811c9dc5, b = 0x9e3779b9;
    for (let i = 0; i < payload.length; i++) {
        const code = payload.charCodeAt(i);
        a = Math.imul(a ^ code, 0x01000193);
        b = Math.imul(b ^ code, 0x85ebca6b);
        b = (b << 13) | (b >>> 19);
    }
    return `fish-tts-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}-${Array.from(text).length}`;
}

function bytesAscii(bytes, start, end) {
    let out = '';
    for (let i = start; i < end && i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
}

/** Detect real audio by header signature; generic proxy content-types are not enough. */
export function detectFishAudioType(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null;
    if (bytes.length >= 10 && bytesAscii(bytes, 0, 3) === 'ID3' && bytes[3] >= 2 && bytes[3] <= 4
        && bytes[6] < 128 && bytes[7] < 128 && bytes[8] < 128 && bytes[9] < 128) return 'audio/mpeg';
    if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x18) !== 0x08
        && (bytes[1] & 0x06) !== 0 && (bytes[2] & 0xf0) !== 0 && (bytes[2] & 0xf0) !== 0xf0
        && (bytes[2] & 0x0c) !== 0x0c) return 'audio/mpeg';
    if (bytes.length >= 12 && bytesAscii(bytes, 0, 4) === 'RIFF' && bytesAscii(bytes, 8, 12) === 'WAVE') return 'audio/wav';
    if (bytes.length >= 27 && bytesAscii(bytes, 0, 4) === 'OggS' && bytes[4] === 0) return 'audio/ogg';
    if (bytes.length >= 8 && bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) return 'audio/flac';
    return null;
}

export class FishApiError extends Error {
    constructor(message, { status = 0, code = 'fish_error', cause } = {}) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = 'FishApiError';
        this.status = status;
        this.code = code;
    }
}

function redact(text, secret) {
    let out = String(text ?? '');
    if (secret && secret.length >= 3) out = out.split(secret).join('[已隐藏]');
    return out.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [已隐藏]');
}

function upstreamDetail(body, secret) {
    let detail = '';
    if (body && typeof body === 'object') {
        const e = body.error;
        if (typeof e === 'string') detail = e;
        else if (e && typeof e === 'object') detail = e.message || e.detail || e.code || '';
        if (!detail) detail = body.message || body.detail || body.msg || '';
        if (detail && typeof detail === 'object') { try { detail = JSON.stringify(detail); } catch { detail = ''; } }
    }
    return redact(String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 260), secret);
}

function statusMessage(status, detail) {
    const base = status === 400 ? 'Fish API 拒绝了请求（400）：请检查音色 ID、模型和文本。'
        : status === 401 ? 'Fish API 鉴权失败（401）：请检查 API Key 是否正确或已失效。'
        : status === 402 ? 'Fish API 额度不足（402）：请检查账户余额或模型配额。'
        : status === 403 ? 'Fish API 拒绝访问（403）：请检查 API Key 权限或账户状态。'
        : status === 404 ? 'Fish API 或 CorsProxy 返回 404：请确认酒馆 config.yaml 的 enableCorsProxy: true 并重启，同时检查 Base URL 和模型。'
        : status === 413 ? 'Fish API 返回 413：语音文本或请求体过大。'
        : status === 422 ? 'Fish API 无法处理该请求（422）：请检查音色 ID、模型、文本与参数。'
        : status === 429 ? 'Fish API 限流或额度受限（429）：请稍后再试，并检查账户额度。'
        : status >= 500 ? `Fish API 暂时异常（${status}）：请稍后重试。`
        : `Fish API 请求失败（HTTP ${status}）。`;
    return detail ? `${base} 详情：${detail}` : base;
}

function abortError() {
    return new DOMException('Fish 语音合成已取消', 'AbortError');
}

async function readAudioResponse(response, controller, secret) {
    const rawType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    const declaredLength = Number(response.headers?.get?.('content-length')) || 0;
    if (declaredLength > FISH_MAX_AUDIO_BYTES) {
        controller.abort();
        throw new FishApiError('Fish 音频超过 25 MB 限制', { code: 'too_large' });
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
        const buffer = new Uint8Array(await response.arrayBuffer());
        if (buffer.byteLength > FISH_MAX_AUDIO_BYTES) throw new FishApiError('Fish 音频超过 25 MB 限制', { code: 'too_large' });
        return buffer;
    }
    const reader = response.body.getReader();
    const pieces = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const piece = value instanceof Uint8Array ? value : new Uint8Array(value);
            total += piece.byteLength;
            if (total > FISH_MAX_AUDIO_BYTES) {
                try { await reader.cancel(); } catch { /* ignore */ }
                throw new FishApiError('Fish 音频超过 25 MB 限制', { code: 'too_large' });
            }
            pieces.push(piece);
        }
    } finally {
        try { reader.releaseLock(); } catch { /* ignore */ }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const piece of pieces) { bytes.set(piece, offset); offset += piece.byteLength; }
    return bytes;
}

/**
 * Synthesize dialogue. Text > 1800 code points is synthesized sequentially in
 * natural chunks and returned as one Blob. Requests are never retried here:
 * a retry after a dropped connection could bill the same text twice.
 *
 * @returns {Promise<{blob: Blob, mime: string, bytes: number, chunks: Array<{chars:number,bytes:number}>}>}
 */
export async function synthesizeFishAudio(input = {}, fetcher = globalThis.fetch) {
    if (typeof fetcher !== 'function') throw new FishApiError('当前环境不支持 fetch', { code: 'unsupported' });
    const timeoutMs = Math.min(600000, Math.max(1000, Number(input.timeoutMs) || FISH_DEFAULT_TIMEOUT_MS));
    const parts = splitFishText(input.text, input.maxChunkChars || FISH_CHUNK_CHARS);
    if (input.signal?.aborted) throw abortError();
    const audios = [];
    let mime = '';
    const updates = [];
    for (let index = 0; index < parts.length; index++) {
        const chunk = parts[index];
        // Build inside the loop so validation failures never make a partial request.
        const request = buildFishRequest({ ...input, text: chunk });
        const controller = new AbortController();
        let timedOut = false;
        const onAbort = () => controller.abort();
        input.signal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
        try {
            if (input.signal?.aborted) throw abortError();
            input.onProgress?.({ phase: 'requesting', index, total: parts.length });
        let response;
        let rateLimitRetries = 0;
        const maxRateLimitRetries = Math.min(4, Math.max(0, Math.trunc(Number(input.rateLimitRetries ?? FISH_DEFAULT_RATE_LIMIT_RETRIES))));
        for (;;) {
            try {
                response = await fetcher(request.url, { ...request.options, signal: controller.signal });
            } catch (error) {
                if (input.signal?.aborted) throw abortError();
                if (timedOut) throw new FishApiError(`Fish 合成超时（${Math.round(timeoutMs / 1000)} 秒）；未自动重试，以免重复计费。`, { code: 'timeout', cause: error });
                if (error?.name === 'AbortError') throw error;
                throw new FishApiError('Fish 请求未能到达服务：请检查网络、VPN、HTTPS 证书及酒馆 enableCorsProxy 设置；未自动重试。', { code: 'network', cause: error });
            }
            if (response.status !== 429 || rateLimitRetries >= maxRateLimitRetries) break;
            // A 429 is an admission refusal, not a billed partial render. Drain
            // its small response, then retry this same chunk with bounded backoff.
            try { await response.text(); } catch { /* ignore rejected body */ }
            rateLimitRetries += 1;
            const waitMs = fishRetryAfterMs(response, rateLimitRetries - 1, input.retryBaseDelayMs ?? 1000);
            input.onProgress?.({ phase: 'rate-limited', index, total: parts.length, attempt: rateLimitRetries, waitMs });
            if (waitMs > 0) {
                await new Promise((resolve, reject) => {
                    const onTimer = () => { cleanup(); resolve(); };
                    const onStop = () => { cleanup(); reject(input.signal?.aborted ? abortError() : new FishApiError('Fish 合成等待限流重试时超时。', { code: 'timeout' })); };
                    const cleanup = () => { clearTimeout(timerId); controller.signal.removeEventListener('abort', onStop); };
                    const timerId = setTimeout(onTimer, waitMs);
                    controller.signal.addEventListener('abort', onStop, { once: true });
                });
            }
            if (input.signal?.aborted) throw abortError();
        }
            if (!response.ok) {
                let body = null;
                try {
                    const raw = await response.text();
                    if (raw.length <= 32768) { try { body = JSON.parse(raw); } catch { body = raw; } }
                } catch { /* status is enough */ }
                const detail = upstreamDetail(body, input.apiKey);
                throw new FishApiError(statusMessage(response.status, detail), { status: response.status, code: 'http' });
            }
            let bytes;
            try {
                bytes = await readAudioResponse(response, controller, input.apiKey);
            } catch (error) {
                if (error instanceof FishApiError) throw error;
                if (input.signal?.aborted) throw abortError();
                if (timedOut) throw new FishApiError(`Fish 读取音频超时（${Math.round(timeoutMs / 1000)} 秒）；未自动重试。`, { code: 'timeout', cause: error });
                throw new FishApiError('Fish 返回的音频流中断；未自动重试，以免重复计费。请检查网络后手动重新生成。', { code: 'stream', cause: error });
            }
            if (!bytes.byteLength) throw new FishApiError('Fish API 返回了空音频。', { code: 'empty' });
            const rawType = String(response.headers?.get?.('content-type') || '').toLowerCase();
            const detected = detectFishAudioType(bytes);
            if (!detected && !/^audio\/[a-z0-9.+-]+/.test(rawType)) {
                throw new FishApiError('Fish/CorsProxy 返回的内容不是可识别的音频。请确认代理没有返回 HTML 错误页，并检查接口配置。', { code: 'not_audio' });
            }
            const type = detected || rawType.split(';')[0].trim();
            if (!mime) mime = type;
            else if (mime !== type) throw new FishApiError('Fish 分段返回了不一致的音频格式，请稍后重试。', { code: 'format' });
            audios.push(bytes);
            updates.push({ chars: Array.from(chunk).length, bytes: bytes.byteLength });
            input.onProgress?.({ phase: 'done', index, total: parts.length });
        } finally {
            clearTimeout(timer);
            input.signal?.removeEventListener('abort', onAbort);
        }
    }
    const total = audios.reduce((sum, bytes) => sum + bytes.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const bytes of audios) { merged.set(bytes, offset); offset += bytes.byteLength; }
    const blob = new Blob([merged], { type: mime });
    return { blob, mime, bytes: total, chunks: updates };
}
