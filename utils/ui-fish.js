/**
 * 「Fish 音声」settings tab for st-immersive-sound.
 * Shared service settings + card-scoped voice groups + unbound-voice policy.
 * The grouped schema lives beside Fish 对话音声's legacy flat `voices` map.
 */
import { extension_settings } from '../../../../extensions.js';
import { saveSettingsDebounced } from '../../../../../script.js';
import {
    FISH_SETTINGS_EVENT, FISH_MODELS, FISH_LATENCY_MODES, FISH_GENERAL_CARD, FISH_VOICE_TIERS, FISH_UNBOUND_MODES,
    FISH_MAX_CUSTOM_TIERS, FISH_CUSTOM_TIER_LABEL_MAX, normalizeCustomVoiceTiers,
    getFishSettings, ensureFishSettings, normalizeFishBaseUrl, getFishRuntimeContext,
    bindingDefaultVoice, voiceIdFromBinding, synthesizeFishAudio, listFishBindings,
    normalizeFishModel, normalizeFishLatency,
} from './fish-core.js';

const OWNER_KEY = 'st-immersive-sound';
const MAX_BINDINGS = 2000;
const MAX_GROUPS = 100;
const MAX_QUICK_RESULTS = 80;
const UI = {
    initialized: false, loading: false, dirty: false, testing: false, nextRowId: 1,
    groups: [], activeId: '', draftMode: 'default', draftTiers: {}, customTiers: [], quickRowId: 0, previewAudio: null,
    previewUrl: '', previewAbort: null, exportUrl: '', initializedMessage: '',
};
const el = id => document.getElementById(id);
function toast(type, message) { try { globalThis.toastr?.[type]?.(message); } catch { /* optional */ } }
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function clean(value, max = 256) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
function newUid() {
    try { return `g-${globalThis.crypto.randomUUID()}`; }
    catch { return `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`; }
}
function newCustomTierId() {
    let id;
    do { id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`; }
    while (UI.customTiers.some(tier => tier.id === id));
    return id;
}
function draftTierDefinitions() {
    return [
        ...FISH_VOICE_TIERS.map(tier => ({ ...tier, custom: false })),
        ...UI.customTiers.map(tier => ({ ...tier, description: '自定义声线档位', custom: true })),
    ];
}
function readLocalFishSettings() {
    const local = extension_settings?.[OWNER_KEY]?.fish;
    const latency = normalizeFishLatency(local?.latency);
    const rawTimeout = Number(local?.timeoutSec);
    return { latency, timeoutSec: Number.isFinite(rawTimeout) ? Math.min(300, Math.max(15, Math.round(rawTimeout))) : 120 };
}
function setStatus(message, kind = 'info') {
    const box = el('fish_is_status');
    if (!box) return;
    const icons = { info: 'fa-circle-info', ok: 'fa-circle-check', error: 'fa-circle-exclamation', busy: 'fa-spinner fa-spin', warn: 'fa-triangle-exclamation' };
    box.classList.remove('is-ok', 'is-error', 'is-busy', 'is-warn');
    if (kind !== 'info') box.classList.add(`is-${kind}`);
    const icon = box.querySelector('i'); const text = box.querySelector('span');
    if (icon) icon.className = `fa-solid ${icons[kind] || icons.info}`;
    if (text) text.textContent = message;
}
function markDirty() {
    if (UI.loading || !UI.initialized) return;
    UI.dirty = true;
    const badge = el('fish_is_dirty_badge'); if (badge) badge.hidden = false;
}
function clearDirty() {
    UI.dirty = false;
    const badge = el('fish_is_dirty_badge'); if (badge) badge.hidden = true;
}
function populateModelSuggestions() {
    const list = el('fish_is_model_list'); if (!list) return;
    list.textContent = '';
    for (const model of FISH_MODELS) { const option = document.createElement('option'); option.value = model; list.append(option); }
}

/* ---------- drafts ---------- */
function draftRowFromValue(name, value) {
    const record = isRecord(value) ? value : null;
    const shared = getFishSettings(extension_settings);
    const originalVoice = bindingDefaultVoice(value);
    const effectiveVoice = voiceIdFromBinding(value, shared.language);
    return {
        id: UI.nextRowId++, name: String(name || '').trim(), voice: originalVoice, originalVoice, effectiveVoice,
        record, localizedKeys: record ? Object.keys(record).filter(key => key !== 'default' && clean(record[key])) : [],
        el: null, nameInput: null, voiceInput: null, warningEl: null,
    };
}
function rowBindingValue(row) {
    const voice = String(row.voice || '').trim();
    if (row.record) {
        const copy = {};
        for (const [key, value] of Object.entries(row.record)) if (typeof value === 'string' && value.trim()) copy[key] = value.trim();
        if (voice !== row.originalVoice) { if (voice) copy.default = voice; else delete copy.default; }
        return Object.keys(copy).length ? copy : '';
    }
    return voice;
}
function newGroup(source = {}) {
    const ctx = getFishRuntimeContext();
    // An empty avatar is a real, safe state: the group is a draft roster that
    // is not attached to any character card and never enters the AI context.
    // Only an explicit "*" opts into the general baseline for every card.
    const avatar = Object.hasOwn(source, 'cardAvatar') ? clean(source.cardAvatar, 512) : (ctx.avatar || '');
    const cardName = avatar === FISH_GENERAL_CARD ? '通用（所有角色卡）'
        : avatar ? (clean(source.cardName, 160) || (avatar === ctx.avatar ? ctx.name : avatar)) : '';
    return {
        uid: newUid(), id: clean(source.id, 100) || `fish-grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name: clean(source.name, 80) || '新分组', cardAvatar: avatar, cardName, enabled: source.enabled !== false,
        rows: Array.isArray(source.rows) ? source.rows : [],
    };
}
function allRows() { return UI.groups.flatMap(group => group.rows); }
function activeGroup() { return UI.groups.find(group => group.uid === UI.activeId) || null; }
function getRuntimeCards() {
    const ctx = getFishRuntimeContext();
    let characters = [];
    try { characters = globalThis.SillyTavern?.getContext?.()?.characters || []; } catch { /* optional */ }
    const cards = [];
    const seen = new Set();
    for (const character of Array.isArray(characters) ? characters : []) {
        const avatar = clean(character?.avatar, 512); if (!avatar || seen.has(avatar)) continue;
        seen.add(avatar); cards.push({ avatar, name: clean(character?.name, 160) || avatar });
    }
    if (ctx.avatar && !seen.has(ctx.avatar)) cards.unshift({ avatar: ctx.avatar, name: ctx.name || ctx.avatar });
    return { ctx, cards };
}
function buildCardsFromShared(shared) {
    if (shared.hasVoiceGroups) {
        return shared.voiceGroups.map(group => newGroup({
            id: group.id, name: group.name, cardAvatar: group.cardAvatar, cardName: group.cardName, enabled: group.enabled,
            rows: Object.entries(group.voices).map(([name, value]) => draftRowFromValue(name, value)),
        }));
    }
    // Lossless first-load migration. Legacy rows have no card identity. If a
    // card is open it becomes a visible, unsaved draft owner; otherwise the
    // rows stay unassigned until the user chooses a card. They are never
    // guessed to be "general" or silently sent to another card's context.
    const entries = Object.entries(shared.voices);
    if (!entries.length) return [];
    const ctx = getFishRuntimeContext();
    UI.legacyMigration = true;
    const group = newGroup({ id: 'fish-grp-legacy', name: `原绑定 · ${ctx.name || '待归属角色卡'}`.slice(0, 80), cardAvatar: ctx.avatar || '', cardName: ctx.avatar ? ctx.name : '' });
    group.rows = entries.map(([name, value]) => draftRowFromValue(name, value));
    return [group];
}

