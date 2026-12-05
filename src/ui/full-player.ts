import type { PlayerController, ControlsConfig } from './player-controller.js';
import { EventEmitter } from '../core/event-emitter.js';
import type { PlayerEventMap } from '../core/types.js';
import { ICONS, SPEED_OPTIONS, renderArtwork, renderSkipButton } from './html-templates.js';
import {
  attachSeekKeyboard,
  attachSeekTooltip,
  formatTime,
  getEpisodeImage,
  hideBrokenImages,
  isInteractiveTarget,
  setArtwork,
  setSeekValue,
  showPlayPause,
} from './utils.js';

let instanceCount = 0;

/** Focusable elements, for moving focus into the dialog and keeping it there. */
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export interface FullPlayerOptions {
  container: HTMLElement;
  /** Optional separate backdrop element. If not provided, one is created inside container. */
  backdrop?: HTMLElement;
  controller: PlayerController;
  controls?: ControlsConfig;
  /** URL builder for podcast profile pages. */
  feedPageUrl?: (feedId: number) => string;
}

/**
 * Full player mode — overlay with hero section, controls, and playlist.
 * Renders into the provided container.
 */
export class FullPlayer extends EventEmitter<Pick<PlayerEventMap, 'close'>> {
  private container: HTMLElement;
  private backdrop: HTMLElement | null;
  private controller: PlayerController;
  private controls: ControlsConfig;
  private feedPageUrl?: (feedId: number) => string;
  private playlistHeaderId = `pw-playlist-header-${++instanceCount}`;
  private cleanupFns: (() => void)[] = [];

  // Element references
  private artworkEl: HTMLImageElement | null = null;
  private trackNameEl: HTMLElement | null = null;
  private trackTimeEl: HTMLElement | null = null;
  private playBtn: HTMLElement | null = null;
  private pauseBtn: HTMLElement | null = null;
  private progressBar: HTMLElement | null = null;
  private progressContainer: HTMLElement | null = null;
  private playlistEl: HTMLElement | null = null;
  private heroBg: HTMLElement | null = null;
  /** Element focused before show(), given focus back on hide(). */
  private returnFocusEl: HTMLElement | null = null;

  constructor(opts: FullPlayerOptions) {
    super();
    this.container = opts.container;
    this.backdrop = opts.backdrop ?? null;
    this.controller = opts.controller;
    this.controls = {
      playPause: true,
      skipForward: true,
      skipBackward: true,
      volume: true,
      speed: true,
      progress: true,
      playlist: true,
      download: true,
      ...opts.controls,
    };
    this.feedPageUrl = opts.feedPageUrl;

    this.render();
    this.bindEvents();
  }

  // ─── Public ────────────────────────────────────────────────────

