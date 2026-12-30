import type {Track} from '../config/profile';

const DEFAULT_VOLUME = 0.35;
const CROSSFADE_SEC = 0.05; // 50ms audio-rate equal-power crossfade
const CLICK_RAMP_SEC = 0.015; // 15ms micro-ramp to avoid pops on pause/volume changes
const CURVE_STEPS = 64;

// Precomputed equal-power crossfade curves (0 -> 1 and 1 -> 0)
const EQUAL_POWER_IN = new Float32Array(CURVE_STEPS);
const EQUAL_POWER_OUT = new Float32Array(CURVE_STEPS);
for (let i = 0; i < CURVE_STEPS; i += 1) {
	const t = i / (CURVE_STEPS - 1);
	EQUAL_POWER_IN[i] = Math.sin((t * Math.PI) / 2);
	EQUAL_POWER_OUT[i] = Math.cos((t * Math.PI) / 2);
}

// ITU-T G.711 A-law & u-law lookup tables for cross-browser 8 kHz telephony WAV fallback decoding
const ALAW_TABLE = new Float32Array(256);
const MULAW_TABLE = new Float32Array(256);
for (let i = 0; i < 256; i += 1) {
	const a = i ^ 0x55;
	let t = (a & 0x0f) << 4;
	const seg = (a & 0x70) >> 4;
	if (seg === 0) {
		t += 8;
	} else if (seg === 1) {
		t += 0x108;
	} else {
		t += 0x108;
		t <<= seg - 1;
	}
	ALAW_TABLE[i] = ((a & 0x80) !== 0 ? t : -t) / 32768;

	const u = ~i & 0xff;
	const sign = u & 0x80;
	const exp = (u >> 4) & 0x07;
	const mant = u & 0x0f;
	const mag = (((mant << 3) + 0x84) << exp) - 0x84;
	MULAW_TABLE[i] = (sign !== 0 ? -mag : mag) / 32768;
}

function decodeG711Wav(ctx: AudioContext, bytes: ArrayBuffer): AudioBuffer | null {
	if (bytes.byteLength < 44) return null;
	const view = new DataView(bytes);
	if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
		return null;
	}

	let formatTag = 0;
	let channels = 0;
	let sampleRate = 0;
	let bitsPerSample = 0;
	let dataOffset = -1;
	let dataSize = 0;

	let pos = 12;
	while (pos + 8 <= bytes.byteLength) {
		const id = view.getUint32(pos, false);
		const size = view.getUint32(pos + 4, true);
		const chunkStart = pos + 8;

		if (id === 0x666d7420 && chunkStart + 16 <= bytes.byteLength) {
			formatTag = view.getUint16(chunkStart, true);
			channels = view.getUint16(chunkStart + 2, true);
			sampleRate = view.getUint32(chunkStart + 4, true);
			bitsPerSample = view.getUint16(chunkStart + 14, true);
		} else if (id === 0x64617461) {
			dataOffset = chunkStart;
			dataSize = Math.min(size, bytes.byteLength - chunkStart);
			break;
		}

		pos = chunkStart + size + (size & 1);
	}

	if (
		(formatTag !== 6 && formatTag !== 7) ||
		bitsPerSample !== 8 ||
		channels < 1 ||
		sampleRate < 3000 ||
		dataOffset < 0 ||
		dataSize <= 0
	) {
		return null;
	}

	const table = formatTag === 6 ? ALAW_TABLE : MULAW_TABLE;
	const frameCount = Math.floor(dataSize / channels);
	if (frameCount <= 0) return null;

	const raw = new Uint8Array(bytes, dataOffset, frameCount * channels);
	const buffer = ctx.createBuffer(channels, frameCount, sampleRate);

	if (channels === 1) {
		const ch0 = buffer.getChannelData(0);
		for (let i = 0; i < frameCount; i += 1) {
			ch0[i] = table[raw[i]!]!;
		}
	} else {
		const chData: Float32Array[] = [];
		for (let c = 0; c < channels; c += 1) {
			chData.push(buffer.getChannelData(c));
		}
		for (let i = 0; i < frameCount; i += 1) {
			const base = i * channels;
			for (let c = 0; c < channels; c += 1) {
				chData[c]![i] = table[raw[base + c]!]!;
			}
		}
	}

	return buffer;
}

