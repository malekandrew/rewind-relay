// In-page scripts, run with Runtime.evaluate. Each is a self-contained expression returning
// plain JSON. Kept in one place because they depend on YouTube's page structure and are
// the first thing to break when YouTube changes.

export interface Identity {
  loggedIn: boolean;
  /** Stable per signed-in Google account (ytcfg DATASYNC_ID, "<id>||" or "<brand>||<id>"). */
  datasyncId: string | null;
  /** Set when acting as a brand account / channel. */
  delegatedSessionId: string | null;
  sessionIndex: string | number | null;
  /** Avatar alt text; sometimes the account name, sometimes just "Avatar image". */
  avatarAlt: string | null;
}

export const IDENTITY = `(() => {
  const c = window.ytcfg && window.ytcfg.get ? (k) => window.ytcfg.get(k) : () => undefined;
  const img = document.querySelector('#avatar-btn img, button#avatar-btn img');
  return {
    loggedIn: !!c('LOGGED_IN'),
    datasyncId: c('DATASYNC_ID') ?? null,
    delegatedSessionId: c('DELEGATED_SESSION_ID') ?? null,
    sessionIndex: c('SESSION_INDEX') ?? null,
    avatarAlt: img ? img.getAttribute('alt') : null,
  };
})()`;

/** The player of the current page, as a page-script expression. Shorts play in their own
 *  #shorts-player: since 2026-12-09 YouTube redirects /watch?v=<a Short> to /shorts/<id>, where
 *  #movie_player stays empty. */
export const ACTIVE_PLAYER = `(location.pathname.startsWith('/shorts/') ? document.querySelector('#shorts-player') : document.querySelector('#movie_player'))`;
/** Page-script function: where the video really ends. Some videos' <video> runs on past it
 *  (2026-12-09: 1299.4 s for a 1220 s video): seeking into that tail ends the player at once,
 *  and playing up to the real end leaves it buffering for good. The player's seekableEnd is
 *  the real end. null when the length isn't known yet; -1 for a live stream. */
const REAL_END_FN = `((p, v) => {
  const d = v ? v.duration : NaN;
  if (d === Infinity) return -1;
  if (!Number.isFinite(d)) return null;
  let e = null;
  try { const ps = p && p.getProgressState && p.getProgressState(); e = ps && ps.seekableEnd; } catch (err) {}
  return Number.isFinite(e) && e >= 1 && e < d ? e : d;
})`;

/** The active player's <video>, as a page-script expression. */
export const ACTIVE_VIDEO = `${ACTIVE_PLAYER}.querySelector('video')`;

export const PLAYER_READY = `(() => {
  const p = ${ACTIVE_PLAYER};
  return !!(p && typeof p.getPlayerResponse === 'function' && p.getPlayerResponse());
})()`;

export interface Playability {
  videoId: string | null;
  status: string | null;
  reason: string | null;
  isLive: boolean;
  lengthSeconds: number | null;
  /** YouTube's category ("Music", "Gaming", …). Music videos keep no resume point, so their
   *  history bar only fills with real playback (2026-12-02). */
  category: string | null;
}

export const PLAYABILITY = `(() => {
  const p = ${ACTIVE_PLAYER};
  const r = (p && p.getPlayerResponse && p.getPlayerResponse()) || window.ytInitialPlayerResponse || {};
  const ps = r.playabilityStatus || {};
  const vd = r.videoDetails || {};
  return {
    videoId: vd.videoId ?? null,
    status: ps.status ?? null,
    reason: ps.reason ?? (ps.errorScreen && ps.errorScreen.playerErrorMessageRenderer
      && ps.errorScreen.playerErrorMessageRenderer.reason
      && ps.errorScreen.playerErrorMessageRenderer.reason.simpleText) ?? null,
    isLive: !!vd.isLive,
    lengthSeconds: vd.lengthSeconds != null ? Number(vd.lengthSeconds) : null,
    category: (() => {
      // YouTube Music's player response has microformatDataRenderer instead.
      const own = r.microformat && (r.microformat.playerMicroformatRenderer || r.microformat.microformatDataRenderer);
      const init = window.ytInitialPlayerResponse || {};
      const mf = own || (init.videoDetails && init.videoDetails.videoId === vd.videoId
        && init.microformat && init.microformat.playerMicroformatRenderer);
      return (mf && mf.category) || null;
    })(),
  };
})()`;