/* ---------- load / render ---------- */
function loadForm(message = '') {
    UI.loading = true;
    const shared = getFishSettings(extension_settings);
    const local = readLocalFishSettings();
    el('fish_is_base_url').value = shared.baseUrl || '';
    el('fish_is_model').value = shared.model || '';
    el('fish_is_api_key').value = typeof shared.savedApiKey === 'string' ? shared.savedApiKey : '';
    el('fish_is_latency').value = local.latency;
    el('fish_is_timeout').value = String(local.timeoutSec);
    el('fish_is_default_voice').value = typeof shared.defaultVoice === 'string' ? shared.defaultVoice : voiceIdFromBinding(shared.defaultVoice, shared.language);
    UI.draftMode = FISH_UNBOUND_MODES.includes(shared.unboundMode) ? shared.unboundMode : 'default';
    el('fish_is_unbound_mode').value = UI.draftMode;
    UI.customTiers = shared.customVoiceTiers.map(tier => ({ id: tier.id, label: tier.label }));
    UI.draftTiers = Object.fromEntries(draftTierDefinitions().map(tier => [tier.id, shared.voiceTiers[tier.id] || '']));
    UI.quickRowId = 0;
    renderTierInputs();
    UI.legacyMigration = false;
    UI.groups = buildCardsFromShared(shared);
    if (UI.groups.length && !UI.groups.some(group => group.uid === UI.activeId)) UI.activeId = UI.groups[0].uid;
    if (!UI.groups.length) UI.activeId = '';
    if (!el('fish_is_api_key').type) el('fish_is_api_key').type = 'password';
    clearDirty();
    UI.loading = false;
    if (UI.legacyMigration) markDirty();
    renderAll();
    if (UI.legacyMigration) {
        const ctx = getFishRuntimeContext();
        const owner = ctx.avatar ? `已暂绑定当前角色卡「${ctx.name || ctx.avatar}」` : '旧数据没有记录归属，已暂标为「未绑定角色卡」，暂不进入任何卡的上下文';
        setStatus(`检测到旧版扁平绑定：已无损整理为一个待保存分组，${owner}。请确认「绑定角色卡」后点击「保存全部设置」；其他角色卡不会读取这组角色。`, 'warn');
    }
    else setStatus(message || '已载入共享配置。未绑定策略与角色分组只影响声临其境的 Fish 音色选择。', message ? 'ok' : 'info');
}
function renderTierInputs() {
    const grid = el('fish_is_tiers'); if (!grid) return;
    const customCount = UI.customTiers.length;
    grid.innerHTML = `<div class="fish-subhead"><span><i class="fa-solid fa-layer-group"></i> 声音档位默认音色 <span style="font-weight:400;opacity:.66">（内置 ${FISH_VOICE_TIERS.length} 档 + 自定义 ${customCount} 档 · 仅在智能档位策略下使用）</span></span><span class="fish-tier-actions"><span class="fish-muted">留空的档位回退到全局默认音色</span><button type="button" class="fish-soft-btn fish-add-tier-btn" id="fish_is_add_tier"${customCount >= FISH_MAX_CUSTOM_TIERS ? ' disabled' : ''} title="${customCount >= FISH_MAX_CUSTOM_TIERS ? `最多添加 ${FISH_MAX_CUSTOM_TIERS} 个自定义档位` : '添加一个“短描述 → 音色 ID”的自定义档位'}"><i class="fa-solid fa-plus"></i> 添加自定义档位</button></span></div>
        <div class="fish-tiers-grid">${FISH_VOICE_TIERS.map(tier => `
        <label class="fish-tier-field" for="fish_is_tier_${tier.id}">
            <span class="fish-tier-title"><strong>${esc(tier.label)}</strong><code>${esc(tier.id)}</code></span>
            <input id="fish_is_tier_${tier.id}" class="st-is-text-input" data-fish-tier="${esc(tier.id)}" type="text" maxlength="256" spellcheck="false" autocomplete="off" placeholder="音色 ID（留空回退全局默认）" value="${esc(UI.draftTiers[tier.id] || '')}" />
            <small>${esc(tier.description)}</small>
        </label>`).join('')}${UI.customTiers.map(tier => `
        <div class="fish-tier-field is-custom" data-fish-custom-tier="${esc(tier.id)}">
            <span class="fish-tier-title"><strong><i class="fa-solid fa-wand-magic-sparkles"></i> 自定义档位</strong><span class="fish-tier-title-tools"><code>${esc(tier.id)}</code><button type="button" class="fish-tier-remove" data-fish-tier-remove="${esc(tier.id)}" title="删除这个自定义档位（保存前刷新可恢复）" aria-label="删除自定义档位 ${esc(tier.label || tier.id)}"><i class="fa-solid fa-xmark"></i></button></span></span>
            <input class="st-is-text-input fish-tier-desc-input" data-fish-tier-label="${esc(tier.id)}" type="text" maxlength="${FISH_CUSTOM_TIER_LABEL_MAX}" spellcheck="false" autocomplete="off" placeholder="短描述，如：男性中年反派" aria-label="自定义档位短描述" value="${esc(tier.label)}" />
            <input id="fish_is_tier_${esc(tier.id)}" class="st-is-text-input" data-fish-tier="${esc(tier.id)}" type="text" maxlength="256" spellcheck="false" autocomplete="off" placeholder="对应的 Fish 音色 ID（留空回退）" aria-label="${esc(tier.label || '自定义档位')}的音色 ID" value="${esc(UI.draftTiers[tier.id] || '')}" />
            <small>AI 按短描述自动归类未绑定角色；描述只用于分档，不会作为音色 ID 发给 Fish。</small>
        </div>`).join('')}</div>`;
    for (const input of grid.querySelectorAll('[data-fish-tier]')) input.addEventListener('input', event => {
        UI.draftTiers[event.currentTarget.dataset.fishTier] = event.currentTarget.value.trim(); markDirty(); updateFishMeta();
    });
    for (const input of grid.querySelectorAll('[data-fish-tier-label]')) input.addEventListener('input', event => {
        const tier = UI.customTiers.find(item => item.id === event.currentTarget.dataset.fishTierLabel);
        if (!tier) return;
        tier.label = event.currentTarget.value.slice(0, FISH_CUSTOM_TIER_LABEL_MAX); markDirty(); updateUnboundHint();
    });
    for (const button of grid.querySelectorAll('[data-fish-tier-remove]')) button.addEventListener('click', event => {
        const id = event.currentTarget.dataset.fishTierRemove; const index = UI.customTiers.findIndex(tier => tier.id === id);
        if (index < 0) return;
        const [removed] = UI.customTiers.splice(index, 1); delete UI.draftTiers[id];
        markDirty(); renderTierInputs(); updateFishMeta();
        setStatus(`已从草稿移除自定义档位「${removed.label || '未命名'}」；其他档位与角色绑定不受影响，保存后生效。`, 'info');
    });
    el('fish_is_add_tier')?.addEventListener('click', addCustomVoiceTier);
}
function addCustomVoiceTier() {
    if (UI.customTiers.length >= FISH_MAX_CUSTOM_TIERS) { setStatus(`最多添加 ${FISH_MAX_CUSTOM_TIERS} 个自定义档位。`, 'warn'); return; }
    const id = newCustomTierId(); UI.customTiers.push({ id, label: '' }); UI.draftTiers[id] = '';
    UI.draftMode = el('fish_is_unbound_mode')?.value || UI.draftMode; markDirty(); renderTierInputs(); updateFishMeta();
    const input = el('fish_is_tiers')?.querySelector(`[data-fish-tier-label="${id}"]`); input?.focus(); input?.scrollIntoView({ block: 'nearest' });
    setStatus('已添加自定义档位草稿：先填写一句短描述，再填对应的 Fish 音色 ID，最后保存。', 'info');
}
function groupScopeState(group, ctx = getFishRuntimeContext()) {
    if (!group.enabled) return { active: false, label: '已停用' };
    if (group.cardAvatar === FISH_GENERAL_CARD) return { active: true, label: '通用 · 所有角色卡生效' };
    if (!group.cardAvatar) return { active: false, label: '未绑定角色卡 · 暂不生效' };
    if (ctx.avatar && group.cardAvatar === ctx.avatar) return { active: true, label: '当前角色卡生效' };
    return { active: false, label: `仅在「${group.cardName || group.cardAvatar}」生效` };
}
function groupAppliesNow(group, ctx) {
    if (!group.enabled) return false;
    if (group.cardAvatar === FISH_GENERAL_CARD) return true;
    if (!group.cardAvatar) return false;
    if (ctx.avatar) return group.cardAvatar === ctx.avatar;
    return Boolean(ctx.name && group.cardName === ctx.name);
}
function renderGroupTabs() {
    const tabs = el('fish_is_group_tabs'); if (!tabs) return;
    tabs.innerHTML = '';
    for (const group of UI.groups) {
        const button = document.createElement('button'); button.type = 'button'; button.dataset.groupTab = group.uid;
        button.className = `fish-group-tab${group.uid === UI.activeId ? ' is-active' : ''}${group.enabled ? '' : ' is-disabled'}`;
        button.setAttribute('role', 'tab'); button.setAttribute('aria-selected', String(group.uid === UI.activeId));
        button.title = `${group.name} · ${groupScopeState(group).label}`;
        button.innerHTML = `<i class="fa-solid ${group.cardAvatar === FISH_GENERAL_CARD ? 'fa-layer-group' : 'fa-address-book'}"></i><span class="fish-group-tab-name">${esc(group.name)}</span><span class="fish-group-tab-count">${group.rows.length}</span>`;
        button.addEventListener('click', () => { UI.activeId = group.uid; renderGroupTabs(); renderGroupEditor(); });
        tabs.append(button);
    }
}
function cardOptions(group, ctx, cards) {
    const options = [
        { value: '', label: '未绑定角色卡（暂不生效，不进入提示词）' },
        { value: FISH_GENERAL_CARD, label: '通用 · 所有角色卡（始终生效）' },
    ];
    for (const card of cards) options.push({ value: card.avatar, label: `${card.name}${card.avatar === ctx.avatar ? '（当前角色卡）' : ''}` });
    if (group.cardAvatar && group.cardAvatar !== FISH_GENERAL_CARD && !options.some(item => item.value === group.cardAvatar)) {
        options.push({ value: group.cardAvatar, label: `${group.cardName || '已移除的角色卡'}（不在当前列表）` });
    }
    return options.map(item => `<option value="${esc(item.value)}"${item.value === group.cardAvatar ? ' selected' : ''}>${esc(item.label)}</option>`).join('');
}
function renderGroupEditor() {
    const host = el('fish_is_group_editor'); if (!host) return;
    const group = activeGroup();
    if (!group) {
        host.innerHTML = '<div class="fish-groups-empty"><i class="fa-solid fa-folder-open"></i><strong>还没有角色分组</strong><p>新建一个分组并绑定到角色卡，或导入当前角色卡的角色名。</p></div>';
        updateFishMeta(); return;
    }
    const { ctx, cards } = getRuntimeCards();
    const scope = groupScopeState(group, ctx);
    host.innerHTML = `
        <div class="fish-group-editor-head">
            <div class="fish-group-identity">
                <label for="fish_is_group_name"><span>分组名称</span><input id="fish_is_group_name" class="st-is-text-input" type="text" maxlength="80" spellcheck="false" autocomplete="off" value="${esc(group.name)}" /></label>
                <label for="fish_is_group_card"><span>绑定角色卡</span><select id="fish_is_group_card" class="st-is-select">${cardOptions(group, ctx, cards)}</select></label>
                <label class="fish-group-enabled" for="fish_is_group_enabled"><input id="fish_is_group_enabled" type="checkbox"${group.enabled ? ' checked' : ''}/><span>启用分组</span></label>
            </div>
            <div class="fish-group-state" id="fish_is_group_state"><span class="fish-scope-pill${scope.active ? ' is-active' : ''}"><i class="fa-solid ${scope.active ? 'fa-circle-check' : 'fa-circle-pause'}"></i> ${esc(scope.label)}</span><span class="fish-group-hint">仅启用且绑定当前卡的分组与「通用」分组会进入 AI 名单；未绑定角色卡、停用或绑定其他卡的分组不会发送任何角色名给上下文，也不会触发 Fish 请求。</span></div>
        </div>
        <div class="fish-binding-toolbar">
            <div class="fish-binding-search"><i class="fa-solid fa-magnifying-glass"></i><input id="fish_is_search" type="search" autocomplete="off" placeholder="筛选本组角色名 / 音色 ID…" /></div>
            <button type="button" class="fish-soft-btn" id="fish_is_import_characters" title="把当前打开的角色卡全部角色名加入本组（已有同名会跳过，音色待填写）"><i class="fa-solid fa-user-plus"></i> 导入当前卡角色名</button>
            <button type="button" class="fish-soft-btn" id="fish_is_add_binding"><i class="fa-solid fa-plus"></i> 添加角色</button>
            <button type="button" class="fish-soft-btn" id="fish_is_duplicate_group" title="复制本分组的角色与音色，创建一个独立草稿"><i class="fa-solid fa-clone"></i> 复制分组</button>
            <button type="button" class="fish-soft-btn is-danger" id="fish_is_delete_group" title="删除当前分组草稿；保存前刷新页面可恢复"><i class="fa-solid fa-trash-can"></i> 删除分组</button>
        </div>
        <div class="fish-binding-table" role="table" aria-label="角色声音绑定">
            <div class="fish-binding-head" role="row"><span title="从已有角色与音色中选择，自动填入本行">快绑</span><span>角色名（与说话人完全一致）</span><span>Fish 音色 ID（reference_id）</span><span>试听</span><span>操作</span></div>
            <div id="fish_is_bindings" class="fish-bindings" role="rowgroup"></div>
            <div id="fish_is_no_matches" class="fish-no-matches" hidden><i class="fa-solid fa-filter-circle-xmark"></i> 当前分组没有符合筛选条件的角色</div>
        </div>`;
    el('fish_is_group_name').addEventListener('input', event => {
        group.name = event.currentTarget.value.slice(0, 80); markDirty();
        const label = el('fish_is_group_tabs')?.querySelector(`[data-group-tab="${group.uid}"] .fish-group-tab-name`); if (label) label.textContent = group.name || '未命名分组';
        updateFishMeta();
    });
    el('fish_is_group_card').addEventListener('change', event => {
        group.cardAvatar = event.currentTarget.value;
        group.cardName = group.cardAvatar === FISH_GENERAL_CARD ? '通用（所有角色卡）' : (cards.find(card => card.avatar === group.cardAvatar)?.name || group.cardAvatar);
        markDirty(); renderGroupTabs(); updateFishMeta();
    });
    el('fish_is_group_enabled').addEventListener('change', event => { group.enabled = event.currentTarget.checked; markDirty(); renderGroupTabs(); updateFishMeta(); });
    el('fish_is_search').addEventListener('input', applyBindingFilter);
    el('fish_is_import_characters').addEventListener('click', importCurrentCardCharacters);
    el('fish_is_add_binding').addEventListener('click', () => addEmptyBinding(true));
    el('fish_is_duplicate_group').addEventListener('click', duplicateActiveGroup);
    el('fish_is_delete_group').addEventListener('click', deleteActiveGroup);
    renderBindings();
}
function renderBindings(focusRowId = 0) {
    const list = el('fish_is_bindings'); const group = activeGroup(); if (!list || !group) return;
    list.textContent = '';
    if (!group.rows.some(row => row.id === UI.quickRowId)) UI.quickRowId = 0;
    for (const row of group.rows) {
        const dom = document.createElement('div'); dom.className = 'fish-binding-row'; dom.dataset.rowUid = row.id; dom.setAttribute('role', 'row');
        dom.innerHTML = `<button type="button" class="fish-round-btn fish-quick-btn" title="快速绑定：从已有角色与音色中选择" aria-label="快速绑定 ${esc(row.name || '本行角色')}" aria-expanded="false"><i class="fa-solid fa-bolt"></i></button>
            <div class="fish-bind-field fish-bind-name"><input type="text" maxlength="200" spellcheck="false" autocomplete="off" aria-label="角色名" placeholder="角色名，如：示例角色" value="${esc(row.name)}" /><small class="fish-bind-warning" hidden></small></div>
            <div class="fish-bind-field fish-bind-voice"><input type="text" maxlength="256" spellcheck="false" autocomplete="off" aria-label="Fish 音色 ID" placeholder="音色 ID（可留空，按未绑定策略处理）" value="${esc(row.voice)}" /><small class="fish-bind-warning" hidden></small></div>
            <button type="button" class="fish-round-btn fish-preview-btn" title="用当前草稿试听该角色音色" aria-label="试听 ${esc(row.name || '角色')} 的音色"><i class="fa-solid fa-play"></i></button>
            <button type="button" class="fish-round-btn is-danger fish-row-delete" title="从本分组移除该角色" aria-label="移除 ${esc(row.name || '空白角色')}"><i class="fa-solid fa-trash-can"></i></button>
            <div class="fish-quick-panel" role="group" aria-label="快速绑定候选" hidden><div class="fish-quick-head"><strong><i class="fa-solid fa-bolt"></i> 快速绑定</strong><span class="fish-muted">选一个已有角色，自动填入本行的角色名和音色 ID；仍可手动修改，保存后生效。</span><button type="button" class="fish-quick-close" title="收起快速绑定" aria-label="收起快速绑定"><i class="fa-solid fa-xmark"></i></button></div><div class="fish-quick-search"><i class="fa-solid fa-magnifying-glass"></i><input type="search" autocomplete="off" placeholder="搜索角色名 / 音色 ID / 来源分组…" aria-label="搜索快速绑定候选" /></div><div class="fish-quick-list" role="listbox" aria-label="可快速绑定的角色"></div><div class="fish-quick-foot fish-muted"></div></div>`;
        row.el = dom; row.nameInput = dom.querySelector('.fish-bind-name input'); row.voiceInput = dom.querySelector('.fish-bind-voice input'); row.warningEl = dom.querySelector('.fish-bind-voice .fish-bind-warning'); row.quickPanel = dom.querySelector('.fish-quick-panel'); row.quickSearch = dom.querySelector('.fish-quick-search input'); row.quickList = dom.querySelector('.fish-quick-list'); row.quickFoot = dom.querySelector('.fish-quick-foot'); row.quickButton = dom.querySelector('.fish-quick-btn');
        row.nameInput.addEventListener('input', event => { row.name = event.currentTarget.value.slice(0, 200); markDirty(); updateFishMeta(); });
        row.voiceInput.addEventListener('input', event => { row.voice = event.currentTarget.value.slice(0, 256); markDirty(); updateFishMeta(); });
        row.quickButton.addEventListener('click', () => toggleQuickBind(row));
        row.quickPanel.querySelector('.fish-quick-close').addEventListener('click', () => closeQuickBind(row));
        row.quickSearch.addEventListener('input', () => renderQuickCandidates(row));
        row.quickSearch.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); closeQuickBind(row); }
            if (event.key === 'Enter') { event.preventDefault(); row.quickList.querySelector('.fish-quick-item')?.click(); }
        });
        if (UI.quickRowId === row.id) openQuickBind(row, false);
        dom.querySelector('.fish-row-delete').addEventListener('click', () => {
            const index = group.rows.indexOf(row); if (index >= 0) group.rows.splice(index, 1);
            markDirty(); renderGroupTabs(); renderGroupEditor();
        });
        dom.querySelector('.fish-preview-btn').addEventListener('click', () => {
            const voice = row.voice.trim() || row.effectiveVoice || el('fish_is_default_voice').value.trim();
            void runFishPreview(voice, row.name.trim() || '未命名角色');
        });
        list.append(dom);
    }
    UI.loading = true; // focus must not re-trigger dirty
    updateFishMeta();
    UI.loading = false;
    applyBindingFilter();
    if (focusRowId) { const target = group.rows.find(row => row.id === focusRowId)?.nameInput; if (target) { target.focus(); target.scrollIntoView({ block: 'nearest' }); } }
}
/**
 * One-click reuse. Candidates come from every known draft group (same card
 * first, then general, then other cards) and from the currently open card's
 * cast. Only the active row is changed; nothing is saved or sent to Fish.
 */
