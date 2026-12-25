import { playList, stopAllAudio, playingList, isSfxWaitPlaying } from './playback.js';
import { buildPlaybackTimeline, locatePlaybackSegment } from './playback-timeline.js';

/**
 * 歌词顺序播放引擎 - st-immersive-sound
 * 依靠音频片段（VOICE/SFX_WAIT）顺序播放，当上一段音频结束时，自动触发下一段。
 * 
 * 核心原则：
 *   - _animationLoop 是唯一的"自然推进"机制（轮询 playingList）
 *   - playback.js onstop 会回调 syncToGlobalIndex，但对于自然结束的情况必须忽略
 *   - 用户手动 seek（点击歌词行）也通过 syncToGlobalIndex，需要正确处理
 */
export class SequentialAudioEngine {
    constructor(sourceText, options = {}) {
        this.sourceText = sourceText || '';
        this.options = {
            musicList: options.musicList || [],
            playbackSessionId: options.playbackSessionId || '',
            onComplete: options.onComplete || (() => {})
        };
        this.lyricsPlayer = options.lyricsPlayer || null;
        this.isPlaying = false;
        
        // 只保留 VOICE 和 SFX_WAIT 作为"主时间线"段落
        // SFX、BGM/Ambiance 不占时间线位置，由游标触发
        this.segments = this.options.musicList
            .filter(m => m.type === 'VOICE' || m.type === 'SFX_WAIT')
            .sort((a, b) => (a.regex_start ?? a.regex) - (b.regex_start ?? b.regex));
            
        this.currentSegmentIndex = 0;
        this._audioDuration = 0;
        this._startTime = 0;
        this._pausedElapsed = 0;
        // 每段由 playback.js 回报的真实音频秒数；未知段在播放到时才补上。
        this._timelineDurations = new Map();
        this._animationFrameId = null;
        this._animationLoopActive = false;
        
        this._currentSrc = null;
        this._audioStarted = false;
        
        // 记录最近自然结束的 globalIndex，用于过滤 onstop 的重复回调
        this._lastNaturalEndIndex = -1;
        this.currentGlobalCharIndex = -1;
        this._timelineDurations.clear();
        this._initialStartGlobalIndex = options.startGlobalIndex;
    }

    start() {
        if (this.isPlaying) this.stop();
        this.isPlaying = true;
        this.currentSegmentIndex = 0;
        this._lastNaturalEndIndex = -1;
        this.currentGlobalCharIndex = -1;
        
        if (Number.isFinite(this._initialStartGlobalIndex)) {
            let targetIdx = this.segments.findIndex(s => {
                const sStart = s.regex_start ?? s.regex;
                const sEnd = s.regex_end ?? sStart;
                return sStart >= this._initialStartGlobalIndex || sEnd >= this._initialStartGlobalIndex;
            });
            if (targetIdx !== -1) {
                this.currentSegmentIndex = targetIdx;
                this.currentGlobalCharIndex = this._initialStartGlobalIndex;
            }
            this._initialStartGlobalIndex = null;
        }

        if (this.lyricsPlayer) {
            this.lyricsPlayer.show();
            this.lyricsPlayer.setDuration(0); 
            this.lyricsPlayer.resetPlaybackTime?.();
            this.lyricsPlayer.setPlayingState(true);
        }
        
        this._playCurrentSegment();
        this._animationLoop();
    }
    
    _playCurrentSegment() {
        if (!this.isPlaying) return;
        
        if (this.currentSegmentIndex >= this.segments.length) {
            this.lyricsPlayer?.setPlaybackFinished?.();
            this.finishIfDone(Number.MAX_SAFE_INTEGER);
            return;
        }
        
        const seg = this.segments[this.currentSegmentIndex];
        const globalIndex = seg.regex_start ?? seg.regex;
        
        // Fast-forward cursor to trigger gap audio
        if (this.currentGlobalCharIndex !== undefined && this.currentGlobalCharIndex !== -1 && this.currentGlobalCharIndex < globalIndex) {
            for (let i = this.currentGlobalCharIndex + 1; i < globalIndex; i++) {
                playList(i, this.options.musicList, this, this.options.playbackSessionId);
            }
        }
        
        this.currentGlobalCharIndex = globalIndex;
        this._segmentStartGlobalIndex = globalIndex;
        this._segmentEndGlobalIndex = seg.regex_end ?? globalIndex;
        this._segmentCharLength = Math.max(0, this._segmentEndGlobalIndex - this._segmentStartGlobalIndex);
        
        this._currentSrc = seg.src;
        this._audioStarted = false;
        this._audioDuration = 0;
        this._startTime = 0;
        this._pausedElapsed = 0;
        
        // playList 内部会遍历整个 musicList:
        //   - 对 VOICE/SFX_WAIT: 匹配 regex == currentGlobalCharIndex
        //   - 对 Music/Ambiance: 匹配 regex_start <= currentGlobalCharIndex && regex_end > currentGlobalCharIndex
        //   - 对 SFX: 匹配 regex == currentGlobalCharIndex
        // 所以只需传入当前 VOICE 的 globalIndex，playList 会自动触发
        // 覆盖该位置的所有 BGM/Ambiance，也会自动清理已过期的音频。
        playList(globalIndex, this.options.musicList, this, this.options.playbackSessionId);
        
        if (this.lyricsPlayer) {
            this.lyricsPlayer.updateActiveSegment(this.currentSegmentIndex);
        }
    }
    