/** Ask for the lowest quality, to cut decoding work (PLAN §6.2 step 3). Best effort. */
export const LOWEST_QUALITY = `(() => {
  const p = document.querySelector('#movie_player');
  try { p.setPlaybackQualityRange && p.setPlaybackQualityRange('tiny', 'tiny'); } catch (e) {}
  try { p.setPlaybackQuality && p.setPlaybackQuality('tiny'); } catch (e) {}
  return true;
})()`;

export interface AdState {
  showing: boolean;
  /** Centre of the visible, clickable skip button, in viewport CSS pixels. */
  skip: { x: number; y: number } | null;
}

/**
 * Is an ad showing, and where is its skip button? We don't click it from page script:
 * YouTube ignores synthetic clicks (seen 2026-12-02, hundreds of ignored clicks). The driver
 * sends a real mouse click at these coordinates instead.
 */
export const AD_STATE = `(() => {
  const p = ${ACTIVE_PLAYER};
  const showing = !!(p && p.classList.contains('ad-showing'));
  let skip = null;
  if (showing) {
    const b = [...document.querySelectorAll(
      '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button'
    )].find((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'
        && Number(cs.opacity) > 0.5 && !el.disabled;
    });
    if (b) {
      b.scrollIntoView({ block: 'nearest' });
      const r = b.getBoundingClientRect();
      skip = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }
  }
  return { showing, skip };
})()`;

/** Centre of the YouTube logo in the top bar (to leave through YouTube's own navigation). */
export const LOGO_POS = `(() => {
  const a = document.querySelector('ytd-topbar-logo-renderer a#logo, a#logo');
  if (!a) return null;
  const r = a.getBoundingClientRect();
  return r.width > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
})()`;

/** The player's box in viewport CSS pixels, or null. */
export const PLAYER_RECT = `(() => {
  const p = ${ACTIVE_PLAYER};
  if (!p) return null;
  const r = p.getBoundingClientRect();
  return r.width > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
})()`;

export interface VideoState {
  present: boolean;
  duration: number | null;
  currentTime: number | null;
  paused: boolean;
  ended: boolean;
  playerState: number | null;
  adShowing: boolean;
}

export const VIDEO_STATE = `(() => {
  const p = ${ACTIVE_PLAYER};
  const v = p ? p.querySelector('video') : null;
  return {
    present: !!v,
    duration: ${REAL_END_FN}(p, v),
    currentTime: v ? v.currentTime : null,
    paused: v ? v.paused : true,
    ended: v ? v.ended : false,
    playerState: p && p.getPlayerState ? p.getPlayerState() : null,
    adShowing: !!(p && p.classList.contains('ad-showing')),
  };
})()`;

/** Turn YouTube's autoplay (autonav) off so the next video never starts on its own. */
export const AUTOPLAY_OFF = `(async () => {
  // The clickable element is the <button>; its inner div carries aria-checked.
  // The setting sticks (it survives reloads), so this is a no-op after the first video.
  const state = () => {
    const d = document.querySelector('.ytp-autonav-toggle-button');
    return d ? d.getAttribute('aria-checked') : null;
  };
  if (state() === 'true') {
    const btn = document.querySelector('button.ytp-autonav-toggle');
    if (btn) btn.click();
    await new Promise((r) => setTimeout(r, 500));
  }
  const s = state();
  return s === null ? null : s !== 'true';
})()`;

/** YouTube Music: switch its Autoplay (automix) off so nothing plays after the song. The setting
 *  is saved for the account, so this is a no-op after the first song. null = switch not found. */
export const AUTOMIX_OFF = `(async () => {
  const t = document.querySelector('#automix');
  if (!t) return null;
  if (t.checked) {
    t.click();
    await new Promise((r) => setTimeout(r, 500));
  }
  return !t.checked;
})()`;