function collectQuickBindCandidates(group) {
    const ctx = getFishRuntimeContext();
    const ownCard = group?.cardAvatar || '';
    const shared = getFishSettings(extension_settings);
    const candidates = new Map();
    const add = (rawName, rawVoice, source, priority) => {
        const name = clean(rawName, 200); const voice = clean(rawVoice, 256);
        if (!name || /[\r\n]/.test(voice)) return;
        const key = `${name}\u0000${voice}`; const existing = candidates.get(key);
        if (existing) { if (priority < existing.priority) { existing.priority = priority; existing.source = source; } return; }
        candidates.set(key, { name, voice, source, priority, order: candidates.size });
    };
    for (const item of UI.groups) {
        for (const row of item.rows) {
            const name = clean(row.name, 200); if (!name) continue;
            const voice = clean(row.voice, 256) || clean(row.effectiveVoice, 256);
            let priority; let source;
            if (item === group) { priority = voice ? 0 : 4; source = '本组已有的角色'; }
            else if (ownCard && ownCard !== FISH_GENERAL_CARD && item.cardAvatar === ownCard) { priority = voice ? 1 : 5; source = `同角色卡 · ${item.name}`; }
            else if (item.cardAvatar === FISH_GENERAL_CARD) { priority = voice ? 2 : 6; source = `通用分组 · ${item.name}`; }
            else { priority = voice ? 3 : 7; source = `其他分组 · ${item.name}`; }
            add(name, voice, source, priority);
        }
    }
    // The flat map is Fish 对话音声's compatibility view. It normally mirrors
    // rows already collected above; this also catches edits saved by that plugin.
    for (const [rawName, binding] of Object.entries(shared.voices || {})) {
        add(rawName, voiceIdFromBinding(binding, shared.language), '已保存的绑定', 4);
    }
    const characters = Array.isArray(ctx.characters) ? ctx.characters : [];
    let currentNames = characters.map(character => clean(character?.name, 200)).filter(Boolean);
    if (!currentNames.length && ctx.name) currentNames = [ctx.name];
    const voicedNames = new Set([...candidates.values()].filter(candidate => candidate.voice).map(candidate => candidate.name));
    for (const name of [...new Set(currentNames)]) {
        if (!voicedNames.has(name)) add(name, '', `当前角色卡 · ${ctx.name || '本卡'}`, 8);
    }
    const all = [...candidates.values()];
    // A name-only placeholder must not appear next to a reusable voice for the
    // same person. Prefer every candidate that carries a voice ID; distinct
    // voices for one name remain available when two cards intentionally differ.
    const namesWithVoice = new Set(all.filter(candidate => candidate.voice).map(candidate => candidate.name));
    return all
        .filter(candidate => candidate.voice || !namesWithVoice.has(candidate.name))
        .sort((a, b) => a.priority - b.priority || a.order - b.order);
}
function renderQuickCandidates(row) {
    const group = activeGroup(); if (!row?.quickList || !group) return;
    const all = collectQuickBindCandidates(group);
    const query = row.quickSearch.value.trim().toLowerCase();
    const matched = query ? all.filter(item => `${item.name} ${item.voice} ${item.source}`.toLowerCase().includes(query)) : all;
    const shown = matched.slice(0, MAX_QUICK_RESULTS);
    row.quickList.textContent = '';
    if (!shown.length) {
        const empty = document.createElement('div'); empty.className = 'fish-quick-empty';
        empty.innerHTML = `<i class="fa-solid fa-user-slash"></i><span>${all.length ? '没有符合搜索条件的角色' : '暂时没有可复用的角色或音色'}</span><small>${all.length ? '换个关键词，或直接手动填写左侧角色名与音色 ID。' : '可先点「导入当前卡角色名」或「复制分组」，已有音色会自动成为候选。'}</small>`;
        row.quickList.append(empty);
    } else for (const candidate of shown) {
        const button = document.createElement('button'); button.type = 'button'; button.className = `fish-quick-item${candidate.voice ? '' : ' is-name-only'}`; button.setAttribute('role', 'option');
        button.title = candidate.voice ? `填入「${candidate.name}」和音色 ${candidate.voice}` : `只填入角色名「${candidate.name}」，音色按未绑定策略处理`;
        button.innerHTML = `<span class="fish-quick-item-main"><strong>${esc(candidate.name)}</strong><code>${esc(candidate.voice || '未填音色 · 仅填角色名')}</code></span><span class="fish-quick-item-source"><i class="fa-solid ${candidate.voice ? 'fa-circle-check' : 'fa-circle-dashed'}"></i>${esc(candidate.source)}</span>`;
        button.addEventListener('click', () => applyQuickBind(row, candidate));
        row.quickList.append(button);
    }
    const hiddenCount = matched.length - shown.length;
    row.quickFoot.textContent = all.length
        ? `共 ${all.length} 个候选，当前显示 ${shown.length} 个${hiddenCount > 0 ? `，还有 ${hiddenCount} 个未显示，继续输入关键词可缩小范围` : ''}。排序：本组 → 同角色卡 → 通用 → 其他分组。`
        : '候选只用于填表；选择不会立即保存、播放或调用 API。';
}
function openQuickBind(row, focus = true) {
    const group = activeGroup();
    if (UI.quickRowId && UI.quickRowId !== row.id) {
        const previous = group?.rows.find(item => item.id === UI.quickRowId);
        if (previous?.quickPanel) { previous.quickPanel.hidden = true; previous.quickButton?.classList.remove('is-active'); previous.quickButton?.setAttribute('aria-expanded', 'false'); }
    }
    UI.quickRowId = row.id; row.quickPanel.hidden = false; row.quickButton.classList.add('is-active'); row.quickButton.setAttribute('aria-expanded', 'true');
    renderQuickCandidates(row);
    if (focus) { row.quickSearch.focus(); row.quickPanel.scrollIntoView({ block: 'nearest' }); }
}
function closeQuickBind(row) {
    if (row?.quickPanel) row.quickPanel.hidden = true;
    row?.quickButton?.classList.remove('is-active'); row?.quickButton?.setAttribute('aria-expanded', 'false');
    if (UI.quickRowId === row?.id) UI.quickRowId = 0;
    row?.quickButton?.focus();
}
function toggleQuickBind(row) { if (row.quickPanel.hidden) openQuickBind(row); else closeQuickBind(row); }
function applyQuickBind(row, candidate) {
    row.name = candidate.name; row.voice = candidate.voice;
    // Quick bind chooses a concrete effective voice and replaces any legacy
    // per-language override on this row, so what the user sees is what plays.
    row.record = null; row.originalVoice = candidate.voice; row.effectiveVoice = candidate.voice; row.localizedKeys = [];
    if (row.nameInput) row.nameInput.value = candidate.name;
    if (row.voiceInput) row.voiceInput.value = candidate.voice;
    closeQuickBind(row); markDirty(); updateFishMeta();
    setStatus(candidate.voice
        ? `已快速绑定「${candidate.name}」→ ${candidate.voice}（来源：${candidate.source}）。这是未保存草稿，点击「保存全部设置」后生效；不会自动合成或消耗 Fish 额度。`
        : `已填入角色名「${candidate.name}」；暂无可用音色，保留为空时会按当前未绑定策略处理。`, candidate.voice ? 'ok' : 'info');
}
function hintForRow(row, duplicateNames, fallbackDefault, language) {
    const hints = []; const name = row.name.trim(); const voice = row.voice.trim();
    if (!name) hints.push('请填写角色名，或移除这一行。');
    if (duplicateNames.has(name) && name) hints.push(`本组角色名「${name}」重复，请合并或重命名。`);
    if (/[\r\n]/.test(voice) || voice.length > 256) hints.push('音色 ID 最多 256 字符，不能换行。');
    if (!voice && !row.effectiveVoice) hints.push('尚未填写音色：仍可保存；生成时此角色按未绑定策略处理。');
    if (row.localizedKeys?.length && row.effectiveVoice && row.effectiveVoice !== voice) hints.push(`${row.localizedKeys.join('/')} 语言覆盖生效：${row.effectiveVoice}（此处编辑 default，保存会保留覆盖）`);
    else if (row.localizedKeys?.length) hints.push(`${row.localizedKeys.join('/')} 语言覆盖已保留；此处编辑 default。`);
    return hints;
}
function updateFishMeta() {
    const group = activeGroup(); const shared = getFishSettings(extension_settings);
    const fallbackDefault = (el('fish_is_default_voice')?.value || '').trim();
    const language = shared.language || 'zh';
    if (group) {
        const names = group.rows.map(row => row.name.trim()).filter(Boolean); const counts = new Map();
        for (const name of names) counts.set(name, (counts.get(name) || 0) + 1);
        const duplicates = new Set(names.filter(name => counts.get(name) > 1));
        let ready = 0, invalid = 0, missing = 0;
        for (const row of group.rows) {
            const hints = hintForRow(row, duplicates, fallbackDefault, language);
            const name = row.name.trim();
            const blocking = !name || duplicates.has(name) || /[\r\n]/.test(row.voice.trim()) || row.voice.trim().length > 256;
            if (blocking) invalid++; else if (row.voice.trim() || row.effectiveVoice) ready++; else missing++;
            if (row.warningEl) { row.warningEl.textContent = hints.join(' '); row.warningEl.hidden = !hints.length; }
        }
        const summary = el('fish_is_binding_summary');
        if (summary) summary.textContent = group.rows.length ? `本组 ${group.rows.length} 个角色 · 已填有效音色 ${ready} 个 · 未填音色 ${missing} 个（按未绑定策略处理） · 需修正 ${invalid} 项 · 修改仅在保存后生效` : '本组还没有角色。可「添加角色」或「导入当前卡角色名」。';
        const add = el('fish_is_add_binding'); if (add) { add.disabled = allRows().length >= MAX_BINDINGS; add.title = add.disabled ? `最多管理 ${MAX_BINDINGS} 个角色绑定` : '添加一个空白角色音色绑定'; }
        const state = el('fish_is_group_state');
        if (state) { const scope = groupScopeState(group); const pill = state.querySelector('.fish-scope-pill'); if (pill) { pill.classList.toggle('is-active', scope.active); pill.innerHTML = `<i class="fa-solid ${scope.active ? 'fa-circle-check' : 'fa-circle-pause'}"></i> ${esc(scope.label)}`; } }
    } else {
        const summary = el('fish_is_binding_summary');
        if (summary) summary.textContent = '尚无分组：点击「新建分组」，或导入当前角色卡的全部角色名。';
    }
    const ctx = getFishRuntimeContext();
    // Same scope rule as the runtime, applied to draft rows before saving.
    const scoped = UI.groups.filter(item => groupAppliesNow(item, ctx));
    const activeNames = new Set(); for (const item of scoped) for (const row of item.rows) if (row.name.trim()) activeNames.add(row.name.trim());
    const scopeText = el('fish_is_scope_summary');
    if (scopeText) scopeText.innerHTML = `<i class="fa-solid fa-id-badge"></i> 当前角色卡：<strong>${esc(ctx.name || '未识别')}</strong><span class="fish-scope-dot">·</span>有效分组 <strong>${scoped.length}</strong> / ${UI.groups.length}<span class="fish-scope-dot">·</span>进入上下文的角色 <strong>${activeNames.size}</strong> 个`;
    const totalEl = el('fish_is_total_count'); if (totalEl) totalEl.textContent = `${UI.groups.length} 组 · ${allRows().length} 个角色`;
    const newGroup = el('fish_is_new_group'); if (newGroup) newGroup.disabled = UI.groups.length >= MAX_GROUPS;
    const importChar = el('fish_is_import_characters'); if (importChar) importChar.disabled = allRows().length >= MAX_BINDINGS;
    updateUnboundHint();
    syncPreviewButtons();
}
function updateUnboundHint() {
    const hint = el('fish_is_unbound_hint'); const tiers = el('fish_is_tiers');
    const mode = el('fish_is_unbound_mode')?.value || UI.draftMode;
    if (tiers) tiers.classList.toggle('is-inactive', mode !== 'tier');
    if (!hint) return;
    const defaultValue = (el('fish_is_default_voice')?.value || '').trim();
    if (mode === 'bound_only') hint.innerHTML = '<i class="fa-solid fa-shield-halved"></i> <strong>仅绑定角色：</strong>只会把当前角色卡生效分组中的角色提供给 AI；运行时也会跳过未绑定角色的对白，不调用 Fish API。';
    else if (mode === 'tier') {
        const definitions = draftTierDefinitions();
        const configured = definitions.filter(tier => (UI.draftTiers[tier.id] || '').trim()).length;
        const fallback = definitions.length - configured;
        const customCount = definitions.length - FISH_VOICE_TIERS.length;
        hint.innerHTML = `<i class="fa-solid fa-layer-group"></i> <strong>智能档位：</strong>已单独配置 ${configured}/${definitions.length} 档${customCount ? `（内置 ${FISH_VOICE_TIERS.length} + 自定义 ${customCount}）` : ''}${fallback ? `，其余 ${fallback} 档回退${defaultValue ? '全局默认音色' : '（当前没有全局默认音色，AI 不会选择空档）'}` : ''}。AI 根据内置或自定义短描述为未绑定角色选档，系统按此表换成音色 ID。`;
    } else hint.innerHTML = '<i class="fa-solid fa-microphone-lines"></i> <strong>沿用默认音色：</strong>所有未绑定角色都使用上方全局默认音色 ID（保持旧行为）。';
}
function applyBindingFilter() {
    const group = activeGroup(); if (!group) return;
    const query = (el('fish_is_search')?.value || '').trim().toLowerCase(); let visible = 0;
    for (const row of group.rows) {
        if (!row.el) continue;
        const match = !query || `${row.name} ${row.voice} ${row.effectiveVoice || ''}`.toLowerCase().includes(query);
        row.el.hidden = !match; if (match) visible++;
    }
    const none = el('fish_is_no_matches'); if (none) none.hidden = !(group.rows.length > 0 && visible === 0);
}
function renderAll() { renderGroupTabs(); renderGroupEditor(); updateFishMeta(); }

