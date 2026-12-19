import type {Track} from '../config/profile';

const DEFAULT_VOLUME = 0.35;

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
	let volume = DEFAULT_VOLUME;
	let elapsed = 0;
	let pendingSeek: number | null = null;
	let progressTimer: number | null = null;
	let lastDisplayedCurrent = '';
	let lastDisplayedDuration = '';
	let userManuallyPaused = false;
	let unlockArmed = false;

	function currentTrack(): Track {
		return tracks[currentIndex] ?? tracks[0]!;
	}

	function activeDuration(): number {
		if (Number.isFinite(audio.duration) && audio.duration > 0) {
			return audio.duration;
		}
		return currentTrack().duration;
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
		const effective = isMuted ? 0 : volume;
		audio.volume = effective;
		audio.muted = isMuted;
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

	function ensureTrackAudioSource(): void {
		const track = currentTrack();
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

	function stopProgressLoop(): void {
		if (progressTimer !== null) {
			window.clearInterval(progressTimer);
			progressTimer = null;
		}
	}

	function syncProgress(): void {
		if (!isPlaying || isDragging || document.hidden) return;
		elapsed = audio.currentTime;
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
		isPlaying = true;
		updatePlayStateUI();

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
	}

	function seekTo(targetSeconds: number): void {
		const total = activeDuration();
		const clamped = Math.max(0, Math.min(total, Number.isFinite(targetSeconds) ? targetSeconds : 0));
		elapsed = clamped;

		ensureTrackAudioSource();
		if (audio.readyState >= 1) {
			audio.currentTime = clamped;
			pendingSeek = null;
		} else {
			pendingSeek = clamped;
		}

		renderTime(elapsed);
	}

	function loadTrack(index: number, autoplay: boolean): void {
		currentIndex = ((index % tracks.length) + tracks.length) % tracks.length;
		elapsed = 0;
		pendingSeek = null;
		audio.src = currentTrack().src;
		audio.currentTime = 0;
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
	}

	audio.addEventListener('loadedmetadata', () => {
		if (pendingSeek !== null) {
			audio.currentTime = Math.min(pendingSeek, activeDuration());
			elapsed = audio.currentTime;
			pendingSeek = null;
		}
		renderTime(audio.currentTime);
	});

	audio.addEventListener('durationchange', () => {
		if (!isDragging) {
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

	ensureTrackAudioSource();
	renderTrackMeta();
	updateVolumeUI();
	updatePlayStateUI();
	attemptAutoplay();
}