/** YouTube Music: end the playback session. Sends the final report (final=1) right away; the
 *  logo doesn't, because YouTube Music keeps its player running across its own pages. */
export const STOP_VIDEO = `(() => {
  const p = document.querySelector('#movie_player');
  try { p && p.stopVideo && p.stopVideo(); return true; } catch (e) { return false; }
})()`;

/** Seek to `lead` seconds before the (real) end and play (proven by hand, 2026-12-02 noVNC test). */
export const seekToEnd = (lead: number) => `(async () => {
  const p = ${ACTIVE_PLAYER};
  const v = p && p.querySelector('video');
  const end = v && ${REAL_END_FN}(p, v);
  if (!end || end < 0) return 'no length to seek in (the player is reloading?)';
  v.currentTime = Math.max(0, end - ${Number(lead)});
  try { await v.play(); } catch (e) { return 'play() rejected: ' + e.message; }
  return 'ok';
})()`;

/** Shorts loop instead of ending. Pause the video at its last moment (checked every 50 ms, in
 *  the page) so it stops at the end like a video does, and the final report says so. */
export const PAUSE_AT_END = `(() => {
  const v = ${ACTIVE_VIDEO};
  if (!v) return false;
  clearInterval(window.__rrPauseAtEnd);
  const t0 = Date.now();
  window.__rrPauseAtEnd = setInterval(() => {
    if (Date.now() - t0 > 180000) return clearInterval(window.__rrPauseAtEnd);
    if (!v.paused && v.duration > 0 && v.currentTime >= v.duration - 0.25) {
      v.pause();
      clearInterval(window.__rrPauseAtEnd);
    }
  }, 50);
  return true;
})()`;

/** Stop the player so YouTube's autoplay can't start (and log) the next video. */
export const STOP_PLAYER = `(() => {
  const cancel = document.querySelector('.ytp-autonav-endscreen-upnext-cancel-button');
  if (cancel) cancel.click();
  const p = ${ACTIVE_PLAYER};
  try { p && p.pauseVideo && p.pauseVideo(); } catch (e) {}
  return true;
})()`;

export interface SearchPageState {
  isResultsPage: boolean;
  resultCount: number;
  loggedIn: boolean;
}

export const SEARCH_STATE = `(() => ({
  isResultsPage: location.pathname === '/results',
  resultCount: document.querySelectorAll(
    'ytd-search ytd-video-renderer, ytd-search ytd-channel-renderer, ytd-search ytd-playlist-renderer, ytd-search ytd-reel-shelf-renderer'
  ).length,
  loggedIn: !!(window.ytcfg && window.ytcfg.get && window.ytcfg.get('LOGGED_IN')),
}))()`;

/** Signs of a bot challenge or sign-in wall (PLAN §6.5). */
export const CHALLENGE = `(() => {
  const h = location.hostname, path = location.pathname;
  if (h === 'accounts.google.com') return 'google sign-in page';
  if (path.startsWith('/sorry')) return 'unusual traffic page';
  if (document.querySelector('iframe[src*="recaptcha"]')) return 'captcha';
  return null;
})()`;

/** On any youtube.com page: the avatar the top bar shows (null when signed out). */
export const AVATAR_URL = `(() => {
  const s = JSON.stringify((window.ytInitialData && window.ytInitialData.topbar) || {});
  const m = s.match(/"topbarMenuButtonRenderer":\\{"avatar":\\{"thumbnails":\\[\\{"url":"([^"]+)"/);
  return m ? m[1] : null;
})()`;

export interface AccountPage {
  /** "Signed in as <email>" on youtube.com/account. */
  email: string | null;
  /** The channel's name, when the account (or brand account) has one. */
  channelName: string | null;
}