/* ---------- group / row operations ---------- */
function ensureBindingCapacity(count = 1) { if (allRows().length + count > MAX_BINDINGS) { setStatus(`最多管理 ${MAX_BINDINGS} 个角色绑定。`, 'warn'); return false; } return true; }
function addEmptyBinding(focus = false) {
    const group = activeGroup(); if (!group) return; if (!ensureBindingCapacity()) return;
    const row = draftRowFromValue('', ''); group.rows.push(row); markDirty(); renderGroupTabs(); renderGroupEditor();
    if (focus) { const input = el('fish_is_bindings')?.querySelector(`[data-row-uid="${row.id}"] .fish-bind-name input`); input?.focus(); }
}
function addNewGroup() {
    if (UI.groups.length >= MAX_GROUPS) { setStatus(`最多管理 ${MAX_GROUPS} 个分组。`, 'warn'); return; }
    const ctx = getFishRuntimeContext(); const base = `${ctx.name || '角色卡'} · 新分组`; let name = base; let suffix = 2;
    while (UI.groups.some(group => group.name === name)) name = `${base} ${suffix++}`;
    const group = newGroup({ name, cardAvatar: ctx.avatar || '', cardName: ctx.avatar ? ctx.name : '' });
    UI.groups.push(group); UI.activeId = group.uid; markDirty(); renderAll();
    el('fish_is_group_name')?.focus(); el('fish_is_group_name')?.select();
}
function duplicateActiveGroup() {
    const source = activeGroup(); if (!source) return;
    if (UI.groups.length >= MAX_GROUPS) { setStatus(`最多管理 ${MAX_GROUPS} 个分组。`, 'warn'); return; }
    if (!ensureBindingCapacity(source.rows.length)) return;
    const copy = newGroup({ name: `${source.name} 副本`.slice(0, 80), cardAvatar: source.cardAvatar, cardName: source.cardName, enabled: source.enabled });
    copy.rows = source.rows.map(row => { const draft = draftRowFromValue(row.name.trim(), rowBindingValue(row)); draft.name = row.name; draft.voice = row.voice; draft.originalVoice = row.originalVoice; draft.effectiveVoice = row.effectiveVoice; draft.record = row.record ? { ...row.record } : null; draft.localizedKeys = [...(row.localizedKeys || [])]; return draft; });
    UI.groups.splice(UI.groups.indexOf(source) + 1, 0, copy); UI.activeId = copy.uid; markDirty(); renderAll();
    setStatus('已复制分组为未保存草稿。如果两个副本都绑定同一张角色卡，保存前请为它们分配不同的卡，或删除重复角色。', 'warn');
}
function deleteActiveGroup() {
    const group = activeGroup(); if (!group) return; const index = UI.groups.indexOf(group); UI.groups.splice(index, 1);
    UI.activeId = UI.groups[Math.min(index, UI.groups.length - 1)]?.uid || ''; markDirty(); renderAll();
    setStatus(`已从草稿移除分组「${group.name}」。保存前刷新页面可恢复；其他分组不受影响。`, 'info');
}
function importCurrentCardCharacters() {
    const group = activeGroup(); if (!group) return;
    const ctx = getFishRuntimeContext(); const characters = Array.isArray(ctx.characters) ? ctx.characters : [];
    let names = characters.map(character => clean(character?.name, 200)).filter(Boolean);
    if (!names.length && ctx.name) names = [ctx.name];
    names = [...new Set(names)];
    if (!names.length) { setStatus('没有识别到当前角色卡的角色名。请先打开一张角色卡，或手动添加角色。', 'warn'); return; }
    const existing = new Set(group.rows.map(row => row.name.trim()).filter(Boolean)); let added = 0;
    for (const name of names) {
        if (existing.has(name)) continue; if (!ensureBindingCapacity()) break;
        group.rows.push(draftRowFromValue(name, '')); existing.add(name); added++;
    }
    markDirty(); renderGroupTabs(); renderGroupEditor();
    setStatus(added ? `已从当前角色卡导入 ${added} 个角色名到「${group.name}」（音色可稍后填写，留空时按未绑定策略处理）。` : '当前角色卡的角色名都已经在本分组中。', added ? 'ok' : 'info');
}

