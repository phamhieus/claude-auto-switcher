// Claude Accounts side bar. Receives { type: 'state' } messages from src/view.ts and posts commands back.
// @ts-check
(function () {
  // @ts-ignore provided by VS Code
  const vscode = acquireVsCodeApi();
  const app = /** @type {HTMLElement} */ (document.getElementById('app'));

  /**
   * @typedef {{ key: string, label: string, percent: number, resetsAt?: number }} UsageWindow
   * @typedef {{ windows: UsageWindow[], fetchedAt?: number, error?: string, retryAt?: number }} Usage
   * @typedef {{ id: string, label: string, tokenHint: string, enabled: boolean, current: boolean,
   *   health: 'ready'|'limited'|'rejected'|'disabled', limitLabel?: string, limitType?: string, limitedUntil?: number,
   *   windowMs?: number, authError?: string, checking?: boolean, login?: boolean, loginActive?: boolean,
   *   usageLogin?: boolean, usageEmail?: string, usageLoginRemote?: boolean, plan?: string, usage?: Usage }} Card
   * @typedef {{ until: number, label: string, type?: string | null, windowMs: number | null }} LoginLimit
   * @typedef {{ type?: string | null, until: number }} Limit
   * @typedef {{ title: string, stage: 'starting'|'waiting', url?: string, hint?: string }} SignIn
   * @typedef {{ five_hour: number, seven_day: number }} SwitchAt
   * @typedef {{ from: string, to: string, why: 'early'|'limit', window?: string, windowLabel?: string | null, percent?: number,
   *   resetsAt?: number, limit?: string, at: number }} SwitchNote
   * @typedef {{ accounts: Card[], autoSwitch: boolean, switchAt?: SwitchAt, switched?: SwitchNote | null, signIn: SignIn | null,
   *   usageLoading?: boolean, using?: 'account'|'login'|'other', loginLimit?: LoginLimit | null, loginEmail?: string | null,
   *   loginName?: string | null, loginSignedOut?: boolean, version?: string, switching?: string | null, loginPlan?: string | null,
   *   telegram?: Telegram | null }} State
   * @typedef {{ stage: 'token'|'checking'|'waiting'|'confirm', more?: boolean, checking?: 'plugin'|'token', saved?: boolean,
   *   error?: string, bot?: { username: string, name?: string }, expired?: boolean,
   *   person?: { id: string, name: string, username?: string, text?: string, at: number } }} TgSetup
   * @typedef {{ id: string, username: string, name?: string, active: boolean, rejected: boolean, allowed: number }} TgBot
   * @typedef {'claude'|'bun'|'plugin'} TgNeed
   * @typedef {{ stage: 'checking'|'needs'|'installing'|'ready', needs: { what: TgNeed, ok: boolean }[], installing?: TgNeed,
   *   error?: string }} TgPrep
   * @typedef {{ bot?: string, state: 'off'|'ready'|'running',
   *   warn?: 'rejected'|'failed'|'otherSession'|'nobodyAllowed', activity?: 'working'|'replied',
   *   bots?: TgBot[], prep?: TgPrep, setup?: TgSetup }} Telegram
   * @typedef {{ id: string, value: string, fresh?: boolean, suggested?: string }} Editing
   */

  /** @type {State | null} */
  let state = vscode.getState() || null;
  /** @type {HTMLElement | null} */
  let menu = null;
  /** @type {HTMLElement | null} */
  let menuReturn = null;
  /** The button that opened the Add account popup: clicking it again closes the popup. @type {HTMLElement | null} */
  let menuToggle = null;
  /** @type {{ id: string, to: number } | null} */
  let drag = null;
  /**
   * The account being renamed in place, and the text typed so far. fresh: a new account being named; its box starts empty,
   * or with suggested (the /login email) in it.
   * @type {Editing | null}
   */
  let editing = null;
  /** True while render swaps the content: a text box removed by it is not being left by the user. */
  let rendering = false;
  /** The note that the /login account's token is in use: shown for a few seconds each time that account comes into use. @type {{ id: string, until: number } | null} */
  let tokenNote = null;
  const TOKEN_NOTE_MS = 6000;
  /** The bot menu under the Telegram row is open. */
  let tgMenu = false;
  /** The auto-switch thresholds out of the box (SWITCH_AT_DEFAULT in core.ts), as Reset in their popup sets them: the usage limit. */
  const AT_DEFAULT = { five_hour: 100, seven_day: 100 };
  /** The windows that have a threshold, in the order of the popup's sliders, and what the sliders call them. */
  const AT_WINDOWS = /** @type {const} */ ([
    ['five_hour', '5-hour usage reaches'],
    ['seven_day', 'Weekly usage reaches'],
  ]);
  /**
   * The thresholds as the sliders of their popup under Auto-switch have them, while it is open: saved when it closes.
   * @type {SwitchAt | null}
   */
  let atDraft = null;
  /**
   * A slider's figure in that popup was clicked: a box to type the percent in takes its place. Which window, and what
   * is typed (kept across a redraw).
   * @type {{ key: 'five_hour'|'seven_day', text: string } | null}
   */
  let atTyping = null;
  /** A slider of that popup is being dragged: a redraw would drop it, so a new state waits until it is let go. */
  let sliding = false;
  let renderLater = false;
  /** The bot whose trash button was clicked: its row of the menu asks whether to remove it. @type {string | null} */
  let tgAskRemove = null;
  /** What is typed in set-up's token box: kept here, never in the saved state, and dropped once set-up moves on. */
  let tgToken = '';
  /** The token typed does not look like one. */
  let tgBadToken = false;
  /** The bot picked in the menu, until it is in use. @type {string | null} */
  let tgSwitching = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let tgSwitchTimer;
  /** What had focus when the set-up popup opened: focus goes back there when it closes. @type {string | null} */
  let tgReturn = null;
  /** A bot token from @BotFather: the bot's number, a colon, then the secret (isPlausibleBotToken). */
  const BOT_TOKEN = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
  const BAD_TOKEN = 'That isn’t a bot token. It looks like 123456789:AAH… with no spaces.';

  // ------------------------------------------------------------------ icons

  const S = (body, box = '0 0 16 16') =>
    `<svg viewBox="${box}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const dot = (x, y, r = 1.15) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" stroke="none"/>`;
  const ICONS = {
    plus: S('<path d="M8 3v10M3 8h10"/>'),
    more: S(dot(3.5, 8) + dot(8, 8) + dot(12.5, 8)),
    grip: S(dot(3, 3) + dot(7, 3) + dot(3, 7) + dot(7, 7) + dot(3, 11) + dot(7, 11), '0 0 10 14'),
    check: S('<path d="M3.5 8.5 6.5 11.5 12.5 4.5"/>'),
    swap: S('<path d="M3 5.5h10m0 0L10.5 3M13 5.5 10.5 8M13 10.5H3m0 0L5.5 8M3 10.5 5.5 13"/>'),
    edit: S('<path d="M10.5 2.5l3 3L6 13H3v-3z"/>'),
    key: S('<circle cx="5.5" cy="10.5" r="2.5"/><path d="M7.3 8.7 13 3m-2 2 1.5 1.5M9.3 6.7l1.2 1.2"/>'),
    ban: S('<circle cx="8" cy="8" r="5.5"/><path d="M4.1 11.9l7.8-7.8"/>'),
    reset: S('<path d="M3 8a5 5 0 1 0 1.5-3.5M3 2.5v3h3"/>'),
    refresh: S('<path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3"/>'),
    // Something is loading: a faint ring, and an arc that grows, shrinks and turns (.icon-loader in view.css).
    loader:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">' +
      '<circle class="loader-track" cx="8" cy="8" r="5.5"/><circle class="loader-arc" cx="8" cy="8" r="5.5" pathLength="100"/></svg>',
    up: S('<path d="M8 13V3M4 7l4-4 4 4"/>'),
    down: S('<path d="M8 3v10M4 9l4 4 4-4"/>'),
    trash: S('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5"/>'),
    external: S('<path d="M9 3h4v4M13 3 7.5 8.5M11 9.5V13H3V5h3.5"/>'),
    copy: S('<rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5"/><path d="M10.5 5.5V3.5a.5.5 0 0 0-.5-.5H3.5a.5.5 0 0 0-.5.5V10a.5.5 0 0 0 .5.5h2"/>'),
    gear: S('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6 5 5M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4"/>'),
    log: S('<path d="M3 4h10M3 8h10M3 12h6"/>'),
    close: S('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
    sync: S('<path d="M2.5 7a5.5 5.5 0 0 1 9.6-2.6M13.5 9a5.5 5.5 0 0 1-9.6 2.6M12.5 1.8v2.8H9.7M3.5 14.2v-2.8h2.8"/>'),
    link: S('<path d="M6.5 9.5l3-3M7.5 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M8.5 11.5l-1 1A2.5 2.5 0 0 1 4 9l1-1"/>'),
    // VS Code's Remote mark, > and <: Remote Control works.
    remote: S('<path d="M2.5 2.5 6.5 6.5 2.5 10.5M13.5 5.5 9.5 9.5 13.5 13.5"/>'),
    // The same, struck through: Remote Control does not work.
    remoteOff: S('<path d="M2.5 2.5 6.5 6.5 2.5 10.5M13.5 5.5 9.5 9.5 13.5 13.5M2 14 14 2"/>'),
    // A terminal prompt: how new sessions get the account in use.
    prompt: S('<path d="M3 4.5 6.5 8 3 11.5M8.5 12H13"/>'),
    // Opens the bot menu under the Telegram row.
    chevronDown: S('<path d="M4.5 6.5 8 10l3.5-3.5"/>'),
    lock: S('<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>'),
    // Two people: the empty list.
    people: S(
      '<circle cx="9" cy="9" r="3.5"/><path d="M3 19.5c.8-3 3.2-4.8 6-4.8s5.2 1.8 6 4.8M16 5.5a3.5 3.5 0 0 1 0 7M18 14.9c1.6.7 2.6 2.2 3 4.6"/>',
      '0 0 24 24',
    ),
  };

  /** @param {keyof typeof ICONS} name */
  function icon(name) {
    const span = document.createElement('span');
    span.className = 'icon icon-' + name;
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = ICONS[name]; // constant markup, never user data
    return span;
  }

  // ------------------------------------------------------------------ helpers

  /**
   * Creates an element. Props: class, text, style (CSS custom properties), on<Event> handlers, other attributes.
   * @param {string} tag
   * @param {Record<string, any> | null} props
   * @param {...any} children
   */
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') for (const [p, val] of Object.entries(v)) el.style.setProperty(p, String(val));
      else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  // ------------------------------------------------------------------ motion

  /** No motion when the system asks for less (view.css turns CSS animations off then too). */
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');

  /**
   * render() builds the view anew each time, which would start every animation over, or cut it short. So a thing that
   * moves is keyed: it moves when its value changes, and an element drawn again while it moves goes on from where the
   * one before was, by a negative animation-delay (--t in view.css). Nothing moves as the view first loads.
   * @type {Map<string, { value: unknown, at: number }>}
   */
  const moves = new Map();

  /**
   * The style that carries on the keyed thing's motion, or null when it is not moving: its value changed ms ago or more.
   * @param {string} key @param {unknown} value @param {number} ms @returns {Record<string, string> | null}
   */
  function moving(key, value, ms) {
    const now = performance.now();
    const m = moves.get(key);
    if (!m) {
      moves.set(key, { value, at: -Infinity });
      return null;
    }
    if (m.value !== value) {
      m.value = value;
      m.at = now;
    }
    const t = now - m.at;
    return t < ms && !still.matches ? { '--t': `${-Math.round(t)}ms` } : null;
  }

  /** A change made here, before the extension confirms it: the redraw that confirms it goes on with the same motion. */
  function moved(/** @type {string} */ key, /** @type {unknown} */ value) {
    moves.set(key, { value, at: performance.now() });
  }

  /**
   * Lets an element a redraw took away fade out: put back by place, out of reach (inert, no ids or keys), and removed
   * once its "out" animations in view.css are done (not after a set time: a slow frame would cut them short).
   * @param {HTMLElement | null} el @param {(el: HTMLElement) => void} place
   */
  function fadeOut(el, place) {
    if (!el || still.matches) return;
    for (const n of [el, ...el.querySelectorAll('[id], [data-key]')]) {
      n.removeAttribute('id');
      n.removeAttribute('data-key');
    }
    // Put back, it would play its way in again: only the way out plays.
    for (const n of el.querySelectorAll('.in, .step, .shake, .moving, .turn')) n.classList.remove('in', 'step', 'shake', 'moving', 'turn');
    el.classList.remove('in');
    el.classList.add('out');
    el.style.removeProperty('--t');
    el.setAttribute('inert', '');
    el.setAttribute('aria-hidden', 'true');
    place(el);
    // Its own animations and its children's, but not a loader's, which never ends.
    const going = el.getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().iterations !== Infinity);
    if (!going.length) {
      el.remove();
      return;
    }
    Promise.all(going.map((a) => a.finished))
      .catch(() => {})
      .then(() => el.remove());
  }

  /**
   * Where an element of the view is on screen now, measured before a redraw takes it away: fadeOut puts it back there,
   * over the view.
   * @param {HTMLElement | null} el @returns {{ el: HTMLElement, place: (x: HTMLElement) => void } | null}
   */
  function pin(el) {
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    const place = (/** @type {HTMLElement} */ x) => {
      x.style.setProperty('position', 'fixed');
      x.style.setProperty('top', `${r.top}px`);
      x.style.setProperty('left', `${r.left}px`);
      x.style.setProperty('width', `${r.width}px`);
      x.style.setProperty('right', 'auto');
      x.style.setProperty('margin', '0');
      document.body.append(x);
    };
    return { el, place };
  }

  /** @param {string} command @param {string} [id] */
  function send(command, id) {
    // One switch at a time: the one under way shows as loading until it is done.
    if ((command === 'use' || command === 'useLogin') && switchingTo()) return;
    vscode.postMessage({ type: 'command', command, id });
  }

  /** The switch under way: the account id it goes to, or '/login' for Claude Code's own login with none linked. */
  function switchingTo() {
    return state?.switching || null;
  }

  /** "2h 13m", "45m", "3d 4h" */
  function rel(ms) {
    const m = Math.max(1, Math.round(ms / 60000));
    if (m < 60) return `${m}m`;
    const hours = Math.floor(m / 60);
    if (hours < 24) return m % 60 ? `${hours}h ${m % 60}m` : `${hours}h`;
    const days = Math.floor(hours / 24);
    return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
  }

  /** "14:30" @param {number} ts */
  function hhmm(ts) {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  /** The day of a time: "today", or "Sat, Jan 2" another day. @param {number} ts */
  function dayOf(ts) {
    const d = new Date(ts);
    return d.toDateString() === new Date().toDateString() ? 'today' : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  /** "14:30" today, "Sat, Jan 2, 14:30" another day @param {number} ts */
  function clock(ts) {
    const day = dayOf(ts);
    return day === 'today' ? hhmm(ts) : `${day}, ${hhmm(ts)}`;
  }

  /** "Saturday, January 2, 2027, 14:30": for a tooltip. @param {number} ts */
  function fullTime(ts) {
    return `${new Date(ts).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}, ${hhmm(ts)}`;
  }

  /** @param {string} label */
  function initials(label) {
    const local = label.includes('@') ? label.split('@')[0] : label;
    const words = local.split(/[\s._\-+]+/).filter(Boolean);
    const first = (w) => Array.from(w)[0] || '';
    const s = words.length > 1 ? first(words[0]) + first(words[1]) : Array.from(words[0] || '?').slice(0, 2).join('');
    return s.toUpperCase();
  }

  /** "weekly limit" → "Weekly limit" @param {string} s */
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  /** The same name, case and surrounding spaces ignored. @param {string} a @param {string} b */
  const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

  /** Status of an account: its words, its colour class, and what the status chip of the account in use says. */
  const HEALTH = {
    ready: { tone: '', text: 'Ready', chip: 'In use' },
    limited: { tone: 'warn', text: 'Limited', chip: 'Out of usage' },
    rejected: { tone: 'err', text: 'Token rejected', chip: 'Token rejected' },
    disabled: { tone: 'muted', text: 'Off', chip: 'Turned off' },
  };

  const REJECTED = 'Claude Code rejected this token. Update it from the ⋯ menu.';

  /** Short labels for the small usage bars in the list. */
  const SHORT = { five_hour: '5h', seven_day: '7d', seven_day_opus: 'Opus', seven_day_sonnet: 'Sonnet' };

  /** @param {number} p 0–100 */
  const level = (p) => (p >= 90 ? 'high' : p >= 70 ? 'mid' : 'low');

  /** The thresholds in use: as the sliders have them while their popup is open. A state saved by an older build has none. */
  const thresholds = () => atDraft || (typeof state?.switchAt === 'object' && state.switchAt) || AT_DEFAULT;

  /**
   * The auto-switch threshold of a usage window, while auto-switch is on: only the plan's 5-hour and weekly windows have
   * one. Null otherwise, and at 100%, which waits for the usage limit (overWindow in core.ts).
   * @param {string} key @returns {number | null}
   */
  function thresholdOf(key) {
    if (!state?.autoSwitch || (key !== 'five_hour' && key !== 'seven_day')) return null;
    const at = thresholds()[key];
    return at < 100 ? at : null;
  }

  /** How full a window is: against its threshold where it has one (red from it, amber 10 points under it). @param {UsageWindow} w */
  function windowLevel(w) {
    const at = thresholdOf(w.key);
    if (at === null) return level(w.percent);
    return w.percent >= at ? 'high' : w.percent >= at - 10 ? 'mid' : 'low';
  }

  /**
   * The window of a ready account at its threshold or over it that resets last (overWindow in core.ts): auto-switch
   * leaves the account, or passes it over, until then. Null when there is none, or auto-switch is off.
   * @param {Card} a @returns {UsageWindow | null}
   */
  function overOf(a) {
    if (a.health !== 'ready') return null;
    /** @type {UsageWindow | null} */
    let over = null;
    let until = -Infinity;
    for (const w of a.usage?.windows || []) {
      const at = thresholdOf(w.key);
      if (at === null || w.percent < at) continue;
      const end = w.resetsAt ?? Date.now() + 5 * 3600_000;
      if (end > until) {
        over = w;
        until = end;
      }
    }
    return over;
  }

  /** @param {Card} a */
  function statusText(a) {
    if (a.health === 'limited' && a.limitedUntil) return `${a.limitLabel}, back in ${rel(a.limitedUntil - Date.now())}`;
    return HEALTH[a.health].text;
  }

  /** In use by its token, or through Claude Code's login it is linked to: Use has nothing to switch to. @param {Card} a */
  const inUse = (a) => a.current || !!a.loginActive;

  // ------------------------------------------------------------------ pieces

  /**
   * Initials on a neutral disc. The large one carries a status dot; in the list, only the account in use does, and
   * inUse is what its dot says on hover.
   * @param {{ label: string, health: Card['health'] }} a @param {boolean} [large] @param {string | null} [inUse]
   */
  function avatar(a, large, inUse) {
    return h(
      'span',
      { class: `avatar${large ? ' lg' : ''}`, 'aria-hidden': 'true' },
      initials(a.label),
      large || inUse ? h('span', { class: `avatar-dot ${HEALTH[a.health].tone}`, title: inUse || null }) : null,
    );
  }

  /** A countdown that updateClocks keeps current. @param {number} at @param {string} prefix */
  function countdown(at, prefix) {
    return h('span', { class: 'js-count', 'data-at': at, 'data-prefix': prefix, title: fullTime(at) });
  }

  /**
   * The limit Claude Code reported, with a countdown and how far along the wait is.
   * @param {{ limitedUntil?: number, limitLabel?: string, windowMs?: number | null }} a
   */
  function limitNote(a) {
    return h(
      'div',
      { class: 'limit', 'data-until': a.limitedUntil, 'data-window': a.windowMs || '', title: a.limitedUntil ? `Usage comes back ${clock(a.limitedUntil)}` : null },
      h('div', { class: 'limit-text' }, h('span', { class: 'limit-label', text: `${cap(a.limitLabel || 'usage limit')} reached` }), countdown(/** @type {number} */ (a.limitedUntil), 'back in ')),
      a.windowMs ? h('div', { class: 'bar bar-wait' }, h('div', { class: 'bar-fill' })) : null,
    );
  }

  /** @param {Usage | undefined} u */
  function usageProblem(u) {
    if (!u) return 'Checking usage…';
    // After a failed check the next one waits, longer after each failure in a row.
    if (u.retryAt) return `${u.error ? `${u.error}. ` : ''}Next check at ${clock(u.retryAt)}`;
    return u.error || '';
  }

  /** The usage window that shows this limit, so it can count down there instead of in a note of its own. @param {Card} a @param {Limit} lim */
  const limitWindow = (a, lim) => (lim.type ? a.usage?.windows.find((w) => w.key === lim.type) : undefined);

  /**
   * The usage of the account in use, two windows to a row (one alone on its row takes the whole width): each its name,
   * how much is used, a bar, and when it resets. A plan with one window only (Ultra: a weekly limit) shows it large,
   * beside its name and when it resets. The window whose limit was reached counts down to when usage comes back instead.
   * @param {Card} a @param {Limit | null} lim
   */
  function heroUsage(a, lim) {
    const u = a.usage;
    if (!u || !u.windows.length) return h('div', { class: 'usage-empty', text: usageProblem(u) || 'No usage data yet' });
    const read = u.fetchedAt ? `. Read at ${clock(u.fetchedAt)}` : '';
    /** @param {UsageWindow} w */
    const title = (w) => {
      const at = thresholdOf(w.key);
      return `${w.label}: ${Math.round(w.percent)}% used${w.resetsAt ? `, resets ${clock(w.resetsAt)}` : ''}${at !== null ? `. Auto-switch at ${at}%` : ''}${read}`;
    };
    /** Its bar, with a mark where auto-switch moves on (none at 100%: that is the limit). @param {UsageWindow} w @param {string} cls */
    const bar = (w, cls) => {
      const at = thresholdOf(w.key);
      return h(
        'div',
        { class: cls },
        h('div', { class: 'bar-fill', style: { '--p': `${w.percent}%` } }),
        at !== null && at < 100 ? h('span', { class: 'bar-at', 'data-win': w.key, style: { '--at': `${at}%` }, title: `Auto-switch at ${at}%` }) : null,
      );
    };
    if (u.windows.length === 1) {
      const w = u.windows[0];
      return h(
        'div',
        { class: `win-one lvl-${windowLevel(w)}`, title: title(w) },
        h(
          'div',
          { class: 'win-one-top' },
          h('span', { class: 'win-big' }, String(Math.round(w.percent)), h('span', { class: 'win-big-unit', text: '%' })),
          h('div', { class: 'win-one-side' }, h('span', { class: 'win-one-label', text: `${w.label} usage` }), winFoot(w, lim)),
        ),
        bar(w, 'bar bar-big'),
      );
    }
    return h(
      'div',
      { class: 'wins' },
      u.windows.map((w) =>
        h(
          'div',
          { class: `win lvl-${windowLevel(w)}`, title: title(w) },
          h('span', { class: 'win-label', text: w.label }),
          h('span', { class: 'win-value' }, String(Math.round(w.percent)), h('span', { class: 'win-unit', text: '%' })),
          bar(w, 'bar'),
          winFoot(w, lim),
        ),
      ),
    );
  }

  /**
   * When a window resets, as a time of day, or for the window whose limit was reached, how long until usage comes back.
   * @param {UsageWindow} w @param {Limit | null} lim
   */
  function winFoot(w, lim) {
    const back = lim && lim.type === w.key ? lim.until : 0;
    return h(
      'span',
      { class: `win-foot${back ? ' back' : ''}` },
      back ? countdown(back, 'Back in ') : w.resetsAt ? resetTime(w.resetsAt) : w.percent > 0 ? 'Reset time unknown' : 'Not started',
    );
  }

  /**
   * When a window resets, day and time: "Resets today 14:00", "Resets Sat, Jan 2, 10:29" (the line may break before the
   * time). Its tooltip, which updateClocks keeps current, says how long until then, and the full date.
   * @param {number} at
   */
  function resetTime(at) {
    const day = dayOf(at);
    return h(
      'span',
      { class: 'js-reset', 'data-at': at },
      'Resets ',
      h('span', { class: 'reset-day', text: day === 'today' ? 'today' : `${day},` }),
      ' ',
      h('span', { class: 'reset-time', text: hhmm(at) }),
    );
  }

  /**
   * One line under an account's name: its usage ("5h 62% · 7d 24%"), what keeps it from taking over, with a dot in the
   * colour of its status ("Over 95% · resets 14:00", "5-hour limit · back in 1h 12m"), or the switch to it under way.
   * @param {Card} a
   */
  function rowStatus(a) {
    if (switchingTo() === a.id) return h('div', { class: 'row-sub switching' }, icon('loader'), h('span', { class: 'row-sub-text', text: 'Switching…' }));
    /** @param {string} tone @param {string | null} title @param {...any} text */
    const dotted = (tone, title, ...text) =>
      h('div', { class: 'row-sub dotted', title }, h('span', { class: `row-dot ${tone}`, 'aria-hidden': 'true' }), h('span', { class: 'row-sub-text' }, ...text));
    if (a.health === 'limited' && a.limitedUntil) return dotted('warn', null, `${cap(a.limitLabel || 'limited')} · `, countdown(a.limitedUntil, 'back in '));
    if (a.health === 'rejected') return dotted('err', a.authError || REJECTED, 'Token rejected · update it from ⋯');
    if (a.health === 'disabled') return dotted('muted', null, 'Off');
    const u = a.usage;
    if (!u || !u.windows.length) return h('div', { class: 'row-sub', text: usageProblem(u) || 'Ready' });
    const over = overOf(a);
    if (over) {
      const at = thresholdOf(over.key);
      return dotted(
        'warn',
        `${over.label}: ${Math.round(over.percent)}% used, past the auto-switch threshold of ${at}%${over.resetsAt ? `. Resets ${clock(over.resetsAt)}` : ''}`,
        `Over ${at}%${over.resetsAt ? ` · resets ${clock(over.resetsAt)}` : ''}`,
      );
    }
    return h(
      'div',
      { class: 'row-sub' },
      u.windows.map((w, i) => [
        i ? h('span', { class: 'sep', 'aria-hidden': 'true', text: '·' }) : null,
        h('span', {
          class: `u lvl-${windowLevel(w)}`,
          title: `${w.label}: ${Math.round(w.percent)}% used${w.resetsAt ? `, resets ${clock(w.resetsAt)}` : ''}`,
          text: `${SHORT[w.key] || w.label} ${Math.round(w.percent)}%`,
        }),
      ]),
    );
  }

  function updateClocks() {
    const now = Date.now();
    for (const el of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.js-count'))) {
      const left = Number(el.dataset.at) - now;
      el.textContent = left > 0 ? `${el.dataset.prefix || ''}${rel(left)}` : 'any moment now';
    }
    for (const el of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.js-reset'))) {
      const left = Number(el.dataset.at) - now;
      el.title = left > 0 ? `Resets in ${rel(left)}: ${fullTime(Number(el.dataset.at))}` : 'Resets any moment now';
    }
    for (const m of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.limit'))) {
      const span = Number(m.dataset.window);
      const fill = /** @type {HTMLElement | null} */ (m.querySelector('.bar-fill'));
      if (fill && span) fill.style.setProperty('--p', `${Math.round(Math.min(1, Math.max(0, 1 - (Number(m.dataset.until) - now) / span)) * 100)}%`);
    }
  }

  /** @param {SignIn} si */
  function signInBanner(si) {
    return h(
      'section',
      { class: 'banner', role: 'status' },
      h(
        'div',
        { class: 'banner-head' },
        h('span', { class: 'loader', 'aria-hidden': 'true' }, icon('loader')),
        h(
          'div',
          { class: 'banner-text' },
          h('div', { class: 'banner-title', text: si.title }),
          h('div', {
            class: 'banner-desc',
            text: si.stage === 'starting' ? 'Getting the sign-in page ready…' : si.hint || 'Sign in to the account you want, then click Authorize.',
          }),
        ),
        h(
          'button',
          {
            class: 'icon-btn',
            'data-key': 'si-cancel',
            title: 'Cancel sign-in',
            'aria-label': 'Cancel sign-in',
            onClick: () => vscode.postMessage({ type: 'signIn', action: 'cancel' }),
          },
          icon('close'),
        ),
      ),
      si.url
        ? h(
            'div',
            { class: 'banner-actions' },
            h('button', { class: 'btn small primary', 'data-key': 'si-open', onClick: () => vscode.postMessage({ type: 'signIn', action: 'open' }) }, 'Open browser'),
            h(
              'button',
              {
                class: 'btn small secondary',
                'data-key': 'si-copy',
                onClick: (e) => {
                  vscode.postMessage({ type: 'signIn', action: 'copy' });
                  const b = /** @type {HTMLElement} */ (e.currentTarget);
                  b.textContent = 'Copied';
                  setTimeout(() => b.isConnected && (b.textContent = 'Copy link'), 1500);
                },
              },
              'Copy link',
            ),
          )
        : null,
    );
  }

  /** Sign-in while the list is still empty: takes the place of the empty state. @param {SignIn} si */
  function signInView(si) {
    return h(
      'section',
      { class: 'empty', role: 'status' },
      h('span', { class: 'loader lg', 'aria-hidden': 'true' }, icon('loader')),
      h(
        'div',
        { class: 'empty-text' },
        h('h2', { class: 'empty-title', text: si.title }),
        h('p', {
          class: 'empty-desc',
          text: si.stage === 'starting' ? 'Getting the sign-in page ready…' : si.hint || 'Sign in to the account you want to add, then click Authorize.',
        }),
      ),
      si.url
        ? h(
            'div',
            { class: 'empty-actions pair' },
            h('button', { class: 'btn primary', 'data-key': 'si-open', onClick: () => vscode.postMessage({ type: 'signIn', action: 'open' }) }, 'Open browser'),
            h(
              'button',
              {
                class: 'btn secondary',
                'data-key': 'si-copy',
                onClick: (e) => {
                  vscode.postMessage({ type: 'signIn', action: 'copy' });
                  const b = /** @type {HTMLElement} */ (e.currentTarget);
                  b.textContent = 'Copied';
                  setTimeout(() => b.isConnected && (b.textContent = 'Copy link'), 1500);
                },
              },
              'Copy link',
            ),
          )
        : null,
      si.url ? h('p', { class: 'empty-hint', text: 'Browser signed in to another account? Paste the link into a private window.' }) : null,
      h('button', { class: 'btn ghost', 'data-key': 'si-cancel', onClick: () => vscode.postMessage({ type: 'signIn', action: 'cancel' }) }, 'Cancel'),
    );
  }

  /**
   * The account in use: who it is, how new sessions get it, how much usage it has left, an account to switch to when it
   * ran out and auto-switch is off, and the auto-switch switch.
   * @param {State} s
   */
  function hero(s) {
    const cur = s.accounts.find((a) => a.current);
    if (!cur || !cur.login) tokenNote = null; // shown again the next time its token comes into use
    // Only the other accounts can take over: the one in use (or linked to the login in use) does not count.
    const others = s.accounts.filter((a) => !inUse(a));
    const out = cur ? cur.health === 'limited' : s.using === 'login' && !!s.loginLimit;
    return h(
      'section',
      { class: 'now', 'aria-label': 'Account in use' },
      cur ? accountHero(cur) : s.using === 'login' ? loginHero(s) : noAccountHero(),
      // Not while a switch is under way: the row of the account it goes to shows it.
      out && !s.autoSwitch && !switchingTo() ? suggestion(others) : null,
      h('div', { class: 'toggles' }, autoSwitch(s, others), s.telegram ? telegramRow(s.telegram) : null),
    );
  }

  // ------------------------------------------------------------------ Telegram

  /** @param {string} action @param {Record<string, string>} [extra] */
  function tg(action, extra) {
    vscode.postMessage({ type: 'telegram', action, ...extra });
  }

  /** @param {string} key */
  function focusKey(key) {
    /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="${CSS.escape(key)}"]`))?.focus();
  }

  /** What each thing Telegram remote needs is called. */
  const NEED_NAMES = { claude: 'Claude Code', bun: 'Bun', plugin: 'Telegram plugin' };

  /**
   * What the Telegram row says under its name, in which colour, and whether a loader goes before it (Claude works on a
   * message from Telegram, or another bot is being put in use).
   * @param {Telegram} t @returns {{ text: string, tone: ''|'accent'|'warn'|'err', spin?: boolean }}
   */
  function tgStatus(t) {
    if (tgSwitching) return { text: 'Switching…', tone: 'accent', spin: true };
    if (t.state === 'off') {
      if (t.bots?.length) return { text: 'No bot in use', tone: '' };
      const p = t.prep;
      if (p?.stage === 'checking') return { text: 'Checking this computer…', tone: 'accent' };
      if (p?.stage === 'ready') return { text: 'Almost ready', tone: '' };
      if (p?.stage === 'installing' && p.installing) return { text: `Installing ${NEED_NAMES[p.installing]}…`, tone: 'accent', spin: true };
      const lack = p?.needs.find((n) => !n.ok);
      if (lack) return { text: lack.what === 'plugin' ? 'Needs the Telegram plugin' : `Needs ${NEED_NAMES[lack.what]}`, tone: 'warn' };
      return { text: 'Prompts from your phone', tone: '' };
    }
    if (t.warn === 'rejected') return { text: 'Token rejected', tone: 'err' };
    if (t.warn === 'failed') return { text: 'Stopped with an error', tone: 'err' };
    if (t.warn === 'nobodyAllowed') return { text: 'No one allowed yet', tone: 'warn' };
    if (t.warn === 'otherSession') return { text: 'Runs in another window', tone: 'warn' };
    if (t.state !== 'running') return { text: 'Paused', tone: '' };
    if (t.activity === 'working') return { text: 'Running a prompt…', tone: 'accent', spin: true };
    if (t.activity === 'replied') return { text: `@${t.bot} · replied just now`, tone: '' };
    return { text: `@${t.bot}`, tone: '' };
  }

  /** A switch on the Telegram row. @param {boolean} on @param {string} label @param {() => void} run */
  function tgSwitch(on, label, run) {
    const knob = moving('tg-switch', on, 180);
    return h(
      'button',
      {
        class: `switch${knob ? ' moving' : ''}`,
        style: knob,
        role: 'switch',
        'aria-checked': String(on),
        'aria-label': label,
        'data-key': 'tg-switch',
        onClick: (/** @type {MouseEvent} */ e) => {
          /** @type {HTMLElement} */ (e.currentTarget).setAttribute('aria-checked', String(!on));
          moved('tg-switch', !on);
          run();
        },
      },
      h('span', { class: 'knob' }),
    );
  }

  /**
   * A button on the Telegram row, for what needs doing first. It fades in when it takes the place of another.
   * @param {string} label @param {string} title @param {() => void} run
   */
  function tgButton(label, title, run) {
    const mv = moving('tg-fix', label, 200);
    return h('button', { class: `btn secondary small${mv ? ' in' : ''}`, style: mv, 'data-key': 'tg-fix', title, onClick: run }, label);
  }

  /**
   * What the Telegram row has on its right: the switch that runs the session, or a button for what needs doing first.
   * With no bot yet, as in the design, a switch: turned on, it looks for what this computer lacks and lists it, or asks
   * for the bot token when nothing is missing.
   * @param {Telegram} t
   */
  function tgControls(t) {
    if (t.state !== 'off') {
      if (t.warn === 'rejected') return tgButton('New token', 'Telegram no longer accepts the bot token: paste a new one', () => tg('setup'));
      if (t.warn === 'failed') return tgButton('Show', 'Show the terminal, with why the session stopped', () => tg('show'));
      if (t.warn === 'nobodyAllowed') return tgButton('Allow', `Let someone message @${t.bot}`, () => tg('addPerson'));
      return tgSwitch(t.state === 'running', 'Telegram remote: run the Claude session the bot talks to', () => tg('toggle'));
    }
    if (t.bots?.length) return tgButton('Choose', 'Choose a saved bot to use', () => (tgMenu ? closeTgMenu() : openTgMenu()));
    const p = t.prep;
    if (p) {
      return [
        // Turned off, it is Cancel: an install under way stops.
        tgSwitch(true, 'Telegram remote', () => tg('unprepare')),
        p.stage === 'ready' ? tgButton('Add token', 'Paste the token of your bot from @BotFather', () => tg('setup')) : null,
      ];
    }
    return tgSwitch(false, 'Telegram remote: set it up on this computer, then connect a bot', () => tg('prepare'));
  }

  /**
   * Telegram remote, under auto-switch: what it is doing, which opens the bot menu, and the switch that runs its session
   * or a button for what needs doing first. With no bot yet, the box under it lists what this computer lacks.
   * @param {Telegram} t
   */
  function telegramRow(t) {
    const st = tgStatus(t);
    const bots = t.bots || [];
    const open = tgMenu && bots.length > 0;
    // The status fades in when it changes; the chevron turns, and the menu pops, as the menu opens or closes.
    const textMove = moving('tg-status', st.text, 220);
    const menuMove = moving('tg-menu', open, 180);
    const text = h(
      'span',
      { class: `tg-status${textMove ? ' in' : ''}`, style: textMove, role: 'status' },
      st.spin ? h('span', { class: 'loader xs', 'aria-hidden': 'true' }, icon('loader')) : null,
      h('span', { class: 'auto-desc', text: st.text }),
    );
    return [
      h(
        'div',
        { class: 'auto tg' },
        h(
          'div',
          { class: 'auto-text' },
          h('div', { class: 'auto-title', text: 'Telegram' }),
          bots.length
            ? h(
                'button',
                {
                  class: `auto-sub tg-sub tg-pick ${st.tone}${menuMove ? ' turn' : ''}`,
                  style: menuMove,
                  'data-key': 'tg-pick',
                  title: 'Choose, add or remove bots',
                  'aria-haspopup': 'menu',
                  'aria-expanded': String(tgMenu),
                  'aria-label': `Telegram bots. ${st.text}`,
                  onClick: () => (tgMenu ? closeTgMenu() : openTgMenu()),
                },
                text,
                icon('chevronDown'),
              )
            : h('div', { class: `auto-sub tg-sub ${st.tone}` }, text),
        ),
        tgControls(t),
        open ? botMenu(bots, menuMove) : null,
      ),
      prepBox(t.prep),
    ];
  }

  function openTgMenu() {
    saveAt();
    atDraft = null;
    tgMenu = true;
    tgAskRemove = null;
    render();
    /** @type {HTMLElement | null} */ (document.querySelector('.tg-menu .tg-mi.on:not([disabled])') || document.querySelector('.tg-menu .tg-mi:not([disabled])'))?.focus();
  }

  /** @param {boolean} [refocus] focus goes back to what opens the menu */
  function closeTgMenu(refocus = true) {
    if (!tgMenu) return;
    tgMenu = false;
    tgAskRemove = null;
    render();
    if (refocus) focusKey('tg-pick');
  }

  /** Closes the bot menu on a press outside it, without a redraw that would swallow the click: the menu fades out. */
  function dropTgMenu() {
    if (!tgMenu) return;
    tgMenu = false;
    tgAskRemove = null;
    const was = pin(app.querySelector('.tg-menu'));
    if (was) {
      was.el.remove();
      fadeOut(was.el, was.place);
    }
    const pick = app.querySelector('[data-key="tg-pick"]');
    pick?.setAttribute('aria-expanded', 'false');
    // The chevron turns back now; the next redraw goes on with it.
    moved('tg-menu', false);
    pick?.classList.add('turn');
    /** @type {HTMLElement | null} */ (pick)?.style.setProperty('--t', '0ms');
  }

  /** Arrow keys move through the bots and Add a bot; Escape, and Tab outside a Remove? row, close the menu. @param {KeyboardEvent} e */
  function tgMenuKey(e) {
    const asking = e.target instanceof Element && !!e.target.closest('.tg-ask');
    if (e.key === 'Escape' || (e.key === 'Tab' && !asking)) {
      e.preventDefault();
      closeTgMenu();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const items = /** @type {HTMLElement[]} */ (Array.from(/** @type {HTMLElement} */ (e.currentTarget).querySelectorAll('.tg-mi:not([disabled])')));
    const i = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    const n = items.length;
    items[e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n]?.focus();
  }

  /**
   * The saved bots, under the Telegram row: pick the one in use, remove one (asked in its row), or add one.
   * @param {TgBot[]} bots @param {Record<string, string> | null} mv the menu pops while it opens
   */
  function botMenu(bots, mv) {
    const ask = moving('tg-ask', tgAskRemove, 200);
    return h(
      'div',
      { class: `tg-menu${mv ? ' in' : ''}`, style: mv, role: 'menu', 'aria-label': 'Telegram bots', onKeydown: tgMenuKey },
      bots.map((b) => (tgAskRemove === b.id ? removeRow(b, ask) : botItem(b))),
      h('div', { class: 'menu-sep', role: 'separator' }),
      h(
        'button',
        {
          class: 'tg-mi tg-add',
          role: 'menuitem',
          'data-key': 'tg-add-bot',
          onClick: () => {
            closeTgMenu(false);
            tg('setup');
          },
        },
        icon('plus'),
        'Add a bot',
      ),
    );
  }

  /** A saved bot in the menu: a check on the one in use; a rejected token cannot be used. @param {TgBot} b */
  function botItem(b) {
    const at = `@${b.username}`;
    const note = b.rejected ? { text: 'Token rejected', tone: 'err' } : b.allowed ? null : { text: 'No one allowed', tone: 'warn' };
    return h(
      'div',
      { class: 'tg-mrow' },
      h(
        'button',
        {
          class: `tg-mi${b.active ? ' on' : ''}`,
          role: 'menuitemradio',
          'aria-checked': String(b.active),
          'data-key': `tg-bot:${b.id}`,
          title: b.rejected ? `Telegram no longer accepts the token of ${at}` : b.active ? `${at} is in use` : `Use ${at}${b.name ? ` (${b.name})` : ''}`,
          disabled: b.rejected || (!!tgSwitching && !b.active),
          onClick: () => {
            closeTgMenu();
            if (!b.active) useBot(b.id);
          },
        },
        h('span', { class: 'tg-mi-name', text: at }),
        note ? h('span', { class: `tg-mi-note ${note.tone}`, text: note.text }) : null,
        h('span', { class: 'tg-mi-check', 'aria-hidden': 'true' }, icon('check')),
      ),
      h(
        'button',
        {
          class: 'tg-rm',
          'data-key': `tg-rm:${b.id}`,
          title: `Remove ${at}`,
          'aria-label': `Remove ${at}`,
          onClick: () => {
            tgAskRemove = b.id;
            render();
            focusKey('tg-rm-cancel');
          },
        },
        icon('trash'),
      ),
    );
  }

  /** Remove a bot? asked in its row of the menu, which fades in. @param {TgBot} b @param {Record<string, string> | null} mv */
  function removeRow(b, mv) {
    const at = `@${b.username}`;
    return h(
      'div',
      {
        class: `tg-mrow tg-ask${mv ? ' in' : ''}`,
        style: mv,
        role: 'group',
        'aria-label': `Remove ${at}?`,
        title: b.active ? 'Telegram remote turns off until you pick another bot.' : 'Its token is deleted from this computer.',
      },
      h('span', { class: 'tg-ask-text', text: `Remove ${at}?` }),
      h(
        'button',
        {
          class: 'btn small secondary',
          'data-key': 'tg-rm-cancel',
          onClick: () => {
            tgAskRemove = null;
            render();
            focusKey(`tg-rm:${b.id}`);
          },
        },
        'Cancel',
      ),
      h(
        'button',
        {
          class: 'btn small danger',
          'data-key': 'tg-rm-ok',
          onClick: () => {
            tgAskRemove = null;
            tg('removeBot', { id: b.id });
            render();
            focusKey('tg-add-bot');
          },
        },
        'Remove',
      ),
    );
  }

  /** Puts a saved bot in use: the row says Switching… until it is. @param {string} id */
  function useBot(id) {
    tgSwitching = id;
    clearTimeout(tgSwitchTimer);
    tgSwitchTimer = setTimeout(() => {
      tgSwitching = null;
      render();
    }, 20000);
    tg('useBot', { id });
    render();
  }

  /**
   * What this computer lacks for Telegram remote, under the row while its switch is on: each thing and whether it is
   * there, and a button that installs what is missing.
   * @param {TgPrep | undefined} p
   */
  function prepBox(p) {
    const shown = !!p && (p.stage === 'needs' || p.stage === 'installing');
    // It opens out under the row; each thing's mark and state fade in as they change; so does an error.
    const mv = moving('tg-prep', shown, 280);
    if (!p || !shown) return null;
    const busy = p.stage === 'installing';
    const left = p.needs.filter((n) => !n.ok).length;
    const err = moving('tg-prep-error', p.error || '', 220);
    return h(
      'div',
      { class: `tg-prep${mv ? ' in' : ''}`, style: mv },
      h('p', { class: 'tg-prep-lead', text: 'Telegram needs these installed:' }),
      h(
        'ul',
        { class: 'tg-needs' },
        p.needs.map((n) => {
          const now = busy && p.installing === n.what;
          const [state, tone] = n.ok ? ['Installed', 'ok'] : now ? ['Installing…', 'busy'] : ['Missing', 'warn'];
          const change = moving(`tg-need:${n.what}`, state, 220);
          return h(
            'li',
            { class: `tg-need ${tone}${change ? ' in' : ''}`, style: change },
            h(
              'span',
              { class: 'tg-need-mark', 'aria-hidden': 'true' },
              n.ok ? icon('check') : now ? h('span', { class: 'loader xs' }, icon('loader')) : h('span', { class: 'tg-ring' }),
            ),
            h('span', { class: 'tg-need-name', text: NEED_NAMES[n.what] }),
            h('span', { class: 'tg-need-state', text: state }),
          );
        }),
      ),
      p.error ? h('p', { class: `tg-error${err ? ' in' : ''}`, style: err, role: 'alert', text: p.error }) : null,
      h(
        'div',
        { class: 'tg-prep-actions' },
        // Cancel closes the box and turns the switch off; an install under way stops.
        h(
          'button',
          {
            class: 'btn secondary',
            'data-key': 'tg-prep-cancel',
            title: busy ? 'Stop installing, and turn Telegram remote off' : 'Turn Telegram remote off',
            onClick: () => {
              moved('tg-switch', false);
              tg('unprepare');
            },
          },
          'Cancel',
        ),
        h(
          'button',
          { class: 'btn primary', 'data-key': 'tg-install', disabled: busy, 'aria-busy': busy ? 'true' : null, onClick: () => tg('install') },
          busy ? [h('span', { class: 'loader xs', 'aria-hidden': 'true' }, icon('loader')), 'Installing…'] : p.error ? 'Try again' : `Install (${left})`,
        ),
      ),
    );
  }

  /** Which step of set-up the popup shows: its content fades in when the step changes. @param {TgSetup | undefined} su */
  function tgStep(su) {
    if (!su) return null;
    const step = su.stage === 'token' || su.stage === 'checking' ? 'token' : su.stage === 'confirm' ? 'confirm' : 'wait';
    return su.more ? `${step}+` : step;
  }

  /**
   * Set-up, in a popup over the view: the bot token, then a message to the bot and who sent it.
   * @param {TgSetup} su @param {Record<string, string> | null} open it pops while it opens
   * @param {Record<string, string> | null} step its content fades in while it moves to another step
   */
  function tgDialog(su, open, step) {
    return h(
      'div',
      { class: `overlay${open ? ' in' : ''}`, style: open },
      h(
        'div',
        {
          class: `dialog${step && !open ? ' step' : ''}`,
          style: open ? null : step,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'tg-dlg-title',
          onKeydown: dialogKey,
        },
        su.stage === 'token' || su.stage === 'checking' ? tokenDialog(su) : allowDialog(su),
      ),
    );
  }

  /** Escape cancels set-up; Tab stays in the popup. @param {KeyboardEvent} e */
  function dialogKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      tg('cancel');
      return;
    }
    if (e.key !== 'Tab') return;
    const all = /** @type {HTMLElement[]} */ (Array.from(/** @type {HTMLElement} */ (e.currentTarget).querySelectorAll('button:not([disabled]), input:not([disabled])')));
    if (!all.length) return;
    const edge = e.shiftKey ? all[0] : all[all.length - 1];
    if (document.activeElement === edge) {
      e.preventDefault();
      (e.shiftKey ? all[all.length - 1] : all[0]).focus();
    }
  }

  /** @param {string} title @param {...any} desc */
  function dialogHead(title, ...desc) {
    return h('div', { class: 'dialog-head' }, h('h2', { class: 'dialog-title', id: 'tg-dlg-title', text: title }), h('p', { class: 'dialog-desc' }, ...desc));
  }

  /** The bot token, from @BotFather. Next checks it with Telegram. @param {TgSetup} su */
  function tokenDialog(su) {
    const checking = su.stage === 'checking';
    const problem = tgBadToken ? BAD_TOKEN : su.error;
    // A new problem shakes the field once, and its line fades in.
    const err = moving('tg-token-error', problem || '', 360);
    const next = () => {
      const v = tgToken.trim();
      if (!v) return focusKey('tg-token');
      if (!BOT_TOKEN.test(v)) {
        tgBadToken = true;
        render();
        return;
      }
      tg('token', { token: v });
    };
    return [
      dialogHead(
        'Control Claude Code from Telegram',
        'Message your own bot from your phone. Each message runs as a prompt in Claude Code on this computer, on the account in use.',
      ),
      h(
        'ol',
        { class: 'tg-steps' },
        h(
          'li',
          null,
          h('span', { class: 'tg-num', text: '1' }),
          h(
            'span',
            null,
            'In Telegram, open ',
            h('button', { class: 'inline-link', 'data-key': 'tg-botfather', onClick: () => tg('botFather') }, '@BotFather'),
            ' and send ',
            h('code', { text: '/newbot' }),
            '.',
          ),
        ),
        h('li', null, h('span', { class: 'tg-num', text: '2' }), h('span', { text: 'Copy the token it replies with and paste it here.' })),
      ),
      h(
        'div',
        { class: 'tg-fieldset' },
        h('label', { class: 'tg-label', for: 'tg-token', text: 'Bot token' }),
        h(
          'div',
          { class: `tg-field${problem ? ' bad' : ''}${problem && err ? ' shake' : ''}`, style: problem ? err : null },
          h('input', {
            id: 'tg-token',
            class: 'mono',
            type: 'password',
            value: tgToken,
            placeholder: '123456789:AAH…',
            autocomplete: 'off',
            spellcheck: 'false',
            disabled: checking,
            'aria-invalid': String(!!problem),
            'aria-describedby': problem ? 'tg-token-error' : null,
            'data-key': 'tg-token',
            'data-autofocus': true,
            onInput: (/** @type {InputEvent} */ e) => {
              tgToken = /** @type {HTMLInputElement} */ (e.currentTarget).value;
              if (tgBadToken) {
                tgBadToken = false;
                render();
              }
            },
            onKeydown: (/** @type {KeyboardEvent} */ e) => e.key === 'Enter' && next(),
          }),
          h('button', { class: 'btn small secondary', 'data-key': 'tg-paste', disabled: checking, onClick: () => tg('paste') }, 'Paste'),
        ),
        problem ? h('span', { class: `tg-error${err ? ' in' : ''}`, style: err, id: 'tg-token-error', role: 'alert', text: problem }) : null,
        su.saved && !checking
          ? h('button', { class: 'inline-link tg-saved', 'data-key': 'tg-saved', onClick: () => tg('useSaved') }, 'Use the token saved for the plugin')
          : null,
        h('p', { class: 'tg-note' }, icon('lock'), h('span', { text: 'The token stays on this computer. Only Telegram accounts you allow can send prompts.' })),
      ),
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { class: 'btn secondary', 'data-key': 'tg-cancel', onClick: () => tg('cancel') }, 'Cancel'),
        h(
          'button',
          { class: 'btn primary', 'data-key': 'tg-next', disabled: checking, 'aria-busy': checking ? 'true' : null, onClick: next },
          checking ? [h('span', { class: 'loader xs', 'aria-hidden': 'true' }, icon('loader')), su.checking === 'plugin' ? 'Installing plugin…' : 'Checking…'] : 'Next',
        ),
      ),
    ];
  }

  /** A message to the bot from the account to allow, then who sent it, to allow it or not. @param {TgSetup} su */
  function allowDialog(su) {
    const at = `@${su.bot?.username || ''}`;
    const more = !!su.more;
    const p = su.stage === 'confirm' ? su.person : undefined;
    return [
      dialogHead(
        more ? 'Allow another Telegram account' : 'Allow your Telegram account',
        more ? 'Ask them to open ' : 'Open ',
        h('button', { class: 'inline-link strong', 'data-key': 'tg-open-bot', title: `Open ${at} in Telegram`, onClick: () => tg('openBot') }, at),
        ' in Telegram and send it any message. Only allowed accounts can send prompts.',
      ),
      p ? pairing(p, more) : waiting(su, more),
    ];
  }

  /** @param {TgSetup} su @param {boolean} more */
  function waiting(su, more) {
    const again = (/** @type {string} */ label) => h('button', { class: 'btn small secondary', 'data-key': 'tg-retry', onClick: () => tg('wait') }, label);
    // Waiting, given up, or failed: the box fades in when that changes.
    const mv = moving('tg-wait', su.error ? `error:${su.error}` : su.expired ? 'expired' : 'waiting', 220);
    const cls = (/** @type {string} */ c) => `${c}${mv ? ' in' : ''}`;
    return [
      su.error
        ? h('div', { class: cls('tg-wait err'), style: mv }, h('span', { class: 'tg-wait-text', role: 'alert', text: su.error }), again('Try again'))
        : su.expired
          ? h('div', { class: cls('tg-wait'), style: mv, role: 'status' }, h('span', { class: 'tg-wait-text', text: 'No message came in 10 minutes.' }), again('Wait again'))
          : h(
              'div',
              { class: cls('tg-wait'), style: mv, role: 'status' },
              h('span', { class: 'loader', 'aria-hidden': 'true' }, icon('loader')),
              h('span', { class: 'tg-wait-text', text: more ? 'Waiting for their message…' : 'Waiting for your message…' }),
            ),
      h('button', { class: 'btn secondary wide', 'data-key': 'tg-cancel', onClick: () => tg('cancel') }, 'Cancel'),
    ];
  }

  /**
   * Who messaged the bot: Allow lets them message it, Deny waits for another message.
   * @param {NonNullable<TgSetup['person']>} p @param {boolean} more
   */
  function pairing(p, more) {
    return [
      h(
        'div',
        { class: 'tg-card', title: p.text ? `Sent “${p.text.length > 80 ? `${p.text.slice(0, 79)}…` : p.text}”` : null },
        h(
          'div',
          { class: 'tg-who' },
          h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(p.name)),
          h(
            'div',
            { class: 'tg-who-text' },
            h('span', { class: 'tg-who-name', text: p.name }),
            h('span', { class: 'tg-who-sub', text: `${p.username ? `@${p.username}` : `ID ${p.id}`} · ${since(p.at)}` }),
          ),
        ),
      ),
      h('p', { class: 'dialog-desc', text: `Allow it only if this is ${more ? 'them' : 'you'}: this account can then send Claude Code work to do on this computer.` }),
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { class: 'btn secondary', 'data-key': 'tg-notme', title: 'Not this account: wait for another message', onClick: () => tg('notMe') }, 'Deny'),
        h('button', { class: 'btn primary', 'data-key': 'tg-allow', 'data-autofocus': true, onClick: () => tg('allow') }, 'Allow'),
      ),
    ];
  }

  /** "3d ago". @param {number} at */
  function since(at) {
    const m = Math.max(0, Math.round((Date.now() - at) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const hrs = Math.round(m / 60);
    return hrs < 24 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
  }

  /**
   * Who is in use: initials, a name and a line under it, then chips saying how it is used.
   * @param {{ label: string, health: Card['health'] }} a @param {string} name @param {string} sub @param {string} title
   * @param {HTMLElement[]} chips
   */
  function identity(a, name, sub, title, chips) {
    return h(
      'div',
      { class: 'now-id' },
      h(
        'div',
        { class: 'now-head' },
        avatar(a, true),
        h('div', { class: 'now-text' }, h('div', { class: 'now-name', title, text: name }), sub ? h('div', { class: 'now-sub', text: sub }) : null),
      ),
      h('div', { class: 'chips' }, chips),
    );
  }

  /** "● In use", or what keeps the account in use from working. @param {Card['health']} health */
  function statusChip(health) {
    const tone = HEALTH[health].tone;
    return h('span', { class: `chip ${tone}` }, h('span', { class: `chip-dot ${tone}`, 'aria-hidden': 'true' }), HEALTH[health].chip);
  }

  /** How new sessions get the account in use: its token, or Claude Code's own login. @param {boolean} login */
  function viaChip(login) {
    return h(
      'span',
      { class: 'chip', title: login ? "New sessions use Claude Code's own login (/login)." : "New sessions get this account's token." },
      icon('prompt'),
      login ? 'via /login' : 'via token',
    );
  }

  /**
   * The plan, when it is Ultra: its only usage limit is weekly, which the chip explains. Other plans show none.
   * @param {string | null | undefined} plan
   */
  function planChip(plan) {
    if (!plan || !/ultra/i.test(plan)) return null;
    return h('span', { class: 'chip', title: 'Claude Ultra plan: one weekly usage limit, no 5-hour limit.' }, 'Ultra');
  }

  /**
   * Whether Remote Control works: only through Claude Code's own login. Off, it is a button that switches to the login,
   * unless canSwitch is false.
   * @param {boolean} on @param {boolean} [canSwitch]
   */
  function remoteChip(on, canSwitch = true) {
    const text = (/** @type {string} */ t) => h('span', { class: 'chip-text', text: t });
    if (on) {
      return h(
        'span',
        { class: 'chip ok chip-remote', title: "Remote ready: new sessions can be controlled with Remote Control, as they use Claude Code's own login." },
        icon('remote'),
        text('Remote ready'),
      );
    }
    if (!canSwitch) {
      return h('span', { class: 'chip chip-remote', title: 'Remote Control does not work: nobody is signed in to Claude Code.' }, icon('remoteOff'), text('Remote off'));
    }
    const to = switchingTo();
    const toLogin = to !== null && (to === '/login' || state?.accounts.some((a) => a.id === to && a.login) === true);
    return h(
      'button',
      {
        class: `chip chip-btn chip-remote${toLogin ? ' is-switching' : ''}`,
        'data-key': 'use-login',
        title: toLogin
          ? "Switching to Claude Code's own login…"
          : 'Remote Control does not work with account tokens. Click to use the account you signed in to with /login instead.',
        'aria-label': toLogin ? "Switching to Claude Code's own login" : 'Remote Control is off. Use Claude Code login instead',
        'aria-busy': toLogin ? 'true' : null,
        disabled: to !== null,
        onClick: () => send('useLogin'),
      },
      toLogin ? [icon('loader'), text('Switching…')] : [icon('remoteOff'), text('Remote off')],
    );
  }

  /** An account from the list in use, through its token. @param {Card} cur */
  function accountHero(cur) {
    /** @type {Limit | null} */
    const lim = cur.health === 'limited' && cur.limitedUntil ? { type: cur.limitType, until: cur.limitedUntil } : null;
    const email = cur.usageEmail && !sameName(cur.usageEmail, cur.label) ? cur.usageEmail : '';
    return [
      identity(cur, cur.label, email || `Token ${cur.tokenHint}`, `${cur.label}  ·  ${cur.tokenHint}`, [statusChip(cur.health), viaChip(false), planChip(cur.plan), remoteChip(false)]),
      // A limit no usage window shows gets a note of its own; otherwise that window counts down.
      lim && !limitWindow(cur, lim) ? limitNote(cur) : null,
      cur.health === 'rejected' ? h('div', { class: 'now-note', text: cur.authError || REJECTED }) : null,
      // The /login account on its token: the same account, but Remote Control works only through the login.
      cur.login ? tokenInUseNote(cur.id) : null,
      heroUsage(cur, lim),
    ];
  }

  /** New sessions use a token that is not in the list. */
  function noAccountHero() {
    return h(
      'div',
      { class: 'now-id' },
      h(
        'div',
        { class: 'now-text' },
        h('div', { class: 'now-name', text: 'No account in use' }),
        h('div', { class: 'now-hint', text: 'Claude Code is not using any account from this list. Pick one below.' }),
      ),
      h('div', { class: 'chips' }, remoteChip(false)),
    );
  }

  /**
   * The account in use is out of usage and auto-switch is off: the first other account with usage left, to switch to.
   * @param {Card[]} others
   */
  function suggestion(others) {
    const next = others.find((a) => a.health === 'ready' && !(a.usage?.windows || []).some((w) => w.percent >= 100));
    if (!next) return null;
    return h(
      'div',
      { class: 'suggest' },
      h('span', { class: 'suggest-text' }, h('strong', { text: next.label }), ' still has usage left'),
      h(
        'button',
        {
          class: 'btn primary',
          'data-key': 'suggest:' + next.id,
          title: `Use ${next.label} in Claude Code`,
          onClick: () => send('use', next.id),
        },
        'Switch',
      ),
    );
  }

  /**
   * The /login account on its token: shown for a few seconds after it comes into use, then it fades out.
   * @param {string} id
   */
  function tokenInUseNote(id) {
    if (!tokenNote || tokenNote.id !== id) {
      const note = (tokenNote = { id, until: Date.now() + TOKEN_NOTE_MS });
      setTimeout(() => {
        const el = tokenNote === note ? document.querySelector('.token-note') : null;
        if (!el) return;
        el.classList.add('fading');
        setTimeout(() => el.remove(), 400);
      }, TOKEN_NOTE_MS);
    }
    if (Date.now() >= tokenNote.until) return null;
    return h('div', {
      class: 'now-note token-note',
      text: 'Its token is in use, not /login, so Remote Control does not work. Click the struck-out Remote Control icon to use the login: it is the same account.',
    });
  }

  /**
   * Claude Code's own login in use, so Remote Control works. With a linked account (the same Claude account) it shows
   * that account and its usage.
   * @param {State} s
   */
  function loginHero(s) {
    const l = s.accounts.find((a) => a.login);
    const lim = s.loginLimit;
    /** @type {Limit | null} */
    const limit = lim ? { type: lim.type, until: lim.until } : null;
    const email = s.loginEmail || '';
    const name = s.loginName || '';
    const chips = [statusChip(lim ? 'limited' : 'ready'), viaChip(true), planChip(l?.plan ?? s.loginPlan), remoteChip(!s.loginSignedOut, false)];
    const note = s.loginSignedOut
      ? h('div', { class: 'now-note', text: 'Nobody is signed in to Claude Code. Run /login in a Claude chat.' })
      : lim && limit && !(l && limitWindow(l, limit))
        ? limitNote({ limitedUntil: lim.until, limitLabel: lim.label, windowMs: lim.windowMs })
        : null;
    if (l) {
      // Name and email of the login, leaving out what the label already says.
      const sub = [name, email].filter((x) => x && !sameName(x, l.label)).join(' · ');
      const title = [l.label, "Claude Code's own login (/login)", name, email].filter(Boolean).join('  ·  ');
      return [identity({ label: l.label, health: lim ? 'limited' : l.health }, l.label, sub || "Claude Code's login", title, chips), note, heroUsage(l, limit)];
    }
    const who = name || email;
    return [
      identity(
        { label: who || 'Claude', health: lim ? 'limited' : 'ready' },
        who || 'Claude Code login',
        name && email ? email : who ? "Claude Code's login" : '',
        [name, email].filter(Boolean).join('  ·  ') || "Claude Code's own login (/login)",
        chips,
      ),
      note,
      s.loginSignedOut
        ? null
        : h('div', {
            class: 'now-hint',
            text: email
              ? `Is it in the list too? Name it ${email}, or choose "This is my /login account" in its ⋯ menu.`
              : 'Is that account in the list too? Choose "This is my /login account" in its ⋯ menu.',
          }),
    ];
  }

  /**
   * How many of the other accounts could take over. Says "other": the account in use is not counted, and "1 of 1" with
   * two accounts in the list read as if one were missing.
   * @param {number} ready @param {number} n
   */
  function takeOver(ready, n) {
    if (!n) return 'No other account to switch to';
    if (n === 1) return ready ? 'Your other account is ready to take over' : 'Your other account cannot take over now';
    return `${ready} of ${n} other accounts ready to take over`;
  }

  /**
   * The auto-switch switch. The line under its name, after a dot for each account that could take over (coloured by its
   * status), says where auto-switch moves on, and opens the thresholds popup.
   * @param {State} s @param {Card[]} others
   */
  function autoSwitch(s, others) {
    const on = s.autoSwitch;
    const toggle = () => {
      moved('auto', !on);
      send(on ? 'autoSwitchOff' : 'autoSwitchOn');
    };
    const desc = atDesc(on);
    const descMove = moving('auto-desc', desc, 220);
    const knob = moving('auto', on, 180);
    // The chevron turns, and the popup pops, as it opens or closes.
    const popMove = moving('at-pop', !!atDraft, 180);
    return h(
      'div',
      { class: 'auto at' },
      h(
        'div',
        { class: 'auto-text' },
        h('div', { class: 'auto-title', onClick: toggle, text: 'Auto-switch' }),
        h(
          'button',
          {
            class: `auto-sub tg-pick at-pick${popMove ? ' turn' : ''}`,
            style: popMove,
            'data-key': 'at-pick',
            title: 'Choose when auto-switch moves on to the next account',
            'aria-haspopup': 'dialog',
            'aria-expanded': String(!!atDraft),
            'aria-label': `Auto-switch thresholds. ${desc}`,
            onClick: () => (atDraft ? closeAt() : openAt()),
          },
          others.length ? h('span', { class: 'backups', 'aria-hidden': 'true' }, others.map((a) => h('span', { class: `backup ${overOf(a) ? 'over' : a.health}` }))) : null,
          h('span', { class: `auto-desc${descMove ? ' in' : ''}`, style: descMove, text: desc }),
          icon('chevronDown'),
        ),
      ),
      // Before the switch, so Tab goes from the line that opens it into it.
      atDraft ? thresholdsPop(others, popMove) : null,
      h(
        'button',
        {
          class: `switch${knob ? ' moving' : ''}`,
          style: knob,
          role: 'switch',
          'aria-checked': String(on),
          'aria-label': 'Auto-switch to the next account at a threshold or a usage limit',
          'data-key': 'auto',
          onClick: (e) => {
            /** @type {HTMLElement} */ (e.currentTarget).setAttribute('aria-checked', String(!on));
            toggle();
          },
        },
        h('span', { class: 'knob' }),
      ),
    );
  }

  // ------------------------------------------------------------------ auto-switch thresholds

  /** Some window has a threshold under 100%: auto-switch can move on before the usage limit. @param {SwitchAt} at */
  const switchesEarly = (at) => at.five_hour < 100 || at.seven_day < 100;

  /** "Switch at 5h 95% · 7d 90%", "Switch at the usage limit", or with auto-switch off, that it asks first. @param {boolean} on */
  function atDesc(on) {
    const at = thresholds();
    if (!on) return 'Off · asks before switching';
    return switchesEarly(at) ? `Switch at 5h ${at.five_hour}% · 7d ${at.seven_day}%` : 'Switch at the usage limit';
  }

  /** How far along its track a slider from 50% to 100% is (one under 50% sits at its start). @param {number} p */
  const rangeFill = (p) => (Math.min(100, Math.max(50, p)) - 50) * 2;

  /** @param {SwitchAt} at */
  const isDefaultAt = (at) => at.five_hour === AT_DEFAULT.five_hour && at.seven_day === AT_DEFAULT.seven_day;

  /** "100%", or "95% / 90%" where the windows differ. @param {SwitchAt} at */
  const atPair = (at) => (at.five_hour === at.seven_day ? `${at.five_hour}%` : `${at.five_hour}% / ${at.seven_day}%`);

  /** What a slider is called. @param {'five_hour'|'seven_day'} key */
  const atLabel = (key) => AT_WINDOWS.find(([k]) => k === key)?.[1] || '';

  /** Under the sliders: how the thresholds work, and how many other accounts could take over now. @param {Card[]} others */
  function atNote(others) {
    const ready = others.filter((a) => a.health === 'ready' && !overOf(a)).length;
    const how = switchesEarly(thresholds())
      ? 'Whichever comes first. Accounts already past a threshold are skipped. 100% waits for the usage limit.'
      : 'At 100%, auto-switch waits for the usage limit.';
    return `${how} ${state?.autoSwitch ? `${takeOver(ready, others.length)}.` : 'Auto-switch is off.'}`;
  }

  /** A whole percent from 1 to 100 as typed ("85", "85%"), as parseSwitchAt in core.ts reads it; undefined otherwise. @param {string} text */
  function typedPercent(text) {
    const m = /^(\d{1,3})\s*%?$/.exec(text.trim());
    const p = m ? Number(m[1]) : NaN;
    return p >= 1 && p <= 100 ? p : undefined;
  }

  /**
   * The auto-switch thresholds, under Auto-switch: a slider for the 5-hour and one for the weekly usage, from 50% to
   * 100% by ones, so the thumb follows the pointer. They are saved as the popup closes (Done, Escape, a click outside it).
   * @param {Card[]} others @param {Record<string, string> | null} mv the popup pops while it opens
   */
  function thresholdsPop(others, mv) {
    const at = /** @type {SwitchAt} */ (atDraft);
    return h(
      'div',
      { class: `at-pop${mv ? ' in' : ''}`, style: mv, role: 'dialog', 'aria-label': 'Auto-switch thresholds', onKeydown: atKey, onFocusout: atFocusOut },
      h('div', { class: 'at-pop-title', text: 'Switch to the next account when' }),
      AT_WINDOWS.map(([key, label]) =>
        h(
          'div',
          { class: 'at-row' },
          h(
            'div',
            { class: 'at-row-head' },
            h('label', { class: 'at-label', for: `at-${key}`, text: label }),
            atTyping?.key === key ? atInput(key) : atValue(key, at[key]),
          ),
          h('input', {
            class: 'at-range',
            id: `at-${key}`,
            type: 'range',
            min: '50',
            max: '100',
            step: '1',
            value: String(at[key]),
            'data-key': `at:${key}`,
            'aria-valuetext': `${at[key]} percent`,
            style: { '--to': `${rangeFill(at[key])}%` },
            onPointerdown: () => (sliding = true),
            onInput: (/** @type {Event} */ e) => setDraft(key, Number(/** @type {HTMLInputElement} */ (e.currentTarget).value)),
            // Let go, or moved with the keys: the hero's bars and the rows follow.
            onChange: () => render(),
          }),
        ),
      ),
      h('div', { class: 'at-note', 'data-key': 'at-note', text: atNote(others) }),
      h(
        'div',
        { class: 'at-actions' },
        h(
          'button',
          { class: 'btn secondary small', 'data-key': 'at-reset', disabled: isDefaultAt(at), onClick: resetAt },
          `Reset to ${atPair(AT_DEFAULT)}`,
        ),
        h('button', { class: 'btn primary small', 'data-key': 'at-done', onClick: () => closeAt() }, 'Done'),
      ),
    );
  }

  /**
   * A slider moved: its figure, its track and the line under Auto-switch follow at once, in place, as a redraw would drop
   * the slider being dragged.
   * @param {'five_hour'|'seven_day'} key @param {number} p
   */
  function setDraft(key, p) {
    if (!atDraft || !Number.isFinite(p)) return;
    atDraft = { ...atDraft, [key]: p };
    const value = app.querySelector(`[data-key="at-value:${key}"]`);
    if (value?.firstChild) value.firstChild.textContent = String(p);
    value?.setAttribute('aria-label', atValueName(key, p));
    const range = /** @type {HTMLElement | null} */ (app.querySelector(`[data-key="at:${key}"]`));
    range?.style.setProperty('--to', `${rangeFill(p)}%`);
    range?.setAttribute('aria-valuetext', `${p} percent`);
    const desc = atDesc(!!state?.autoSwitch);
    moves.set('auto-desc', { value: desc, at: -Infinity }); // no fade-in at the next redraw: it changed under the finger
    const line = app.querySelector('.at-pick .auto-desc');
    if (line) line.textContent = desc;
    app.querySelector('[data-key="at-pick"]')?.setAttribute('aria-label', `Auto-switch thresholds. ${desc}`);
    const reset = /** @type {HTMLButtonElement | null} */ (app.querySelector('[data-key="at-reset"]'));
    if (reset) reset.disabled = isDefaultAt(atDraft);
    // The mark across the hero's bar follows the thumb (one that 100% took away comes back with the next redraw).
    for (const m of /** @type {NodeListOf<HTMLElement>} */ (app.querySelectorAll(`.bar-at[data-win="${key}"]`))) {
      m.style.setProperty('--at', `${p}%`);
      m.title = `Auto-switch at ${p}%`;
      m.hidden = p >= 100;
    }
  }

  /** What a screen reader says for a slider's figure. @param {'five_hour'|'seven_day'} key @param {number} p */
  const atValueName = (key, p) => `${atLabel(key)} ${p}%. Type a percent`;

  /**
   * A slider's figure. A click turns it into a box to type the percent in: any whole percent from 1 to 100, where the
   * slider starts at 50%.
   * @param {'five_hour'|'seven_day'} key @param {number} p
   */
  function atValue(key, p) {
    return h(
      'button',
      { class: 'at-value', 'data-key': `at-value:${key}`, title: 'Click to type a percent', 'aria-label': atValueName(key, p), onClick: () => startTyping(key) },
      String(p),
      h('span', { class: 'at-unit', text: '%' }),
    );
  }

  /**
   * The box a percent is typed in, where its figure was. Enter sets it, Escape keeps the figure as it was, leaving the
   * box sets it; something other than a whole percent from 1 to 100 is marked, and kept out.
   * @param {'five_hour'|'seven_day'} key
   */
  function atInput(key) {
    const text = atTyping?.text ?? '';
    const bad = !!text.trim() && typedPercent(text) === undefined;
    return h(
      'span',
      {
        class: `at-value typing${bad ? ' invalid' : ''}`,
        // A press on its % puts the caret in the box rather than taking the focus out of it.
        onMousedown: (/** @type {MouseEvent} */ e) => {
          const input = /** @type {HTMLElement} */ (e.currentTarget).querySelector('input');
          if (e.target === input) return;
          e.preventDefault();
          input?.focus();
        },
      },
      h('input', {
        class: 'at-input',
        type: 'text',
        inputmode: 'numeric',
        maxlength: '4',
        spellcheck: 'false',
        autocomplete: 'off',
        value: text,
        'data-key': `at-type:${key}`,
        title: 'A whole percent from 1 to 100. Enter sets it, Escape cancels.',
        'aria-label': `${atLabel(key)}, in percent from 1 to 100. Enter sets it, Escape cancels.`,
        'aria-invalid': bad ? 'true' : undefined,
        onInput: (/** @type {Event} */ e) => {
          if (!atTyping) return;
          const input = /** @type {HTMLInputElement} */ (e.currentTarget);
          atTyping.text = input.value;
          // Marked in place: a redraw would move the caret.
          const wrong = !!input.value.trim() && typedPercent(input.value) === undefined;
          input.parentElement?.classList.toggle('invalid', wrong);
          if (wrong) input.setAttribute('aria-invalid', 'true');
          else input.removeAttribute('aria-invalid');
        },
        onKeydown: (/** @type {KeyboardEvent} */ e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            endTyping(true, true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation(); // Escape again closes the popup
            endTyping(false, true);
          }
        },
        onBlur: () => {
          if (!rendering) endTyping(true, false);
        },
      }),
      h('span', { class: 'at-unit', text: '%' }),
    );
  }

  /** Turns a slider's figure into the box to type its percent in, holding the percent, selected. @param {'five_hour'|'seven_day'} key */
  function startTyping(key) {
    if (!atDraft) return;
    atTyping = { key, text: String(atDraft[key]) };
    render();
    const input = /** @type {HTMLInputElement | null} */ (app.querySelector(`[data-key="at-type:${key}"]`));
    input?.focus();
    input?.select();
  }

  /**
   * Ends typing a percent. save sets what is typed, if it is a whole percent from 1 to 100: Enter on something else keeps
   * the box open, marked. refocus (Enter, Escape) redraws, with focus on the figure, as the hero's bars and the rows follow
   * the percent. Otherwise focus is moving on: the figure comes back in place once it has left the box (the popup's
   * focusout still learns where it went), and the click that moved it still lands.
   * @param {boolean} save @param {boolean} refocus
   */
  function endTyping(save, refocus) {
    const t = atTyping;
    if (!t || !atDraft) return;
    const p = typedPercent(t.text);
    if (save && refocus && p === undefined && t.text.trim()) {
      const input = app.querySelector(`[data-key="at-type:${t.key}"]`);
      input?.parentElement?.classList.add('invalid');
      input?.setAttribute('aria-invalid', 'true');
      return;
    }
    atTyping = null;
    if (save && p !== undefined) {
      const range = /** @type {HTMLInputElement | null} */ (app.querySelector(`[data-key="at:${t.key}"]`));
      if (range) range.value = String(p);
      setDraft(t.key, p);
    }
    if (refocus) {
      render();
      focusKey(`at-value:${t.key}`);
      return;
    }
    setTimeout(() => {
      const box = app.querySelector(`[data-key="at-type:${t.key}"]`)?.parentElement;
      if (box && !atTyping && atDraft) box.replaceWith(atValue(t.key, atDraft[t.key]));
    });
  }

  function resetAt() {
    if (!atDraft) return;
    atTyping = null;
    atDraft = { ...AT_DEFAULT };
    render();
    // Reset is disabled now: Done takes the focus.
    if (!app.contains(document.activeElement)) focusKey('at-done');
  }

  /** Saves the thresholds the sliders have, with a percent being typed (as leaving its box would set it), if they changed. */
  function saveAt() {
    if (atTyping && atDraft) {
      const p = typedPercent(atTyping.text);
      if (p !== undefined) atDraft = { ...atDraft, [atTyping.key]: p };
    }
    atTyping = null;
    const d = atDraft;
    const s = state;
    if (!d || !s) return;
    const was = s.switchAt || AT_DEFAULT;
    if (d.five_hour === was.five_hour && d.seven_day === was.seven_day) return;
    s.switchAt = { ...d }; // shown at once; the extension confirms with the next state
    vscode.setState(s);
    vscode.postMessage({ type: 'switchAt', five_hour: d.five_hour, seven_day: d.seven_day });
  }

  function openAt() {
    tgMenu = false;
    tgAskRemove = null;
    atTyping = null;
    atDraft = { ...thresholds() };
    render();
    focusKey('at:five_hour');
  }

  /** Saves the thresholds and closes the popup. @param {boolean} [refocus] focus goes back to the line that opens it */
  function closeAt(refocus = true) {
    if (!atDraft) return;
    saveAt();
    atDraft = null;
    render();
    if (refocus) focusKey('at-pick');
  }

  /** Saves and closes on a press outside the popup, without a redraw that would swallow the click: the popup fades out. */
  function dropAt() {
    if (!atDraft) return;
    saveAt();
    atDraft = null;
    sliding = false;
    const was = pin(app.querySelector('.at-pop'));
    if (was) {
      was.el.remove();
      fadeOut(was.el, was.place);
    }
    const pick = app.querySelector('[data-key="at-pick"]');
    pick?.setAttribute('aria-expanded', 'false');
    moved('at-pop', false);
    pick?.classList.add('turn');
    /** @type {HTMLElement | null} */ (pick)?.style.setProperty('--t', '0ms');
  }

  /** Escape closes the popup. @param {KeyboardEvent} e */
  function atKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    closeAt();
  }

  /**
   * Tab out of the popup saves and closes it. Focus leaving the view is the window's blur, and a click outside is the
   * press handler's: each closes it there.
   * @param {FocusEvent} e
   */
  function atFocusOut(e) {
    if (rendering) return;
    const to = /** @type {Node | null} */ (e.relatedTarget);
    if (!to || /** @type {HTMLElement} */ (e.currentTarget).contains(to) || (to instanceof Element && to.closest('[data-key="at-pick"]'))) return;
    dropAt();
  }

  /** A slider let go: a state that came while it was dragged is drawn now. */
  function endSlide() {
    if (!sliding) return;
    sliding = false;
    if (renderLater) {
      renderLater = false;
      render();
    }
  }

  // ------------------------------------------------------------------ the last automatic switch

  /**
   * After an automatic switch: which account is in use now, and why the one before was left, until it is dismissed or
   * another switch is made. It sits above the footer, or at the bottom of the view while the list scrolls under it.
   * @param {SwitchNote} n @param {Record<string, string> | null} mv it rises while it comes in
   */
  function switchedNote(n, mv) {
    const p = n.percent !== undefined ? Math.round(n.percent) : null;
    const when = n.resetsAt ? ` · resets ${clock(n.resetsAt)}` : '';
    const body = n.why === 'early' && p !== null ? `${n.from} at ${p}%${when}` : n.why === 'limit' ? `${n.from} hit its ${n.limit || 'usage limit'}${when}` : `${n.from}${when}`;
    const title =
      `Switched to ${n.to} at ${clock(n.at)}. ` +
      (n.why === 'early' && p !== null
        ? `${n.from} had used ${p}% of its ${(n.windowLabel || 'plan').toLowerCase()} usage, past its auto-switch threshold.`
        : n.why === 'limit'
          ? `${n.from} hit its ${n.limit || 'usage limit'}.`
          : '');
    return h(
      'div',
      { class: `switched${mv ? ' in' : ''}`, style: mv, role: 'status', title },
      h('span', { class: 'switched-icon', 'aria-hidden': 'true' }, icon('swap')),
      h('div', { class: 'switched-text' }, h('div', { class: 'switched-title', text: `Switched to ${n.to}` }), h('div', { class: 'switched-body', text: body })),
      h('button', { class: 'icon-btn switched-close', 'data-key': 'switched-close', title: 'Dismiss', 'aria-label': 'Dismiss', onClick: dismissSwitched }, icon('close')),
    );
  }

  function dismissSwitched() {
    if (!state?.switched) return;
    state.switched = null; // gone at once; the extension confirms with the next state
    vscode.setState(state);
    vscode.postMessage({ type: 'dismissSwitched' });
    render();
    focusKey('add');
  }

  /** "Accounts 5 · Drag to reorder". Refresh usage is in the view's title bar. @param {State} s */
  function sectionHead(s) {
    return h(
      'div',
      { class: 'section-head' },
      h('span', { class: 'section-title', text: 'Accounts' }),
      h('span', { class: 'count', text: String(s.accounts.length) }),
      h('span', { class: 'grow' }),
      s.accounts.length > 1 ? h('span', { class: 'section-hint', text: 'Drag to reorder' }) : null,
    );
  }

  /**
   * One account in the list. The one in use is shaded, with its name in bold and a dot on its initials. While a switch
   * is under way, the line under the name of the account it goes to says so, and no row offers Use.
   * @param {Card} a @param {number} i @param {number} n
   */
  function accountCard(a, i, n) {
    const to = switchingTo();
    const toThis = to === a.id;
    const using = inUse(a);
    return h(
      'li',
      {
        class: `card health-${a.health}${using ? ' is-current' : ''}${a.checking ? ' is-checking' : ''}${toThis ? ' is-switching' : ''}`,
        'aria-current': using ? 'true' : null,
        'aria-busy': toThis ? 'true' : null,
        tabindex: '0',
        draggable: editing && editing.id === a.id ? 'false' : 'true',
        'data-id': a.id,
        'data-key': 'card:' + a.id,
        'aria-label': `${a.label}. ${statusText(a)}.${a.current ? ' In use.' : a.loginActive ? ' In use through Claude Code login.' : ''}${a.login && !a.loginActive ? ' Linked to Claude Code login.' : ''} Priority ${i + 1} of ${n}.`,
        onContextmenu: (e) => {
          e.preventDefault();
          openMenu(a, i, n, e.clientX, e.clientY, null);
        },
        onKeydown: (e) => cardKey(e, a, i, n),
        onDblclick: () => {
          if (!using) send('use', a.id);
        },
      },
      h('span', { class: 'grip', title: 'Drag to reorder' }, icon('grip')),
      avatar(a, false, a.current ? 'In use' : a.loginActive ? "In use through Claude Code's own login (/login)" : null),
      h(
        'div',
        { class: 'card-body' },
        h(
          'div',
          { class: 'name-row' },
          editing && editing.id === a.id ? nameInput(a) : nameText(a),
          a.login ? h('span', { class: 'tag', title: "The same account as Claude Code's own login (/login)", text: '/login' }) : null,
        ),
        rowSub(a),
      ),
      h(
        'div',
        { class: 'card-end' },
        // Before the menu button, its room kept and shown on hover or focus, so the row text does not move.
        // While a switch is under way, this one or another, no row offers Use: the line under the name shows the switch.
        using || to !== null
          ? null
          : h(
              'button',
              {
                class: 'btn small use',
                'data-key': 'use:' + a.id,
                'aria-label': `Use ${a.label}`,
                title: a.login
                  ? `Use ${a.label} through Claude Code's own login (/login), so Remote Control works`
                  : a.usageLoginRemote
                    ? `Use ${a.label}: its saved login goes into Claude Code's own login (/login), so Remote Control works`
                    : `Use ${a.label} in Claude Code`,
                onClick: (e) => {
                  e.stopPropagation();
                  send('use', a.id);
                },
                onDblclick: (e) => e.stopPropagation(), // a double click on the card switches to the account
              },
              'Use',
            ),
        h(
          'button',
          {
            class: 'icon-btn more',
            'data-key': 'more:' + a.id,
            title: 'More actions',
            'aria-label': `More actions for ${a.label}`,
            'aria-haspopup': 'menu',
            onClick: (e) => {
              e.stopPropagation();
              const btn = /** @type {HTMLElement} */ (e.currentTarget);
              const r = btn.getBoundingClientRect();
              openMenu(a, i, n, r.right, r.bottom + 4, btn);
            },
          },
          icon('more'),
        ),
      ),
      // A thin bar sweeping under the row text while this account's usage is being checked.
      a.checking ? h('span', { class: 'row-progress', role: 'progressbar', title: 'Checking usage…', 'aria-label': `Checking usage of ${a.label}` }) : null,
    );
  }

  /** @param {Card} a */
  function nameText(a) {
    const free = a.usageLogin
      ? `  ·  login saved${a.usageEmail ? ` as ${a.usageEmail}` : ''}: ${a.usageLoginRemote ? 'Remote Control, usage checked for free' : 'usage checked for free (switches with its token)'}`
      : '';
    const how = a.tokenHint ? `  ·  ${a.tokenHint}` : a.usageLogin ? '' : '  ·  no token and no saved login: sign in again';
    return h('span', { class: 'name', title: `${a.label}${how}${free}`, text: a.label });
  }

  /** The name of the account being renamed, as a text box in its place. Enter saves, Escape cancels, leaving it saves. @param {Card} a */
  function nameInput(a) {
    const ed = /** @type {Editing} */ (editing);
    const stop = (/** @type {Event} */ e) => e.stopPropagation(); // the card under it switches on a double click and drags
    const taken = !!takenBy(ed);
    return h('input', {
      class: `name-input${taken ? ' invalid' : ''}`,
      type: 'text',
      value: ed.value,
      maxlength: '100',
      spellcheck: 'false',
      'data-key': 'rename:' + a.id,
      placeholder: ed.fresh ? 'Account email or a name' : undefined,
      title: ed.fresh ? `Enter saves. Escape keeps "${a.label}".` : undefined,
      'aria-label': ed.fresh ? `Name for the new account. Enter saves, Escape keeps "${a.label}".` : `New name for ${a.label}. Enter saves, Escape cancels.`,
      'aria-invalid': taken ? 'true' : undefined,
      'aria-describedby': 'name-hint-' + a.id,
      onInput: (/** @type {Event} */ e) => {
        if (!editing) return;
        const input = /** @type {HTMLInputElement} */ (e.currentTarget);
        editing.value = input.value;
        // Updated in place: a redraw would move the caret.
        const bad = !!takenBy(editing);
        input.classList.toggle('invalid', bad);
        if (bad) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
        document.querySelector(`[data-key="sub:${CSS.escape(a.id)}"]`)?.replaceWith(rowSub(a));
      },
      onKeydown: (/** @type {KeyboardEvent} */ e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finishRename(true, true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finishRename(false, true);
        }
      },
      onBlur: () => {
        if (!rendering) finishRename(true, false);
      },
      onClick: stop,
      onDblclick: stop,
      onContextmenu: stop,
    });
  }

  /**
   * Turns the account's name into a text box, with the name selected; for a new account (fresh), a box to name it, empty
   * or holding the suggested name, selected.
   * @param {string} id @param {boolean} [fresh] @param {string} [suggested]
   */
  function startRename(id, fresh = false, suggested) {
    const a = state?.accounts.find((x) => x.id === id);
    if (!a) {
      vscode.postMessage({ type: 'renameEnd', id });
      return;
    }
    if (editing && editing.id !== id) finishRename(true, false);
    editing = fresh ? { id, value: suggested || '', fresh, suggested } : { id, value: a.label };
    render();
    const input = /** @type {HTMLInputElement | null} */ (document.querySelector(`[data-key="rename:${CSS.escape(id)}"]`));
    input?.focus();
    input?.select();
  }

  /**
   * Ends renaming. save keeps a new, non-empty name. refocus (Enter, Escape) redraws and puts focus back on the card;
   * otherwise focus is moving somewhere else, so only the text box is swapped back, and the click that moved focus still lands.
   * @param {boolean} save @param {boolean} refocus
   */
  function finishRename(save, refocus) {
    const ed = editing;
    if (!ed || !state) return;
    // Another account has the name: Enter keeps the box open (the line under it says why); leaving it drops the name.
    const taken = !!takenBy(ed);
    if (save && taken && refocus) return;
    editing = null;
    const a = state.accounts.find((x) => x.id === ed.id);
    const label = ed.value.trim();
    if (save && !taken && a && label && label !== a.label) {
      a.label = label; // shown at once; the extension confirms with the next state
      vscode.postMessage({ type: 'rename', id: ed.id, label });
    }
    vscode.postMessage({ type: 'renameEnd', id: ed.id });
    if (refocus) {
      render();
      /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="card:${CSS.escape(ed.id)}"]`))?.focus();
      return;
    }
    const input = document.querySelector(`[data-key="rename:${CSS.escape(ed.id)}"]`);
    if (a) input?.replaceWith(nameText(a));
    if (a) document.querySelector(`[data-key="sub:${CSS.escape(ed.id)}"]`)?.replaceWith(rowSub(a));
    document.querySelector(`[data-key="card:${CSS.escape(ed.id)}"]`)?.setAttribute('draggable', 'true');
  }

  /** The other account already named with what is typed (case and surrounding spaces ignored). @param {Editing} ed */
  function takenBy(ed) {
    const name = ed.value.trim().toLowerCase();
    return name ? state?.accounts.find((x) => x.id !== ed.id && x.label.trim().toLowerCase() === name) : undefined;
  }

  /**
   * The line under the name. While the name is edited it can say why the name cannot be saved, or where the suggested
   * name comes from; otherwise it is the account's status (rowStatus).
   * @param {Card} a
   */
  function rowSub(a) {
    const ed = editing && editing.id === a.id ? editing : null;
    const other = ed ? takenBy(ed) : undefined;
    const suggested = ed?.suggested && ed.value.trim() === ed.suggested;
    const text = other
      ? `"${other.label}" already has this name`
      : suggested
        ? 'Suggested: your /login email. Keep it only if you signed in to that account.'
        : null;
    const el = text ? h('div', { class: `row-sub${other ? ' err' : ''}`, title: text, text }) : rowStatus(a);
    el.id = 'name-hint-' + a.id;
    el.setAttribute('data-key', 'sub:' + a.id);
    return el;
  }

  /** @param {State} s */
  function accountList(s) {
    const list = h('ol', { class: 'list', 'aria-label': 'Accounts, first choice first' }, s.accounts.map((a, i) => accountCard(a, i, s.accounts.length)));
    list.addEventListener('dragstart', (e) => {
      const li = /** @type {HTMLElement} */ (e.target).closest?.('.card');
      if (!li || !e.dataTransfer) return;
      drag = { id: /** @type {string} */ (li.getAttribute('data-id')), to: -1 };
      li.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', drag.id);
    });
    list.addEventListener('dragover', (e) => {
      if (!drag) return;
      e.preventDefault();
      clearDropMarks();
      const li = /** @type {HTMLElement} */ (e.target).closest?.('.card');
      if (!li) {
        drag.to = -1; // between cards: no drop target, as no mark is shown
        return;
      }
      const r = li.getBoundingClientRect();
      const before = e.clientY < r.top + r.height / 2;
      li.classList.add(before ? 'drop-before' : 'drop-after');
      const index = s.accounts.findIndex((a) => a.id === li.getAttribute('data-id'));
      drag.to = before ? index : index + 1;
    });
    list.addEventListener('drop', (e) => {
      e.preventDefault();
      const d = drag;
      // The render below removes the dragged card, and Chromium then skips dragend: finish the drag here.
      drag = null;
      clearDropMarks();
      if (!d || d.to < 0) return;
      const from = s.accounts.findIndex((a) => a.id === d.id);
      const to = d.to > from ? d.to - 1 : d.to;
      if (from >= 0 && to !== from) {
        // Show the new order at once; the extension confirms with the next state.
        const [moved] = s.accounts.splice(from, 1);
        s.accounts.splice(to, 0, moved);
        vscode.postMessage({ type: 'move', id: moved.id, to });
        render();
      }
    });
    list.addEventListener('dragend', () => {
      drag = null;
      clearDropMarks();
      for (const el of document.querySelectorAll('.dragging')) el.classList.remove('dragging');
    });
    return list;
  }

  function clearDropMarks() {
    for (const el of document.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
  }

  function addCard() {
    return h(
      'button',
      { class: 'add-card', 'data-key': 'add', 'aria-haspopup': 'menu', onClick: (/** @type {MouseEvent} */ e) => toggleAddMenu(/** @type {HTMLElement} */ (e.currentTarget), true) },
      h('span', { class: 'add-icon' }, icon('plus')),
      'Add account',
    );
  }

  function emptyState() {
    return h(
      'section',
      { class: 'empty' },
      h('div', { class: 'empty-logo', 'aria-hidden': 'true' }, icon('people')),
      h(
        'div',
        { class: 'empty-text' },
        h('h2', { class: 'empty-title', text: 'No accounts yet' }),
        h('p', {
          class: 'empty-desc',
          text: 'Add each Claude Code account once. When one runs out of usage, the next one takes over.',
        }),
      ),
      h(
        'div',
        { class: 'empty-actions' },
        h(
          'button',
          {
            class: 'btn primary wide',
            'data-key': 'empty-signin',
            'aria-haspopup': 'menu',
            onClick: (/** @type {MouseEvent} */ e) => toggleAddMenu(/** @type {HTMLElement} */ (e.currentTarget), false),
          },
          'Sign in with browser',
        ),
        h('button', { class: 'btn ghost wide', 'data-key': 'empty-paste', onClick: () => send('addWithToken') }, 'Paste a token'),
      ),
    );
  }

  /** @param {State} s */
  function footer(s) {
    return h(
      'footer',
      { class: 'foot' },
      h('button', { class: 'link', 'data-key': 'settings', onClick: () => send('settings') }, 'Settings'),
      h('button', { class: 'link', 'data-key': 'log', onClick: () => send('showLog') }, 'Log'),
      h('span', { class: 'foot-gap' }),
      s.version ? h('span', { class: 'foot-version', text: `v${s.version}` }) : null,
    );
  }

  // ------------------------------------------------------------------ menu

  /**
   * @param {Card} a @param {number} i @param {number} n
   * @param {number} x @param {number} y
   * @param {HTMLElement | null} anchor the ⋯ button, or null for a right-click at x, y
   */
  function openMenu(a, i, n, x, y, anchor) {
    closeMenu();
    /** @type {Array<'-' | [string, string, keyof typeof ICONS, string?, boolean?]>} */
    const items = [];
    if (!inUse(a)) items.push(['Use this account', 'use', 'swap']);
    items.push(['Refresh usage', 'refreshUsage', 'refresh', '', a.checking]);
    // An account added with a login only has no token: it can get one, for when its login cannot go into /login.
    items.push(['Rename…', 'rename', 'edit'], [a.tokenHint ? 'Update token…' : 'Add a token…', 'updateToken', 'key']);
    items.push(a.login ? ['Unlink from /login', 'toggleLogin', 'link'] : ['This is my /login account', 'toggleLogin', 'link']);
    // The account linked to /login is used through the login already, and checks its usage through it for free.
    // Without a token, the saved login is all it signs in with: it is not removed apart from the account.
    if (a.usageLogin) {
      // A login saved by 0.5.3 or 0.5.4 checks usage only, until the user lets it go into /login.
      if (!a.usageLoginRemote) items.push(['Use saved login for Remote Control', 'loginForRemote', 'link']);
      if (a.tokenHint) items.push(['Remove saved login', 'usageSignOut', 'close']);
    } else if (!a.login) items.push([a.tokenHint ? 'Save a login for Remote Control…' : 'Sign in again…', 'usageSignIn', 'external']);
    items.push(a.enabled ? ['Disable', 'disable', 'ban'] : ['Enable', 'enable', 'check']);
    if (a.health === 'limited' || a.health === 'rejected') items.push(['Clear limit or error', 'clearStatus', 'reset']);
    items.push('-', ['Move up', 'moveUp', 'up', '', i === 0], ['Move down', 'moveDown', 'down', '', i === n - 1], '-', ['Remove…', 'remove', 'trash', 'danger']);

    menu = h(
      'div',
      { class: 'menu', role: 'menu', 'aria-label': `Actions for ${a.label}` },
      items.map((it) =>
        it === '-'
          ? h('div', { class: 'menu-sep', role: 'separator' })
          : h(
              'button',
              {
                class: `menu-item ${it[3] || ''}`,
                role: 'menuitem',
                disabled: it[4] ? true : false,
                onClick: () => {
                  const card = document.querySelector(`[data-key="card:${CSS.escape(a.id)}"]`);
                  closeMenu(/** @type {HTMLElement | null} */ (card));
                  if (it[1] === 'rename') startRename(a.id);
                  else send(it[1], a.id);
                },
              },
              icon(it[2]),
              it[0],
            ),
      ),
    );
    menu.addEventListener('keydown', menuKey);
    document.body.append(menu);
    const r = menuSize(menu);
    const left = Math.max(4, Math.min(anchor ? x - r.width : x, window.innerWidth - r.width - 4));
    const below = y + r.height <= window.innerHeight - 4;
    const top = below ? y : Math.max(4, (anchor ? anchor.getBoundingClientRect().top - 4 : y) - r.height);
    menu.style.setProperty('left', `${left}px`);
    menu.style.setProperty('top', `${top}px`);
    growFrom(menu, below, anchor ? 'right' : 'left');
    menuReturn = anchor || /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="card:${CSS.escape(a.id)}"]`));
    anchor?.setAttribute('aria-expanded', 'true');
    /** @type {HTMLElement | null} */ (menu.querySelector('.menu-item:not([disabled])'))?.focus();
  }

  /** A menu's size as laid out: not its box on screen, which its pop-in scales down at first. @param {HTMLElement} m */
  function menuSize(m) {
    return { width: m.offsetWidth, height: m.offsetHeight };
  }

  /**
   * A menu grows from the button that opened it: from its top under the button, from its bottom above it, on the side
   * it lines up with.
   * @param {HTMLElement} m @param {boolean} below @param {'left' | 'right'} side
   */
  function growFrom(m, below, side) {
    m.style.setProperty('transform-origin', `${below ? 'top' : 'bottom'} ${side}`);
    m.classList.toggle('above', !below);
  }

  /** The ways to add an account, under the button that asked. @type {Array<[string, string, keyof typeof ICONS, string]>} */
  const ADD_WAYS = [
    ['Sign in with browser', 'addBrowser', 'external', 'Your browser is signed in to this account, or to none.'],
    ['Copy sign-in link', 'addLink', 'copy', 'Your browser is signed in to another account: open the link in a private window.'],
    ['Paste a token', 'addPaste', 'key', 'A token you made with claude setup-token.'],
  ];

  /** @param {HTMLElement} anchor @param {boolean} withPaste */
  function toggleAddMenu(anchor, withPaste) {
    if (menu && menuToggle === anchor) closeMenu();
    else openAddMenu(anchor, withPaste);
  }

  /**
   * Opens the ways to add an account right under the button (above it when there is no room below).
   * @param {HTMLElement} anchor @param {boolean} withPaste @param {number} [focusAt] the item to focus
   * @param {boolean} [again] put back after a redraw: it does not pop in again
   */
  function openAddMenu(anchor, withPaste, focusAt = 0, again = false) {
    closeMenu();
    const ways = withPaste ? ADD_WAYS : ADD_WAYS.filter((w) => w[1] !== 'addPaste');
    menu = h(
      'div',
      { class: `menu add-menu${again ? ' still' : ''}`, role: 'menu', 'aria-label': 'Add an account', 'data-paste': withPaste ? 'yes' : 'no' },
      ways.map(([label, command, ic, sub]) =>
        h(
          'button',
          {
            class: 'menu-item rich',
            role: 'menuitem',
            onClick: () => {
              closeMenu();
              send(command);
            },
          },
          icon(ic),
          h('span', { class: 'menu-text' }, h('span', { class: 'menu-label', text: label }), h('span', { class: 'menu-sub', text: sub })),
        ),
      ),
    );
    menu.addEventListener('keydown', menuKey);
    document.body.append(menu);
    const a = anchor.getBoundingClientRect();
    const width = Math.min(Math.max(a.width, 220), window.innerWidth - 8);
    menu.style.setProperty('width', `${width}px`);
    const r = menuSize(menu);
    const left = Math.max(4, Math.min(a.left, window.innerWidth - width - 4));
    const below = a.bottom + 4 + r.height <= window.innerHeight - 4;
    const top = below ? a.bottom + 4 : Math.max(4, a.top - 4 - r.height);
    menu.style.setProperty('left', `${left}px`);
    menu.style.setProperty('top', `${top}px`);
    growFrom(menu, below, 'left');
    menuReturn = anchor;
    menuToggle = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    const items = /** @type {HTMLElement[]} */ (Array.from(menu.querySelectorAll('.menu-item')));
    (items[focusAt] || items[0])?.focus();
  }

  /**
   * @param {HTMLElement | null} [focus] where focus goes back to; defaults to what opened the menu
   * @param {boolean} [now] gone at once, for a menu put back right after: otherwise it fades out
   */
  function closeMenu(focus, now = false) {
    if (!menu) return;
    if (now || still.matches) menu.remove();
    else fadeOut(menu, () => {});
    menu = null;
    menuToggle = null;
    menuReturn?.removeAttribute('aria-expanded');
    const back = focus === undefined ? menuReturn : focus;
    menuReturn = null;
    if (back && back.isConnected) back.focus();
  }

  /** @param {KeyboardEvent} e */
  function menuKey(e) {
    if (!menu) return;
    const items = /** @type {HTMLElement[]} */ (Array.from(menu.querySelectorAll('.menu-item:not([disabled])')));
    const i = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
      items[next]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu();
    } else if (e.key === 'Tab') {
      closeMenu(null);
    }
  }

  document.addEventListener('mousedown', (e) => {
    const target = /** @type {Node} */ (e.target);
    // A press on the button that opened the popup is left to its click, which closes it.
    if (menu && !menu.contains(target) && !menuToggle?.contains(target)) closeMenu(null);
    // The bot menu too; the Telegram row's own buttons open and close it with their click.
    if (tgMenu && !(target instanceof Element && target.closest('.tg-menu, [data-key="tg-pick"], [data-key="tg-fix"]'))) dropTgMenu();
    // The thresholds popup too, saving them; the line under Auto-switch opens and closes it with its click.
    if (atDraft && !(target instanceof Element && target.closest('.at-pop, [data-key="at-pick"]'))) dropAt();
  });
  window.addEventListener('blur', () => {
    closeMenu(null);
    dropTgMenu();
    dropAt();
  });
  window.addEventListener('pointerup', endSlide);
  window.addEventListener('pointercancel', endSlide);
  window.addEventListener('resize', () => closeMenu(null));

  // ------------------------------------------------------------------ keyboard on cards

  /** @param {KeyboardEvent} e @param {Card} a @param {number} i @param {number} n */
  function cardKey(e, a, i, n) {
    if (e.target !== e.currentTarget) return; // keys inside the card's buttons
    const cards = /** @type {HTMLElement[]} */ (Array.from(document.querySelectorAll('.card')));
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      send(e.key === 'ArrowUp' ? 'moveUp' : 'moveDown', a.id);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      cards[e.key === 'ArrowDown' ? Math.min(i + 1, n - 1) : Math.max(i - 1, 0)]?.focus();
    } else if (e.key === 'Enter' && !inUse(a)) {
      e.preventDefault();
      send('use', a.id);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      send('remove', a.id);
    } else if (e.key === 'F2') {
      e.preventDefault();
      startRename(a.id);
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const r = /** @type {HTMLElement} */ (e.currentTarget).getBoundingClientRect();
      openMenu(a, i, n, r.left + 24, r.top + r.height / 2, null);
    }
  }

  // ------------------------------------------------------------------ render

  function render() {
    // The Add account popup stays open across a redraw (a usage check can finish while it is open); other menus close.
    const addOpen = menu && menuToggle
      ? {
          key: menuToggle.getAttribute('data-key'),
          paste: menu.getAttribute('data-paste') === 'yes',
          at: Array.from(menu.querySelectorAll('.menu-item')).indexOf(/** @type {Element} */ (document.activeElement)),
        }
      : null;
    // The Add account popup is put back as it was, without fading out and popping in again.
    closeMenu(null, !!addOpen);
    // What may leave with this redraw, measured while it is still there, to fade out after.
    const left = {
      overlay: /** @type {HTMLElement | null} */ (app.querySelector('.overlay')),
      menu: pin(app.querySelector('.tg-menu')),
      atPop: pin(app.querySelector('.at-pop')),
      note: pin(app.querySelector('.switched')),
      prep: /** @type {HTMLElement | null} */ (app.querySelector('.tg-prep')),
      dialogHeight: app.querySelector('.dialog')?.getBoundingClientRect().height,
    };
    const active = document.activeElement;
    const focused = /** @type {HTMLElement | null} */ (active)?.getAttribute?.('data-key');
    // A text box being typed in keeps its caret across the redraw.
    const caret = active instanceof HTMLInputElement && active.selectionStart !== null ? [active.selectionStart, active.selectionEnd] : null; // a slider has none
    const s = state;
    if (!s) {
      app.replaceChildren();
      return;
    }
    if (editing && !s.accounts.some((a) => a.id === editing?.id)) {
      vscode.postMessage({ type: 'renameEnd', id: editing.id }); // removed meanwhile
      editing = null;
    }
    const t = s.telegram;
    const su = t?.setup;
    // The token typed is dropped once set-up is past checking it.
    if (!su || (su.stage !== 'token' && su.stage !== 'checking')) {
      tgToken = '';
      tgBadToken = false;
    }
    const bots = t?.bots || [];
    if (tgSwitching && !bots.some((b) => b.id === tgSwitching && !b.active)) {
      tgSwitching = null;
      clearTimeout(tgSwitchTimer);
    }
    if (!bots.length || su) tgMenu = false;
    // The thresholds popup goes, saved, when set-up's popup comes over the view, or the account in use goes with the list.
    if (atDraft && (su || !s.accounts.length)) {
      saveAt();
      atDraft = null;
    }
    if (!tgMenu || !bots.some((b) => b.id === tgAskRemove)) tgAskRemove = null;
    // Set-up opens in a popup over the view: what had focus gets it back when the popup closes.
    if (su && tgReturn === null) tgReturn = focused || '';
    const parts = [];
    if (!s.accounts.length) {
      parts.push(s.signIn ? signInView(s.signIn) : emptyState(), footer(s));
    } else {
      if (s.signIn) parts.push(signInBanner(s.signIn));
      parts.push(hero(s), sectionHead(s), accountList(s), addCard());
      // Keyed on every redraw, so it rises when it comes after the view loaded.
      const noteMove = moving('switched', s.switched?.at ?? null, 240);
      if (s.switched) parts.push(switchedNote(s.switched, noteMove));
      parts.push(footer(s));
    }
    // The popup pops as it opens; its content fades in, and its height follows, when set-up moves to another step.
    const open = moving('dialog', !!su, 260);
    const stepWas = moves.get('dialog-step')?.value;
    const step = moving('dialog-step', tgStep(su), 260);
    const newStep = !!su && stepWas != null && stepWas !== tgStep(su);
    if (su) {
      // Under the popup, the view can be neither clicked nor reached with Tab.
      for (const p of parts) p.setAttribute('inert', '');
      parts.push(tgDialog(su, open, step));
    }
    rendering = true;
    try {
      app.replaceChildren(...parts);
    } finally {
      rendering = false;
    }
    updateClocks();
    const byKey = (/** @type {string} */ k) => /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="${CSS.escape(k)}"]`));
    // The box of what this computer lacks closed under focus (Cancel): its switch has it.
    const again = focused ? byKey(focused) || (focused.startsWith('tg-prep') || focused === 'tg-install' ? byKey('tg-switch') : null) : null;
    again?.focus();
    if (caret && again instanceof HTMLInputElement) again.setSelectionRange(caret[0], caret[1]);
    if (su) {
      // Focus goes into the popup when it opens, or when what had it there is gone; never into a view that does not have it.
      const dlg = app.querySelector('.dialog');
      if (dlg && document.hasFocus() && !dlg.contains(document.activeElement)) {
        const first =
          dlg.querySelector('[data-autofocus]:not([disabled])') ||
          dlg.querySelector('[data-key="tg-retry"], [data-key="tg-cancel"]') ||
          dlg.querySelector('button:not([disabled]), input:not([disabled])');
        /** @type {HTMLElement | null} */ (first)?.focus();
      }
    } else if (tgReturn !== null) {
      const back = tgReturn ? document.querySelector(`[data-key="${CSS.escape(tgReturn)}"]`) : null;
      tgReturn = null;
      if (document.hasFocus() && !app.contains(document.activeElement)) {
        /** @type {HTMLElement | null} */ (back || document.querySelector('[data-key="tg-pick"], [data-key="tg-switch"], [data-key="tg-fix"]'))?.focus();
      }
    }
    const anchor = addOpen?.key ? /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="${CSS.escape(addOpen.key)}"]`)) : null;
    if (addOpen && anchor) openAddMenu(anchor, addOpen.paste, Math.max(0, addOpen.at), true);
    // What this redraw took away fades out: the popup over the view, the bot menu and the thresholds popup where they
    // were, the note of the last automatic switch, the box of what this computer lacks under the Telegram row (closing up).
    if (left.overlay && !su) fadeOut(left.overlay, (x) => document.body.append(x));
    if (left.menu && !app.querySelector('.tg-menu')) fadeOut(left.menu.el, left.menu.place);
    if (left.atPop && !app.querySelector('.at-pop')) fadeOut(left.atPop.el, left.atPop.place);
    if (left.note && !app.querySelector('.switched')) fadeOut(left.note.el, left.note.place);
    const row = app.querySelector('.auto.tg');
    if (left.prep && row && !app.querySelector('.tg-prep')) fadeOut(left.prep, (x) => row.after(x));
    const dlg = /** @type {HTMLElement | null} */ (app.querySelector('.dialog'));
    if (dlg) resizeDialog(dlg, newStep ? left.dialogHeight : undefined);
  }

  /** The height the popup grows or shrinks from, to its new step's, and since when. @type {{ from: number, at: number } | null} */
  let dlgResize = null;

  /**
   * The popup grows or shrinks to the height of its new step rather than jump to it; drawn again meanwhile, it goes on.
   * @param {HTMLElement} dlg @param {number | undefined} from its height before this redraw, when the step changed in it
   */
  function resizeDialog(dlg, from) {
    if (still.matches) return;
    const now = performance.now();
    if (from) dlgResize = { from, at: now };
    if (!dlgResize) return;
    const t = now - dlgResize.at;
    if (t >= 260) {
      dlgResize = null;
      return;
    }
    const to = dlg.getBoundingClientRect().height;
    if (Math.abs(to - dlgResize.from) < 2) return;
    dlg.style.setProperty('overflow', 'hidden');
    const a = dlg.animate([{ height: `${dlgResize.from}px` }, { height: `${to}px` }], {
      duration: 260,
      delay: -t,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)', // --ease-in in view.css
    });
    a.onfinish = () => dlg.style.removeProperty('overflow');
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m && m.type === 'state') {
      state = m.state;
      vscode.setState(state);
      if (sliding) renderLater = true;
      else render();
    } else if (m && m.type === 'telegramPaste' && typeof m.text === 'string') {
      tgToken = m.text;
      tgBadToken = false;
      render();
    } else if (m && m.type === 'startRename' && typeof m.id === 'string') {
      startRename(m.id, m.fresh === true, typeof m.suggested === 'string' ? m.suggested : undefined);
    }
  });
  setInterval(updateClocks, 20_000);
  render();
  vscode.postMessage({ type: 'ready' });
})();