/** On youtube.com/account. Goes by structure, not wording, so other UI languages work. */
export const ACCOUNT_PAGE = `(() => {
  const d = window.ytInitialData || {};
  const s = JSON.stringify(d);
  const em = s.match(/"pageIntroductionRenderer":\\{.*?"bodyText":\\{"runs":\\[(.*?)\\]\\}/);
  let email = null;
  if (em) { const m = em[1].match(/[^"\\s]+@[^"\\s]+\\.[a-z]{2,}/i); if (m) email = m[0]; }
  let channelName = null;
  const ch = s.match(/"channelOptionsRenderer":\\{(?:(?!"links").)*?"title":\\{(?:"simpleText":"([^"]+)"|"runs":\\[\\{"text":"([^"]+)")/);
  if (ch) channelName = ch[1] || ch[2] || null;
  return { email, channelName };
})()`;

/**
 * On /feed/history: 'on' when the page offers "Pause watch history", 'off' when it offers to
 * turn it back on, null when neither shows (layout changed: check by hand).
 */
export const HISTORY_STATE = `(() => {
  const s = JSON.stringify(window.ytInitialData || {});
  const types = [...s.matchAll(/LOCAL_WATCH_HISTORY_COMMAND_TYPE_([A-Z_]+)/g)].map((m) => m[1]);
  if (types.includes('PAUSE')) return 'on';
  if (types.some((t) => t === 'RESUME' || t === 'UNPAUSE' || t === 'ENABLE' || t === 'TURN_ON')) return 'off';
  return null;
})()`;

export interface HistoryPage {
  state: 'on' | 'off' | null;
  /** Videos on the first page of /feed/history, newest first, with the red bar's fill (%). */
  items: { videoId: string; pct: number | null }[];
}

/**
 * Reads /feed/history from the page's own data: watch history on/off (as HISTORY_STATE) and the
 * listed videos with their progress bars (lockupViewModel.contentId +
 * thumbnailOverlayProgressBarViewModel.startPercent; older layouts: videoRenderer +
 * thumbnailOverlayResumePlaybackRenderer.percentDurationWatched).
 */
export const HISTORY_PAGE = `(() => {
  const data = window.ytInitialData || {};
  const s = JSON.stringify(data);
  const types = [...s.matchAll(/LOCAL_WATCH_HISTORY_COMMAND_TYPE_([A-Z_]+)/g)].map((m) => m[1]);
  const state = types.includes('PAUSE') ? 'on'
    : types.some((t) => t === 'RESUME' || t === 'UNPAUSE' || t === 'ENABLE' || t === 'TURN_ON') ? 'off' : null;
  const items = [];
  const seen = new Set();
  const pctIn = (o) => {
    const t = JSON.stringify(o);
    const m = t.match(/"thumbnailOverlayProgressBarViewModel":\\{[^}]*?"startPercent":\\s*([0-9.]+)/)
      || t.match(/"percentDurationWatched":\\s*([0-9.]+)/);
    return m ? Number(m[1]) : null;
  };
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    let id = null, node = null;
    if (o.lockupViewModel && /VIDEO/.test(o.lockupViewModel.contentType || 'VIDEO')) { id = o.lockupViewModel.contentId; node = o.lockupViewModel; }
    else if (o.videoRenderer) { id = o.videoRenderer.videoId; node = o.videoRenderer; }
    // Shorts sit in their own shelf, with no progress bar (2026-12-09).
    else if (o.shortsLockupViewModel) {
      const sl = o.shortsLockupViewModel;
      const ep = sl.onTap && sl.onTap.innertubeCommand && sl.onTap.innertubeCommand.reelWatchEndpoint;
      id = (ep && ep.videoId) || ((sl.entityId || '').match(/([A-Za-z0-9_-]{11})$/) || [])[1] || null;
      node = sl;
    }
    if (id && node) {
      if (!seen.has(id)) { seen.add(id); items.push({ videoId: id, pct: pctIn(node) }); }
      return;
    }
    for (const k in o) walk(o[k]);
  };
  walk(data.contents);
  return { state, items };
})()`;

// ---- M5: subscriptions and YouTube Music library (PLAN §12) ------------------------------

export interface SubscribeState {
  /** From the page's own data (language-independent); null when it can't be read. */
  subscribed: boolean | null;
  /** Centre of the channel header's Subscribe button, or null. */
  button: { x: number; y: number } | null;
  /** The button's label: changes when the click takes. */
  label: string | null;
}