/* ---------- save ---------- */
function validateRows(group, fallbackDefault) {
    if (!clean(group.name, 80)) return { error: '每个分组都需要名称。' };
    if (group.rows.length > MAX_BINDINGS) return { error: `分组「${group.name}」角色超过上限 ${MAX_BINDINGS}。` };
    const names = new Set();
    for (let index = 0; index < group.rows.length; index++) {
        const row = group.rows[index]; const name = row.name.trim(); const voice = row.voice.trim();
        if (!name) return { error: `分组「${group.name}」第 ${index + 1} 行缺少角色名，请填写或移除空白行。` };
        if (/[\r\n]/.test(name) || name.length > 200) return { error: `分组「${group.name}」的角色名「${name.slice(0, 20)}」无效（最多 200 字符，不能换行）。` };
        if (names.has(name)) return { error: `分组「${group.name}」中角色名「${name}」重复，请合并或重命名。` };
        names.add(name);
        if (/[\r\n]/.test(voice) || voice.length > 256) return { error: `分组「${group.name}」中「${name}」的音色 ID 无效（最多 256 字符，不能换行）。` };
        // A named row with a blank voice is a valid roster placeholder. It
        // receives no binding at synthesis time and follows unboundMode (or
        // the global default), just like a speaker absent from the roster.
    }
    return { names };
}
function validateDraftDraftOnly() {
    const fallbackDefault = (el('fish_is_default_voice')?.value || '').trim();
    const seenIds = new Set(); const enabledGroups = [];
    for (const group of UI.groups) {
        if (seenIds.has(group.id)) return { error: '分组内部 ID 重复，请刷新后重试。' }; seenIds.add(group.id);
        const checked = validateRows(group, fallbackDefault); if (checked.error) return checked;
        if (group.enabled) enabledGroups.push({ group, names: checked.names });
    }
    // Two enabled groups overlap if they target the same scope. General and
    // card-specific groups may share a name: the runtime lets the specific
    // card override the general baseline. Unassigned groups are kept unique
    // too, so attaching either one later cannot create a silent conflict.
    for (let i = 0; i < enabledGroups.length; i++) {
        for (let j = i + 1; j < enabledGroups.length; j++) {
            const left = enabledGroups[i], right = enabledGroups[j];
            const leftGeneral = left.group.cardAvatar === FISH_GENERAL_CARD;
            const rightGeneral = right.group.cardAvatar === FISH_GENERAL_CARD;
            // A card-specific group intentionally overrides a general group
            // of the same name (specific first in listFishBindings). Conflicts
            // within the same scope are ambiguous and therefore rejected.
            if (leftGeneral !== rightGeneral) continue;
            if (!leftGeneral && left.group.cardAvatar !== right.group.cardAvatar) continue;
            for (const name of left.names) {
                if (right.names.has(name)) return { error: `角色名「${name}」同时出现在「${left.group.name}」和「${right.group.name}」。这两个启用分组会作用于同一张角色卡，请改名、停用其中之一，或绑定到不同角色卡。` };
            }
        }
    }
    return { ok: true };
}
function saveAllFishSettings() {
    if (UI.testing) { setStatus('试听仍在进行，请稍候再保存。', 'warn'); return; }
    const fallbackDefault = el('fish_is_default_voice').value.trim();
    try {
        if (/[\r\n]/.test(fallbackDefault) || fallbackDefault.length > 256) throw new Error('默认音色 ID 最多 256 字符，不能换行');
        const baseUrl = normalizeFishBaseUrl(el('fish_is_base_url').value);
        const model = normalizeFishModel(el('fish_is_model').value.trim()); if (!model) throw new Error('请填写 Fish 模型名称');
        const latency = el('fish_is_latency').value; if (!FISH_LATENCY_MODES.includes(latency)) throw new Error('延迟模式无效');
        const timeoutSec = Number(el('fish_is_timeout').value); if (!Number.isFinite(timeoutSec) || timeoutSec < 15 || timeoutSec > 300) throw new Error('单次请求超时须在 15–300 秒之间');
        const rawApiKey = el('fish_is_api_key').value.trim(); if (/[\r\n]/.test(rawApiKey)) throw new Error('API Key 不能包含换行');
        const mode = el('fish_is_unbound_mode').value; if (!FISH_UNBOUND_MODES.includes(mode)) throw new Error('未绑定角色策略无效');
        const checked = validateDraftDraftOnly(); if (checked.error) throw new Error(checked.error);
        for (let index = 0; index < UI.customTiers.length; index++) {
            const tier = UI.customTiers[index]; const rawLabel = clean(tier.label, 2000);
            if (!rawLabel) throw new Error(`第 ${index + 1} 个自定义档位缺少短描述，请填写或移除该档位`);
            if (Array.from(rawLabel).length > FISH_CUSTOM_TIER_LABEL_MAX) throw new Error(`自定义档位短描述最多 ${FISH_CUSTOM_TIER_LABEL_MAX} 个字符：「${rawLabel.slice(0, 12)}…」`);
        }
        const customVoiceTiers = normalizeCustomVoiceTiers(UI.customTiers.map(tier => ({ id: tier.id, label: tier.label.trim() })));
        if (customVoiceTiers.length !== UI.customTiers.length) throw new Error('自定义档位的短描述不能与内置档位或其他自定义档位重复，也不能使用保留名称');
        const voiceTiers = {}; for (const tier of draftTierDefinitions()) {
            const value = (UI.draftTiers[tier.id] || '').trim(); if (/[\r\n]/.test(value) || value.length > 256) throw new Error(`${tier.label}的音色 ID 最多 256 字符，不能换行`); voiceTiers[tier.id] = value;
        }
        const shared = ensureFishSettings(extension_settings);
        const serializedGroups = [];
        for (const group of UI.groups) {
            const voices = {};
            for (const row of group.rows) { const binding = rowBindingValue(row); if (row.name.trim()) voices[row.name.trim()] = binding; }
            serializedGroups.push({ id: group.id, name: group.name.trim(), cardAvatar: group.cardAvatar, cardName: group.cardName, enabled: group.enabled, voices });
        }
        shared.baseUrl = baseUrl; shared.model = model; shared.savedApiKey = rawApiKey; shared.defaultVoice = fallbackDefault;
        shared.unboundMode = mode; shared.voiceTiers = voiceTiers; shared.customVoiceTiers = customVoiceTiers; shared.voiceGroups = serializedGroups;
        // Compatibility mirror for older Fish 对话音声 builds: only bindings
        // that are effective for the *current* card. Never aggregate rosters
        // from other cards into this shared flat map.
        const current = getFishRuntimeContext();
        const compatibleFlat = {};
        for (const row of listFishBindings(extension_settings, current)) if (row.voiceId) compatibleFlat[row.name] = row.voiceId;
        shared.voices = compatibleFlat;
        extension_settings[OWNER_KEY] ??= {};
        extension_settings[OWNER_KEY].fish = { ...(extension_settings[OWNER_KEY].fish || {}), latency, timeoutSec: Math.round(timeoutSec) };
        saveSettingsDebounced();
        try { globalThis.dispatchEvent(new CustomEvent(FISH_SETTINGS_EVENT, { detail: { source: OWNER_KEY } })); } catch { /* optional */ }
        clearDirty(); UI.legacyMigration = false;
        const total = allRows().length;
        setStatus(`已保存并同步：${serializedGroups.length} 个分组 / ${total} 个角色，当前卡可用绑定 ${Object.keys(compatibleFlat).length} 个，声音档位 ${FISH_VOICE_TIERS.length} 内置 + ${customVoiceTiers.length} 自定义，未绑定策略为「${{ default: '沿用默认音色', tier: '智能档位', bound_only: '仅绑定角色' }[mode]}」。生成或重新解析对白后生效。`, 'ok');
        toast('success', 'Fish 音声设置已保存'); loadForm(`已保存并同步：${serializedGroups.length} 个分组 / ${total} 个角色。`);
    } catch (error) {
        setStatus(`保存失败：${error?.message || error}`, 'error'); toast('error', `Fish 音声设置保存失败：${error?.message || error}`);
    }
}

