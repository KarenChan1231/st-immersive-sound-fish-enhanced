import {
    VOICE_CACHE_CHANGED_EVENT, cleanupVoiceCache, clearAllVoiceCache, clearVoiceCacheAudio,
    clearVoiceCacheDirectives, deleteVoiceCacheItem, fetchVoiceAudio, getVoiceCacheManifest,
    listVoiceCache, saveVoiceCacheSettings,
} from './voice-cache-client.js';
import { filterVoiceCacheByKind, getFishPerformanceDisplay } from './voice-cache-display.js';

const PAGE_SIZE = 10;
const FILTERED_FETCH_PAGE_SIZE = 100;
let initialized = false;
let root = null;
let observer = null;
let debounceTimer = null;
let searchTimer = null;
let preview = null;
let previewUrl = null;
let previewId = null;
let requestSerial = 0;
let lastRefreshAt = 0;
const state = {
    loading: false, unavailable: false, notice: '', noticeKind: 'info', settingsLoaded: false,
    offset: 0, total: 0, items: [], sort: 'recent', search: '', kind: 'all', settings: null, stats: null,
};

const $ = id => root?.querySelector(`#${id}`);
const pad = n => String(n).padStart(2, '0');

function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
    return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function formatDate(timestamp) {
    const date = new Date(Number(timestamp));
    if (!Number.isFinite(date.getTime())) return '未知';
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function setNotice(text, kind = 'info') {
    state.notice = text;
    state.noticeKind = kind;
    if (!root) return;
    const notice = $('vc-notice');
    notice.textContent = text;
    notice.dataset.kind = kind;
    notice.hidden = !text;
}

function controls() {
    const busy = state.loading;
    const offline = state.unavailable;
    for (const id of ['vc-refresh-button', 'vc-save-settings-button', 'vc-cleanup-now-button', 'vc-delete-audio-button', 'vc-delete-directives-button', 'vc-clear-all-button']) {
        const button = $(id);
        if (button) button.disabled = busy || offline;
    }
    const saved = $('vc-settings-fields');
    saved?.querySelectorAll('input').forEach(input => { input.disabled = busy || offline; });
    const search = $('vc-search-input');
    if (search) search.disabled = busy || offline;
    const sort = $('vc-sort-select');
    if (sort) sort.disabled = busy || offline;
    const kind = $('vc-kind-select');
    if (kind) kind.disabled = busy || offline;
    const pages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
    const prev = $('vc-prev-page');
    const next = $('vc-next-page');
    if (prev) prev.disabled = busy || offline || state.offset <= 0;
    if (next) next.disabled = busy || offline || state.offset + PAGE_SIZE >= state.total;
    $('vc-page-info').textContent = `第 ${Math.min(pages, Math.floor(state.offset / PAGE_SIZE) + 1)} / ${pages} 页 · 共 ${state.total} 条`;
    root?.classList.toggle('vc-loading', busy);
}

function renderStats() {
    const stats = state.stats;
    const summary = $('vc-stats');
    if (!stats) { summary.textContent = '正在读取缓存统计…'; return; }
    const audio = stats.audio || { count: 0, bytes: 0 };
    const directives = stats.directives || { count: 0, bytes: 0 };
    summary.textContent = `已保存 ${audio.count} 条生成音声（${formatBytes(audio.bytes)}） · ${directives.count} 条音频指令（${formatBytes(directives.bytes)}） · 磁盘合计 ${formatBytes(stats.totalBytes)}`;
}

function fillSettings(settings) {
    state.settings = settings;
    state.settingsLoaded = true;
    $('vc-auto-cleanup').checked = settings.autoCleanup !== false;
    $('vc-max-items').value = String(settings.maxItems);
    $('vc-max-age-days').value = String(settings.maxAgeDays);
    $('vc-cleanup-interval').value = String(settings.cleanupIntervalHours);
}

function renderRows() {
    const list = $('vc-audio-list');
    list.replaceChildren();
    const empty = $('vc-empty');
    empty.hidden = state.items.length > 0 || state.loading || state.unavailable;
    const emptyLabel = empty.querySelector('span');
    if (emptyLabel) {
        emptyLabel.textContent = state.kind === 'narration'
            ? '当前搜索条件下没有旁白缓存。'
            : (state.kind === 'dialogue' ? '当前搜索条件下没有台词缓存。' : '还没有落盘的生成音声。开启 Fish 或普通 TTS 后成功朗读的条目会自动出现在这里。');
    }
    for (const record of state.items) {
        const item = record.item || {};
        const meta = item.metadata || {};
        const row = document.createElement('article');
        row.className = 'vc-audio-row';
        row.dataset.id = record.id;
        row.dataset.key = record.key;

        const main = document.createElement('div');
        main.className = 'vc-audio-main';
        const text = document.createElement('div');
        text.className = 'vc-audio-text';
        const label = item.originalText || meta.originalText || item.text || item.speechText || '（无台词文本）';
        text.textContent = label;
        text.title = label;
        main.append(text);
        const performance = getFishPerformanceDisplay(item, meta);
        if (performance && (performance.hasAnnotations || !performance.sameAsDisplay)) {
            const block = document.createElement('div');
            block.className = 'vc-fish-performance';
            const heading = document.createElement('div');
            heading.className = 'vc-fish-performance-head';
            const caption = document.createElement('span');
            caption.textContent = '实际发送给 Fish 的表演文本';
            const badge = document.createElement('span');
            badge.className = 'vc-fish-performance-badge';
            badge.textContent = performance.hasAnnotations ? '含表演标签' : '本条生成时未带表演标签';
            badge.dataset.kind = performance.hasAnnotations ? 'tagged' : 'plain';
            heading.append(caption, badge);
            const body = document.createElement('div');
            body.className = 'vc-fish-performance-text';
            body.textContent = performance.text;
            block.append(heading, body);
            main.append(block);
        }
        const details = document.createElement('div');
        details.className = 'vc-audio-meta';
        const speaker = item.speaker_name || meta.speaker_name || meta.speakerName || item.speaker || '未标注角色';
        const engine = String(meta.engine || item.engine || (meta.voiceId || item.voiceId ? 'fish' : 'tts')).toUpperCase();
        const badges = [`角色：${speaker}`, `${engine}`, formatBytes(record.bytes), `保存 ${formatDate(record.createdAt)}`, `最近使用 ${formatDate(record.lastAccessedAt)}`];
        if (performance && !performance.hasAnnotations) badges.splice(2, 0, '本条无表演标签');
        for (const badge of badges) {
            const span = document.createElement('span');
            span.className = 'vc-meta-pill';
            span.textContent = badge;
            details.append(span);
        }
        main.append(details);
        row.append(main);

        const actions = document.createElement('div');
        actions.className = 'vc-row-actions';
        for (const [action, icon, title] of [
            ['preview', 'fa-play', previewId === record.id ? '停止试听' : '试听已保存的音声（不调用 Fish）'],
            ['download', 'fa-download', '下载音频到本机'],
            ['delete', 'fa-trash-can', '只删除这条生成音声'],
        ]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `st-is-btn vc-icon-button${action === 'delete' ? ' danger' : ''}`;
            button.dataset.vcAction = action;
            button.dataset.id = record.id;
            button.title = title;
            button.setAttribute('aria-label', title);
            button.disabled = state.loading || state.unavailable;
            const iconEl = document.createElement('i');
            iconEl.className = `fa-solid ${previewId === record.id ? 'fa-stop' : icon}`;
            button.append(iconEl);
            actions.append(button);
        }
        row.append(actions);
        list.append(row);
    }
    controls();
}

function stopPreview() {
    if (preview) {
        preview.onended = preview.onerror = null;
        preview.pause();
        preview.removeAttribute('src');
        preview.load();
        preview = null;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    previewId = null;
}

function audioExtension(mime) {
    return ({ 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/mp4': 'm4a' })[mime] || 'mp3';
}

async function togglePreview(id) {
    const wasActive = previewId === id;
    stopPreview();
    if (wasActive) { renderRows(); return; }
    try {
        const { blob, record } = await fetchVoiceAudio(id);
        previewUrl = URL.createObjectURL(blob);
        previewId = id;
        preview = new Audio(previewUrl);
        preview.onended = () => { stopPreview(); renderRows(); };
        preview.onerror = () => { stopPreview(); setNotice('浏览器无法播放这段音频，可以尝试下载到本机。', 'warning'); renderRows(); };
        await preview.play();
        if (record) {
            const item = state.items.find(entry => entry.id === id);
            if (item) item.lastAccessedAt = record.lastAccessedAt;
        }
        renderRows();
    } catch (error) {
        stopPreview();
        renderRows();
        setNotice(`试听失败：${error?.message || error}`, 'error');
    }
}

async function downloadAudio(id) {
    try {
        const { blob } = await fetchVoiceAudio(id);
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `voice-${id.slice(0, 12)}.${audioExtension(blob.type)}`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (error) { setNotice(`下载失败：${error?.message || error}`, 'error'); }
}

async function refresh({ quiet = false } = {}) {
    if (!root) return;
    if (state.loading) return;
    state.loading = true;
    const serial = ++requestSerial;
    controls();
    if (!quiet && state.noticeKind === 'error') setNotice('');
    try {
        const manifest = await getVoiceCacheManifest();
        if (serial !== requestSerial) return;
        state.unavailable = false;
        state.stats = manifest.stats;
        if (!state.settingsLoaded) fillSettings(manifest.settings);
        renderStats();
        let result;
        if (state.kind === 'all') {
            result = await listVoiceCache({ search: state.search, sort: state.sort, offset: state.offset, limit: PAGE_SIZE });
        } else {
            // Keep the existing backend contract untouched: page through all
            // matching records first, then classify and paginate locally.
            const records = [];
            let reportedTotal = 0;
            do {
                const page = await listVoiceCache({
                    search: state.search, sort: state.sort,
                    offset: records.length, limit: FILTERED_FETCH_PAGE_SIZE,
                });
                if (serial !== requestSerial) return;
                const items = Array.isArray(page.items) ? page.items : [];
                reportedTotal = Number(page.total) || 0;
                if (items.length === 0) break;
                records.push(...items);
                if (records.length >= reportedTotal) break;
            } while (true);
            const matching = filterVoiceCacheByKind(records, state.kind);
            result = { total: matching.length, items: matching.slice(state.offset, state.offset + PAGE_SIZE) };
        }
        if (serial !== requestSerial) return;
        state.items = Array.isArray(result.items) ? result.items : [];
        state.total = Number(result.total) || 0;
        if (state.offset > 0 && state.offset >= state.total) {
            state.offset = Math.max(0, Math.floor((Math.max(1, state.total) - 1) / PAGE_SIZE) * PAGE_SIZE);
            state.loading = false;
            controls();
            await refresh({ quiet: true });
            return;
        }
        lastRefreshAt = Date.now();
        $('vc-service-state').textContent = '磁盘缓存后端已连接';
        $('vc-service-state').dataset.kind = 'ok';
    } catch (error) {
        if (error?.status === 404 || error?.message === 'Failed to fetch' || error?.name === 'TypeError') {
            state.unavailable = true;
            state.stats = null;
            state.items = [];
            state.total = 0;
            $('vc-service-state').textContent = '后端尚未加载，请重启 SillyTavern 后重试。当前会话仍使用内存缓存。';
            $('vc-service-state').dataset.kind = 'error';
            $('vc-stats').textContent = state.settingsLoaded ? '已保留上次读取的设置；磁盘服务暂不可用。' : '等待磁盘缓存服务。';
        } else if (!quiet) setNotice(`读取缓存失败：${error?.message || error}`, 'error');
    } finally {
        if (serial === requestSerial) { state.loading = false; renderRows(); }
    }
}

function scheduleRefresh() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { void refresh({ quiet: true }); }, 450);
}

async function runAction(action, successMessage) {
    if (state.loading) return;
    state.loading = true;
    controls();
    try {
        const message = await action();
        state.loading = false;
        setNotice(typeof message === 'string' ? message : successMessage, 'success');
        state.settingsLoaded = false;
        await refresh({ quiet: true });
    } catch (error) {
        state.loading = false;
        renderRows();
        setNotice(error?.message || String(error), 'error');
    }
}

async function saveSettings() {
    const settings = {
        autoCleanup: $('vc-auto-cleanup').checked,
        maxItems: Number($('vc-max-items').value),
        maxAgeDays: Number($('vc-max-age-days').value),
        cleanupIntervalHours: Number($('vc-cleanup-interval').value),
    };
    if (!Number.isInteger(settings.maxItems) || settings.maxItems < 0 || !Number.isInteger(settings.maxAgeDays) || settings.maxAgeDays < 0 || !Number.isInteger(settings.cleanupIntervalHours) || settings.cleanupIntervalHours < 1) {
        setNotice('请填写有效设置：最多保留数为 0 或正整数；保留天数可为 0；清理间隔至少 1 小时。', 'error');
        return;
    }
    await runAction(async () => {
        const saved = await saveVoiceCacheSettings(settings);
        fillSettings(saved);
        return '清理设置已保存到插件目录。';
    }, '清理设置已保存。');
}

async function handleClick(event) {
    const button = event.target.closest('button');
    if (!button || !root?.contains(button)) return;
    const action = button.dataset.vcAction;
    if (action === 'preview') { await togglePreview(button.dataset.id); return; }
    if (action === 'download') { await downloadAudio(button.dataset.id); return; }
    if (action === 'delete') {
        if (previewId === button.dataset.id) stopPreview();
        const row = button.closest('.vc-audio-row');
        const key = row?.dataset.key || '';
        await runAction(async () => {
            const result = await deleteVoiceCacheItem(button.dataset.id, key);
            return result?.deleted ? '已删除这条生成音声。' : '该音声已经不存在。';
        }, '已删除这条生成音声。');
        return;
    }
    if (button.id === 'vc-refresh-button') { await refresh(); return; }
    if (button.id === 'vc-save-settings-button') { await saveSettings(); return; }
    if (button.id === 'vc-cleanup-now-button') {
        await runAction(async () => {
            const result = await cleanupVoiceCache();
            const removed = result.removed || {};
            return `清理完成：删除 ${Number(removed.audio) || 0} 条音声、${Number(removed.directives) || 0} 条音频指令。`;
        }, '清理完成。');
        return;
    }
    if (button.id === 'vc-delete-audio-button') {
        if (!window.confirm('确定删除磁盘上全部生成音声吗？此操作不能撤销，之后需要重新合成。')) return;
        stopPreview();
        await runAction(async () => {
            const result = await clearVoiceCacheAudio();
            return `已删除 ${Number(result.deleted) || 0} 条生成音声及当前页面内的 TTS 缓存。`;
        }, '已清空生成音声。');
        return;
    }
    if (button.id === 'vc-delete-directives-button') {
        if (!window.confirm('确定删除磁盘上全部 LLM 音频指令缓存吗？现有音声不受影响，但再次播放旧回复时会重新请求 LLM。')) return;
        await runAction(async () => {
            const result = await clearVoiceCacheDirectives();
            return `已删除 ${Number(result.deleted) || 0} 条音频指令及当前页面内的指令缓存。`;
        }, '已清空音频指令。');
        return;
    }
    if (button.id === 'vc-clear-all-button') {
        if (!window.confirm('确定删除磁盘上全部生成音声和音频指令缓存吗？此操作不能撤销，之后需要重新合成音声并重新请求 LLM。')) return;
        await runAction(async () => {
            const cleared = await clearAllVoiceCache();
            if (!cleared) throw new Error('磁盘缓存服务暂不可用，未能清空全部 Voice 缓存。');
            return '已清空当前页面及磁盘上的全部 Voice 缓存。';
        }, '已清空 Voice 缓存。');
        return;
    }
    if (button.id === 'vc-prev-page') {
        state.offset = Math.max(0, state.offset - PAGE_SIZE);
        await refresh({ quiet: true });
        return;
    }
    if (button.id === 'vc-next-page') {
        if (state.offset + PAGE_SIZE < state.total) { state.offset += PAGE_SIZE; await refresh({ quiet: true }); }
    }
}

function createPanel() {
    const section = document.createElement('section');
    section.id = 'vc-panel';
    section.className = 'st-is-settings-section vc-panel';
    section.innerHTML = `
        <div class="vc-heading"><div><h3><i class="fa-solid fa-hard-drive"></i> 生成音声与指令缓存</h3><p class="vc-description">Fish、普通 TTS 音声和 LLM 音频指令会按条目保存到磁盘。这里独立管理 Voice；下方原有音效、音乐、环境声缓存保持原样。</p></div><span class="vc-badge">Voice · 磁盘</span></div>
        <div class="vc-service"><span class="vc-dot"></span><span id="vc-service-state">正在连接磁盘缓存服务…</span></div>
        <div class="vc-stats" id="vc-stats">正在读取缓存统计…</div>
        <div id="vc-notice" class="vc-notice" role="status" aria-live="polite" hidden></div>
        <div class="vc-settings" id="vc-settings-fields">
            <label class="vc-check"><input type="checkbox" id="vc-auto-cleanup"><span>启用自动清理（按条数、保留天数和下方间隔执行）</span></label>
            <div class="vc-fields">
                <label>最多保留音声（条）<input type="number" id="vc-max-items" min="0" max="5000" step="1" inputmode="numeric"><small>0 = 不按条数限制；超出时优先清理最久未使用的音声。</small></label>
                <label>保留天数（天）<input type="number" id="vc-max-age-days" min="0" max="3650" step="1" inputmode="numeric"><small>按最近一次使用时间计算；0 = 不按天数过期。</small></label>
                <label>自动清理间隔（小时）<input type="number" id="vc-cleanup-interval" min="1" max="168" step="1" inputmode="numeric"><small>ST 运行期间按此间隔检查，每次重启也会进行维护。</small></label>
            </div>
            <div class="vc-controls"><button type="button" id="vc-save-settings-button" class="st-is-btn"><i class="fa-solid fa-floppy-disk"></i> 保存清理设置</button><button type="button" id="vc-cleanup-now-button" class="st-is-btn"><i class="fa-solid fa-broom"></i> 立即按设置清理</button></div>
        </div>
        <div class="vc-list-toolbar"><div class="vc-search"><i class="fa-solid fa-magnifying-glass"></i><input type="search" id="vc-search-input" placeholder="搜索角色名、台词或缓存键…" aria-label="搜索生成音声缓存"></div><select id="vc-kind-select" class="st-is-select" aria-label="过滤旁白或台词"><option value="all">全部（旁白 + 台词）</option><option value="dialogue">仅台词（排除旁白）</option><option value="narration">仅旁白</option></select><select id="vc-sort-select" class="st-is-select" aria-label="缓存排序方式"><option value="recent">最近使用优先</option><option value="oldest">最久未用优先</option><option value="created">最近保存优先</option><option value="size">文件从大到小</option></select><button type="button" id="vc-refresh-button" class="st-is-btn" title="刷新列表"><i class="fa-solid fa-rotate"></i> 刷新</button></div>
        <div class="vc-danger-zone"><span>清理工具（只作用于 Voice 磁盘缓存）：</span><div><button type="button" id="vc-delete-audio-button" class="st-is-btn danger"><i class="fa-solid fa-trash-can"></i> 清空生成音声</button><button type="button" id="vc-delete-directives-button" class="st-is-btn danger"><i class="fa-solid fa-eraser"></i> 清空音频指令</button><button type="button" id="vc-clear-all-button" class="st-is-btn danger"><i class="fa-solid fa-bomb"></i> 清空全部 Voice 缓存</button></div></div>
        <div class="vc-list-heading"><strong>已保存的生成音声</strong><span>Fish 条目会显示实际发送的表演文本（含标签）；试听与恢复不会重新合成，删除只影响所选条目。</span></div>
        <div id="vc-audio-list" class="vc-audio-list" aria-live="polite"></div>
        <div id="vc-empty" class="vc-empty" hidden><i class="fa-solid fa-box-open"></i><span>还没有落盘的生成音声。开启 Fish 或普通 TTS 后成功朗读的条目会自动出现在这里。</span></div>
        <div class="vc-pagination"><button type="button" id="vc-prev-page" class="st-is-btn"><i class="fa-solid fa-chevron-left"></i> 上一页</button><span id="vc-page-info">第 1 / 1 页 · 共 0 条</span><button type="button" id="vc-next-page" class="st-is-btn">下一页 <i class="fa-solid fa-chevron-right"></i></button></div>
    `;
    root = section;
    root.addEventListener('click', event => { void handleClick(event); });
    $('vc-search-input').addEventListener('input', event => {
        state.search = event.target.value;
        state.offset = 0;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { void refresh({ quiet: true }); }, 260);
    });
    $('vc-sort-select').addEventListener('change', event => {
        state.sort = event.target.value;
        state.offset = 0;
        void refresh({ quiet: true });
    });
    $('vc-kind-select').addEventListener('change', event => {
        state.kind = ['dialogue', 'narration'].includes(event.target.value) ? event.target.value : 'all';
        state.offset = 0;
        void refresh({ quiet: true });
    });
    const onCacheChanged = event => {
        if (event.detail?.type === 'deleted' || event.detail?.type === 'cleared-audio') { stopPreview(); }
        if (root && root.offsetParent !== null) scheduleRefresh();
        else lastRefreshAt = 0;
    };
    document.addEventListener(VOICE_CACHE_CHANGED_EVENT, onCacheChanged);
    const onVisibility = () => {
        if (root && root.offsetParent !== null && (!lastRefreshAt || Date.now() - lastRefreshAt > 8000)) { state.settingsLoaded = false; void refresh({ quiet: true }); }
    };
    const host = $('st-is-tab-cache');
    if (typeof IntersectionObserver !== 'undefined') {
        new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) onVisibility(); }, { root: null, threshold: 0.05 }).observe(root);
    }
    host?.addEventListener('click', onVisibility);
}

function mount() {
    if (initialized) return;
    const host = document.getElementById('st-is-tab-cache');
    if (!host) return;
    initialized = true;
    observer?.disconnect();
    observer = null;
    createPanel();
    host.append(root);
    void refresh();
}

/** Idempotent additive initializer; keeps all legacy cache controls and storage untouched. */
export function initVoiceCacheManagement() {
    if (initialized) return;
    if (document.getElementById('st-is-tab-cache')) { mount(); return; }
    if (document.body) {
        observer = new MutationObserver(() => mount());
        observer.observe(document.body, { childList: true, subtree: true });
    }
    document.addEventListener('DOMContentLoaded', mount, { once: true });
}

export function disposeVoiceCacheManagement() {
    observer?.disconnect();
    clearTimeout(debounceTimer);
    clearTimeout(searchTimer);
    stopPreview();
    root?.remove();
    initialized = false;
}
