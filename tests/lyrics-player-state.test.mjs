import test from 'node:test';
import assert from 'node:assert/strict';
import {
    LYRICS_SIZE_PRESETS, LYRICS_MIN_WIDTH, LYRICS_MIN_HEIGHT,
    readLyricsPlayerSize, normalizeLyricsPlayerSize, findLyricsSizePreset,
    resizeLyricsRect, fitLyricsRect, formatPlaybackTime, playbackPosition,
} from '../utils/lyrics-player-state.js';

const bounds = { width: 1280, height: 800 };

test('尺寸预设：默认不写入设置，已保存尺寸可读取且相同宽高识别为预设', () => {
    assert.equal(readLyricsPlayerSize({}, bounds), null);
    assert.equal(readLyricsPlayerSize({ lyrics_player_size: { width: 'x', height: 300 } }, bounds), null);
    assert.deepEqual(readLyricsPlayerSize({ lyrics_player_size: { width: 680, height: 360 } }, bounds), { width: 680, height: 360 });
    assert.equal(findLyricsSizePreset({ width: 680, height: 360 }), 'wide');
    assert.equal(findLyricsSizePreset({ width: 501, height: 360 }), 'custom');
    assert.equal(findLyricsSizePreset(null), '');
});

test('尺寸约束：小于最小尺寸、超出视口、非数字与极端视口', () => {
    const tiny = normalizeLyricsPlayerSize({ width: 30, height: -4 }, bounds);
    assert.equal(tiny.width, LYRICS_MIN_WIDTH);
    // 负数不是可用尺寸，回退到默认高度；正数但过小才夹到最小值。
    assert.equal(tiny.height, 500);
    assert.equal(normalizeLyricsPlayerSize({ width: 480, height: 3 }, bounds).height, LYRICS_MIN_HEIGHT);
    const huge = normalizeLyricsPlayerSize({ width: 99999, height: 99999 }, bounds);
    assert.equal(huge.width, 1268);
    assert.equal(huge.height, 788);
    const phone = normalizeLyricsPlayerSize({ width: 480, height: 500 }, { width: 390, height: 844 });
    assert.deepEqual(phone, { width: 378, height: 500 });
    assert.deepEqual(normalizeLyricsPlayerSize({ width: 480, height: 500 }, { width: 120, height: 120 }), { width: 160, height: 160 });
});

test('边缘拖动：右下角扩大与左上角收缩/平移，反向不可越界', () => {
    const start = { left: 200, top: 100, width: 480, height: 500 };
    assert.deepEqual(resizeLyricsRect(start, 120, -60, 'se', bounds), { left: 200, top: 100, width: 600, height: 440 });
    assert.deepEqual(resizeLyricsRect(start, -160, -80, 'nw', bounds), { left: 40, top: 20, width: 640, height: 580 });
    // 东边不能越出右缘；西边固定右边且不能挤出视口。
    assert.equal(resizeLyricsRect({ left: 900, top: 10, width: 320, height: 300 }, 999, 0, 'e', bounds).width, 380);
    assert.deepEqual(resizeLyricsRect(start, -999, 0, 'w', bounds), { left: 0, top: 100, width: 680, height: 500 });
    // 北边向下拖不会翻转或小于最小高度。
    const short = resizeLyricsRect(start, 0, 9999, 'n', bounds);
    assert.equal(short.top + short.height, 600);
    assert.equal(short.height, LYRICS_MIN_HEIGHT);
});

test('切换预设：默认居中并夹在当前视口内，保留合理位置', () => {
    assert.deepEqual(fitLyricsRect({ width: 480, height: 500 }, null, bounds), { left: 400, top: 150, width: 480, height: 500 });
    const phone = fitLyricsRect({ width: 680, height: 600 }, { left: 50, top: 40 }, { width: 390, height: 844 });
    assert.deepEqual(phone, { left: 12, top: 40, width: 378, height: 600 });
    const offscreen = fitLyricsRect({ width: 480, height: 500 }, { left: 2000, top: -5 }, bounds);
    assert.equal(offscreen.left, 800);
    assert.equal(offscreen.top, 0);
});

test('真实播放时间格式与进度：零/负/NaN/Infinity 不伪造，时分秒正常进位', () => {
    assert.equal(formatPlaybackTime(0), '00:00');
    assert.equal(formatPlaybackTime(59.9), '00:59');
    assert.equal(formatPlaybackTime(61), '01:01');
    assert.equal(formatPlaybackTime(3600), '1:00:00');
    assert.equal(formatPlaybackTime(3723), '1:02:03');
    assert.equal(formatPlaybackTime(-1), '--:--');
    assert.equal(formatPlaybackTime(Infinity), '--:--');
    assert.equal(formatPlaybackTime(undefined), '--:--');
    assert.deepEqual(playbackPosition(12, 60), { elapsed: 12, ratio: 0.2, known: true });
    assert.deepEqual(playbackPosition(80, 60), { elapsed: 60, ratio: 1, known: true });
    assert.deepEqual(playbackPosition(2, 0), { elapsed: 2, ratio: 0, known: false });
    assert.deepEqual(playbackPosition(2, Infinity), { elapsed: 2, ratio: 0, known: false });
});