/* ---------- import / export ---------- */
function readImportedBindings(parsed) {
    let source = parsed;
    if (isRecord(parsed) && isRecord(parsed.voices) && (parsed.format === 'st-immersive-sound.fish-bindings' || parsed.defaultVoice !== undefined || Object.keys(parsed).length <= 3)) source = parsed.voices;
    if (Array.isArray(source)) {
        const object = {}; for (const item of source) { if (!isRecord(item)) continue; const name = clean(item.name ?? item.role ?? item.speaker, 200); if (!name) continue; object[name] = item.voice ?? item.voiceId ?? item.id ?? item.reference_id ?? ''; } source = object;
    }
    if (!isRecord(source)) throw new Error('JSON 需要是角色名 → 音色 ID 对象、绑定数组，或本插件导出的分组文件');
    const rows = [];
    for (const [rawName, rawValue] of Object.entries(source)) {
        if (rows.length >= MAX_BINDINGS) break; const name = rawName.trim(); if (!name || name.length > 200 || /[\r\n]/.test(name)) continue;
        let value = rawValue;
        if (isRecord(rawValue)) { const map = {}; for (const [key, v] of Object.entries(rawValue)) { if (typeof v === 'string' && !/[\r\n]/.test(v) && v.trim().length <= 256 && v.trim()) map[key] = v.trim(); } value = map; }
        else if (typeof rawValue === 'string') { if (/[\r\n]/.test(rawValue) || rawValue.trim().length > 256) continue; value = rawValue.trim(); rows.push(draftRowFromValue(name, value)); continue; } else continue;
        if (bindingDefaultVoice(value) || voiceIdFromBinding(value, getFishSettings(extension_settings).language) || isRecord(value)) rows.push(draftRowFromValue(name, value));
    }
    return rows;
}
function exportBindings() {
    const groups = UI.groups.map(group => ({ id: group.id, name: group.name.trim(), cardAvatar: group.cardAvatar, cardName: group.cardName, enabled: group.enabled, voices: Object.fromEntries(group.rows.map(row => [row.name.trim(), rowBindingValue(row)]).filter(([name]) => name)) }));
    const customVoiceTiers = normalizeCustomVoiceTiers(UI.customTiers.map(tier => ({ id: tier.id, label: tier.label.trim() })));
    const payload = { format: 'st-immersive-sound.fish-bindings', version: 3, exportedAt: new Date().toISOString(), unboundMode: UI.draftMode, customVoiceTiers, voiceTiers: { ...UI.draftTiers }, groups };
    try {
        if (UI.exportUrl) URL.revokeObjectURL(UI.exportUrl);
        UI.exportUrl = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
        const link = document.createElement('a'); const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, ''); link.href = UI.exportUrl; link.download = `fish-voice-bindings-${stamp}.json`; document.body.append(link); link.click(); link.remove();
        setStatus(`已导出 ${groups.length} 个分组 / ${groups.reduce((sum, group) => sum + Object.keys(group.voices).length, 0)} 个角色（含分组、角色卡标识、内置 ${FISH_VOICE_TIERS.length} 档与自定义 ${customVoiceTiers.length} 档、策略；不含 API Key、Base URL 和试听音频）。`, 'ok');
    } catch (error) { setStatus(`导出绑定失败：${error?.message || error}`, 'error'); }
}
async function importBindingsFile(file) {
    if (!file) return;
    try {
        if (file.size > 4 * 1024 * 1024) throw new Error('绑定文件超过 4 MB 限制');
        const parsed = JSON.parse(await file.text()); let mode = 'merge';
        if (isRecord(parsed) && (parsed.version === 2 || parsed.version === 3) && Array.isArray(parsed.groups)) {
            for (const item of parsed.groups) {
                if (!isRecord(item) || !isRecord(item.voices)) continue;
                if (allRows().length >= MAX_BINDINGS || UI.groups.length >= MAX_GROUPS) break;
                const avatar = clean(item.cardAvatar, 512);
                const group = newGroup({ name: clean(item.name, 80) || '导入分组', cardAvatar: avatar, cardName: avatar === FISH_GENERAL_CARD ? '通用（所有角色卡）' : clean(item.cardName, 160), enabled: item.enabled !== false });
                const remaining = MAX_BINDINGS - allRows().length;
                if (remaining <= 0) break;
                group.rows = readImportedBindings(item.voices).slice(0, remaining); UI.groups.push(group);
            }
            if (parsed.version === 3) UI.customTiers = normalizeCustomVoiceTiers(Array.isArray(parsed.customVoiceTiers) ? parsed.customVoiceTiers : []);
            if (isRecord(parsed.voiceTiers)) {
                const importedTiers = {};
                for (const tier of draftTierDefinitions()) {
                    importedTiers[tier.id] = tier.custom && parsed.version !== 3
                        ? clean(UI.draftTiers[tier.id], 256)
                        : clean(parsed.voiceTiers[tier.id], 256);
                }
                UI.draftTiers = importedTiers;
                renderTierInputs();
            }
            if (FISH_UNBOUND_MODES.includes(parsed.unboundMode)) { UI.draftMode = parsed.unboundMode; el('fish_is_unbound_mode').value = parsed.unboundMode; }
            mode = 'append'; UI.activeId = UI.groups.at(-1)?.uid || UI.activeId;
        } else {
            const rows = readImportedBindings(parsed);
            if (!rows.length) throw new Error('文件中没有有效的角色绑定条目');
            let group = activeGroup(); if (!group) { const ctx = getFishRuntimeContext(); group = newGroup({ name: '导入分组', cardAvatar: ctx.avatar || '', cardName: ctx.avatar ? ctx.name : '' }); UI.groups.push(group); UI.activeId = group.uid; }
            const byName = new Map(group.rows.map((row, index) => [row.name.trim(), index])); let added = 0, replaced = 0;
            for (const row of rows) { if (byName.has(row.name)) { group.rows[byName.get(row.name)] = row; replaced++; } else if (ensureBindingCapacity()) { byName.set(row.name, group.rows.length); group.rows.push(row); added++; } }
            setStatus(`已导入旧版绑定 ${rows.length} 个：当前分组「${group.name}」新增 ${added} 个、更新 ${replaced} 个。尚未保存，请核对后点击「保存全部设置」。`, 'ok');
            markDirty(); renderAll(); return;
        }
        markDirty(); renderAll();
        setStatus(`已追加导入 ${UI.groups.length} 个分组草稿及档位/策略。角色卡绑定按 avatar 恢复；文件未带角色卡标识时保持「未绑定角色卡」，不会自动变成通用。若目标酒馆没有该卡，可重新选择。尚未保存。`, 'ok');
    } catch (error) { setStatus(`导入绑定失败：${error?.message || error}`, 'error'); toast('error', `Fish 绑定导入失败：${error?.message || error}`); }
    finally { const input = el('fish_is_import_file'); if (input) input.value = ''; }
}

