// @ts-nocheck
/**
 * 歌词播放器的纯布局 / 时间辅助函数。
 * 不访问 DOM 或 ST 设置；渲染器、播放引擎与 Node 测试共用同一套约束。
 */

export const LYRICS_SIZE_PRESETS = Object.freeze([
    { id: 'compact', label: '紧凑', width: 380, height: 300 },
    { id: 'standard', label: '标准', width: 480, height: 500 },
    { id: 'wide', label: '宽屏', width: 680, height: 360 },
    { id: 'tall', label: '高屏', width: 540, height: 680 },
]);

export const LYRICS_MIN_WIDTH = 320;
export const LYRICS_MIN_HEIGHT = 260;

function viewportBounds(bounds = {}) {
    const width = Number(bounds.width);
    const height = Number(bounds.height);
    return {
        width: Number.isFinite(width) && width > 0 ? width : (Number(globalThis.innerWidth) || 1280),
        height: Number.isFinite(height) && height > 0 ? height : (Number(globalThis.innerHeight) || 720),
    };
}

function finitePositive(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 返回可持久化的窗口尺寸；字段缺失时返回 null（继续使用旧版 CSS 默认尺寸）。 */
export function readLyricsPlayerSize(settings, bounds) {
    const raw = settings?.lyrics_player_size;
    const width = finitePositive(raw?.width);
    const height = finitePositive(raw?.height);
    return width && height ? normalizeLyricsPlayerSize({ width, height }, bounds) : null;
}

/** 保证窗口完整留在当前视口内，并满足可操作的最小尺寸。 */
export function normalizeLyricsPlayerSize(value, bounds) {
    const viewport = viewportBounds(bounds);
    const margin = 12;
    const maxW = Math.max(160, Math.floor(viewport.width - margin));
    const maxH = Math.max(160, Math.floor(viewport.height - margin));
    const minW = Math.min(LYRICS_MIN_WIDTH, maxW);
    const minH = Math.min(LYRICS_MIN_HEIGHT, maxH);
    const width = Math.round(Math.min(maxW, Math.max(minW, finitePositive(value?.width) || 480)));
    const height = Math.round(Math.min(maxH, Math.max(minH, finitePositive(value?.height) || 500)));
    return { width, height };
}

export function findLyricsSizePreset(size) {
    if (!size) return '';
    return LYRICS_SIZE_PRESETS.find(p => p.width === Number(size.width) && p.height === Number(size.height))?.id || 'custom';
}

/**
 * 根据拖动方向和鼠标位移计算新的矩形。对角固定，边界夹紧。
 * direction 使用 n/s/e/w 的组合：e、se、nw 等。
 */
export function resizeLyricsRect(start, dx, dy, direction, bounds) {
    const viewport = viewportBounds(bounds);
    const sx = Number(start.left) || 0;
    const sy = Number(start.top) || 0;
    const eastAvailable = Math.max(160, viewport.width - sx);
    const southAvailable = Math.max(160, viewport.height - sy);
    const minW = Math.min(LYRICS_MIN_WIDTH, eastAvailable);
    const minH = Math.min(LYRICS_MIN_HEIGHT, southAvailable);
    const sw = Math.max(minW, Number(start.width) || 0);
    const sh = Math.max(minH, Number(start.height) || 0);
    const right = sx + sw;
    const bottom = sy + sh;
    let left = sx;
    let top = sy;
    let width = sw;
    let height = sh;

    if (direction.includes('e')) {
        width = Math.min(Math.max(minW, sw + dx), eastAvailable);
    }
    if (direction.includes('w')) {
        // 东边固定，只移动左边；限制在视口左缘与最小宽度之间。
        const westAvailable = Math.max(160, right);
        const westMin = Math.min(LYRICS_MIN_WIDTH, westAvailable);
        const nextLeft = Math.min(Math.max(0, sx + dx), right - westMin);
        width = right - nextLeft;
        left = nextLeft;
    }
    if (direction.includes('s')) {
        height = Math.min(Math.max(minH, sh + dy), southAvailable);
    }
    if (direction.includes('n')) {
        const northMin = Math.min(LYRICS_MIN_HEIGHT, Math.max(160, bottom));
        const nextTop = Math.min(Math.max(0, sy + dy), bottom - northMin);
        height = bottom - nextTop;
        top = nextTop;
    }
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
}

/** 视口改变或进入自定义尺寸时，把几何矩形居中并限制在可见范围内。 */
export function fitLyricsRect(size, center, bounds) {
    const viewport = viewportBounds(bounds);
    const normalized = normalizeLyricsPlayerSize(size, viewport);
    const maxLeft = Math.max(0, viewport.width - normalized.width);
    const maxTop = Math.max(0, viewport.height - normalized.height);
    const left = Number.isFinite(center?.left) ? center.left : (viewport.width - normalized.width) / 2;
    const top = Number.isFinite(center?.top) ? center.top : (viewport.height - normalized.height) / 2;
    return {
        ...normalized,
        left: Math.round(Math.min(maxLeft, Math.max(0, left))),
        top: Math.round(Math.min(maxTop, Math.max(0, top))),
    };
}

/** 把秒数格式化为 mm:ss（超过一小时用 h:mm:ss）；未知时长用占位符而不是假的 00:00。 */
export function formatPlaybackTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
    const whole = Math.floor(seconds);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 把当前播放秒数夹到 [0, duration] 并返回进度比例；未知时长不伪造进度。 */
export function playbackPosition(currentTime, duration) {
    const elapsed = Number.isFinite(currentTime) && currentTime > 0 ? currentTime : 0;
    if (!Number.isFinite(duration) || duration <= 0) return { elapsed, ratio: 0, known: false };
    const clamped = Math.min(duration, elapsed);
    return { elapsed: clamped, ratio: clamped / duration, known: true };
}