  show(): void {
    this.container.style.display = 'flex';
    if (this.backdrop) this.backdrop.style.display = 'block';
    document.body.style.overflow = 'hidden';

    // Refresh playlist when opening
    this.refreshPlaylist();

    // Modal dialog: move focus inside, remembering where to send it back
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !this.container.contains(active)) {
      this.returnFocusEl = active instanceof HTMLElement && active !== document.body ? active : null;
      this.container.querySelector<HTMLElement>('.pw-btn-close')?.focus();
    }
  }

  hide(): void {
    // Checked before hiding: the browser may drop focus from hidden elements
    const hadFocus = this.container.contains(document.activeElement);
    this.container.style.display = 'none';
    if (this.backdrop) this.backdrop.style.display = 'none';
    document.body.style.overflow = '';

    // Return focus to where it was before opening (e.g. the expand button)
    const returnTo = this.returnFocusEl;
    this.returnFocusEl = null;
    if (returnTo?.isConnected && hadFocus) returnTo.focus();

    this.emit('close', undefined as never);
  }

  /** Whether the player is shown — whether hidden inline (hide()) or by the host's stylesheet. */
  get isVisible(): boolean {
    if (this.container.style.display === 'none') return false;
    return getComputedStyle(this.container).display !== 'none';
  }

  // ─── Render ────────────────────────────────────────────────────

  private render(): void {
    const c = this.controls;

    // Build controls HTML
    let mainControlsHtml = '';
    if (c.skipBackward) {
      mainControlsHtml += renderSkipButton('back', this.controller.config.skipSeconds);
    }
    if (c.playPause) {
      mainControlsHtml += `
        <button class="pw-btn pw-btn--play pw-play-btn" aria-label="Play">${ICONS.play}</button>
        <button class="pw-btn pw-btn--play pw-pause-btn" aria-label="Pause" style="display:none">${ICONS.pause}</button>
      `;
    }
    if (c.skipForward) {
      mainControlsHtml += renderSkipButton('fwd', this.controller.config.skipSeconds);
    }

    let secondaryHtml = '';
    if (c.volume) {
      secondaryHtml += `
        <div class="pw-volume">
          <span class="pw-volume-icon">${ICONS.volume}</span>
          <input type="range" min="0" max="100" value="${Math.round(this.controller.engine.volume * 100)}" class="pw-volume-slider" aria-label="Volume">
        </div>
      `;
    }
    if (c.speed) {
      const currentSpeed = this.controller.engine.playbackRate;
      const options = SPEED_OPTIONS.map(
        (s) => `<option value="${s}"${s === currentSpeed ? ' selected' : ''}>${s}×</option>`,
      ).join('');
      secondaryHtml += `<select class="pw-speed-select" aria-label="Playback speed">${options}</select>`;
    }
    if (c.download) {
      secondaryHtml += `<button class="pw-btn pw-btn--download" aria-label="Download episode">${ICONS.download}</button>`;
    }

    const progressHtml = c.progress
      ? `<div class="pw-progress pw-progress-container" role="slider" tabindex="0" aria-label="Seek" aria-valuenow="0" aria-valuemin="0" aria-valuemax="100" aria-valuetext="00:00 of 00:00"><div class="pw-progress-bar"></div></div>`
      : '';

    const playlistHtml = c.playlist
      ? `<div class="pw-playlist"><div class="pw-playlist-header" id="${this.playlistHeaderId}">Latest Episodes</div><div class="pw-playlist-items" role="list" aria-labelledby="${this.playlistHeaderId}"><div class="pw-playlist-item pw-loading" role="listitem">Loading episodes...</div></div></div>`
      : '';

    // The container is a modal dialog over the page
    this.container.setAttribute('role', 'dialog');
    this.container.setAttribute('aria-modal', 'true');
    if (!this.container.hasAttribute('aria-label')) this.container.setAttribute('aria-label', 'Podcast player');

    this.container.innerHTML = `
      <div class="pw-hero">
        <div class="pw-hero-bg"></div>
        <button class="pw-btn-close" aria-label="Minimize player">${ICONS.close}</button>
        <div class="pw-now-playing">
          ${renderArtwork('pw-artwork')}
          <div class="pw-track-info">
            <div class="pw-track-name" aria-live="polite">Select an episode to play</div>
            <div class="pw-track-time" aria-live="off">00:00 / 00:00</div>
          </div>
        </div>
        <div class="pw-controls">
          <div class="pw-main-controls">${mainControlsHtml}</div>
          ${progressHtml}
          ${secondaryHtml ? `<div class="pw-secondary-controls">${secondaryHtml}</div>` : ''}
        </div>
      </div>
      ${playlistHtml}
    `;

    // Cache references
    this.artworkEl = this.container.querySelector('.pw-artwork img');
    this.trackNameEl = this.container.querySelector('.pw-track-name');
    this.trackTimeEl = this.container.querySelector('.pw-track-time');
    this.playBtn = this.container.querySelector('.pw-play-btn');
    this.pauseBtn = this.container.querySelector('.pw-pause-btn');
    this.progressBar = this.container.querySelector('.pw-progress-bar');
    this.progressContainer = this.container.querySelector('.pw-progress-container');
    this.playlistEl = this.container.querySelector('.pw-playlist-items');
    this.heroBg = this.container.querySelector('.pw-hero-bg');
  }

  private bindEvents(): void {
    const { engine } = this.controller;

    this.cleanupFns.push(hideBrokenImages(this.container));

    // Blurred hero background follows the artwork, so a broken image doesn't
    // leave the darkening overlay over nothing
    const art = this.artworkEl;
    if (art) {
      const onArtLoad = () => this.setHeroBackground(art.currentSrc || art.src);
      art.addEventListener('load', onArtLoad);
      this.cleanupFns.push(() => art.removeEventListener('load', onArtLoad));
    }

    // Close button
    this.addClick('.pw-btn-close', () => this.hide());

    // Backdrop click to close
    if (this.backdrop) {
      const handler = () => this.hide();
      this.backdrop.addEventListener('click', handler);
      this.cleanupFns.push(() => this.backdrop?.removeEventListener('click', handler));
    }

    // Close when clicking feed info links
    const feedLinkHandler = (e: Event) => {
      if ((e.target as HTMLElement).closest('[data-feed-link]')) this.hide();
    };
    this.container.addEventListener('click', feedLinkHandler);
    this.cleanupFns.push(() => this.container.removeEventListener('click', feedLinkHandler));

    // Play/pause
    this.addClick('.pw-play-btn', () => this.controller.play());
    this.addClick('.pw-pause-btn', () => this.controller.pause());

    // Skip
    this.addClick('.pw-btn--skip-back', () => engine.skipBackward());
    this.addClick('.pw-btn--skip-fwd', () => engine.skipForward());

    // Volume
    this.addInput('.pw-volume-slider', (val) => this.controller.setVolume(parseInt(val) / 100));

    // Speed
    this.addChange('.pw-speed-select', (val) => this.controller.setSpeed(parseFloat(val)));

    // Download
    this.addClick('.pw-btn--download', () => this.downloadCurrentEpisode());

    // Progress bar seek
    if (this.progressContainer) {
      const handler = (e: MouseEvent) => {
        const rect = this.progressContainer!.getBoundingClientRect();
        const pct = ((e.clientX - rect.left) / rect.width) * 100;
        engine.seekToPercentage(Math.max(0, Math.min(100, pct)));
      };
      this.progressContainer.addEventListener('click', handler);
      this.cleanupFns.push(() => this.progressContainer?.removeEventListener('click', handler));
      this.cleanupFns.push(attachSeekTooltip(this.progressContainer, () => engine.duration));
      this.cleanupFns.push(attachSeekKeyboard(this.progressContainer, engine));
    }

    // Keyboard shortcuts while the player is open
    const onKeyDown = (e: KeyboardEvent) => {
      if (!this.isVisible) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.hide();
        return;
      }
      if (e.key === 'Tab') {
        this.trapFocus(e);
        return;
      }
      // Leave browser shortcuts (e.g. Alt+Left) and keys meant for a focused
      // control (Space on a button, arrows on the volume slider) alone
      if (e.altKey || e.ctrlKey || e.metaKey || isInteractiveTarget(e.target)) return;
      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault();
          engine.isPlaying ? this.controller.pause() : this.controller.play();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          engine.skipBackward();
          break;
        case 'ArrowRight':
          e.preventDefault();
          engine.skipForward();
          break;
      }
    };
    document.addEventListener('keydown', onKeyDown);
    this.cleanupFns.push(() => document.removeEventListener('keydown', onKeyDown));

    // Engine events
    const onTimeUpdate = (d: { currentTime: number; duration: number; percentage: number }) => {
      if (this.progressBar) {
        this.progressBar.style.width = `${d.percentage}%`;
      }
      setSeekValue(this.progressContainer, d.currentTime, d.duration, d.percentage);
      if (this.trackTimeEl) {
        this.trackTimeEl.textContent = `${formatTime(d.currentTime)} / ${formatTime(d.duration)}`;
      }
    };
    engine.on('time-update', onTimeUpdate);
    this.cleanupFns.push(() => engine.off('time-update', onTimeUpdate));

    const onPlay = () => this.updatePlayPauseState(true);
    const onPause = () => this.updatePlayPauseState(false);
    const onStop = () => this.updatePlayPauseState(false);
    engine.on('play', onPlay);
    engine.on('pause', onPause);
    engine.on('stop', onStop);
    engine.on('ended', onStop);
    this.cleanupFns.push(() => {
      engine.off('play', onPlay);
      engine.off('pause', onPause);
      engine.off('stop', onStop);
      engine.off('ended', onStop);
    });

    // Controller events
    const onEpisodeChange = (d: { episode: any; index: number }) => {
      this.updateDisplay(d.episode);
      this.updatePlaylistHighlight(d.index);
    };
    this.controller.on('episode-change', onEpisodeChange);
    this.cleanupFns.push(() => this.controller.off('episode-change', onEpisodeChange));

    const onEpisodesLoaded = () => this.refreshPlaylist();
    this.controller.on('episodes-loaded', onEpisodesLoaded);
    this.cleanupFns.push(() => this.controller.off('episodes-loaded', onEpisodesLoaded));
  }

  // ─── Display updates ──────────────────────────────────────────

  private updateDisplay(episode: { title: string; feedName: string; image?: string; feedImage?: string; artwork?: string }): void {
    const imageUrl = getEpisodeImage(episode);

    if (this.trackNameEl) {
      this.trackNameEl.textContent = `${episode.feedName}: ${episode.title}`;
    }

    // The blurred hero background is set once the artwork loads (see bindEvents)
    this.setHeroBackground('');
    setArtwork(this.artworkEl, imageUrl);
  }

  private setHeroBackground(url: string): void {
    if (!this.heroBg) return;
    this.heroBg.style.backgroundImage = url ? `url("${url.replace(/"/g, '%22')}")` : '';
    this.heroBg.classList.toggle('pw-active', !!url);
    // Dark header with the theme's light colour (see .pw-hero.pw-has-art)
    this.heroBg.parentElement?.classList.toggle('pw-has-art', !!url);
  }

  private updatePlayPauseState(playing: boolean): void {
    showPlayPause(this.playBtn, this.pauseBtn, playing);
  }

  /** Keep Tab / Shift+Tab cycling within the open dialog. */
  private trapFocus(e: KeyboardEvent): void {
    const focusable = Array.from(this.container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0,
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && this.container.contains(active);
    if (e.shiftKey && (active === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  }

  private refreshPlaylist(): void {
    if (!this.playlistEl) return;
    this.playlistEl.innerHTML = this.controller.getPlaylistHtml(this.feedPageUrl);
    this.bindPlaylistClicks();
  }

  private bindPlaylistClicks(): void {
    if (!this.playlistEl) return;
    this.playlistEl.querySelectorAll('.pw-playlist-item[data-index]').forEach((item) => {
      item.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('[data-feed-link]') || (e.target as HTMLElement).closest('[data-download]')) return;
        const index = parseInt((item as HTMLElement).dataset.index || '0');
        this.controller.playEpisode(index);
      });
    });
  }

  private updatePlaylistHighlight(index: number): void {
    if (!this.playlistEl) return;
    this.playlistEl.querySelectorAll('.pw-playlist-item[data-index]').forEach((item, i) => {
      item.classList.toggle('pw-playing', i === index);
      if (i === index) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    });
  }

  // ─── Download ────────────────────────────────────────────────

  private downloadCurrentEpisode(): void {
    const episode = this.controller.getCurrentEpisode();
    if (!episode) return;

    const a = document.createElement('a');
    a.href = episode.audioUrl;
    a.target = '_blank';
    a.download = episode.title || 'episode';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  // ─── Helpers ───────────────────────────────────────────────────

  private addClick(selector: string, handler: () => void): void {
    const el = this.container.querySelector(selector);
    if (!el) return;
    el.addEventListener('click', handler);
    this.cleanupFns.push(() => el.removeEventListener('click', handler));
  }

  private addInput(selector: string, handler: (val: string) => void): void {
    const el = this.container.querySelector(selector) as HTMLInputElement | null;
    if (!el) return;
    const fn = (e: Event) => handler((e.target as HTMLInputElement).value);
    el.addEventListener('input', fn);
    this.cleanupFns.push(() => el.removeEventListener('input', fn));
  }

  private addChange(selector: string, handler: (val: string) => void): void {
    const el = this.container.querySelector(selector) as HTMLSelectElement | null;
    if (!el) return;
    const fn = (e: Event) => handler((e.target as HTMLSelectElement).value);
    el.addEventListener('change', fn);
    this.cleanupFns.push(() => el.removeEventListener('change', fn));
  }

  destroy(): void {
    this.cleanupFns.forEach((fn) => fn());
    this.cleanupFns = [];
    this.removeAllListeners();
    this.container.innerHTML = '';
    this.container.removeAttribute('role');
    this.container.removeAttribute('aria-modal');
  }
}