/* ---------- preview ---------- */
function syncPreviewButtons() {
    for (const button of document.querySelectorAll('#st-is-tab-fish .fish-preview-btn')) button.disabled = UI.testing;
    const preview = el('fish_is_preview_default'); if (preview) { preview.disabled = UI.testing || !(el('fish_is_default_voice')?.value || '').trim(); preview.title = preview.disabled ? '填写默认音色 ID 后可试听' : '用当前草稿默认音色试听'; }
}
function stopPreviewAudio() {
    const audio = UI.previewAudio; UI.previewAudio = null;
    if (audio) { try { audio.pause(); audio.removeAttribute('src'); audio.load?.(); } catch { /* ignore */ } }
    if (UI.previewUrl) { try { URL.revokeObjectURL(UI.previewUrl); } catch { /* ignore */ } UI.previewUrl = ''; }
}
async function runFishPreview(voiceId, label) {
    if (UI.testing) { setStatus('上一段试听仍在生成，请稍候再试。', 'warn'); return; }
    const text = el('fish_is_test_text')?.value || ''; const voice = String(voiceId || '').trim();
    let timeoutSec;
    try {
        if (!text.trim()) throw new Error('请填写试听文本'); if (Array.from(text).length > 2000) throw new Error('试听文本最多 2000 字符');
        if (!voice) throw new Error('没有可用的音色：请填写默认音色，在角色行填写音色 ID，或为档位配置音色');
        timeoutSec = Number(el('fish_is_timeout').value); if (!Number.isFinite(timeoutSec) || timeoutSec < 15 || timeoutSec > 300) throw new Error('单次请求超时须在 15–300 秒之间');
    } catch (error) { setStatus(`试听无法开始：${error?.message || error}`, 'error'); return; }
    stopPreviewAudio(); UI.testing = true; syncPreviewButtons(); const controller = new AbortController(); UI.previewAbort = controller;
    setStatus(`正在连接 Fish Audio：${label} · ${voice}…`, 'busy'); const started = Date.now();
    try {
    const result = await synthesizeFishAudio({ text, apiKey: el('fish_is_api_key').value.trim(), baseUrl: el('fish_is_base_url').value, model: normalizeFishModel(el('fish_is_model').value.trim()), voiceId: voice, latency: normalizeFishLatency(el('fish_is_latency').value), timeoutMs: Math.round(timeoutSec * 1000), signal: controller.signal, onProgress(progress) { if (progress.phase === 'requesting') setStatus(`正在请求 Fish：${label} · 第 ${progress.index + 1}/${progress.total} 段…`, 'busy'); else setStatus(`已接收第 ${progress.index + 1}/${progress.total} 段音频…`, 'busy'); } });
        if (controller.signal.aborted) throw new DOMException('试听已停止', 'AbortError');
        const url = URL.createObjectURL(result.blob); const audio = new Audio(url); UI.previewAudio = audio; UI.previewUrl = url; UI.testing = false; syncPreviewButtons();
        const cleanup = () => { if (UI.previewAudio === audio) UI.previewAudio = null; if (UI.previewUrl === url) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } UI.previewUrl = ''; } };
        audio.addEventListener('ended', cleanup, { once: true });
        try { await audio.play(); setStatus(`已生成并开始播放：${label}（${result.bytes} 字节，${((Date.now() - started) / 1000).toFixed(1)} 秒）。试听不会保存到绑定，也不会自动重试。`, 'ok'); }
        catch (error) { cleanup(); setStatus(`音频已生成，但浏览器未能播放：${error?.message || error}`, 'warn'); }
    } catch (error) {
        if (error?.name === 'AbortError') setStatus('试听已停止。', 'info'); else { setStatus(`试听失败：${error?.message || error}`, 'error'); toast('error', `Fish 试听失败：${error?.message || error}`); }
    } finally { if (UI.previewAbort === controller) UI.previewAbort = null; UI.testing = false; syncPreviewButtons(); }
}
function bindScalar(id, eventType) { el(id)?.addEventListener(eventType, () => {
    if (id === 'fish_is_unbound_mode') UI.draftMode = el(id).value;
    markDirty(); updateUnboundHint(); updateFishMeta();
}); }

