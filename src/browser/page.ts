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

export const PLAYER_READY = `(() => {
  const p = document.querySelector('#movie_player');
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
  const p = document.querySelector('#movie_player');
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
  const p = document.querySelector('#movie_player');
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
  const p = document.querySelector('#movie_player');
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
  const p = document.querySelector('#movie_player');
  const v = document.querySelector('#movie_player video');
  const d = v ? v.duration : NaN;
  return {
    present: !!v,
    duration: Number.isFinite(d) ? d : (d === Infinity ? -1 : null),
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

/** Seek to `lead` seconds before the end and play (proven by hand, 2026-12-02 noVNC test). */
export const seekToEnd = (lead: number) => `(async () => {
  const v = document.querySelector('#movie_player video');
  v.currentTime = Math.max(0, v.duration - ${Number(lead)});
  try { await v.play(); } catch (e) { return 'play() rejected: ' + e.message; }
  return 'ok';
})()`;

/** Stop the player so YouTube's autoplay can't start (and log) the next video. */
export const STOP_PLAYER = `(() => {
  const cancel = document.querySelector('.ytp-autonav-endscreen-upnext-cancel-button');
  if (cancel) cancel.click();
  const p = document.querySelector('#movie_player');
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
    if (id && node) {
      if (!seen.has(id)) { seen.add(id); items.push({ videoId: id, pct: pctIn(node) }); }
      return;
    }
    for (const k in o) walk(o[k]);
  };
  walk(data.contents);
  return { state, items };
})()`;
