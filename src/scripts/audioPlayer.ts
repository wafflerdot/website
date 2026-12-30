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
	// Check 'RIFF' ... 'WAVE'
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
			// 'fmt '
			formatTag = view.getUint16(chunkStart, true);
			channels = view.getUint16(chunkStart + 2, true);
			sampleRate = view.getUint32(chunkStart + 4, true);
			bitsPerSample = view.getUint16(chunkStart + 14, true);
		} else if (id === 0x64617461) {
			// 'data'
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

	// Web Audio API graph:
	// normalSource -> normalTrimGain -> normalMixGain -+-> masterGain -> destination
	// landlineSource -> landlineTrimGain -> landlineMixGain -+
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

	const rawByteCache = new Map<string, Promise<ArrayBuffer>>();
	const decodedBufferCache = new Map<string, Promise<AudioBuffer>>();

	let currentIndex = 0;
	let isPlaying = false;
	let isDragging = false;
	let isMuted = false;
	let isLandline = false;
	let volume = DEFAULT_VOLUME;
	let elapsed = 0;
	let playbackStartCtxTime = 0;
	let playbackStartOffset = 0;
	let playSessionId = 0;
	let warmToken = 0;
	let progressTimer: number | null = null;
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

	function effectiveVolume(): number {
		return isMuted ? 0 : volume;
	}

	function activeBuffer(): AudioBuffer | null {
		return isLandline && activeLandlineBuffer ? activeLandlineBuffer : activeNormalBuffer;
	}

	function activeDuration(): number {
		const buf = activeBuffer();
		if (buf && Number.isFinite(buf.duration) && buf.duration > 0) {
			return buf.duration;
		}
		return currentTrack().duration;
	}

	function currentPlaybackTime(): number {
		if (!isPlaying || !audioCtx || (!normalSource && !landlineSource)) {
			return elapsed;
		}
		const live = playbackStartOffset + Math.max(0, audioCtx.currentTime - playbackStartCtxTime);
		return Math.max(0, Math.min(activeDuration(), live));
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

		// Capture instantaneous values cleanly so rapid re-toggling never clicks
		const currentFrom = fromParam.value;
		const currentTo = toParam.value;

		fromParam.cancelScheduledValues(now);
		toParam.cancelScheduledValues(now);

		if (Math.abs(currentFrom - 1) < 0.02 && currentTo < 0.02) {
			// Clean full equal-power curve at 48 kHz audio rate
			fromParam.setValueCurveAtTime(EQUAL_POWER_OUT, now, CROSSFADE_SEC);
			toParam.setValueCurveAtTime(EQUAL_POWER_IN, now, CROSSFADE_SEC);
		} else {
			// Mid-fade reversal: build a smooth partial curve from exact current values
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

	function fetchBytes(url: string): Promise<ArrayBuffer> {
		let pending = rawByteCache.get(url);
		if (!pending) {
			pending = fetch(url).then((res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
				return res.arrayBuffer();
			});
			pending.catch(() => {
				rawByteCache.delete(url);
			});
			rawByteCache.set(url, pending);
		}
		return pending;
	}

	function decodeUrl(ctx: AudioContext, url: string): Promise<AudioBuffer> {
		let pending = decodedBufferCache.get(url);
		if (!pending) {
			pending = fetchBytes(url).then(async (rawBytes) => {
				try {
					// Use native decodeAudioData first so 8 kHz WAVs get proper sinc anti-aliasing resampling
					return await ctx.decodeAudioData(rawBytes.slice(0));
				} catch {
					// Fallback only for browsers whose decodeAudioData rejects G.711 A-law / u-law WAV
					const g711 = decodeG711Wav(ctx, rawBytes);
					if (g711) return g711;
					throw new Error(`Unable to decode audio: ${url}`);
				}
			});
			pending.catch(() => {
				decodedBufferCache.delete(url);
			});
			decodedBufferCache.set(url, pending);
		}
		return pending;
	}

	function prefetchTrackBytes(track: Track): void {
		void fetchBytes(track.src).catch(() => {});
		if (track.landlineSrc) {
			void fetchBytes(track.landlineSrc).catch(() => {});
		}
	}

	/** Sequentially warm adjacent tracks in the background so Next/Prev skips are instant. */
	function warmUpcomingTracks(ctx: AudioContext, fromIndex: number): void {
		if (tracks.length <= 1) return;
		const token = ++warmToken;

		const orderedIndices: number[] = [];
		for (let step = 1; step < tracks.length; step += 1) {
			orderedIndices.push((fromIndex + step) % tracks.length);
		}

		void (async () => {
			for (const idx of orderedIndices) {
				if (token !== warmToken || !audioCtx) return;
				const track = tracks[idx];
				if (!track) continue;

				const preferLandline = isLandline && Boolean(track.landlineSrc);
				const firstUrl = preferLandline ? track.landlineSrc! : track.src;
				const secondUrl = preferLandline ? track.src : track.landlineSrc;

				try {
					await decodeUrl(ctx, firstUrl);
				} catch {
					// Ignore prefetch errors; playback will retry if selected.
				}
				if (token !== warmToken || !audioCtx) return;
				if (secondUrl) {
					try {
						await decodeUrl(ctx, secondUrl);
					} catch {
						// Ignore prefetch errors.
					}
				}
			}
		})();
	}

	function stopSources(): void {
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

	function attachSource(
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
			if (session !== playSessionId || !isPlaying) return;
			const activeIsLandline = isLandline && hasLandlineVersion() && activeLandlineBuffer !== null;
			if (isLandlineDeck === activeIsLandline) {
				advanceTrack(1, true);
			}
		};
		src.start(startAt, Math.max(0, offset));
		return src;
	}

	function startLockedSources(ctx: AudioContext, offset: number, session: number): void {
		if (!normalTrimGain || !landlineTrimGain || !masterGain) return;
		stopSources();
		applyTrackTrims();

		const landlineActive = isLandline && hasLandlineVersion() && activeLandlineBuffer !== null;
		setMixImmediate(landlineActive);

		const startAt = ctx.currentTime + 0.015;
		playbackStartCtxTime = startAt;
		playbackStartOffset = offset;

		// Soft micro fade-in on masterGain avoids clicks on seek/resume
		const eff = effectiveVolume();
		masterGain.gain.cancelScheduledValues(ctx.currentTime);
		masterGain.gain.setValueAtTime(0, ctx.currentTime);
		masterGain.gain.linearRampToValueAtTime(eff, startAt + CLICK_RAMP_SEC);

		if (activeNormalBuffer) {
			normalSource = attachSource(ctx, activeNormalBuffer, normalTrimGain, startAt, offset, false, session);
		}
		if (activeLandlineBuffer) {
			landlineSource = attachSource(ctx, activeLandlineBuffer, landlineTrimGain, startAt, offset, true, session);
		}
	}

	function startStandbyInLockstep(
		ctx: AudioContext,
		buffer: AudioBuffer,
		isLandlineDeck: boolean,
		session: number
	): void {
		if (session !== playSessionId || !isPlaying || !normalTrimGain || !landlineTrimGain) return;
		const startAt = ctx.currentTime + 0.015;
		const exactOffset = playbackStartOffset + Math.max(0, startAt - playbackStartCtxTime);
		if (isLandlineDeck) {
			if (landlineSource) return;
			landlineSource = attachSource(ctx, buffer, landlineTrimGain, startAt, exactOffset, true, session);
		} else {
			if (normalSource) return;
			normalSource = attachSource(ctx, buffer, normalTrimGain, startAt, exactOffset, false, session);
		}
	}

	function playCurrent(): void {
		userManuallyPaused = false;
		disarmAutoplayUnlock();
		const ctx = ensureAudioGraph();
		if (!ctx) return;

		const session = ++playSessionId;
		warmToken += 1; // Pause background warming while loading the active track
		stopSources();
		isPlaying = true;
		updatePlayStateUI();

		const track = currentTrack();
		const startInLandline = isLandline && Boolean(track.landlineSrc);
		const primaryUrl = startInLandline ? track.landlineSrc! : track.src;
		const standbyUrl = startInLandline ? track.src : track.landlineSrc;

		const resumePromise = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();
		// Decode primary track first with zero contention so playback starts as fast as possible
		const primaryPromise = decodeUrl(ctx, primaryUrl);

		void Promise.all([resumePromise, primaryPromise])
			.then(([, primaryBuffer]) => {
				if (session !== playSessionId || !isPlaying) return;
				if (ctx.state !== 'running') {
					isPlaying = false;
					updatePlayStateUI();
					stopProgressLoop();
					if (autoplayEnabled && !userManuallyPaused) {
						armAutoplayUnlock();
					}
					return;
				}

				if (startInLandline) {
					activeLandlineBuffer = primaryBuffer;
				} else {
					activeNormalBuffer = primaryBuffer;
				}

				const offset = Math.max(0, Math.min(elapsed, Math.max(0, primaryBuffer.duration - 0.05)));
				elapsed = offset;
				startLockedSources(ctx, offset, session);
				renderTime(elapsed);
				startProgressLoop();

				// Now decode this track's standby version and lock it in, then pre-warm upcoming tracks
				const standbyPromise = standbyUrl ? decodeUrl(ctx, standbyUrl).catch(() => null) : Promise.resolve(null);
				void standbyPromise.then((standbyBuffer) => {
					if (session !== playSessionId || !isPlaying) return;
					if (standbyBuffer) {
						if (startInLandline) {
							activeNormalBuffer = standbyBuffer;
							startStandbyInLockstep(ctx, standbyBuffer, false, session);
						} else {
							activeLandlineBuffer = standbyBuffer;
							startStandbyInLockstep(ctx, standbyBuffer, true, session);
						}
						// If user toggled mode while standby was still decoding, crossfade now
						if (isLandline !== startInLandline) {
							crossfadeMix(isLandline);
						}
					}
					warmUpcomingTracks(ctx, currentIndex);
				});
			})
			.catch(() => {
				if (session !== playSessionId) return;
				isPlaying = false;
				updatePlayStateUI();
				stopProgressLoop();
				if (autoplayEnabled && !userManuallyPaused) {
					armAutoplayUnlock();
				}
			});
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
		stopSources();
		renderTime(elapsed);
	}

	function seekTo(targetSeconds: number): void {
		const total = activeDuration();
		const clamped = Math.max(0, Math.min(total, Number.isFinite(targetSeconds) ? targetSeconds : 0));
		elapsed = clamped;
		renderTime(elapsed);

		if (isPlaying && audioCtx && audioCtx.state === 'running' && (activeNormalBuffer || activeLandlineBuffer)) {
			const session = ++playSessionId;
			startLockedSources(audioCtx, clamped, session);
		}
	}

	function switchLandlineMode(nextLandline: boolean): void {
		if (nextLandline && !hasLandlineVersion()) return;
		if (isLandline === nextLandline) return;

		isLandline = nextLandline;
		updateLandlineUI();

		if (!isPlaying || !audioCtx) {
			setMixImmediate(isLandline);
			renderTime(elapsed);
			return;
		}

		// Target source is already playing sample-locked -> instant 50ms audio-rate equal-power crossfade!
		const targetSourceReady = isLandline ? landlineSource !== null : normalSource !== null;
		if (targetSourceReady) {
			crossfadeMix(isLandline);
			return;
		}

		// If target buffer hasn't started yet (e.g. toggled mid-decode or past shorter buffer's tail), decode & attach seamlessly
		const track = currentTrack();
		const targetUrl = isLandline ? track.landlineSrc : track.src;
		if (!targetUrl) return;
		const session = playSessionId;
		void decodeUrl(audioCtx, targetUrl)
			.then((buf) => {
				if (session !== playSessionId || !isPlaying || !audioCtx) return;
				if (isLandline) {
					activeLandlineBuffer = buf;
					startStandbyInLockstep(audioCtx, buf, true, session);
				} else {
					activeNormalBuffer = buf;
					startStandbyInLockstep(audioCtx, buf, false, session);
				}
				crossfadeMix(isLandline);
			})
			.catch(() => {});
	}

	function loadTrack(index: number, autoplay: boolean): void {
		playSessionId += 1;
		stopProgressLoop();
		stopSources();

		currentIndex = ((index % tracks.length) + tracks.length) % tracks.length;
		activeNormalBuffer = null;
		activeLandlineBuffer = null;
		elapsed = 0;
		playbackStartOffset = 0;
		lastDisplayedCurrent = '';
		lastDisplayedDuration = '';

		renderTrackMeta();
		if (autoplay) {
			playCurrent();
		} else {
			prefetchTrackBytes(currentTrack());
			isPlaying = false;
			updatePlayStateUI();
		}
	}

	function advanceTrack(direction: -1 | 1, autoplay: boolean): void {
		loadTrack(currentIndex + direction, autoplay);
	}

	function attemptAutoplay(): void {
		if (!autoplayEnabled || userManuallyPaused) return;
		const ctx = ensureAudioGraph();
		if (!ctx) return;

		if (ctx.state === 'running') {
			playCurrent();
			return;
		}

		armAutoplayUnlock();
		void ctx
			.resume()
			.then(() => {
				if (ctx.state === 'running' && !userManuallyPaused && !isPlaying) {
					playCurrent();
				}
			})
			.catch(() => {
				armAutoplayUnlock();
			});
	}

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

	// Prefetch track 1 bytes immediately (and track 2 shortly after) while click-to-enter is up
	prefetchTrackBytes(currentTrack());
	if (tracks.length > 1) {
		window.setTimeout(() => {
			const next = tracks[1];
			if (next) prefetchTrackBytes(next);
		}, 400);
	}
	renderTrackMeta();
	updateVolumeUI();
	updatePlayStateUI();
	attemptAutoplay();
}