    _animationLoop() {
        if (!this.isPlaying) {
            this._animationLoopActive = false;
            return;
        }
        this._animationLoopActive = true;

        // 新片段第一次真正出现在 WebAudio 播放表时，把计时锚定到它的实际起播时刻。
        if (!this._audioStarted && this._currentSrc && Object.prototype.hasOwnProperty.call(playingList, this._currentSrc)) {
            this._audioStarted = true;
            const startedAtMs = Number(playingList[this._currentSrc]?.startedAtMs);
            if (Number.isFinite(startedAtMs)) {
                this._startTime = startedAtMs;
                this._pausedElapsed = 0;
            } else if (!(this._startTime > 0)) {
                this._startTime = performance.now();
            }
        }
        
        if (this._audioDuration > 0) {
            const currentElapsed = this._getCurrentElapsedSeconds();
            const ratio = Math.min(1, Math.max(0, currentElapsed / this._audioDuration));
            
            if (this.lyricsPlayer) {
                if (typeof this.lyricsPlayer.updatePlaybackTime === 'function') {
                    this._publishTimeline(currentElapsed);
                } else {
                    this.lyricsPlayer.animateSegmentProgress(ratio);
                }
            }
            
            // Cursor interpolation
            if (this.currentGlobalCharIndex !== undefined && this._segmentStartGlobalIndex !== undefined) {
                 const expectedIndex = Math.min(
                     this._segmentEndGlobalIndex, 
                     Math.floor(this._segmentStartGlobalIndex + this._segmentCharLength * ratio)
                 );
                 if (expectedIndex > this.currentGlobalCharIndex) {
                     for (let i = this.currentGlobalCharIndex + 1; i <= expectedIndex; i++) {
                         playList(i, this.options.musicList, this, this.options.playbackSessionId);
                     }
                     this.currentGlobalCharIndex = expectedIndex;
                 }
            }
        }
        
        // Check if current segment audio has finished playing
        if (this._currentSrc) {
            if (!this._audioStarted && playingList.hasOwnProperty(this._currentSrc)) {
                this._audioStarted = true;
            } else if (this._audioStarted && !playingList.hasOwnProperty(this._currentSrc)) {
                // Fallback for a failed/placeholder playback that never emitted onstop.
                this._completeCurrentSegment(this._currentSrc);
            }
        }
        
        this._animationFrameId = requestAnimationFrame(() => this._animationLoop());
    }

    /**
     * Advance from the real audio completion callback (not animation frames).
     * Background tabs pause requestAnimationFrame, but WebAudio/HTMLAudio ended
     * events still fire; using them keeps the next utterance starting in time.
     */
    handleSegmentEnded(src, segment = null) {
        if (!this._isCurrentPlayback(src, segment)) return false;
        return this._completeCurrentSegment(src, segment);
    }

    _isCurrentPlayback(src, segment = null) {
        if (!this.isPlaying || !src || src !== this._currentSrc) return false;
        // A src only names the speaker/voice bucket. Consecutive lines from the
        // same speaker can share it, so ended events must identify the exact
        // timeline entry too. This rejects stale/duplicate notifications.
        if (segment && this.segments[this.currentSegmentIndex] !== segment) return false;
        if (Object.prototype.hasOwnProperty.call(playingList, src)) return false;
        return true;
    }

