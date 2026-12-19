import type { Track, TrackPreset } from '../config/profile';

interface PresetDef {
	chords: number[][];
	stepSeconds: number;
	padBaseGain: number;
}

const SYNTH_PRESETS: Record<TrackPreset, PresetDef> = {
	'golden-hour': {
		// Warm Fmaj7 -> Cadd9 -> Dm7 -> Bbmaj7 inspired felt-piano harmonies
		chords: [
			[174.61, 220.0, 261.63, 329.63, 440.0],
			[130.81, 196.0, 261.63, 293.66, 392.0],
			[146.83, 220.0, 261.63, 349.23, 440.0],
			[116.54, 174.61, 233.08, 293.66, 349.23],
		],
		stepSeconds: 4.5,
		padBaseGain: 0.045,
	},
	'still-waters': {
		// Calm Am9 -> Fmaj7 -> G6 -> Cmaj7 progression
		chords: [
			[110.0, 164.81, 246.94, 261.63, 329.63],
			[174.61, 220.0, 261.63, 329.63, 392.0],
			[196.0, 246.94, 293.66, 329.63, 392.0],
			[130.81, 196.0, 246.94, 329.63, 392.0],
		],
		stepSeconds: 5.0,
		padBaseGain: 0.04,
	},
	'warm-dusk': {
		// Nostalgic Dmaj7 -> Bm7 -> Gmaj7 -> A6sus4 progression
		chords: [
			[146.83, 220.0, 277.18, 369.99, 440.0],
			[123.47, 185.0, 220.0, 293.66, 369.99],
			[196.0, 246.94, 293.66, 369.99, 493.88],
			[110.0, 164.81, 220.0, 293.66, 369.99],
		],
		stepSeconds: 4.8,
		padBaseGain: 0.042,
	},
};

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

	const audio = new Audio();
	audio.preload = 'metadata';

	let currentIndex = 0;
	let isPlaying = false;
	let isDragging = false;
	let isMuted = false;
	let volume = 0.45;
	let elapsed = 0;
	let pendingSeek: number | null = null;
	let lastFrameTime = 0;
	let rafId: number | null = null;
	let userManuallyPaused = false;
	let unlockArmed = false;

	// Ambient Web Audio synth state
	let audioCtx: AudioContext | null = null;
	let masterGain: GainNode | null = null;
	let chordTimer: number | null = null;
	const activeNodes: Set<AudioNode> = new Set();
	let chordStep = 0;

	function currentTrack(): Track {
		return tracks[currentIndex] ?? tracks[0]!;
	}

	function activeDuration(): number {
		const track = currentTrack();
		if (track.src && Number.isFinite(audio.duration) && audio.duration > 0) {
			return audio.duration;
		}
		return track.duration;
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
		const pct = `${(clamped * 100).toFixed(2)}%`;
		if (fill) fill.style.width = pct;
		if (thumb) thumb.style.left = pct;
		if (input && updateInputValue) {
			input.value = String(Math.round(clamped * maxValue));
		}
	}

	function updateVolumeUI(): void {
		const effective = isMuted ? 0 : volume;
		audio.volume = effective;
		audio.muted = isMuted;
		if (masterGain && audioCtx) {
			masterGain.gain.setTargetAtTime(effective * 0.75, audioCtx.currentTime, 0.04);
		}
		setRangeVisual(volumeEl, volumeFillEl, volumeThumbEl, effective, 100, true);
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

	function renderTime(sec: number, syncInput = true): void {
		const total = activeDuration();
		const clamped = Math.max(0, Math.min(total, Number.isFinite(sec) ? sec : 0));
		if (currentEl) currentEl.textContent = formatTime(clamped);
		if (durationEl) durationEl.textContent = formatTime(total);
		const ratio = total > 0 ? clamped / total : 0;
		setRangeVisual(seekEl, seekFillEl, seekThumbEl, ratio, 1000, syncInput);
		if (seekEl) {
			seekEl.setAttribute('aria-valuetext', `${formatTime(clamped)} of ${formatTime(total)}`);
		}
	}

	function ensureTrackAudioSource(): void {
		const track = currentTrack();
		if (!track.src) return;
		const resolved = new URL(track.src, window.location.origin).href;
		if (audio.src !== resolved) {
			audio.src = track.src;
		}
	}

	function renderTrackMeta(): void {
		const track = currentTrack();
		if (titleEl) titleEl.textContent = track.title;
		if (coverEl) {
			coverEl.src = track.cover;
			coverEl.alt = `${track.title} album art`;
		}
		renderTime(elapsed);
	}

	function ensureAudioContext(): AudioContext | null {
		if (audioCtx) return audioCtx;
		const AudioCtxCtor =
			window.AudioContext ??
			(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!AudioCtxCtor) return null;
		try {
			const ctx = new AudioCtxCtor();
			const gain = ctx.createGain();
			gain.gain.value = (isMuted ? 0 : volume) * 0.75;
			gain.connect(ctx.destination);
			audioCtx = ctx;
			masterGain = gain;
			return ctx;
		} catch {
			return null;
		}
	}

	function stopSynthNodes(): void {
		if (chordTimer !== null) {
			window.clearInterval(chordTimer);
			chordTimer = null;
		}
		for (const node of activeNodes) {
			try {
				if (node instanceof OscillatorNode) {
					node.stop();
				}
				node.disconnect();
			} catch {
				// Ignore already-stopped nodes.
			}
		}
		activeNodes.clear();
	}

	function playFeltNote(
		ctx: AudioContext,
		dest: AudioNode,
		freq: number,
		startTime: number,
		duration: number,
		peakGain: number
	): void {
		const osc = ctx.createOscillator();
		const overtone = ctx.createOscillator();
		const filter = ctx.createBiquadFilter();
		const env = ctx.createGain();

		osc.type = 'triangle';
		osc.frequency.setValueAtTime(freq, startTime);

		overtone.type = 'sine';
		overtone.frequency.setValueAtTime(freq * 2, startTime);

		const overtoneGain = ctx.createGain();
		overtoneGain.gain.setValueAtTime(0.18, startTime);

		filter.type = 'lowpass';
		filter.frequency.setValueAtTime(Math.min(1800, freq * 3.8), startTime);
		filter.frequency.exponentialRampToValueAtTime(Math.max(320, freq * 1.4), startTime + duration);

		env.gain.setValueAtTime(0.0001, startTime);
		env.gain.linearRampToValueAtTime(peakGain, startTime + 0.045);
		env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

		osc.connect(filter);
		overtone.connect(overtoneGain);
		overtoneGain.connect(filter);
		filter.connect(env);
		env.connect(dest);

		activeNodes.add(osc);
		activeNodes.add(overtone);
		activeNodes.add(overtoneGain);
		activeNodes.add(filter);
		activeNodes.add(env);

		osc.start(startTime);
		overtone.start(startTime);
		osc.stop(startTime + duration + 0.05);
		overtone.stop(startTime + duration + 0.05);

		osc.onended = () => {
			activeNodes.delete(osc);
			activeNodes.delete(overtone);
			activeNodes.delete(overtoneGain);
			activeNodes.delete(filter);
			activeNodes.delete(env);
		};
	}

	function scheduleChord(): void {
		const ctx = audioCtx;
		const dest = masterGain;
		if (!ctx || !dest || !isPlaying || ctx.state !== 'running') return;

		const presetKey = currentTrack().preset ?? 'golden-hour';
		const preset = SYNTH_PRESETS[presetKey] ?? SYNTH_PRESETS['golden-hour'];
		const chord = preset.chords[chordStep % preset.chords.length]!;
		chordStep += 1;

		const now = ctx.currentTime;
		const len = preset.stepSeconds * 1.15;

		chord.forEach((freq, idx) => {
			const offset = idx * 0.14;
			const gain = idx === 0 ? preset.padBaseGain * 1.1 : preset.padBaseGain * 0.72;
			playFeltNote(ctx, dest, freq, now + offset, len, gain);
		});

		const shimmer = chord[chord.length - 1] ?? 440;
		playFeltNote(
			ctx,
			dest,
			shimmer * 2,
			now + preset.stepSeconds * 0.48,
			preset.stepSeconds * 0.9,
			preset.padBaseGain * 0.42
		);
	}

	function startSynthLoop(): void {
		stopSynthNodes();
		const ctx = ensureAudioContext();
		if (!ctx) return;

		const presetKey = currentTrack().preset ?? 'golden-hour';
		const preset = SYNTH_PRESETS[presetKey] ?? SYNTH_PRESETS['golden-hour'];
		chordStep = Math.floor(elapsed / preset.stepSeconds) % preset.chords.length;

		const begin = (): void => {
			if (!isPlaying || currentTrack().src) return;
			stopSynthNodes();
			scheduleChord();
			chordTimer = window.setInterval(scheduleChord, preset.stepSeconds * 1000);
		};

		if (ctx.state === 'running') {
			begin();
		} else {
			void ctx
				.resume()
				.then(() => {
					if (ctx.state === 'running') {
						begin();
					}
				})
				.catch(() => {});
		}
	}

	function stopProgressLoop(): void {
		if (rafId !== null) {
			window.cancelAnimationFrame(rafId);
			rafId = null;
		}
	}

	function tick(now: number): void {
		if (!isPlaying) {
			rafId = null;
			return;
		}

		const track = currentTrack();
		if (track.src) {
			if (!isDragging) {
				elapsed = audio.currentTime;
				renderTime(elapsed);
			}
		} else {
			if (lastFrameTime === 0) {
				lastFrameTime = now;
			}
			const delta = Math.min(0.25, Math.max(0, (now - lastFrameTime) / 1000));
			lastFrameTime = now;
			if (!isDragging) {
				elapsed += delta;
				if (elapsed >= track.duration) {
					advanceTrack(1, true);
					return;
				}
				renderTime(elapsed);
			}
		}

		rafId = window.requestAnimationFrame(tick);
	}

	function startProgressLoop(): void {
		stopProgressLoop();
		lastFrameTime = 0;
		rafId = window.requestAnimationFrame(tick);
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

	function playCurrent(): void {
		const track = currentTrack();
		userManuallyPaused = false;
		disarmAutoplayUnlock();
		isPlaying = true;
		updatePlayStateUI();

		if (track.src) {
			stopSynthNodes();
			ensureTrackAudioSource();
			if (audio.readyState >= 1) {
				if (Math.abs(audio.currentTime - elapsed) > 0.15) {
					audio.currentTime = elapsed;
				}
				pendingSeek = null;
			} else if (elapsed > 0) {
				pendingSeek = elapsed;
			}
			void audio.play().catch(() => {
				isPlaying = false;
				updatePlayStateUI();
				stopProgressLoop();
				if (autoplayEnabled && !userManuallyPaused) {
					armAutoplayUnlock();
				}
			});
		} else {
			audio.pause();
			startSynthLoop();
		}

		startProgressLoop();
	}

	function pauseCurrent(manual = false): void {
		if (manual) {
			userManuallyPaused = true;
			disarmAutoplayUnlock();
		}
		isPlaying = false;
		updatePlayStateUI();
		stopProgressLoop();
		audio.pause();
		stopSynthNodes();
	}

	function seekTo(targetSeconds: number, restartSynthNow: boolean): void {
		const total = activeDuration();
		const clamped = Math.max(0, Math.min(total, Number.isFinite(targetSeconds) ? targetSeconds : 0));
		elapsed = clamped;
		lastFrameTime = 0;

		const track = currentTrack();
		if (track.src) {
			ensureTrackAudioSource();
			if (audio.readyState >= 1) {
				audio.currentTime = clamped;
				pendingSeek = null;
			} else {
				pendingSeek = clamped;
			}
		} else {
			const presetKey = track.preset ?? 'golden-hour';
			const preset = SYNTH_PRESETS[presetKey] ?? SYNTH_PRESETS['golden-hour'];
			chordStep = Math.floor(elapsed / preset.stepSeconds) % preset.chords.length;
			if (isPlaying && restartSynthNow) {
				startSynthLoop();
			}
		}

		renderTime(elapsed);
	}

	function loadTrack(index: number, autoplay: boolean): void {
		currentIndex = ((index % tracks.length) + tracks.length) % tracks.length;
		elapsed = 0;
		pendingSeek = null;
		stopSynthNodes();
		const track = currentTrack();
		if (track.src) {
			audio.src = track.src;
			audio.currentTime = 0;
		} else {
			audio.pause();
		}
		renderTrackMeta();
		if (autoplay) {
			playCurrent();
		} else {
			updatePlayStateUI();
		}
	}

	function advanceTrack(direction: -1 | 1, autoplay: boolean): void {
		loadTrack(currentIndex + direction, autoplay);
	}

	function attemptAutoplay(): void {
		if (!autoplayEnabled || userManuallyPaused) return;
		const track = currentTrack();

		if (track.src) {
			ensureTrackAudioSource();
			void audio
				.play()
				.then(() => {
					if (userManuallyPaused) {
						audio.pause();
						return;
					}
					isPlaying = true;
					updatePlayStateUI();
					startProgressLoop();
				})
				.catch(() => {
					isPlaying = false;
					updatePlayStateUI();
					armAutoplayUnlock();
				});
			return;
		}

		const ctx = ensureAudioContext();
		if (!ctx) return;

		const startIfRunning = (): void => {
			if (userManuallyPaused || isPlaying || ctx.state !== 'running') return;
			disarmAutoplayUnlock();
			isPlaying = true;
			updatePlayStateUI();
			startSynthLoop();
			startProgressLoop();
		};

		if (ctx.state === 'running') {
			startIfRunning();
			return;
		}

		// Arm unlock immediately in case the browser blocks unmuted AudioContext before user gesture.
		armAutoplayUnlock();
		ctx.addEventListener(
			'statechange',
			() => {
				if (ctx.state === 'running') {
					startIfRunning();
				}
			},
			{ once: true }
		);

		void ctx
			.resume()
			.then(() => {
				startIfRunning();
			})
			.catch(() => {
				armAutoplayUnlock();
			});
	}

	audio.addEventListener('loadedmetadata', () => {
		if (currentTrack().src) {
			if (pendingSeek !== null) {
				audio.currentTime = Math.min(pendingSeek, activeDuration());
				elapsed = audio.currentTime;
				pendingSeek = null;
			}
			renderTime(audio.currentTime);
		}
	});

	audio.addEventListener('durationchange', () => {
		if (currentTrack().src && !isDragging) {
			renderTime(audio.currentTime);
		}
	});

	audio.addEventListener('ended', () => {
		advanceTrack(1, true);
	});

	toggleBtn?.addEventListener('click', () => {
		if (isPlaying) {
			pauseCurrent(true);
		} else {
			playCurrent();
		}
	});

	prevBtn?.addEventListener('click', () => {
		if (elapsed > 3) {
			seekTo(0, true);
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
			seekTo(target, true);
		} else {
			elapsed = target;
			lastFrameTime = 0;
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
		seekEl?.focus({ preventScroll: true });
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
			seekTo((Number(seekEl.value) / 1000) * activeDuration(), true);
		}
	}

	seekShellEl?.addEventListener('pointerup', finishSeekDrag);
	seekShellEl?.addEventListener('pointercancel', finishSeekDrag);
	window.addEventListener('pointerup', finishSeekDrag);
	window.addEventListener('pointercancel', finishSeekDrag);

	seekEl?.addEventListener('input', () => {
		const ratio = Number(seekEl.value) / 1000;
		seekTo(ratio * activeDuration(), true);
	});

	seekEl?.addEventListener('change', () => {
		const ratio = Number(seekEl.value) / 1000;
		seekTo(ratio * activeDuration(), true);
	});

	let isDraggingVolume = false;
	let activeVolumePointerId: number | null = null;

	function updateVolumeFromClientX(clientX: number): void {
		if (!volumeShellEl) return;
		const ratio = ratioFromPointer(volumeShellEl, clientX);
		volume = ratio;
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
			if (volume === 0) volume = 0.45;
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
			masterGain = null;
		}
	});

	ensureTrackAudioSource();
	renderTrackMeta();
	updateVolumeUI();
	updatePlayStateUI();
	attemptAutoplay();
}
