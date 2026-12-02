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
  skipped: boolean;
}

/** If an ad is showing, click its skip button when there is one. */
export const AD_STEP = `(() => {
  const p = document.querySelector('#movie_player');
  const showing = !!(p && p.classList.contains('ad-showing'));
  let skipped = false;
  if (showing) {
    const b = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern');
    if (b && b.offsetParent !== null) { b.click(); skipped = true; }
  }
  return { showing, skipped };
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