/** On a channel page: is the account subscribed to `channelId`, and where is the header's
 *  Subscribe button? Language-independent: the button's view model carries the channel ID and the
 *  texts of both states (subscribeButtonContent / unsubscribeButtonContent); the state is the one
 *  whose text the button shows. (The page's subscriptionStateEntity would say it too, but YouTube
 *  drops it from ytInitialData a few seconds after load: 2026-12 spike.) */
export const subscribeState = (channelId: string) => `(() => {
  const id = ${JSON.stringify(channelId)};
  const hosts = [...document.querySelectorAll('yt-subscribe-button-view-model')];
  const h = hosts.find((x) => x.data && x.data.channelId === id && x.closest('yt-page-header-renderer, #page-header'))
    || hosts.find((x) => x.data && x.data.channelId === id);
  const b = h && h.querySelector('button');
  if (!b) return { subscribed: null, button: null, label: null };
  const text = (o) => (o && (o.buttonText || '')).trim();
  const shown = b.textContent.trim();
  const on = text(h.data.unsubscribeButtonContent);
  const off = text(h.data.subscribeButtonContent);
  const subscribed = shown && shown === on ? true : shown && shown === off ? false : null;
  const r = b.getBoundingClientRect();
  const button = r.width > 0 && r.height > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  return { subscribed, button, label: shown };
})()`;

/** Visible toasts and dialogs (YouTube and YouTube Music): what it says after an action, e.g. a
 *  limit message. */
export const NOTICES = `(() => [...document.querySelectorAll(
  'tp-yt-paper-toast, yt-notification-action-renderer, ytmusic-notification-text-renderer, yt-confirm-dialog-renderer, tp-yt-paper-dialog'
)].filter((t) => { const r = t.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
  .map((t) => t.innerText.trim().replace(/\\s+/g, ' ')).filter(Boolean).slice(0, 4))()`;

/** YouTube Music: centre of the player bar's ⋮ (action menu) button, once the bar has the song's
 *  menu data (the button shows up before it; a click then opens an empty menu: M5 live test). */
export const YTM_MENU_BUTTON = `(() => {
  const m = document.querySelector('ytmusic-player-bar ytmusic-menu-renderer');
  if (!m || !m.data) return null;
  const b = [...document.querySelectorAll('ytmusic-player-bar ytmusic-menu-renderer yt-button-shape button, ytmusic-player-bar ytmusic-menu-renderer button')]
    .find((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`;

export interface LibraryItem {
  /** The menu's "Save to library" / "Remove from library" toggle is on. */
  saved: boolean;
  x: number;
  y: number;
}

/** YouTube Music, with a ⋮ menu open: the library toggle, found by its icon (BOOKMARK_BORDER /
 *  BOOKMARK), not its words. null = the open menu has none (not a song, or no menu open). */
export const YTM_LIBRARY_ITEM = `(() => {
  const i = [...document.querySelectorAll('ytmusic-toggle-menu-service-item-renderer')].find((x) => {
    const r = x.getBoundingClientRect();
    const d = x.data || {};
    return r.width > 0 && r.height > 0 && /^BOOKMARK/.test((d.defaultIcon && d.defaultIcon.iconType) || '');
  });
  if (!i) return null;
  const r = i.getBoundingClientRect();
  return { saved: !!i.data.isToggled, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`;

/** YouTube Music: is a ⋮ menu popup open? */
export const YTM_MENU_OPEN = `(() => [...document.querySelectorAll('ytmusic-menu-popup-renderer')]
  .some((p) => { const r = p.getBoundingClientRect(); return r.width > 0 && r.height > 0; }))()`;

/** Stop the player if it exists yet: true once stopped (used to open a song without playing it). */
export const STOP_IF_READY = `(() => {
  const p = document.querySelector('#movie_player');
  if (!p || typeof p.stopVideo !== 'function') return false;
  try { p.stopVideo(); } catch (e) { return false; }
  const v = p.querySelector('video');
  return !v || v.paused;
})()`;
