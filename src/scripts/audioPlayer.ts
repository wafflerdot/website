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

	const coverEl = root.querySelector<HTMLImageElement>('[data-player-cover]');
	const titleEl = root.querySelector<HTMLElement>('[data-player-title]');
	const currentEl = root.querySelector<HTMLElement>('[data-player-current]');
	const durationEl = root.querySelector<HTMLElement>('[data-player-duration]');
	const seekEl = root.querySelector<HTMLInputElement>('[data-player-seek]');
	const prevBtn = root.querySelector<HTMLButtonElement>('[data-player-prev]');
	const toggleBtn = root.querySelector<HTMLButtonElement>('[data-player-toggle]');
	const nextBtn = root.querySelector<HTMLButtonElement>('[data-player-next]');
	const muteBtn = document.querySelector<HTMLButtonElement>('[data-volume-mute]');
	const volumeEl = document.querySelector<HTMLInputElement>('[data-volume-slider]');
	const volumePill = document.querySelector<HTMLElement>('[data-volume-pill]');

	const audio = new Audio();
	audio.preload = 'metadata';

	let currentIndex = 0;
	let isPlaying = false;
	let isSeeking = false;
	let isMuted = false;
	let volume = 0.45;
	let elapsed = 0;
	let lastFrameTime = 0;
	let rafId: number | null = null;

	// Ambient Web Audio synth state
	let audioCtx: AudioContext | null = null;
	let masterGain: GainNode | null = null;
	let chordTimer: number | null = null;
	let activeNodes: Set<AudioNode> = new Set();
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

	function updateRangeVisual(input: HTMLInputElement, ratio: number): void {
		const clamped = Math.max(0, Math.min(1, ratio));
		input.style.setProperty('--progress', `${(clamped * 100).toFixed(2)}%`);
	}

	function updateVolumeUI(): void {
		const effective = isMuted ? 0 : volume;
		audio.volume = effective;
		audio.muted = isMuted;
		if (masterGain && audioCtx) {
			masterGain.gain.setTargetAtTime(effective * 0.75, audioCtx.currentTime, 0.04);
		}
		if (volumeEl) {
			volumeEl.value = String(Math.round(effective * 100));
			updateRangeVisual(volumeEl, effective);
		}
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

	function renderTime(sec: number): void {
		const total = activeDuration();
		const clamped = Math.max(0, Math.min(total, sec));
		if (currentEl) currentEl.textContent = formatTime(clamped);
		if (durationEl) durationEl.textContent = formatTime(total);
		if (seekEl && !isSeeking) {
			const ratio = total > 0 ? clamped / total : 0;
			seekEl.value = String(Math.round(ratio * 1000));
			updateRangeVisual(seekEl, ratio);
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
		const AudioCtxCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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

	function playFeltNote(ctx: AudioContext, dest: AudioNode, freq: number, startTime: number, duration: number, peakGain: number): void {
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
		if (!ctx || !dest || !isPlaying) return;

		const preset = SYNTH_PRESETS[currentTrack().preset] ?? SYNTH_PRESETS['golden-hour'];
		const chord = preset.chords[chordStep % preset.chords.length]!;
		chordStep += 1;

		const now = ctx.currentTime;
		const len = preset.stepSeconds * 1.15;

		// Soft warm chord pad notes
		chord.forEach((freq, idx) => {
			const offset = idx * 0.14;
			const gain = idx === 0 ? preset.padBaseGain * 1.1 : preset.padBaseGain * 0.72;
			playFeltNote(ctx, dest, freq, now + offset, len, gain);
		});

		// Gentle upper melody shimmer
		const shimmer = chord[chord.length - 1] ?? 440;
		playFeltNote(ctx, dest, shimmer * 2, now + preset.stepSeconds * 0.48, preset.stepSeconds * 0.9, preset.padBaseGain * 0.42);
	}

	function startSynth(): void {
		stopSynthNodes();
		const ctx = ensureAudioContext();
		if (!ctx) return;
		if (ctx.state === 'suspended') {
			void ctx.resume().catch(() => {});
		}
		const preset = SYNTH_PRESETS[currentTrack().preset] ?? SYNTH_PRESETS['golden-hour'];
		chordStep = Math.floor(elapsed / preset.stepSeconds) % preset.chords.length;
		scheduleChord();
		chordTimer = window.setInterval(scheduleChord, preset.stepSeconds * 1000);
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
			elapsed = audio.currentTime;
			renderTime(elapsed);
		} else {
			const delta = Math.max(0, (now - lastFrameTime) / 1000);
			lastFrameTime = now;
			elapsed += delta;
			if (elapsed >= track.duration) {
				advanceTrack(1, true);
				return;
			}
			renderTime(elapsed);
		}

		rafId = window.requestAnimationFrame(tick);
	}

	function startProgressLoop(): void {
		stopProgressLoop();
		lastFrameTime = performance.now();
		rafId = window.requestAnimationFrame(tick);
	}

	function playCurrent(): void {
		const track = currentTrack();
		isPlaying = true;
		updatePlayStateUI();

		if (track.src) {
			stopSynthNodes();
			if (audio.src !== new URL(track.src, window.location.origin).href) {
				audio.src = track.src;
			}
			audio.currentTime = elapsed;
			void audio.play().catch(() => {
				isPlaying = false;
				updatePlayStateUI();
			});
		} else {
			audio.pause();
			startSynth();
		}

		startProgressLoop();
	}

	function pauseCurrent(): void {
		isPlaying = false;
		updatePlayStateUI();
		stopProgressLoop();
		audio.pause();
		stopSynthNodes();
	}

	function loadTrack(index: number, autoplay: boolean): void {
		currentIndex = ((index % tracks.length) + tracks.length) % tracks.length;
		elapsed = 0;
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

	audio.addEventListener('loadedmetadata', () => {
		if (currentTrack().src) {
			renderTime(audio.currentTime);
		}
	});

	audio.addEventListener('ended', () => {
		advanceTrack(1, true);
	});

	toggleBtn?.addEventListener('click', () => {
		if (isPlaying) {
			pauseCurrent();
		} else {
			playCurrent();
		}
	});

	prevBtn?.addEventListener('click', () => {
		if (elapsed > 3) {
			elapsed = 0;
			if (currentTrack().src) audio.currentTime = 0;
			renderTime(0);
		} else {
			advanceTrack(-1, isPlaying);
		}
	});

	nextBtn?.addEventListener('click', () => {
		advanceTrack(1, isPlaying);
	});

	seekEl?.addEventListener('input', () => {
		isSeeking = true;
		const ratio = Number(seekEl.value) / 1000;
		const target = ratio * activeDuration();
		updateRangeVisual(seekEl, ratio);
		if (currentEl) currentEl.textContent = formatTime(target);
	});

	seekEl?.addEventListener('change', () => {
		const ratio = Number(seekEl.value) / 1000;
		elapsed = ratio * activeDuration();
		if (currentTrack().src) {
			audio.currentTime = elapsed;
		} else if (isPlaying) {
			const preset = SYNTH_PRESETS[currentTrack().preset] ?? SYNTH_PRESETS['golden-hour'];
			chordStep = Math.floor(elapsed / preset.stepSeconds) % preset.chords.length;
		}
		isSeeking = false;
		renderTime(elapsed);
	});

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
		pauseCurrent();
		if (audioCtx) {
			void audioCtx.close().catch(() => {});
			audioCtx = null;
			masterGain = null;
		}
	});

	renderTrackMeta();
	updateVolumeUI();
	updatePlayStateUI();
}
