import type {Track} from '../config/profile';

const DEFAULT_VOLUME = 0.35;
const CROSSFADE_MS = 50;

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

	// Lockstep dual audio decks: both run in sync while playing so mode switches are instant & zero-jump
	const normalAudio = new Audio();
	normalAudio.preload = 'auto';

	const landlineAudio = new Audio();
	landlineAudio.preload = 'auto';

	let currentIndex = 0;
	let isPlaying = false;
	let isDragging = false;
	let isSwitching = false;
	let isMuted = false;
	let isLandline = false;
	let volume = DEFAULT_VOLUME;
	let elapsed = 0;
	let pendingSeek: number | null = null;
	let progressTimer: number | null = null;
	let crossfadeRaf: number | null = null;
	let switchToken = 0;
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

	function activeAudio(): HTMLAudioElement {
		return isLandline && hasLandlineVersion() ? landlineAudio : normalAudio;
	}

	function standbyAudio(): HTMLAudioElement {
		return activeAudio() === landlineAudio ? normalAudio : landlineAudio;
	}

	function effectiveVolume(): number {
		return isMuted ? 0 : volume;
	}

	function activeDuration(el: HTMLAudioElement = activeAudio()): number {
		if (Number.isFinite(el.duration) && el.duration > 0) {
			return el.duration;
		}
		return currentTrack().duration;
	}

	function setAudioSrcIfNeeded(el: HTMLAudioElement, src: string): void {
		const resolved = new URL(src, window.location.origin).href;
		if (el.src !== resolved) {
			el.src = src;
		}
	}

	function syncTrackSources(): void {
		const track = currentTrack();
		setAudioSrcIfNeeded(normalAudio, track.src);
		if (track.landlineSrc) {
			setAudioSrcIfNeeded(landlineAudio, track.landlineSrc);
		}
	}

	function cancelCrossfade(): void {
		if (crossfadeRaf !== null) {
			window.cancelAnimationFrame(crossfadeRaf);
			crossfadeRaf = null;
		}
	}

	function applySteadyVolumes(): void {
		const active = activeAudio();
		const standby = standbyAudio();
		active.muted = isMuted;
		standby.muted = isMuted;
		if (crossfadeRaf === null) {
			active.volume = effectiveVolume();
			standby.volume = 0;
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
		applySteadyVolumes();
		setRangeVisual(volumeEl, volumeFillEl, volumeThumbEl, effectiveVolume(), 100, true);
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

	/** Keep silent standby deck running & phase-locked to active deck (<12ms drift). */
	function ensureStandbyRunning(token: number): void {
		if (!isPlaying || !hasLandlineVersion()) return;
		const active = activeAudio();
		const standby = standbyAudio();
		if (!standby.src) return;

		const startSilent = (): void => {
			if (token !== switchToken || !isPlaying || standby !== standbyAudio()) return;
			const target = Math.min(active.currentTime, activeDuration(standby));
			if (target >= activeDuration(standby) - 0.15) return;
			standby.volume = 0;
			standby.muted = isMuted;
			standby.playbackRate = 1;
			if (Math.abs(standby.currentTime - target) > 0.04) {
				standby.currentTime = target;
			}
			if (standby.paused) {
				void standby.play().catch(() => {});
			}
		};

		if (standby.readyState >= 2) {
			startSilent();
		} else {
			standby.addEventListener('canplay', startSilent, {once: true});
			if (standby.readyState === 0) {
				standby.load();
			}
		}
	}

	function keepStandbyLocked(): void {
		if (!isPlaying || isDragging || isSwitching || crossfadeRaf !== null || !hasLandlineVersion()) return;
		const active = activeAudio();
		const standby = standbyAudio();
		if (active.paused || standby.paused || standby.readyState < 2) return;

		const standbyDur = activeDuration(standby);
		if (active.currentTime >= standbyDur - 0.15) {
			standby.playbackRate = 1;
			return;
		}

		const drift = standby.currentTime - active.currentTime;
		const absDrift = Math.abs(drift);

		if (absDrift > 0.18) {
			standby.playbackRate = 1;
			standby.currentTime = Math.min(active.currentTime, standbyDur);
		} else if (absDrift > 0.015) {
			// Subtle speed nudge pulls silent standby into <12ms lockstep without seeking
			standby.playbackRate = drift > 0 ? 0.96 : 1.04;
		} else if (standby.playbackRate !== 1) {
			standby.playbackRate = 1;
		}
	}

	function stopProgressLoop(): void {
		if (progressTimer !== null) {
			window.clearInterval(progressTimer);
			progressTimer = null;
		}
	}

	function syncProgress(): void {
		if (!isPlaying || isDragging || isSwitching) return;
		keepStandbyLocked();
		if (document.hidden) return;
		elapsed = activeAudio().currentTime;
		renderTime(elapsed);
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

	function playCurrent(): void {
		userManuallyPaused = false;
		disarmAutoplayUnlock();
		cancelCrossfade();
		isSwitching = false;
		const token = ++switchToken;
		isPlaying = true;
		updatePlayStateUI();

		syncTrackSources();
		const active = activeAudio();
		const standby = standbyAudio();
		active.playbackRate = 1;
		standby.playbackRate = 1;
		applySteadyVolumes();

		if (active.readyState >= 1) {
			if (Math.abs(active.currentTime - elapsed) > 0.15) {
				active.currentTime = Math.min(elapsed, activeDuration(active));
			}
			pendingSeek = null;
		} else if (elapsed > 0) {
			pendingSeek = elapsed;
		}

		void active
			.play()
			.then(() => {
				if (token !== switchToken || !isPlaying) return;
				ensureStandbyRunning(token);
			})
			.catch(() => {
				if (token !== switchToken) return;
				isPlaying = false;
				updatePlayStateUI();
				stopProgressLoop();
				if (autoplayEnabled && !userManuallyPaused) {
					armAutoplayUnlock();
				}
			});

		startProgressLoop();
	}

	function pauseCurrent(manual = false): void {
		if (manual) {
			userManuallyPaused = true;
			disarmAutoplayUnlock();
		}
		cancelCrossfade();
		isSwitching = false;
		switchToken += 1;
		isPlaying = false;
		updatePlayStateUI();
		stopProgressLoop();
		normalAudio.playbackRate = 1;
		landlineAudio.playbackRate = 1;
		normalAudio.pause();
		landlineAudio.pause();
	}

	function seekTo(targetSeconds: number): void {
		const active = activeAudio();
		const standby = standbyAudio();
		const total = activeDuration(active);
		const clamped = Math.max(0, Math.min(total, Number.isFinite(targetSeconds) ? targetSeconds : 0));
		elapsed = clamped;

		syncTrackSources();
		active.playbackRate = 1;
		standby.playbackRate = 1;

		if (active.readyState >= 1) {
			active.currentTime = clamped;
			pendingSeek = null;
		} else {
			pendingSeek = clamped;
		}

		if (hasLandlineVersion() && standby.readyState >= 1) {
			standby.currentTime = Math.min(clamped, activeDuration(standby));
			if (isPlaying && standby.paused && clamped < activeDuration(standby) - 0.15) {
				standby.volume = 0;
				void standby.play().catch(() => {});
			}
		}

		renderTime(elapsed);
	}

	function runEqualPowerCrossfade(fromAudio: HTMLAudioElement, toAudio: HTMLAudioElement, token: number): void {
		const start = performance.now();
		const stepFade = (now: number): void => {
			if (token !== switchToken) {
				crossfadeRaf = null;
				return;
			}
			const p = Math.min(1, (now - start) / CROSSFADE_MS);
			const targetVol = effectiveVolume();
			toAudio.volume = targetVol * Math.sin((p * Math.PI) / 2);
			fromAudio.volume = targetVol * Math.cos((p * Math.PI) / 2);

			if (p < 1) {
				crossfadeRaf = window.requestAnimationFrame(stepFade);
			} else {
				crossfadeRaf = null;
				toAudio.volume = targetVol;
				fromAudio.volume = 0;
			}
		};

		crossfadeRaf = window.requestAnimationFrame(stepFade);
	}

	function switchLandlineMode(nextLandline: boolean): void {
		if (nextLandline && !hasLandlineVersion()) return;
		if (isLandline === nextLandline) return;

		const fromAudio = activeAudio();
		isLandline = nextLandline;
		updateLandlineUI();

		const toAudio = activeAudio();
		const token = ++switchToken;
		cancelCrossfade();
		syncTrackSources();

		fromAudio.playbackRate = 1;
		toAudio.playbackRate = 1;

		if (!isPlaying) {
			if (toAudio.readyState >= 1) {
				toAudio.currentTime = Math.min(elapsed, activeDuration(toAudio));
				pendingSeek = null;
			} else {
				pendingSeek = elapsed;
			}
			applySteadyVolumes();
			renderTime(elapsed);
			return;
		}

		// Fast path: standby deck is already playing in lockstep -> pure instant crossfade with zero seek/startup jump!
		if (!toAudio.paused && toAudio.readyState >= 2) {
			isSwitching = false;
			toAudio.muted = isMuted;
			fromAudio.muted = isMuted;
			runEqualPowerCrossfade(fromAudio, toAudio, token);
			return;
		}

		// Fallback path (only if toggled before standby finished initial buffering)
		const startAndFade = (): void => {
			if (token !== switchToken) return;
			if (!isPlaying) {
				isSwitching = false;
				toAudio.currentTime = Math.min(elapsed, activeDuration(toAudio));
				return;
			}

			const liveTime = Number.isFinite(fromAudio.currentTime) ? fromAudio.currentTime : elapsed;
			const clamped = Math.max(0, Math.min(liveTime, activeDuration(toAudio)));
			elapsed = clamped;
			pendingSeek = null;

			toAudio.currentTime = clamped;
			toAudio.muted = isMuted;
			toAudio.volume = 0;

			void toAudio
				.play()
				.then(() => {
					if (token !== switchToken) return;
					isSwitching = false;
					runEqualPowerCrossfade(fromAudio, toAudio, token);
				})
				.catch(() => {
					if (token !== switchToken) return;
					isSwitching = false;
					applySteadyVolumes();
				});
		};

		isSwitching = true;
		if (toAudio.readyState >= 2) {
			startAndFade();
		} else {
			toAudio.addEventListener('canplay', startAndFade, {once: true});
			if (toAudio.readyState === 0) {
				toAudio.load();
			}
		}
	}

	function loadTrack(index: number, autoplay: boolean): void {
		cancelCrossfade();
		isSwitching = false;
		switchToken += 1;
		normalAudio.playbackRate = 1;
		landlineAudio.playbackRate = 1;
		normalAudio.pause();
		landlineAudio.pause();

		currentIndex = ((index % tracks.length) + tracks.length) % tracks.length;
		elapsed = 0;
		pendingSeek = null;
		lastDisplayedCurrent = '';
		lastDisplayedDuration = '';

		const track = currentTrack();
		normalAudio.src = track.src;
		normalAudio.currentTime = 0;
		if (track.landlineSrc) {
			landlineAudio.src = track.landlineSrc;
			landlineAudio.currentTime = 0;
		} else {
			landlineAudio.removeAttribute('src');
		}

		renderTrackMeta();
		if (autoplay) {
			playCurrent();
		} else {
			applySteadyVolumes();
			updatePlayStateUI();
		}
	}

	function advanceTrack(direction: -1 | 1, autoplay: boolean): void {
		loadTrack(currentIndex + direction, autoplay);
	}

	function attemptAutoplay(): void {
		if (!autoplayEnabled || userManuallyPaused) return;
		const token = ++switchToken;
		syncTrackSources();
		const active = activeAudio();
		applySteadyVolumes();
		void active
			.play()
			.then(() => {
				if (userManuallyPaused || token !== switchToken) {
					active.pause();
					return;
				}
				isPlaying = true;
				updatePlayStateUI();
				ensureStandbyRunning(token);
				startProgressLoop();
			})
			.catch(() => {
				if (token !== switchToken) return;
				isPlaying = false;
				updatePlayStateUI();
				armAutoplayUnlock();
			});
	}

	function bindAudioEvents(el: HTMLAudioElement): void {
		el.addEventListener('loadedmetadata', () => {
			if (el !== activeAudio()) return;
			if (pendingSeek !== null) {
				el.currentTime = Math.min(pendingSeek, activeDuration(el));
				elapsed = el.currentTime;
				pendingSeek = null;
			}
			renderTime(el.currentTime);
		});

		el.addEventListener('durationchange', () => {
			if (el !== activeAudio() || isDragging) return;
			renderTime(el.currentTime);
		});

		el.addEventListener('ended', () => {
			if (el !== activeAudio()) return;
			advanceTrack(1, true);
		});
	}

	bindAudioEvents(normalAudio);
	bindAudioEvents(landlineAudio);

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
		if (elapsed > 3) {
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
	});

	syncTrackSources();
	renderTrackMeta();
	updateVolumeUI();
	updatePlayStateUI();
	attemptAutoplay();
}
