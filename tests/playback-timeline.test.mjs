import assert from 'node:assert/strict';
import {
    buildPlaybackTimeline,
    locatePlaybackSegment,
} from '../utils/playback-timeline.js';

const segments = [
    { text: '一二三四五六七八九十' }, // 10 字
    { text: '一二三四五' },             // 5 字
    { text: '一二三四五六七八九十' }, // 10 字
];

// 未观测到任何音频时长时，不能凭空伪造一个时间轴。
{
    const timeline = buildPlaybackTimeline(segments, new Map(), 0, 0);
    assert.equal(timeline.totalSeconds, 0);
    assert.equal(timeline.currentSeconds, 0);
    assert.equal(locatePlaybackSegment(timeline.entries, 0), 0);
}

// 第一段真实时长确定后，总时长才有估算值；当前时间只计真实经过的秒数。
{
    const observed = new Map([[0, 4]]);
    const atStart = buildPlaybackTimeline(segments, observed, 0, 0);
    assert.equal(atStart.totalSeconds, 10); // 4 + 估算(5字→2秒) + 估算(10字→4秒)
    assert.equal(atStart.currentSeconds, 0);
    const midway = buildPlaybackTimeline(segments, observed, 0, 1.25);
    assert.equal(midway.currentSeconds, 1.25);
    assert.equal(midway.entries[0].actual, 4);
    assert.equal(midway.entries[1].actual, null);
    // 播放中即使墙钟超过真实时长，当前时间也不能超过真实音频终点。
    assert.equal(buildPlaybackTimeline(segments, observed, 0, 99).currentSeconds, 4);
}

// 已播放段始终用实测时长，第二段后按两段合计的实测速度（15字 / 9秒）补估第三段。
{
    const observed = new Map([[0, 4], [1, 5]]);
    const midway = buildPlaybackTimeline(segments, observed, 1, 1.5);
    assert.equal(midway.entries[0].duration, 4);
    assert.equal(midway.entries[1].duration, 5);
    assert.equal(midway.entries[2].duration, 6);
    assert.equal(midway.currentSeconds, 5.5);
    assert.equal(midway.totalSeconds, 15);
}

// 进度条秒数 -> 片段：边界归下一段，超过总时长夹到最后一段。
{
    const { entries, totalSeconds } = buildPlaybackTimeline(
        segments,
        new Map([[0, 4], [1, 2], [2, 6]]),
        -1,
        0,
    );
    assert.equal(totalSeconds, 12);
    assert.equal(locatePlaybackSegment(entries, 0), 0);
    assert.equal(locatePlaybackSegment(entries, 3.99), 0);
    assert.equal(locatePlaybackSegment(entries, 4), 1);
    assert.equal(locatePlaybackSegment(entries, 6), 2);
    assert.equal(locatePlaybackSegment(entries, 11.99), 2);
    assert.equal(locatePlaybackSegment(entries, 12), 2);
    assert.equal(locatePlaybackSegment(entries, 999), 2);
    assert.equal(locatePlaybackSegment([], 1), -1);
}

// 非法观测值不会污染时间线。
{
    const timeline = buildPlaybackTimeline(
        segments,
        new Map([[-1, 99], [0, Infinity], [1, -3], [9, 8], [0, NaN]]),
        0,
        1,
    );
    assert.equal(timeline.totalSeconds, 0);
    assert.equal(timeline.currentSeconds, 0);
}

console.log('playback timeline tests passed');