    _completeCurrentSegment(src, segment = null) {
        // The rAF fallback has no segment argument; event-driven calls carry it.
        if (!this.isPlaying || !src || src !== this._currentSrc) return false;
        if (segment && this.segments[this.currentSegmentIndex] !== segment) return false;
        const finishedSeg = this.segments[this.currentSegmentIndex];
        if (finishedSeg) {
            this._lastNaturalEndIndex = finishedSeg.regex_end ?? finishedSeg.regex;
        }
        this._currentSrc = null;
        this._audioStarted = false;
        this._audioDuration = 0;
        this._startTime = 0;
        this._pausedElapsed = 0;
        this.currentSegmentIndex++;
        this._playCurrentSegment();
        return true;
    }

    stop() {
        this.isPlaying = false;
        if (this._animationFrameId) cancelAnimationFrame(this._animationFrameId);
        this._animationFrameId = null;
        this._animationLoopActive = false;
        this._pausedElapsed = 0;
        if (this.lyricsPlayer) this.lyricsPlayer.setPlayingState(false);
    }
    
    pause() {
        if (this.isPlaying) this._pausedElapsed = this._getCurrentElapsedSeconds();
        this.isPlaying = false;
        if (this._animationFrameId) cancelAnimationFrame(this._animationFrameId);
        this._animationFrameId = null;
        this._animationLoopActive = false;
        if (this.lyricsPlayer) this.lyricsPlayer.setPlayingState(false);
    }
    
    resume() {
        if (this.isPlaying) return;
        this.isPlaying = true;
        this.lyricsPlayer?.setPlayingState(true);
        // onTogglePlay 的“暂停”会停止 WebAudio；恢复时当前片段是从头播放的，
        // 因而必须同时重置真实时长与计时锚点，不能沿用上次播放残留的旧时钟。
        if (this.currentSegmentIndex >= 0 && this.currentSegmentIndex < this.segments.length) {
            this._audioDuration = 0;
            this._startTime = 0;
            this._pausedElapsed = 0;
            this._audioStarted = false;
            this._publishTimeline(0);
            this._playCurrentSegment();
        }
        if (!this._animationLoopActive) this._animationLoop();
    }

    destroy() {
        this.stop();
        if (this.lyricsPlayer) {
            this.lyricsPlayer.destroy();
            this.lyricsPlayer = null;
        }
    }

    setSpeedByDuration(len, dur) {
        const seconds = Number(dur);
        if (!Number.isFinite(seconds) || seconds <= 0) return;
        this._audioDuration = seconds;
        if (!this._audioStarted) this._startTime = performance.now();
        this._pausedElapsed = 0;
        if (Number.isInteger(this.currentSegmentIndex) && this.currentSegmentIndex >= 0 && this.currentSegmentIndex < this.segments.length) {
            this._timelineDurations.set(this.currentSegmentIndex, seconds);
        }
        this._publishTimeline(0);
    }

    _getTimeline(currentElapsed = this._getCurrentElapsedSeconds()) {
        return buildPlaybackTimeline(this.segments, this._timelineDurations, this.currentSegmentIndex, currentElapsed);
    }

    _getCurrentElapsedSeconds() {
        if (!(this._audioDuration > 0)) return 0;
        const elapsed = this.isPlaying ? (performance.now() - this._startTime) / 1000 : this._pausedElapsed;
        return Math.min(this._audioDuration, Math.max(0, Number.isFinite(elapsed) ? elapsed : 0));
    }

    _publishTimeline(currentElapsed) {
        if (!this.lyricsPlayer || typeof this.lyricsPlayer.updatePlaybackTime !== 'function') return null;
        const timeline = this._getTimeline(currentElapsed);
        this.lyricsPlayer.updatePlaybackTime(timeline.currentSeconds, timeline.totalSeconds);
        return timeline;
    }

    /** 供界面/调试查询：当前已播放秒数、真实+估算总秒数及各段边界。 */
    getPlaybackTimeline() {
        return this._getTimeline();
    }

    /** 已经真实播放的秒数：已完成段用实测时长，当前段用本段墙钟（不超过实测时长）。 */
    _getObservedElapsedSeconds(currentElapsed) {
        return this._getTimeline(currentElapsed).currentSeconds;
    }

    /**
     * 当前片段已播过的实测时长反推语速，再按各段文本量估计尚未播放的时长。
     * 已播放过的段始终使用真实时长；估计只影响总时长及滑块剩余距离，不影响当前时间刻度。
     */
    _getEstimatedTimelineSeconds() {
        return this._getTimeline().totalSeconds;
    }
    
    setSpeed(cpm) { }
    
    hasFutureAudioAfter(index) {
        return this.currentSegmentIndex < this.segments.length - 1;
    }
    
