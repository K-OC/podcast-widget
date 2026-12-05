/** Format seconds to MM:SS or HH:MM:SS. */
export function formatTime(seconds: number): string {
  if (isNaN(seconds) || seconds < 0) return '00:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const mm = m.toString().padStart(2, '0');
  const ss = s.toString().padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Format duration as "X min". */
export function formatDuration(seconds: number | undefined): string {
  if (!seconds) return 'Unknown length';
  return `${Math.floor(seconds / 60)} min`;
}

/** Format a date for playlist display. */
export function formatDate(pubDateTime?: string, pubDate?: string): { short: string; full: string } {
  if (pubDateTime) {
    try {
      const d = new Date(pubDateTime);
      return {
        short: d.toLocaleDateString('en-CA'),
        full: d.toLocaleString('en-US', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        }),
      };
    } catch {
      // fall through
    }
  }
  return { short: pubDate || 'Unknown date', full: '' };
}

/** Escape HTML to prevent XSS in innerHTML, including inside quoted attributes. */
export function escapeHtml(str: string): string {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Get the best image URL for an episode. */
export function getEpisodeImage(episode: { image?: string; feedImage?: string; artwork?: string }): string {
  return episode.image || episode.feedImage || episode.artwork || '';
}

/** Point an artwork image at a URL, or hide it (revealing the placeholder) if there is none. */
export function setArtwork(img: HTMLImageElement | null, url: string): void {
  if (!img) return;
  img.hidden = !url;
  if (url) img.src = url;
  else img.removeAttribute('src');
}

/**
 * Hide artwork images under `root` that fail to load, revealing the placeholder
 * behind them. One capturing listener covers every image, including ones added
 * later (error events don't bubble, but they can be captured). Returns cleanup.
 */
export function hideBrokenImages(root: HTMLElement): () => void {
  const onError = (e: Event) => {
    const t = e.target;
    if (t instanceof HTMLImageElement && t.parentElement?.classList.contains('pw-art')) t.hidden = true;
  };
  root.addEventListener('error', onError, true);
  return () => root.removeEventListener('error', onError, true);
}

/**
 * Show the time under the pointer while hovering a progress bar. The tooltip is
 * placed inside `bar` and clamped to its ends. Hidden for touch (no hover) and
 * while the duration is unknown — pass the loaded audio's duration, so the time
 * shown is always one a click can seek to. Returns cleanup.
 */
export function attachSeekTooltip(bar: HTMLElement, getDuration: () => number): () => void {
  const tip = document.createElement('div');
  tip.className = 'pw-seek-tooltip';
  tip.setAttribute('aria-hidden', 'true');
  tip.hidden = true;
  bar.appendChild(tip);

  const onMove = (e: PointerEvent) => {
    const duration = getDuration();
    if (e.pointerType === 'touch' || !(duration > 0)) {
      tip.hidden = true;
      return;
    }
    const rect = bar.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    tip.textContent = formatTime(frac * duration);
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(rect.width - half, Math.max(half, frac * rect.width))}px`;
  };
  const onLeave = () => {
    tip.hidden = true;
  };

  bar.addEventListener('pointermove', onMove);
  bar.addEventListener('pointerleave', onLeave);
  return () => {
    bar.removeEventListener('pointermove', onMove);
    bar.removeEventListener('pointerleave', onLeave);
    tip.remove();
  };
}

/**
 * Show the button matching the playback state. If the button being hidden had
 * keyboard focus, move focus to its replacement so it isn't dropped to <body>.
 */
export function showPlayPause(playBtn: HTMLElement | null, pauseBtn: HTMLElement | null, playing: boolean): void {
  const hiding = playing ? playBtn : pauseBtn;
  const showing = playing ? pauseBtn : playBtn;
  const hadFocus = !!hiding && document.activeElement === hiding;
  if (playBtn) playBtn.style.display = playing ? 'none' : 'flex';
  if (pauseBtn) pauseBtn.style.display = playing ? 'flex' : 'none';
  if (hadFocus) showing?.focus();
}

/** Update a seek bar's slider semantics: percentage value plus a spoken time. */
export function setSeekValue(bar: HTMLElement | null, currentTime: number, duration: number, percentage: number): void {
  if (!bar) return;
  bar.setAttribute('aria-valuenow', Math.round(percentage).toString());
  bar.setAttribute('aria-valuetext', `${formatTime(currentTime)} of ${formatTime(duration)}`);
}

/** Keys a focused seek bar handles; Arrows step 5 seconds, Page keys step the configured skip. */
const SEEK_STEP_SECONDS = 5;

interface SeekTarget {
  readonly currentTime: number;
  readonly duration: number;
  seek(seconds: number): void;
  skipForward(seconds?: number): void;
  skipBackward(seconds?: number): void;
}

/**
 * Make a role="slider" seek bar operable from the keyboard: Left/Down and
 * Right/Up step 5 seconds, PageDown/PageUp step the skip interval, Home/End
 * jump to the start/end. Returns cleanup.
 */
export function attachSeekKeyboard(bar: HTMLElement, engine: SeekTarget): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    switch (e.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        engine.skipBackward(SEEK_STEP_SECONDS);
        break;
      case 'ArrowRight':
      case 'ArrowUp':
        engine.skipForward(SEEK_STEP_SECONDS);
        break;
      case 'PageDown':
        engine.skipBackward();
        break;
      case 'PageUp':
        engine.skipForward();
        break;
      case 'Home':
        engine.seek(0);
        break;
      case 'End':
        if (engine.duration > 0) engine.seek(engine.duration);
        break;
      default:
        return;
    }
    e.preventDefault();
    // Handled here, so the full player's document-level shortcuts don't also act on it
    e.stopPropagation();
  };
  bar.addEventListener('keydown', onKeyDown);
  return () => bar.removeEventListener('keydown', onKeyDown);
}

/**
 * True when a key press belongs to the focused element (typing, operating a
 * button/link/control), so page-level shortcuts should leave it alone.
 */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return !!target.closest('input, select, textarea, button, a[href], [role="slider"], [role="button"]');
}