/* ---------- public entry ---------- */
export function reloadFishSettingsUI() {
    if (UI.initialized) loadForm();
}

export function initFishSettings() {
    if (UI.initialized) { loadForm(); return; }
    const tab = el('st-is-tab-fish'); if (!tab) { console.warn('[ST-IS Fish] 设置页模板尚未加载'); return; }
    populateModelSuggestions();
    for (const [id, type] of [['fish_is_base_url', 'input'], ['fish_is_model', 'input'], ['fish_is_api_key', 'input'], ['fish_is_timeout', 'input'], ['fish_is_latency', 'change'], ['fish_is_default_voice', 'input'], ['fish_is_unbound_mode', 'change']]) bindScalar(id, type);
    el('fish_is_api_key_toggle')?.addEventListener('click', () => { const input = el('fish_is_api_key'); const show = input.type === 'password'; input.type = show ? 'text' : 'password'; const button = el('fish_is_api_key_toggle'); if (button) button.innerHTML = `<i class="fa-solid ${show ? 'fa-eye-slash' : 'fa-eye'}"></i>`; });
    el('fish_is_new_group')?.addEventListener('click', addNewGroup);
    el('fish_is_export_bindings')?.addEventListener('click', exportBindings);
    el('fish_is_import_bindings')?.addEventListener('click', () => el('fish_is_import_file')?.click());
    el('fish_is_import_file')?.addEventListener('change', event => { void importBindingsFile(event.currentTarget.files?.[0]); });
    for (const button of tab.querySelectorAll('.fish-save-btn')) button.addEventListener('click', saveAllFishSettings);
    el('fish_is_preview_default')?.addEventListener('click', () => { void runFishPreview(el('fish_is_default_voice').value, '默认音色'); });
    el('fish_is_reload')?.addEventListener('click', () => { loadForm('已重新载入共享配置，未保存的草稿已放弃。'); });
    el('stopButton')?.addEventListener('click', () => { UI.previewAbort?.abort(); stopPreviewAudio(); });
    el('st-immersive-sound-settings-modal-close')?.addEventListener('click', () => { UI.previewAbort?.abort(); stopPreviewAudio(); });
    window.addEventListener(FISH_SETTINGS_EVENT, event => {
        if (event.detail?.source === OWNER_KEY) return;
        if (UI.dirty) setStatus('共享配置刚刚在别处更新；当前标签有未保存草稿，已保留你的编辑。可点击刷新或保存覆盖。', 'warn'); else loadForm('检测到「Fish 对话音声」配置更新，已同步到当前界面。');
    });
    window.addEventListener('beforeunload', () => { UI.previewAbort?.abort(); stopPreviewAudio(); if (UI.exportUrl) { try { URL.revokeObjectURL(UI.exportUrl); } catch { /* ignore */ } } });
    UI.initialized = true; loadForm();
}