    finishIfDone(globalIndex) {
        if (!this.isPlaying) return false;
        
        if (isSfxWaitPlaying()) {
            return false;
        }
        
        if (this.hasFutureAudioAfter(globalIndex)) {
            return false;
        }
        
        stopAllAudio(this);
        if (this.options.onComplete) {
            this.options.onComplete();
        }
        return true;
    }
    
    /**
     * 由 playback.js onstop 回调触发，也由用户手动 seek 触发。
     * 
     * 关键：_animationLoop 已经是唯一的自然推进机制。
     * playback.js onstop 回来的 globalIndex 如果等于当前段/上一段的结束位置，
     * 说明是自然结束的回调，必须忽略，否则会导致重复播放。
     */
    /**
     * 直接跳到主时间线中的指定段，绕过“自然结束回调须忽略”的过滤。
     * 暂停时只更新画面；resume=true 或正在播放时从目标段开头重新起播。
     */
    seekToSegment(index, { resume = false } = {}) {
        if (!Number.isInteger(index) || index < 0 || index >= this.segments.length) return false;
        const shouldPlay = this.isPlaying || resume;
        if (Object.keys(playingList).length > 0) stopAllAudio(null);

        this.currentSegmentIndex = index;
        const seg = this.segments[index];
        const globalIndex = seg.regex_start ?? seg.regex;
        this._currentSrc = null;
        this._audioStarted = false;
        this._audioDuration = 0;
        this._startTime = 0;
        this._pausedElapsed = 0;
        this.currentGlobalCharIndex = globalIndex;
        this.isPlaying = shouldPlay;

        if (shouldPlay) {
            this._playCurrentSegment();
            if (!this._animationLoopActive) this._animationLoop();
            else this._publishTimeline(0);
        } else {
            this.lyricsPlayer?.updateActiveSegment?.(index);
            this._publishTimeline(0);
            this.lyricsPlayer?.setPlayingState?.(false);
        }
        return true;
    }

    /**
     * 按真实/估算混合时间轴上的秒数定位目标段并起播。
     * 当整条时间线尚无任何实际时长时，退化为从第一段开始。
     */
    seekToTimelineSeconds(seconds, { resume = false } = {}) {
        const targetSeconds = Number(seconds);
        if (!Number.isFinite(targetSeconds)) return false;
        const timeline = this._getTimeline(0);
        const index = locatePlaybackSegment(timeline.entries, Math.max(0, targetSeconds));
        return this.seekToSegment(index < 0 ? 0 : index, { resume });
    }

    syncToGlobalIndex(globalIndex) {
        // 允许在暂停时更新进度
        // if (!this.isPlaying) return false;
        
        // 检查是否是 _animationLoop 已经处理过的自然结束回调
        if (globalIndex === this._lastNaturalEndIndex) {
            return true;
        }
        
        const currentSeg = this.segments[this.currentSegmentIndex];
        const currentEnd = currentSeg ? (currentSeg.regex_end ?? currentSeg.regex) : 0;
        
        // 当前段的结束点 —— 也是自然结束
        if (globalIndex === currentEnd) {
            return true;
        }
        
        // 上一段的结束点 —— _animationLoop 可能已推进，onstop 迟到
        if (this.currentSegmentIndex > 0) {
            const prevSeg = this.segments[this.currentSegmentIndex - 1];
            const prevEnd = prevSeg ? (prevSeg.regex_end ?? prevSeg.regex) : -1;
            if (globalIndex === prevEnd) {
                return true;
            }
        }
        
        // 如果 globalIndex 落在当前段的起止范围内，也忽略（不是 seek）
        if (currentSeg) {
            const currentStart = currentSeg.regex_start ?? currentSeg.regex;
            if (globalIndex >= currentStart && globalIndex <= currentEnd) {
                return true;
            }
        }
        
        let targetIdx = this.segments.findIndex(s => {
            const sStart = s.regex_start ?? s.regex;
            const sEnd = s.regex_end ?? sStart;
            return sStart >= globalIndex || sEnd >= globalIndex;
        });
        if (targetIdx === -1) {
            if (this.segments.length === 0) return false;
            targetIdx = this.segments.length - 1;
        }
        // seekToSegment 会重新起播目标段并清掉上一条音频的旧时长/墙钟状态。
        return this.seekToSegment(targetIdx);
    }
    
    getDebugCursorSnapshot() { return null; }
    getCharDataByGlobalIndex(idx) { return null; }
    getTextSliceByGlobalRange(start, end) { return null; }
}