function formatTime(seconds: number): string {
	const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
	const mins = Math.floor(safe / 60);
	const secs = safe % 60;
	return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function initMusicPlayer(root: HTMLElement): void {
	const rawTracks = root.dataset.tracks;
	if (!rawTracks) return;

	let tracks: Track[] = [];
	try {
		const parsed: unknown = JSON.parse(rawTracks);
		if (Array.isArray(parsed)) {
			tracks = parsed as Track[];
		}
	} catch {
		return;
	}

	if (tracks.length === 0) return;

	const autoplayEnabled = root.dataset.autoplay === 'true';

	const coverEl = root.querySelector<HTMLImageElement>('[data-player-cover]');
	const titleEl = root.querySelector<HTMLElement>('[data-player-title]');
	const currentEl = root.querySelector<HTMLElement>('[data-player-current]');
	const durationEl = root.querySelector<HTMLElement>('[data-player-duration]');
	const seekShellEl = root.querySelector<HTMLElement>('[data-seek-shell]');
	const seekEl = root.querySelector<HTMLInputElement>('[data-player-seek]');
	const seekFillEl = root.querySelector<HTMLElement>('[data-player-fill]');
	const seekThumbEl = root.querySelector<HTMLElement>('[data-player-thumb]');
	const prevBtn = root.querySelector<HTMLButtonElement>('[data-player-prev]');
	const toggleBtn = root.querySelector<HTMLButtonElement>('[data-player-toggle]');
	const nextBtn = root.querySelector<HTMLButtonElement>('[data-player-next]');
	const muteBtn = document.querySelector<HTMLButtonElement>('[data-volume-mute]');
	const volumeShellEl = document.querySelector<HTMLElement>('[data-volume-shell]');
	const volumeEl = document.querySelector<HTMLInputElement>('[data-volume-slider]');
	const volumeFillEl = document.querySelector<HTMLElement>('[data-volume-fill]');
	const volumeThumbEl = document.querySelector<HTMLElement>('[data-volume-thumb]');
	const volumePill = document.querySelector<HTMLElement>('[data-volume-pill]');
	const landlineBtn = document.querySelector<HTMLButtonElement>('[data-landline-toggle]');

	// Dedicated progressive streaming elements per deck so toggling Landline <-> Normal before
	// Web Audio finishes decoding keeps each deck's buffered audio hot in memory (zero re-download).
	const normalStream = new Audio();
	normalStream.preload = 'auto';
	const landlineStream = new Audio();
	landlineStream.preload = 'none';

	// Sample-accurate Web Audio engine: takes over once decoded buffers are ready for zero-jump crossfades
	let audioCtx: AudioContext | null = null;
	let normalTrimGain: GainNode | null = null;
	let landlineTrimGain: GainNode | null = null;
	let normalMixGain: GainNode | null = null;
	let landlineMixGain: GainNode | null = null;
	let masterGain: GainNode | null = null;

	let normalSource: AudioBufferSourceNode | null = null;
	let landlineSource: AudioBufferSourceNode | null = null;
	let activeNormalBuffer: AudioBuffer | null = null;
	let activeLandlineBuffer: AudioBuffer | null = null;

	const decodedBuffers = new Map<string, AudioBuffer>();
	const decodingPromises = new Map<string, Promise<AudioBuffer>>();
	let warmAbort: AbortController | null = null;
	let warmToken = 0;
	let warmRunningForTrack = -1;

	let mode: 'idle' | 'stream' | 'webaudio' = 'idle';
	let currentIndex = 0;
	let isPlaying = false;
	let isDragging = false;
	let isMuted = false;
	let isLandline = false;
	let volume = DEFAULT_VOLUME;
	let elapsed = 0;
	let pendingStreamSeek: number | null = null;
	let playbackStartCtxTime = 0;
	let playbackStartOffset = 0;
	let playSessionId = 0;
	let progressTimer: number | null = null;
	let streamWarmTimer: number | null = null;
	let streamHandoffRaf: number | null = null;
	let lastDisplayedCurrent = '';
	let lastDisplayedDuration = '';
	let userManuallyPaused = false;
	let unlockArmed = false;

	function currentTrack(): Track {
		return tracks[currentIndex] ?? tracks[0]!;
	}

	function hasLandlineVersion(track: Track = currentTrack()): boolean {
		return Boolean(track.landlineSrc);
	}

	function activeStream(): HTMLAudioElement {
		return isLandline && hasLandlineVersion() ? landlineStream : normalStream;
	}

	function inactiveStream(): HTMLAudioElement {
		return isLandline && hasLandlineVersion() ? normalStream : landlineStream;
	}

	function activeUrl(track: Track = currentTrack()): string {
		return isLandline && track.landlineSrc ? track.landlineSrc : track.src;
	}

	function activeTrimGain(track: Track = currentTrack()): number {
		return isLandline && track.landlineSrc ? (track.landlineGain ?? 1) : (track.normalGain ?? 1);
	}

	function effectiveVolume(): number {
		return isMuted ? 0 : volume;
	}

	function activeWebAudioBuffer(): AudioBuffer | null {
		return isLandline && activeLandlineBuffer ? activeLandlineBuffer : activeNormalBuffer;
	}

	function activeDuration(): number {
		if (mode === 'webaudio') {
			const buf = activeWebAudioBuffer();
			if (buf && Number.isFinite(buf.duration) && buf.duration > 0) {
				return buf.duration;
			}
		} else if (mode === 'stream') {
			const stream = activeStream();
			if (Number.isFinite(stream.duration) && stream.duration > 0) {
				return stream.duration;
			}
		}
		return currentTrack().duration;
	}

	function currentPlaybackTime(): number {
		if (!isPlaying) return elapsed;
		if (mode === 'stream') {
			const stream = activeStream();
			if (pendingStreamSeek !== null || stream.seeking) {
				return Math.max(0, Math.min(activeDuration(), pendingStreamSeek ?? elapsed));
			}
			return Math.max(0, Math.min(activeDuration(), stream.currentTime));
		}
		if (mode === 'webaudio' && audioCtx && (normalSource || landlineSource)) {
			const live = playbackStartOffset + Math.max(0, audioCtx.currentTime - playbackStartCtxTime);
			return Math.max(0, Math.min(activeDuration(), live));
		}
		return elapsed;
	}

	function ensureAudioGraph(): AudioContext | null {
		if (audioCtx) return audioCtx;
		const AudioCtxCtor =
			window.AudioContext ??
			(window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
		if (!AudioCtxCtor) return null;

		try {
			const ctx = new AudioCtxCtor();
			const nTrim = ctx.createGain();
			const lTrim = ctx.createGain();
			const nMix = ctx.createGain();
			const lMix = ctx.createGain();
			const master = ctx.createGain();

			nTrim.connect(nMix);
			lTrim.connect(lMix);
			nMix.connect(master);
			lMix.connect(master);
			master.connect(ctx.destination);

			const landlineActive = isLandline && hasLandlineVersion();
			nMix.gain.value = landlineActive ? 0 : 1;
			lMix.gain.value = landlineActive ? 1 : 0;
			master.gain.value = effectiveVolume();

			audioCtx = ctx;
			normalTrimGain = nTrim;
			landlineTrimGain = lTrim;
			normalMixGain = nMix;
			landlineMixGain = lMix;
			masterGain = master;
			applyTrackTrims();
			return ctx;
		} catch {
			return null;
		}
	}

	function applyTrackTrims(): void {
		if (!audioCtx || !normalTrimGain || !landlineTrimGain) return;
		const track = currentTrack();
		const now = audioCtx.currentTime;
		normalTrimGain.gain.setValueAtTime(track.normalGain ?? 1, now);
		landlineTrimGain.gain.setValueAtTime(track.landlineGain ?? 1, now);
	}

	function applyStreamVolume(): void {
		const track = currentTrack();
		const eff = effectiveVolume();
		const hidePreSeek = pendingStreamSeek !== null;
		normalStream.muted = isMuted || (hidePreSeek && activeStream() === normalStream);
		normalStream.volume = Math.max(0, Math.min(1, eff * (track.normalGain ?? 1)));
		landlineStream.muted = isMuted || (hidePreSeek && activeStream() === landlineStream);
		landlineStream.volume = Math.max(0, Math.min(1, eff * (track.landlineGain ?? 1)));
	}

	function setMixImmediate(landlineActive: boolean): void {
		if (!audioCtx || !normalMixGain || !landlineMixGain) return;
		const now = audioCtx.currentTime;
		normalMixGain.gain.cancelScheduledValues(now);
		landlineMixGain.gain.cancelScheduledValues(now);
		normalMixGain.gain.setValueAtTime(landlineActive ? 0 : 1, now);
		landlineMixGain.gain.setValueAtTime(landlineActive ? 1 : 0, now);
	}

	function crossfadeMix(toLandline: boolean): void {
		if (!audioCtx || !normalMixGain || !landlineMixGain) return;
		const now = audioCtx.currentTime;
		const fromParam = toLandline ? normalMixGain.gain : landlineMixGain.gain;
		const toParam = toLandline ? landlineMixGain.gain : normalMixGain.gain;

		const currentFrom = fromParam.value;
		const currentTo = toParam.value;

		fromParam.cancelScheduledValues(now);
		toParam.cancelScheduledValues(now);

		if (Math.abs(currentFrom - 1) < 0.02 && currentTo < 0.02) {
			fromParam.setValueCurveAtTime(EQUAL_POWER_OUT, now, CROSSFADE_SEC);
			toParam.setValueCurveAtTime(EQUAL_POWER_IN, now, CROSSFADE_SEC);
		} else {
			const outCurve = new Float32Array(CURVE_STEPS);
			const inCurve = new Float32Array(CURVE_STEPS);
			for (let i = 0; i < CURVE_STEPS; i += 1) {
				const t = i / (CURVE_STEPS - 1);
				outCurve[i] = currentFrom * Math.cos((t * Math.PI) / 2);
				inCurve[i] = currentTo + (1 - currentTo) * Math.sin((t * Math.PI) / 2);
			}
			fromParam.setValueCurveAtTime(outCurve, now, CROSSFADE_SEC);
			toParam.setValueCurveAtTime(inCurve, now, CROSSFADE_SEC);
		}
	}

	function cancelBackgroundWarming(): void {
		warmToken += 1;
		warmRunningForTrack = -1;
		if (warmAbort) {
			warmAbort.abort();
			warmAbort = null;
		}
	}

	// Isolate Web Audio full-file fetches onto a distinct HTTP cache key (?wa=1) so they never
	// acquire Chromium's HttpCache exclusive write lock on the URL that <audio> Range-streams.
	function toWebAudioFetchUrl(url: string): string {
		const parsed = new URL(url, window.location.origin);
		parsed.searchParams.set('wa', '1');
		return parsed.toString();
	}

	function decodeUrl(ctx: AudioContext, url: string, signal?: AbortSignal): Promise<AudioBuffer> {
		const cached = decodedBuffers.get(url);
		if (cached) return Promise.resolve(cached);

		let pending = decodingPromises.get(url);
		if (!pending) {
			pending = fetch(toWebAudioFetchUrl(url), {signal})
				.then((res) => {
					if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
					return res.arrayBuffer();
				})
				.then(async (rawBytes) => {
					try {
						return await ctx.decodeAudioData(rawBytes.slice(0));
					} catch {
						const g711 = decodeG711Wav(ctx, rawBytes);
						if (g711) return g711;
						throw new Error(`Unable to decode audio: ${url}`);
					}
				})
				.then((buffer) => {
					decodedBuffers.set(url, buffer);
					decodingPromises.delete(url);
					return buffer;
				})
				.catch((err) => {
					decodingPromises.delete(url);
					throw err;
				});
			decodingPromises.set(url, pending);
		}
		return pending;
	}

	function resetStreamElement(el: HTMLAudioElement): void {
		el.pause();
		el.preload = 'none';
		if (el.hasAttribute('src') || el.src) {
			el.removeAttribute('src');
			el.load();
		}
	}

	function pauseAllStreams(): void {
		normalStream.pause();
		landlineStream.pause();
	}

	function stopWebAudioSources(): void {
		if (normalSource) {
			normalSource.onended = null;
			try {
				normalSource.stop();
			} catch {
				// Ignore already stopped source
			}
			normalSource.disconnect();
			normalSource = null;
		}
		if (landlineSource) {
			landlineSource.onended = null;
			try {
				landlineSource.stop();
			} catch {
				// Ignore already stopped source
			}
			landlineSource.disconnect();
			landlineSource = null;
		}
	}

	function stopAllAudio(): void {
		if (streamWarmTimer !== null) {
			window.clearTimeout(streamWarmTimer);
			streamWarmTimer = null;
		}
		if (streamHandoffRaf !== null) {
			window.cancelAnimationFrame(streamHandoffRaf);
			streamHandoffRaf = null;
		}
		stopWebAudioSources();
		pauseAllStreams();
		mode = 'idle';
	}

	function setRangeVisual(
		input: HTMLInputElement | null,
		fill: HTMLElement | null,
		thumb: HTMLElement | null,
		ratio: number,
		maxValue: number,
		updateInputValue: boolean
	): void {
		const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
		if (fill) fill.style.transform = `scaleX(${clamped.toFixed(4)})`;
		if (thumb) thumb.style.left = `${(clamped * 100).toFixed(2)}%`;
		if (input && updateInputValue) {
			input.value = String(Math.round(clamped * maxValue));
		}
	}

	function updateVolumeUI(): void {
		const eff = effectiveVolume();
		applyStreamVolume();
		if (audioCtx && masterGain) {
			const now = audioCtx.currentTime;
			masterGain.gain.cancelScheduledValues(now);
			masterGain.gain.setTargetAtTime(eff, now, CLICK_RAMP_SEC);
		}
		setRangeVisual(volumeEl, volumeFillEl, volumeThumbEl, eff, 100, true);
		if (volumePill) {
			volumePill.dataset.muted = String(isMuted || volume === 0);
		}
		if (muteBtn) {
			muteBtn.setAttribute('aria-label', isMuted || volume === 0 ? 'Unmute audio' : 'Mute audio');
		}
	}

	function updatePlayStateUI(): void {
		root.dataset.playing = String(isPlaying);
		if (toggleBtn) {
			toggleBtn.setAttribute('aria-label', isPlaying ? 'Pause track' : 'Play track');
		}
	}

	function updateLandlineUI(): void {
		const available = hasLandlineVersion();
		const active = isLandline && available;
		root.dataset.landline = String(active);
		if (landlineBtn) {
			landlineBtn.disabled = !available;
			landlineBtn.dataset.active = String(active);
			landlineBtn.setAttribute('aria-pressed', String(active));
		}
	}

	function renderTime(sec: number, syncInput = true): void {
		const total = activeDuration();
		const clamped = Math.max(0, Math.min(total, Number.isFinite(sec) ? sec : 0));
		const currentLabel = formatTime(clamped);
		const totalLabel = formatTime(total);

		if (currentEl && currentLabel !== lastDisplayedCurrent) {
			lastDisplayedCurrent = currentLabel;
			currentEl.textContent = currentLabel;
			if (seekEl) {
				seekEl.setAttribute('aria-valuetext', `${currentLabel} of ${totalLabel}`);
			}
		}
		if (durationEl && totalLabel !== lastDisplayedDuration) {
			lastDisplayedDuration = totalLabel;
			durationEl.textContent = totalLabel;
		}
		const ratio = total > 0 ? clamped / total : 0;
		setRangeVisual(seekEl, seekFillEl, seekThumbEl, ratio, 1000, syncInput);
	}

	function renderTrackMeta(): void {
		const track = currentTrack();
		if (titleEl) titleEl.textContent = track.title;
		if (coverEl) {
			coverEl.src = track.cover;
			coverEl.alt = `${track.title} album art`;
		}
		updateLandlineUI();
		renderTime(elapsed);
	}

	function stopProgressLoop(): void {
		if (progressTimer !== null) {
			window.clearInterval(progressTimer);
			progressTimer = null;
		}
	}

	function syncProgress(): void {
		if (!isPlaying || isDragging) return;
		elapsed = currentPlaybackTime();
		if (!document.hidden) {
			renderTime(elapsed);
		}
	}

	function startProgressLoop(): void {
		stopProgressLoop();
		syncProgress();
		progressTimer = window.setInterval(syncProgress, 120);
	}

	function disarmAutoplayUnlock(): void {
		if (!unlockArmed) return;
		unlockArmed = false;
		window.removeEventListener('pointerdown', handleAutoplayUnlock, true);
		window.removeEventListener('keydown', handleAutoplayUnlock, true);
		window.removeEventListener('touchstart', handleAutoplayUnlock, true);
	}

	function handleAutoplayUnlock(event: Event): void {
		const target = event.target as Node | null;
		if (target && toggleBtn?.contains(target)) {
			disarmAutoplayUnlock();
			return;
		}
		disarmAutoplayUnlock();
		if (!userManuallyPaused && !isPlaying) {
			playCurrent();
		}
	}

	function armAutoplayUnlock(): void {
		if (unlockArmed || userManuallyPaused || isPlaying) return;
		unlockArmed = true;
		window.addEventListener('pointerdown', handleAutoplayUnlock, true);
		window.addEventListener('keydown', handleAutoplayUnlock, true);
		window.addEventListener('touchstart', handleAutoplayUnlock, true);
	}

	function attachWebAudioSource(
		ctx: AudioContext,
		buffer: AudioBuffer,
		dest: GainNode,
		startAt: number,
		offset: number,
		isLandlineDeck: boolean,
		session: number
	): AudioBufferSourceNode | null {
		if (offset >= buffer.duration - 0.02) return null;
		const src = ctx.createBufferSource();
		src.buffer = buffer;
		src.connect(dest);
		src.onended = () => {
			if (session !== playSessionId || !isPlaying || mode !== 'webaudio') return;
			const activeIsLandline = isLandline && hasLandlineVersion() && activeLandlineBuffer !== null;
			if (isLandlineDeck === activeIsLandline) {
				advanceTrack(1, true);
			}
		};
		src.start(startAt, Math.max(0, offset));
		return src;
	}

	function startWebAudioLocked(ctx: AudioContext, offset: number, session: number, fadeInSec = CLICK_RAMP_SEC): void {
		if (!normalTrimGain || !landlineTrimGain || !masterGain) return;
		pauseAllStreams();
		stopWebAudioSources();
		applyTrackTrims();
		mode = 'webaudio';

		const landlineActive = isLandline && hasLandlineVersion() && activeLandlineBuffer !== null;
		setMixImmediate(landlineActive);

		const startAt = ctx.currentTime + 0.015;
		playbackStartCtxTime = startAt;
		playbackStartOffset = offset;

		const eff = effectiveVolume();
		masterGain.gain.cancelScheduledValues(ctx.currentTime);
		masterGain.gain.setValueAtTime(0, ctx.currentTime);
		masterGain.gain.linearRampToValueAtTime(eff, startAt + fadeInSec);

		if (activeNormalBuffer) {
			normalSource = attachWebAudioSource(ctx, activeNormalBuffer, normalTrimGain, startAt, offset, false, session);
		}
		if (activeLandlineBuffer) {
			landlineSource = attachWebAudioSource(ctx, activeLandlineBuffer, landlineTrimGain, startAt, offset, true, session);
		}
	}

	function startStandbyInLockstep(
		ctx: AudioContext,
		buffer: AudioBuffer,
		isLandlineDeck: boolean,
		session: number
	): void {
		if (session !== playSessionId || !isPlaying || mode !== 'webaudio' || !normalTrimGain || !landlineTrimGain) return;
		const startAt = ctx.currentTime + 0.015;
		const exactOffset = playbackStartOffset + Math.max(0, startAt - playbackStartCtxTime);
		if (isLandlineDeck) {
			if (landlineSource) return;
			landlineSource = attachWebAudioSource(ctx, buffer, landlineTrimGain, startAt, exactOffset, true, session);
		} else {
			if (normalSource) return;
			normalSource = attachWebAudioSource(ctx, buffer, normalTrimGain, startAt, exactOffset, false, session);
		}
	}

	/** Smoothly hand off from progressive streaming to sample-locked Web Audio once both buffers are decoded. */
	function upgradeStreamToWebAudio(ctx: AudioContext, trackIndex: number, session: number): void {
		const stream = activeStream();
		if (session !== playSessionId || trackIndex !== currentIndex || mode !== 'stream' || !isPlaying) return;
		if (
			pendingStreamSeek !== null ||
			stream.seeking ||
			ctx.state !== 'running' ||
			!normalTrimGain ||
			!landlineTrimGain ||
			!masterGain
		) {
			return;
		}

		const track = currentTrack();
		const normBuf = decodedBuffers.get(track.src) ?? null;
		const landBuf = track.landlineSrc ? (decodedBuffers.get(track.landlineSrc) ?? null) : null;
		if (!normBuf || (track.landlineSrc && !landBuf)) return;

		activeNormalBuffer = normBuf;
		activeLandlineBuffer = landBuf;

		const liveOffset = Math.max(0, Math.min(stream.currentTime, Math.max(0, activeDuration() - 0.1)));
		elapsed = liveOffset;

		stopWebAudioSources();
		applyTrackTrims();
		const landlineActive = isLandline && hasLandlineVersion() && activeLandlineBuffer !== null;
		setMixImmediate(landlineActive);

		const handoffMs = 35;
		const handoffSec = handoffMs / 1000;
		const startAt = ctx.currentTime + 0.015;
		playbackStartCtxTime = startAt;
		playbackStartOffset = liveOffset;

		const eff = effectiveVolume();
		masterGain.gain.cancelScheduledValues(ctx.currentTime);
		masterGain.gain.setValueAtTime(0, ctx.currentTime);
		masterGain.gain.setValueAtTime(0, startAt);
		masterGain.gain.linearRampToValueAtTime(eff, startAt + handoffSec);

		normalSource = attachWebAudioSource(ctx, normBuf, normalTrimGain, startAt, liveOffset, false, session);
		if (landBuf) {
			landlineSource = attachWebAudioSource(ctx, landBuf, landlineTrimGain, startAt, liveOffset, true, session);
		}

		mode = 'webaudio';

		const startStreamVol = stream.volume;
		const fadeStart = performance.now() + 15;
		const fadeOutStream = (now: number): void => {
			if (session !== playSessionId) {
				streamHandoffRaf = null;
				return;
			}
			const p = Math.max(0, Math.min(1, (now - fadeStart) / handoffMs));
			stream.volume = startStreamVol * (1 - p);
			if (p < 1) {
				streamHandoffRaf = window.requestAnimationFrame(fadeOutStream);
			} else {
				streamHandoffRaf = null;
				resetStreamElement(normalStream);
				resetStreamElement(landlineStream);
				applyStreamVolume();
			}
		};
		streamHandoffRaf = window.requestAnimationFrame(fadeOutStream);
	}

	/**
	 * Strictly sequential single-file background warmer:
	 * 1) Active track's primary + landline buffers (upgrades stream -> sample-locked Web Audio)
	 * 2) Upcoming tracks one URL at a time (never saturating slow links with parallel downloads)
	 */
	function startSequentialWarming(fromIndex: number): void {
		const ctx = ensureAudioGraph();
		if (!ctx) return;

		cancelBackgroundWarming();
		const token = warmToken;
		const controller = new AbortController();
		warmAbort = controller;
		warmRunningForTrack = fromIndex;

		const queue: Array<{trackIndex: number; url: string; isLandlineUrl: boolean}> = [];
		for (let step = 0; step < tracks.length; step += 1) {
			const idx = (fromIndex + step) % tracks.length;
			const t = tracks[idx];
			if (!t) continue;
			const preferLandline = isLandline && Boolean(t.landlineSrc);
			if (preferLandline && t.landlineSrc) {
				queue.push({trackIndex: idx, url: t.landlineSrc, isLandlineUrl: true});
				queue.push({trackIndex: idx, url: t.src, isLandlineUrl: false});
			} else {
				queue.push({trackIndex: idx, url: t.src, isLandlineUrl: false});
				if (t.landlineSrc) {
					queue.push({trackIndex: idx, url: t.landlineSrc, isLandlineUrl: true});
				}
			}
		}

		void (async () => {
			try {
				for (const item of queue) {
					if (token !== warmToken || controller.signal.aborted) return;
					let buf = decodedBuffers.get(item.url);
					if (!buf) {
						try {
							buf = await decodeUrl(ctx, item.url, controller.signal);
						} catch {
							if (token !== warmToken || controller.signal.aborted) return;
							continue;
						}
					}
					if (token !== warmToken || controller.signal.aborted) return;

					if (item.trackIndex === currentIndex && isPlaying) {
						if (mode === 'webaudio') {
							if (item.isLandlineUrl) {
								activeLandlineBuffer = buf;
								startStandbyInLockstep(ctx, buf, true, playSessionId);
							} else {
								activeNormalBuffer = buf;
								startStandbyInLockstep(ctx, buf, false, playSessionId);
							}
						} else if (mode === 'stream') {
							const t = currentTrack();
							const bothReady =
								decodedBuffers.has(t.src) && (!t.landlineSrc || decodedBuffers.has(t.landlineSrc));
							if (bothReady && ctx.state === 'running') {
								upgradeStreamToWebAudio(ctx, currentIndex, playSessionId);
							}
						}
					}
				}
			} finally {
				if (token === warmToken) {
					warmRunningForTrack = -1;
				}
			}
		})();
	}

	function scheduleWarmAfterStreamStarts(): void {
		if (mode !== 'stream' || !isPlaying) return;
		const stream = activeStream();
		if (pendingStreamSeek !== null || stream.seeking || stream.readyState < 3) return;
		if (warmRunningForTrack === currentIndex) return;
		if (streamWarmTimer !== null) return;

		const trackAtSchedule = currentIndex;
		// Brief 600ms head-start so the active stream buffers cleanly first on slow links
		streamWarmTimer = window.setTimeout(() => {
			streamWarmTimer = null;
			const s = activeStream();
			if (
				mode !== 'stream' ||
				!isPlaying ||
				currentIndex !== trackAtSchedule ||
				pendingStreamSeek !== null ||
				s.seeking ||
				warmRunningForTrack === currentIndex
			) {
				return;
			}
			startSequentialWarming(currentIndex);
		}, 600);
	}

	function setStreamSrcIfNeeded(el: HTMLAudioElement, url: string): boolean {
		const resolved = new URL(url, window.location.origin).href;
		if (el.src !== resolved) {
			el.src = url;
			return true;
		}
		return false;
	}

	function isTimeBuffered(el: HTMLAudioElement, sec: number): boolean {
		const ranges = el.buffered;
		const neededAhead = Math.min(1.0, Math.max(0.1, activeDuration() - sec));
		for (let i = 0; i < ranges.length; i += 1) {
			const start = ranges.start(i);
			const end = ranges.end(i);
			if (sec >= start - 0.1 && sec + neededAhead <= end) {
				return true;
			}
		}
		return false;
	}

	function startStreamingPlayback(session: number, offset: number): void {
		if (streamWarmTimer !== null) {
			window.clearTimeout(streamWarmTimer);
			streamWarmTimer = null;
		}
		if (streamHandoffRaf !== null) {
			window.cancelAnimationFrame(streamHandoffRaf);
			streamHandoffRaf = null;
		}
		stopWebAudioSources();
		mode = 'stream';

		// Keep the other deck's buffered audio hot in memory, just pause & stop preloading ahead
		const other = inactiveStream();
		other.pause();
		other.preload = 'metadata';

		// Unlock AudioContext right inside the user gesture so background upgrade to Web Audio succeeds
		const ctx = ensureAudioGraph();
		if (ctx && ctx.state === 'suspended') {
			void ctx.resume().catch(() => {});
		}

		const stream = activeStream();
		stream.preload = 'auto';
		const url = activeUrl();
		const srcChanged = setStreamSrcIfNeeded(stream, url);

		// Only abort background Web Audio warming if this stream actually needs network bandwidth to start/seek.
		// If the target position is already buffered in memory, keep warming running so Web Audio upgrades sooner.
		const targetOffset = Math.max(0, Math.min(offset, activeDuration()));
		const alreadyBuffered = !srcChanged && stream.readyState >= 3 && isTimeBuffered(stream, targetOffset);
		if (!alreadyBuffered) {
			cancelBackgroundWarming();
		}

		// Never trust stale readyState immediately after changing stream.src!
		if (!srcChanged && stream.readyState >= 1) {
			pendingStreamSeek = null;
			if (Math.abs(stream.currentTime - targetOffset) > 0.15) {
				stream.currentTime = targetOffset;
			}
		} else if (targetOffset > 0) {
			pendingStreamSeek = targetOffset;
		} else {
			pendingStreamSeek = null;
		}

		applyStreamVolume();

		void stream
			.play()
			.then(() => {
				if (session !== playSessionId || !isPlaying || stream !== activeStream()) {
					stream.pause();
					return;
				}
				startProgressLoop();
				scheduleWarmAfterStreamStarts();
			})
			.catch(() => {
				if (session !== playSessionId) return;
				isPlaying = false;
				mode = 'idle';
				updatePlayStateUI();
				stopProgressLoop();
				if (autoplayEnabled && !userManuallyPaused) {
					armAutoplayUnlock();
				}
			});
	}

	function playCurrent(): void {
		userManuallyPaused = false;
		disarmAutoplayUnlock();
		const session = ++playSessionId;
		isPlaying = true;
		updatePlayStateUI();

		const track = currentTrack();
		const primaryUrl = activeUrl(track);
		const cachedPrimary = decodedBuffers.get(primaryUrl);

		// Fast path: if already decoded in memory, start sample-accurate Web Audio immediately (~15ms)
		if (cachedPrimary) {
			const ctx = ensureAudioGraph();
			if (ctx) {
				activeNormalBuffer = decodedBuffers.get(track.src) ?? null;
				activeLandlineBuffer = track.landlineSrc ? (decodedBuffers.get(track.landlineSrc) ?? null) : null;
				const resumePromise = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();
				void resumePromise
					.then(() => {
						if (session !== playSessionId || !isPlaying) return;
						if (ctx.state !== 'running') {
							isPlaying = false;
							updatePlayStateUI();
							if (autoplayEnabled && !userManuallyPaused) armAutoplayUnlock();
							return;
						}
						const offset = Math.max(0, Math.min(elapsed, Math.max(0, cachedPrimary.duration - 0.05)));
						elapsed = offset;
						startWebAudioLocked(ctx, offset, session);
						renderTime(elapsed);
						startProgressLoop();
						startSequentialWarming(currentIndex);
					})
					.catch(() => {
						if (session !== playSessionId) return;
						startStreamingPlayback(session, elapsed);
					});
				return;
			}
		}

		// Streaming path: starts playing in <0.5s even on 1.4 Mbps connections without waiting for full download
		startStreamingPlayback(session, elapsed);
	}

	function pauseCurrent(manual = false): void {
		if (manual) {
			userManuallyPaused = true;
			disarmAutoplayUnlock();
		}
		if (isPlaying) {
			elapsed = currentPlaybackTime();
		}
		playSessionId += 1;
		isPlaying = false;
		updatePlayStateUI();
		stopProgressLoop();
		stopAllAudio();
		renderTime(elapsed);
	}

	function seekTo(targetSeconds: number): void {
		const total = activeDuration();
		const clamped = Math.max(0, Math.min(total, Number.isFinite(targetSeconds) ? targetSeconds : 0));
		elapsed = clamped;
		renderTime(elapsed);

		if (!isPlaying) return;

		if (mode === 'webaudio' && audioCtx && audioCtx.state === 'running') {
			const session = ++playSessionId;
			startWebAudioLocked(audioCtx, clamped, session);
		} else if (mode === 'stream') {
			const stream = activeStream();
			if (stream.readyState >= 1) {
				stream.currentTime = clamped;
				pendingStreamSeek = null;
			} else {
				pendingStreamSeek = clamped;
			}
		}
	}

	function switchLandlineMode(nextLandline: boolean): void {
		if (nextLandline && !hasLandlineVersion()) return;
		if (isLandline === nextLandline) return;

		const liveTime = currentPlaybackTime();
		isLandline = nextLandline;
		updateLandlineUI();

		if (!isPlaying) {
			if (audioCtx) setMixImmediate(isLandline);
			renderTime(elapsed);
			return;
		}

		const track = currentTrack();

		// Case 1: Already in Web Audio with target buffer locked -> instant 50ms audio-rate crossfade!
		if (mode === 'webaudio' && audioCtx) {
			const targetReady = isLandline ? landlineSource !== null : normalSource !== null;
			if (targetReady) {
				crossfadeMix(isLandline);
				return;
			}
		}

		// Case 2: Target buffer is already decoded in memory -> switch to sample-accurate Web Audio immediately!
		const normBuf = decodedBuffers.get(track.src) ?? null;
		const landBuf = track.landlineSrc ? (decodedBuffers.get(track.landlineSrc) ?? null) : null;
		const targetBuf = isLandline ? landBuf : normBuf;
		if (targetBuf) {
			const ctx = ensureAudioGraph();
			if (ctx) {
				const session = ++playSessionId;
				activeNormalBuffer = normBuf;
				activeLandlineBuffer = landBuf;
				const resumePromise = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();
				void resumePromise.then(() => {
					if (session !== playSessionId || !isPlaying || ctx.state !== 'running') return;
					const offset = Math.max(0, Math.min(liveTime, Math.max(0, targetBuf.duration - 0.05)));
					elapsed = offset;
					startWebAudioLocked(ctx, offset, session, CROSSFADE_SEC);
					startProgressLoop();
					if (warmRunningForTrack !== currentIndex) {
						startSequentialWarming(currentIndex);
					}
				});
				return;
			}
		}

		// Case 3: Target buffer still downloading -> immediately stream it (reusing its hot buffered deck if present)!
		const session = ++playSessionId;
		elapsed = liveTime;
		startStreamingPlayback(session, liveTime);
	}

	function loadTrack(index: number, autoplay: boolean): void {
		cancelBackgroundWarming();
		playSessionId += 1;
		stopProgressLoop();
		stopAllAudio();
		resetStreamElement(normalStream);
		resetStreamElement(landlineStream);

		currentIndex = ((index % tracks.length) + tracks.length) % tracks.length;
		activeNormalBuffer = null;
		activeLandlineBuffer = null;
		elapsed = 0;
		pendingStreamSeek = null;
		playbackStartOffset = 0;
		lastDisplayedCurrent = '';
		lastDisplayedDuration = '';

		renderTrackMeta();
		if (autoplay) {
			playCurrent();
		} else {
			isPlaying = false;
			updatePlayStateUI();
		}
	}

	function advanceTrack(direction: -1 | 1, autoplay: boolean): void {
		loadTrack(currentIndex + direction, autoplay);
	}

	function attemptAutoplay(): void {
		if (!autoplayEnabled || userManuallyPaused) return;
		const session = ++playSessionId;
		const ctx = ensureAudioGraph();
		if (ctx && ctx.state === 'suspended') {
			void ctx.resume().catch(() => {});
		}
		const stream = activeStream();
		stream.preload = 'auto';
		setStreamSrcIfNeeded(stream, activeUrl());
		applyStreamVolume();
		mode = 'stream';
		void stream
			.play()
			.then(() => {
				if (userManuallyPaused || session !== playSessionId || stream !== activeStream()) {
					stream.pause();
					return;
				}
				isPlaying = true;
				updatePlayStateUI();
				startProgressLoop();
				scheduleWarmAfterStreamStarts();
			})
			.catch(() => {
				if (session !== playSessionId) return;
				isPlaying = false;
				mode = 'idle';
				updatePlayStateUI();
				armAutoplayUnlock();
			});
	}

	function applyPendingStreamSeek(el: HTMLAudioElement): void {
		if (mode !== 'stream' || el !== activeStream() || pendingStreamSeek === null) return;
		const target = Math.min(pendingStreamSeek, activeDuration());
		pendingStreamSeek = null;
		el.currentTime = target;
		elapsed = target;
		applyStreamVolume();
		renderTime(target);
	}

	function bindStreamEvents(el: HTMLAudioElement): void {
		el.addEventListener('loadedmetadata', () => {
			if (mode !== 'stream' || el !== activeStream()) return;
			applyPendingStreamSeek(el);
			if (!el.seeking) renderTime(el.currentTime);
		});

		el.addEventListener('canplay', () => {
			if (mode !== 'stream' || el !== activeStream()) return;
			applyPendingStreamSeek(el);
			scheduleWarmAfterStreamStarts();
		});

		el.addEventListener('seeked', () => {
			if (mode !== 'stream' || el !== activeStream()) return;
			applyStreamVolume();
			renderTime(el.currentTime);
			scheduleWarmAfterStreamStarts();
		});

		el.addEventListener('playing', () => {
			if (mode !== 'stream' || el !== activeStream()) return;
			applyPendingStreamSeek(el);
			applyStreamVolume();
			scheduleWarmAfterStreamStarts();
		});

		el.addEventListener('durationchange', () => {
			if (mode !== 'stream' || el !== activeStream() || isDragging) return;
			if (pendingStreamSeek === null && !el.seeking) {
				renderTime(el.currentTime);
			}
		});

		el.addEventListener('ended', () => {
			if (mode !== 'stream' || el !== activeStream() || !isPlaying) return;
			advanceTrack(1, true);
		});
	}

	bindStreamEvents(normalStream);
	bindStreamEvents(landlineStream);

	landlineBtn?.addEventListener('click', () => {
		switchLandlineMode(!isLandline);
	});

	toggleBtn?.addEventListener('click', () => {
		if (isPlaying) {
			pauseCurrent(true);
		} else {
			playCurrent();
		}
	});

	prevBtn?.addEventListener('click', () => {
		if (currentPlaybackTime() > 3) {
			seekTo(0);
		} else {
			advanceTrack(-1, isPlaying);
		}
	});

	nextBtn?.addEventListener('click', () => {
		advanceTrack(1, isPlaying);
	});

	function ratioFromPointer(shell: HTMLElement, clientX: number): number {
		const rect = shell.getBoundingClientRect();
		if (rect.width <= 0) return 0;
		return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
	}

	let activeSeekPointerId: number | null = null;

	function updateSeekFromClientX(clientX: number, commitAudio: boolean): void {
		if (!seekShellEl) return;
		const ratio = ratioFromPointer(seekShellEl, clientX);
		const target = ratio * activeDuration();
		if (commitAudio) {
			seekTo(target);
		} else {
			elapsed = target;
			renderTime(target, true);
		}
	}

	seekShellEl?.addEventListener('pointerdown', (event: PointerEvent) => {
		if (event.button !== 0 && event.pointerType === 'mouse') return;
		isDragging = true;
		activeSeekPointerId = event.pointerId;
		seekShellEl.dataset.dragging = 'true';
		try {
			seekShellEl.setPointerCapture(event.pointerId);
		} catch {
			// Ignore pointer capture errors on synthetic events.
		}
		seekEl?.focus({preventScroll: true});
		updateSeekFromClientX(event.clientX, false);
	});

	seekShellEl?.addEventListener('pointermove', (event: PointerEvent) => {
		if (!isDragging || (activeSeekPointerId !== null && event.pointerId !== activeSeekPointerId)) return;
		updateSeekFromClientX(event.clientX, false);
	});

	function finishSeekDrag(event?: PointerEvent): void {
		if (!isDragging) return;
		if (event && activeSeekPointerId !== null && event.pointerId !== activeSeekPointerId) return;
		if (seekShellEl && activeSeekPointerId !== null) {
			try {
				if (seekShellEl.hasPointerCapture(activeSeekPointerId)) {
					seekShellEl.releasePointerCapture(activeSeekPointerId);
				}
			} catch {
				// Ignore release errors.
			}
		}
		isDragging = false;
		activeSeekPointerId = null;
		if (seekShellEl) delete seekShellEl.dataset.dragging;
		if (event && seekShellEl) {
			updateSeekFromClientX(event.clientX, true);
		} else if (seekEl) {
			seekTo((Number(seekEl.value) / 1000) * activeDuration());
		}
	}

	seekShellEl?.addEventListener('pointerup', finishSeekDrag);
	seekShellEl?.addEventListener('pointercancel', finishSeekDrag);
	window.addEventListener('pointerup', finishSeekDrag);
	window.addEventListener('pointercancel', finishSeekDrag);

	seekEl?.addEventListener('input', () => {
		const ratio = Number(seekEl.value) / 1000;
		seekTo(ratio * activeDuration());
	});

	seekEl?.addEventListener('change', () => {
		const ratio = Number(seekEl.value) / 1000;
		seekTo(ratio * activeDuration());
	});

	let isDraggingVolume = false;
	let activeVolumePointerId: number | null = null;

	function updateVolumeFromClientX(clientX: number): void {
		if (!volumeShellEl) return;
		volume = ratioFromPointer(volumeShellEl, clientX);
		isMuted = volume === 0;
		updateVolumeUI();
	}

	volumeShellEl?.addEventListener('pointerdown', (event: PointerEvent) => {
		if (event.button !== 0 && event.pointerType === 'mouse') return;
		isDraggingVolume = true;
		activeVolumePointerId = event.pointerId;
		volumeShellEl.dataset.dragging = 'true';
		try {
			volumeShellEl.setPointerCapture(event.pointerId);
		} catch {
			// Ignore capture errors.
		}
		updateVolumeFromClientX(event.clientX);
	});

	volumeShellEl?.addEventListener('pointermove', (event: PointerEvent) => {
		if (!isDraggingVolume || (activeVolumePointerId !== null && event.pointerId !== activeVolumePointerId)) return;
		updateVolumeFromClientX(event.clientX);
	});

	function finishVolumeDrag(event?: PointerEvent): void {
		if (!isDraggingVolume) return;
		if (event && activeVolumePointerId !== null && event.pointerId !== activeVolumePointerId) return;
		isDraggingVolume = false;
		activeVolumePointerId = null;
		if (volumeShellEl) delete volumeShellEl.dataset.dragging;
	}

	volumeShellEl?.addEventListener('pointerup', finishVolumeDrag);
	volumeShellEl?.addEventListener('pointercancel', finishVolumeDrag);
	window.addEventListener('pointerup', finishVolumeDrag);
	window.addEventListener('pointercancel', finishVolumeDrag);

	muteBtn?.addEventListener('click', () => {
		if (isMuted || volume === 0) {
			isMuted = false;
			if (volume === 0) volume = DEFAULT_VOLUME;
		} else {
			isMuted = true;
		}
		updateVolumeUI();
	});

	volumeEl?.addEventListener('input', () => {
		const next = Number(volumeEl.value) / 100;
		volume = Math.max(0, Math.min(1, next));
		isMuted = volume === 0;
		updateVolumeUI();
	});

	document.addEventListener('waffler:enter', () => {
		if (!isPlaying) playCurrent();
	});

	document.addEventListener('visibilitychange', () => {
		if (!document.hidden && isPlaying) {
			syncProgress();
		}
	});

	window.addEventListener('pagehide', () => {
		cancelBackgroundWarming();
		disarmAutoplayUnlock();
		window.removeEventListener('pointerup', finishSeekDrag);
		window.removeEventListener('pointercancel', finishSeekDrag);
		window.removeEventListener('pointerup', finishVolumeDrag);
		window.removeEventListener('pointercancel', finishVolumeDrag);
		pauseCurrent(false);
		if (audioCtx) {
			void audioCtx.close().catch(() => {});
			audioCtx = null;
		}
	});

	// Only preload track 1's active stream on page load — never compete with other tracks!
	setStreamSrcIfNeeded(activeStream(), activeUrl());
	renderTrackMeta();
	updateVolumeUI();
	updatePlayStateUI();
	attemptAutoplay();
}
