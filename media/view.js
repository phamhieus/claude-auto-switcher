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
   * @typedef {{ accounts: Card[], autoSwitch: boolean, signIn: SignIn | null, usageLoading?: boolean,
   *   using?: 'account'|'login'|'other', loginLimit?: LoginLimit | null, loginEmail?: string | null, loginName?: string | null,
   *   loginSignedOut?: boolean, version?: string, switching?: string | null, loginPlan?: string | null,
   *   telegram?: Telegram | null }} State
   * @typedef {{ id: string, name: string, username?: string, addedAt?: number }} TgPerson
   * @typedef {{ stage: 'token'|'checking'|'waiting'|'confirm'|'done', more?: boolean, checking?: 'plugin'|'token', saved?: boolean,
   *   error?: string, bot?: { username: string, name?: string }, expired?: boolean, code?: string, allowed?: string[], others?: number,
   *   person?: { id: string, name: string, username?: string, text?: string, at: number } }} TgSetup
   * @typedef {{ id: string, username: string, name?: string, active: boolean, rejected: boolean, people: TgPerson[], token: string,
   *   usedAt?: number }} TgBot
   * @typedef {{ bot?: string, botName?: string, state: 'off'|'ready'|'running',
   *   warn?: 'rejected'|'failed'|'otherSession'|'nobodyAllowed', activity?: 'working'|'replied', terminal?: boolean,
   *   bots?: TgBot[], setup?: TgSetup }} Telegram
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
  /** A Telegram page is open in place of the list: the saved bots, or one bot's settings. @type {{ bot?: string } | null} */
  let tgPage = null;
  /** What is typed in set-up's token box: kept here, never in the saved state, and dropped once set-up moves on. */
  let tgToken = '';
  let tgShowToken = false;
  /** The token typed does not look like one. */
  let tgBadToken = false;
  /** The bot whose Remove this bot was clicked: its page asks in place. @type {string | null} */
  let tgAskRemove = null;
  /** The bot Use was clicked for, until it is in use. @type {string | null} */
  let tgSwitching = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let tgSwitchTimer;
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
    // A phone: Telegram remote.
    phone: S('<rect x="4.5" y="1.5" width="7" height="13" rx="1.8"/><path d="M7 12h2"/>'),
    back: S('<path d="M10 3.5 5.5 8 10 12.5"/>'),
    chevron: S('<path d="M6 3.5 10.5 8 6 12.5"/>'),
    eye: S('<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>'),
    lock: S('<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>'),
    chat: S('<path d="M3 3.5h10v7H7.5L4.5 13v-2.5H3z"/>'),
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

  /** "14:30" today, "Tue 14:30" otherwise */
  function clock(ts) {
    const d = new Date(ts);
    const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${t}`;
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
    return h('span', { class: 'js-count', 'data-at': at, 'data-prefix': prefix });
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
    const title = (w) => `${w.label}: ${Math.round(w.percent)}% used${w.resetsAt ? `, resets ${clock(w.resetsAt)}` : ''}${read}`;
    if (u.windows.length === 1) {
      const w = u.windows[0];
      return h(
        'div',
        { class: `win-one lvl-${level(w.percent)}`, title: title(w) },
        h(
          'div',
          { class: 'win-one-top' },
          h('span', { class: 'win-big' }, String(Math.round(w.percent)), h('span', { class: 'win-big-unit', text: '%' })),
          h('div', { class: 'win-one-side' }, h('span', { class: 'win-one-label', text: `${w.label} usage` }), winFoot(w, lim)),
        ),
        h('div', { class: 'bar bar-big' }, h('div', { class: 'bar-fill', style: { '--p': `${w.percent}%` } })),
      );
    }
    return h(
      'div',
      { class: 'wins' },
      u.windows.map((w) =>
        h(
          'div',
          { class: `win lvl-${level(w.percent)}`, title: title(w) },
          h('span', { class: 'win-label', text: w.label }),
          h('span', { class: 'win-value' }, String(Math.round(w.percent)), h('span', { class: 'win-unit', text: '%' })),
          h('div', { class: 'bar' }, h('div', { class: 'bar-fill', style: { '--p': `${w.percent}%` } })),
          winFoot(w, lim),
        ),
      ),
    );
  }

  /** When a window resets, or for the window whose limit was reached, when usage comes back. @param {UsageWindow} w @param {Limit | null} lim */
  function winFoot(w, lim) {
    const back = lim && lim.type === w.key ? lim.until : 0;
    return h(
      'span',
      { class: `win-foot${back ? ' back' : ''}` },
      back ? countdown(back, 'Back in ') : w.resetsAt ? countdown(w.resetsAt, 'Resets in ') : w.percent > 0 ? 'Reset time unknown' : 'Not started',
    );
  }

  /** One line under an account's name: its usage ("5h 62% · 7d 24%"), what is wrong with it, or the switch to it under way. @param {Card} a */
  function rowStatus(a) {
    if (switchingTo() === a.id) return h('div', { class: 'row-sub switching' }, icon('loader'), h('span', { class: 'row-sub-text', text: 'Switching…' }));
    if (a.health === 'limited' && a.limitedUntil) {
      return h('div', { class: 'row-sub warn' }, `${cap(a.limitLabel || 'limited')} · `, countdown(a.limitedUntil, 'back in '));
    }
    if (a.health === 'rejected') return h('div', { class: 'row-sub err', title: a.authError || REJECTED, text: 'Token rejected · update it from ⋯' });
    if (a.health === 'disabled') return h('div', { class: 'row-sub', text: 'Off' });
    const u = a.usage;
    if (!u || !u.windows.length) return h('div', { class: 'row-sub', text: usageProblem(u) || 'Ready' });
    return h(
      'div',
      { class: 'row-sub' },
      u.windows.map((w, i) => [
        i ? h('span', { class: 'sep', 'aria-hidden': 'true', text: '·' }) : null,
        h('span', {
          class: `u lvl-${level(w.percent)}`,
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

  /**
   * What the Telegram row says under its name, and the tone of its dot: busy shows a loader while Claude works on a
   * message from Telegram.
   * @param {Telegram} t @returns {{ text: string, tone: 'muted'|'ok'|'warn'|'err'|'busy' }}
   */
  function tgStatus(t) {
    if (t.state === 'off') return { text: t.bots?.length ? 'No bot in use' : 'Prompts from your phone', tone: 'muted' };
    if (t.warn === 'rejected') return { text: 'Token rejected', tone: 'err' };
    if (t.warn === 'failed') return { text: 'Stopped with an error', tone: 'err' };
    if (t.warn === 'nobodyAllowed') return { text: 'No one allowed yet', tone: 'warn' };
    if (t.warn === 'otherSession') return { text: 'Runs in another window', tone: 'warn' };
    if (t.state !== 'running') return { text: 'Paused', tone: 'muted' };
    if (t.activity === 'working') return { text: 'Running a prompt…', tone: 'busy' };
    if (t.activity === 'replied') return { text: 'Replied just now', tone: 'ok' };
    return { text: `@${t.bot}`, tone: 'ok' };
  }

  /** The button the Telegram row shows in place of its switch, when something needs doing first. @param {Telegram} t */
  function tgFix(t) {
    if (t.state === 'off' && t.bots?.length) return { label: 'Choose', title: 'Choose a saved bot to use', run: () => openTgPage({}) };
    if (t.state === 'off') return { label: 'Set up', title: 'Connect a Telegram bot', run: () => tg('setup') };
    if (t.warn === 'rejected') return { label: 'New token', title: 'Telegram no longer accepts the bot token: paste a new one', run: () => tg('setup') };
    if (t.warn === 'failed') return { label: 'Show', title: 'Show the terminal, with why the session stopped', run: () => tg('show') };
    if (t.warn === 'nobodyAllowed') return { label: 'Allow', title: `Let someone message @${t.bot}`, run: () => tg('addPerson') };
    return null;
  }

  /** @param {'muted'|'ok'|'warn'|'err'|'busy'} tone */
  function tgDot(tone) {
    return tone === 'busy'
      ? h('span', { class: 'loader xs', 'aria-hidden': 'true' }, icon('loader'))
      : h('span', { class: `tg-dot ${tone}`, 'aria-hidden': 'true' });
  }

  /** The switch that runs the Claude session the bot talks to. @param {boolean} on @param {string} key */
  function tgSwitch(on, key) {
    return h(
      'button',
      {
        class: 'switch',
        role: 'switch',
        'aria-checked': String(on),
        'aria-label': 'Telegram remote: run the Claude session the bot talks to',
        'data-key': key,
        onClick: (/** @type {MouseEvent} */ e) => {
          /** @type {HTMLElement} */ (e.currentTarget).setAttribute('aria-checked', String(!on));
          tg('toggle');
        },
      },
      h('span', { class: 'knob' }),
    );
  }

  /**
   * Telegram remote, under auto-switch: the bot and its Claude session, with a switch that runs it, or a button for
   * what needs doing first. The text opens the Telegram settings page, or set-up.
   * @param {Telegram} t
   */
  function telegramRow(t) {
    const st = tgStatus(t);
    const fix = tgFix(t);
    return h(
      'div',
      { class: 'auto tg' },
      h('span', { class: 'tile', 'aria-hidden': 'true' }, icon('phone')),
      h(
        'div',
        {
          class: 'auto-text',
          title: t.bot ? `Telegram settings · @${t.bot}` : t.bots?.length ? 'Telegram bots' : 'Set up Telegram remote',
          onClick: () => (t.bots?.length ? openTgPage({}) : tg('setup')),
        },
        h('div', { class: 'auto-title', text: 'Telegram remote' }),
        h('div', { class: `auto-sub tg-sub ${st.tone}`, role: 'status' }, tgDot(st.tone), h('span', { class: 'auto-desc', text: st.text })),
      ),
      fix
        ? h('button', { class: 'btn secondary small', 'data-key': 'tg-fix', title: fix.title, onClick: fix.run }, fix.label)
        : tgSwitch(t.state === 'running', 'tg-switch'),
    );
  }

  /** @param {{ bot?: string }} page */
  function openTgPage(page) {
    tgPage = page;
    tgAskRemove = null;
    render();
    window.scrollTo(0, 0);
  }

  function closeTgPage() {
    tgPage = null;
    tgAskRemove = null;
    render();
  }

  /** The head of a page in place of the list: back, its name, and how far along it is. */
  function pageHead(/** @type {string} */ title, /** @type {() => void} */ back, /** @type {string} */ backLabel, /** @type {string} */ step = '') {
    return h(
      'header',
      { class: 'page-head' },
      h('button', { class: 'icon-btn', 'data-key': 'page-back', title: backLabel, 'aria-label': backLabel, onClick: back }, icon('back')),
      h('span', { class: 'page-title', text: title }),
      h('span', { class: 'page-gap' }),
      step ? h('span', { class: 'page-step', text: step }) : null,
    );
  }

  /**
   * Initials, a name and a line under it.
   * @param {string} name @param {string} sub @param {boolean} [large] @param {string} [mark] in place of the initials
   */
  function tgIdentity(name, sub, large, mark) {
    return h(
      'div',
      { class: 'tg-id' },
      h('span', { class: `avatar${large ? ' lg' : ''}`, 'aria-hidden': 'true' }, mark || initials(name.replace(/^@/, ''))),
      h('div', { class: 'tg-id-text' }, h('span', { class: `tg-id-name${large ? ' lg' : ''}`, text: name }), h('span', { class: 'tg-id-sub', text: sub })),
    );
  }

  /** A Copy link button that says Copied for a moment. @param {string} key @param {string} cls */
  function copyLinkButton(key, cls) {
    return h(
      'button',
      {
        class: cls,
        'data-key': key,
        onClick: (/** @type {MouseEvent} */ e) => {
          tg('copyLink');
          const b = /** @type {HTMLElement} */ (e.currentTarget);
          b.textContent = 'Copied';
          setTimeout(() => b.isConnected && (b.textContent = 'Copy link'), 1500);
        },
      },
      'Copy link',
    );
  }

  /** "@an · added Dec 2", or for an id allowed outside VS Code (its name unknown), where it came from. @param {TgPerson} p */
  function personMeta(p) {
    if (!p.addedAt) return 'Allowed outside VS Code';
    const added = new Date(p.addedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `${p.username ? `@${p.username} · ` : ''}added ${added}`;
  }

  /** The bot's state as a chip on the settings page. @param {Telegram} t */
  function tgChip(t) {
    const st = tgStatus(t);
    const [text, tone] =
      t.warn === 'rejected' || t.warn === 'failed' || t.warn === 'otherSession'
        ? [st.text, st.tone]
        : t.warn === 'nobodyAllowed'
          ? ['No one allowed', 'warn']
          : t.state === 'running'
            ? ['Listening', 'ok']
            : ['Paused', 'muted'];
    return chip(text, tone);
  }

  /** @param {string} text @param {string} tone */
  function chip(text, tone) {
    return h('span', { class: `chip${tone === 'warn' || tone === 'err' || tone === 'ok' ? ` ${tone}` : ''}` }, h('span', { class: `chip-dot ${tone}`, 'aria-hidden': 'true' }), text);
  }

  /** @param {number} n */
  function allowedCount(n) {
    return n === 1 ? '1 account allowed' : `${n} accounts allowed`;
  }

  /** "3d ago". @param {number} at */
  function since(at) {
    const m = Math.max(0, Math.round((Date.now() - at) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const hrs = Math.round(m / 60);
    return hrs < 24 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
  }

  /** What a saved bot's row says under its name. @param {TgBot} b @returns {{ text: string, tone: string }} */
  function botMeta(b) {
    const n = b.people.length;
    if (b.rejected) return { text: 'Token rejected', tone: 'err' };
    if (b.active) return { text: `In use · ${n} allowed`, tone: '' };
    if (!n) return { text: 'No one allowed yet', tone: 'warn' };
    return { text: `${n} allowed${b.usedAt ? ` · used ${since(b.usedAt)}` : ''}`, tone: '' };
  }

  /** Puts a saved bot in use: it says Switching… until it is. @param {string} id */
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

  function switchingNote() {
    return h('span', { class: 'tg-switching', role: 'status' }, tgDot('busy'), 'Switching…');
  }

  /** A saved bot in the list: it opens its settings; Use puts it in use. @param {TgBot} b */
  function botRow(b) {
    const meta = botMeta(b);
    const name = b.name || `@${b.username}`;
    return h(
      'li',
      { class: `tg-person tg-bot${b.active ? ' active' : ''}`, onClick: () => openTgPage({ bot: b.id }) },
      h(
        'button',
        { class: 'tg-bot-main', 'data-key': `tg-bot-${b.id}`, title: `Settings of @${b.username}` },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(name.replace(/^@/, ''))),
        h('span', { class: 'tg-id-text' }, h('span', { class: 'tg-id-name', text: name }), h('span', { class: `tg-id-sub ${meta.tone}`, text: meta.text })),
      ),
      b.active || b.rejected
        ? null
        : tgSwitching === b.id
          ? switchingNote()
          : h(
              'button',
              {
                class: 'btn small secondary',
                'data-key': `tg-use-${b.id}`,
                title: `Use @${b.username} for Telegram remote`,
                disabled: !!tgSwitching,
                onClick: (/** @type {MouseEvent} */ e) => {
                  e.stopPropagation();
                  useBot(b.id);
                },
              },
              'Use',
            ),
      h('span', { class: 'tg-chev', 'aria-hidden': 'true' }, icon('chevron')),
    );
  }

  /** Telegram remote: the bot in use, with the switch, then every saved bot. @param {Telegram} t */
  function telegramPage(t) {
    const bots = t.bots || [];
    const active = bots.find((b) => b.active);
    return h(
      'section',
      { class: 'page' },
      pageHead('TELEGRAM BOTS', closeTgPage, 'Back to accounts'),
      active
        ? h(
            'div',
            { class: 'tg-block' },
            tgIdentity(active.name || `@${active.username}`, `@${active.username}`, true),
            h('div', { class: 'chips' }, chip('In use', 'ok'), tgChip(t), h('span', { class: 'chip', text: allowedCount(active.people.length) })),
            h(
              'div',
              { class: 'tg-links' },
              h('button', { class: 'btn small secondary', 'data-key': 'tg-open-bot', onClick: () => tg('openBot') }, icon('external'), 'Open in Telegram'),
              t.terminal ? h('button', { class: 'btn small secondary', 'data-key': 'tg-show', onClick: () => tg('show') }, icon('prompt'), 'Show terminal') : null,
            ),
          )
        : h(
            'div',
            { class: 'tg-block' },
            tgIdentity('No bot in use', 'Telegram remote is off', true, '–'),
            h('p', { class: 'tg-hint', text: 'Use one of the saved bots below, or add one.' }),
          ),
      active
        ? h(
            'div',
            { class: 'tg-accept' },
            h(
              'div',
              { class: 'tg-accept-text' },
              h('span', { class: 'tg-accept-title', text: 'Accept prompts' }),
              h('span', { class: 'tg-hint', text: 'Runs a Claude Code session in a terminal here, on the account in use. It follows auto-switch.' }),
            ),
            t.warn === 'rejected' ? null : tgSwitch(t.state === 'running', 'tg-accept'),
          )
        : null,
      h(
        'div',
        { class: 'tg-section' },
        h(
          'div',
          { class: 'tg-section-head' },
          h('span', { class: 'tg-section-title', text: 'Saved bots' }),
          h('span', { class: 'tg-count', text: String(bots.length) }),
          h('span', { class: 'page-gap' }),
          h('span', { class: 'tg-count', text: 'One in use at a time' }),
        ),
        h('ul', { class: 'tg-people' }, bots.map(botRow)),
        h('button', { class: 'add-card', 'data-key': 'tg-add-bot', onClick: () => tg('setup') }, h('span', { class: 'add-icon' }, icon('plus')), 'Add a bot'),
      ),
    );
  }

  /** One saved bot: use it, who may message it, its token, remove it. @param {TgBot} b @param {number} count bots saved */
  function botPage(b, count) {
    const people = b.people;
    const n = people.length;
    const at = `@${b.username}`;
    return h(
      'section',
      { class: 'page' },
      pageHead('BOT SETTINGS', () => openTgPage({}), 'Back to Telegram bots'),
      h(
        'div',
        { class: 'tg-block' },
        tgIdentity(b.name || at, at, true),
        h(
          'div',
          { class: 'chips' },
          b.rejected ? chip('Token rejected', 'err') : b.active ? chip('In use', 'ok') : chip('Saved', 'muted'),
          h('span', { class: 'chip', text: allowedCount(n) }),
        ),
        b.rejected ? h('p', { class: 'tg-error', role: 'alert', text: 'Telegram no longer accepts this bot’s token. Copy it again from @BotFather, then Replace it below.' }) : null,
        h(
          'div',
          { class: 'tg-links' },
          b.active || b.rejected
            ? null
            : tgSwitching === b.id
              ? switchingNote()
              : h('button', { class: 'btn small primary', 'data-key': 'tg-use', disabled: !!tgSwitching, onClick: () => useBot(b.id) }, 'Use this bot'),
          h('button', { class: 'btn small secondary', 'data-key': 'tg-open-bot', onClick: () => tg('openBot', { id: b.id }) }, icon('external'), 'Open in Telegram'),
        ),
      ),
      h(
        'div',
        { class: 'tg-section' },
        h('div', { class: 'tg-section-head' }, h('span', { class: 'tg-section-title', text: 'Allowed accounts' }), h('span', { class: 'tg-count', text: String(n) })),
        n
          ? h(
              'ul',
              { class: 'tg-people' },
              people.map((p) =>
                h(
                  'li',
                  { class: 'tg-person' },
                  tgIdentity(p.name, personMeta(p), false, p.addedAt ? undefined : '#'),
                  h(
                    'button',
                    {
                      class: 'icon-btn',
                      'data-key': `tg-rm-${p.id}`,
                      title: `Remove ${p.name}`,
                      'aria-label': `Remove ${p.name}`,
                      onClick: () => tg('removePerson', { id: p.id, bot: b.id }),
                    },
                    icon('close'),
                  ),
                ),
              ),
            )
          : h('p', { class: 'tg-none', text: 'No one can send prompts to this bot yet.' }),
        b.active
          ? h('button', { class: 'add-card', 'data-key': 'tg-add', onClick: () => tg('addPerson') }, h('span', { class: 'add-icon' }, icon('plus')), 'Allow another account')
          : b.rejected
            ? null
            : h('span', { class: 'tg-hint', text: 'Use this bot to allow more accounts. It can only reply while it’s the bot in use.' }),
      ),
      h(
        'div',
        { class: 'tg-section' },
        h('span', { class: 'tg-section-title', text: 'Bot token' }),
        h(
          'div',
          { class: 'tg-token-row' },
          h('span', { class: 'tg-token mono', text: b.token }),
          h('button', { class: 'btn small secondary', 'data-key': 'tg-replace', onClick: () => tg('setup') }, 'Replace'),
        ),
        h('span', { class: 'tg-hint', text: 'Kept in VS Code’s secret storage, on this computer only.' }),
        tgAskRemove === b.id
          ? h(
              'div',
              { class: 'tg-confirm', role: 'alertdialog', 'aria-label': `Remove ${at}?` },
              h('span', {
                text: b.active ? `Remove ${at}? Telegram remote turns off until you pick another bot.` : `Remove ${at}? Its token is deleted from this computer.`,
              }),
              h(
                'div',
                { class: 'empty-actions pair tg-pair' },
                h('button', { class: 'btn secondary', 'data-key': 'tg-rm-cancel', onClick: () => ((tgAskRemove = null), render()) }, 'Cancel'),
                h(
                  'button',
                  {
                    class: 'btn danger',
                    'data-key': 'tg-rm-ok',
                    onClick: () => {
                      tgAskRemove = null;
                      tgPage = count > 1 ? {} : null;
                      tg('removeBot', { id: b.id });
                      render();
                    },
                  },
                  'Remove',
                ),
              ),
            )
          : h('button', { class: 'btn ghost small danger-text', 'data-key': 'tg-remove', onClick: () => ((tgAskRemove = b.id), render()) }, 'Remove this bot'),
      ),
    );
  }

  /** Set-up, in place of the list: the token, a message to the bot, its pairing code, done. @param {TgSetup} su */
  function telegramSetup(su) {
    const steps = { token: '1 / 3', checking: '1 / 3', waiting: '2 / 3', confirm: '3 / 3', done: '' };
    return h(
      'section',
      { class: 'page' },
      pageHead('TELEGRAM REMOTE', () => tg('cancel'), su.stage === 'done' ? 'Close' : 'Cancel', su.more ? '' : steps[su.stage]),
      su.stage === 'token'
        ? setupToken(su)
        : su.stage === 'checking'
          ? setupChecking(su)
          : su.stage === 'waiting'
            ? setupWaiting(su)
            : su.stage === 'confirm'
              ? setupConfirm(su)
              : setupDone(su),
    );
  }

  /** @param {TgSetup} su */
  function setupToken(su) {
    const problem = tgBadToken ? BAD_TOKEN : su.error;
    const connect = () => {
      const v = tgToken.trim();
      if (!BOT_TOKEN.test(v)) {
        tgBadToken = true;
        render();
        return;
      }
      tg('token', { token: v });
    };
    return h(
      'div',
      { class: 'tg-body' },
      h(
        'div',
        { class: 'tg-intro' },
        h('div', { class: 'tg-logo', 'aria-hidden': 'true' }, icon('phone')),
        h('h2', { class: 'tg-h', text: 'Control Claude Code from Telegram' }),
        h('p', { class: 'tg-p', text: 'Message your own bot from your phone. Each message goes to a Claude Code session on this computer, on the account in use.' }),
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
          { class: `tg-field${problem ? ' bad' : ''}` },
          h('input', {
            id: 'tg-token',
            class: 'mono',
            type: tgShowToken ? 'text' : 'password',
            value: tgToken,
            placeholder: '123456789:AAH…',
            autocomplete: 'off',
            spellcheck: 'false',
            'aria-invalid': String(!!problem),
            'data-key': 'tg-token',
            onInput: (/** @type {InputEvent} */ e) => {
              tgToken = /** @type {HTMLInputElement} */ (e.currentTarget).value;
              if (tgBadToken) {
                tgBadToken = false;
                render();
                return;
              }
              const b = /** @type {HTMLButtonElement | null} */ (document.querySelector('[data-key="tg-connect"]'));
              if (b) b.disabled = !tgToken.trim();
            },
            onKeydown: (/** @type {KeyboardEvent} */ e) => e.key === 'Enter' && connect(),
          }),
          h(
            'button',
            {
              class: 'icon-btn',
              'data-key': 'tg-eye',
              title: tgShowToken ? 'Hide the token' : 'Show the token',
              'aria-label': 'Show the token',
              'aria-pressed': String(tgShowToken),
              onClick: () => ((tgShowToken = !tgShowToken), render()),
            },
            icon('eye'),
          ),
          h('button', { class: 'btn ghost small', 'data-key': 'tg-paste', onClick: () => tg('paste') }, 'Paste'),
        ),
        problem ? h('span', { class: 'tg-error', role: 'alert', text: problem }) : null,
      ),
      h('button', { class: 'btn primary wide', 'data-key': 'tg-connect', disabled: !tgToken.trim(), onClick: connect }, 'Connect'),
      su.saved ? h('button', { class: 'btn ghost wide', 'data-key': 'tg-saved', onClick: () => tg('useSaved') }, 'Use the token saved for the plugin') : null,
      h(
        'p',
        { class: 'tg-note' },
        icon('lock'),
        h('span', { text: 'The token stays on this computer. Only Telegram accounts you allow can send prompts. Everyone else is ignored.' }),
      ),
    );
  }

  /** @param {TgSetup} su */
  function setupChecking(su) {
    const plugin = su.checking === 'plugin';
    return h(
      'div',
      { class: 'empty', role: 'status' },
      h('span', { class: 'loader lg', 'aria-hidden': 'true' }, icon('loader')),
      h(
        'div',
        { class: 'empty-text' },
        h('h2', { class: 'empty-title', text: plugin ? 'Installing the Telegram plugin' : 'Checking the token' }),
        h('p', { class: 'empty-desc', text: plugin ? 'Adding Claude Code’s telegram plugin. This can take a minute.' : 'Asking Telegram which bot it belongs to.' }),
      ),
    );
  }

  /** @param {TgSetup} su */
  function setupWaiting(su) {
    const bot = su.bot || { username: '' };
    const again = (/** @type {string} */ label) => h('button', { class: 'btn small secondary', 'data-key': 'tg-retry', onClick: () => tg('wait') }, label);
    return h(
      'div',
      { class: 'tg-body' },
      h(
        'div',
        { class: 'tg-card' },
        tgIdentity(bot.name || `@${bot.username}`, `@${bot.username}`, true),
        su.more ? null : h('span', { class: 'tg-ok' }, icon('check'), 'Token OK'),
      ),
      h(
        'div',
        { class: 'tg-intro' },
        h('h2', { class: 'tg-h', text: su.more ? 'Ask them to message your bot' : 'Now message your bot' }),
        h('p', {
          class: 'tg-p',
          text: su.more
            ? `They open @${bot.username} in Telegram and send anything. The bot replies with a pairing code you check next.`
            : `On your phone, open @${bot.username} and send anything, like “hi”. The bot replies with a pairing code you check next.`,
        }),
      ),
      h(
        'div',
        { class: 'empty-actions pair tg-pair' },
        h('button', { class: 'btn primary', 'data-key': 'tg-open', onClick: () => tg('openBot') }, 'Open in Telegram'),
        copyLinkButton('tg-copy', 'btn secondary'),
      ),
      su.error
        ? h('div', { class: 'tg-problem' }, h('span', { class: 'tg-error', role: 'alert', text: su.error }), again('Try again'))
        : su.expired
          ? h('div', { class: 'tg-problem', role: 'status' }, h('span', { class: 'tg-hint', text: 'No message came in 10 minutes.' }), again('Wait again'))
          : h('div', { class: 'tg-wait', role: 'status' }, h('span', { class: 'loader', 'aria-hidden': 'true' }, icon('loader')), 'Waiting for a message…'),
      h('p', { class: 'tg-hint', text: 'No one can use the bot until you allow them here.' }),
      h('button', { class: 'btn ghost tg-back', 'data-key': 'tg-back', onClick: () => tg(su.more ? 'cancel' : 'back') }, su.more ? 'Cancel' : 'Use a different token'),
    );
  }

  /** @param {TgSetup} su */
  function setupConfirm(su) {
    const p = su.person || { id: '', name: 'Someone', at: 0 };
    const said = p.text ? `Sent “${p.text.length > 60 ? `${p.text.slice(0, 59)}…` : p.text}”` : 'Sent a message';
    return h(
      'div',
      { class: 'tg-body' },
      h(
        'div',
        { class: 'tg-intro' },
        h('h2', { class: 'tg-h', text: 'Allow this account?' }),
        h('p', { class: 'tg-p', text: `It just messaged @${su.bot?.username}. Once you allow it, it can send prompts to Claude Code on this computer.` }),
      ),
      h(
        'div',
        { class: 'tg-card col' },
        tgIdentity(p.name, `${p.username ? `@${p.username} · ` : ''}ID ${p.id}`),
        h('div', { class: 'tg-msg' }, icon('chat'), h('span', { text: said })),
      ),
      h(
        'div',
        { class: 'tg-fieldset' },
        h('span', { class: 'tg-label', text: 'Pairing code' }),
        h('div', { class: 'tg-code mono', text: su.code || '' }),
        h('p', { class: 'tg-hint', text: 'Your bot sent the same code in Telegram. If it doesn’t match, someone else messaged your bot first: choose Not me.' }),
      ),
      h(
        'div',
        { class: 'empty-actions pair tg-pair' },
        h('button', { class: 'btn secondary', 'data-key': 'tg-notme', onClick: () => tg('notMe') }, 'Not me'),
        h('button', { class: 'btn primary', 'data-key': 'tg-allow', onClick: () => tg('allow') }, 'Allow'),
      ),
    );
  }

  /** @param {TgSetup} su */
  function setupDone(su) {
    const names = su.allowed || [];
    const bot = su.bot?.username || '';
    return h(
      'div',
      { class: 'empty', role: 'status' },
      h('div', { class: 'empty-logo ok', 'aria-hidden': 'true' }, icon('check')),
      h(
        'div',
        { class: 'empty-text' },
        h('h2', { class: 'empty-title', text: su.more ? 'Account allowed' : 'Telegram is connected' }),
        h('p', {
          class: 'empty-desc',
          text: su.more ? `They can send prompts to @${bot} now.` : `@${bot} answers while its Claude session runs. Done starts the session in a terminal.`,
        }),
      ),
      names.length
        ? h(
            'div',
            { class: 'tg-pill' },
            h('span', { class: 'avatar xs', 'aria-hidden': 'true' }, initials(names[0])),
            `${names.length > 1 ? `${names.length} accounts` : names[0]} can send prompts`,
          )
        : null,
      h(
        'div',
        { class: 'empty-actions' },
        h('button', { class: 'btn primary wide', 'data-key': 'tg-done', onClick: () => tg('done') }, 'Done'),
        h(
          'button',
          {
            class: 'btn ghost wide',
            'data-key': 'tg-settings',
            onClick: () => {
              tgPage = {};
              tg('cancel');
            },
          },
          su.others ? 'Manage saved bots' : 'Bot settings',
        ),
      ),
    );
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
    // On, its text goes when the row of chips would not fit on one line (see fitChips). Off, it is an icon alone. The
    // text stays for screen readers, and in the title.
    const text = (/** @type {string} */ t) => h('span', { class: 'chip-text', text: t });
    if (on) return h('span', { class: 'chip ok chip-remote', title: "Remote Control works: new sessions use Claude Code's own login." }, icon('remote'), text('Remote Control'));
    if (!canSwitch) {
      return h('span', { class: 'chip chip-remote icon-only', title: 'Remote Control does not work: nobody is signed in to Claude Code.' }, icon('remoteOff'), text('Remote off'));
    }
    const to = switchingTo();
    const toLogin = to !== null && (to === '/login' || state?.accounts.some((a) => a.id === to && a.login) === true);
    return h(
      'button',
      {
        class: `chip chip-btn chip-remote icon-only${toLogin ? ' is-switching' : ''}`,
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

  /** Keeps each row of chips on one line: one that would wrap shows the Remote chip as its icon alone. */
  function fitChips() {
    for (const row of document.querySelectorAll('.chips')) {
      row.classList.remove('compact');
      const chips = /** @type {HTMLElement[]} */ (Array.from(row.children));
      if (chips.some((c) => c.offsetTop !== chips[0].offsetTop)) row.classList.add('compact');
    }
  }
  window.addEventListener('resize', fitChips);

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

  /** The switch, and a dot for each account that could take over, coloured by its status. @param {State} s @param {Card[]} others */
  function autoSwitch(s, others) {
    const on = s.autoSwitch;
    const ready = others.filter((a) => a.health === 'ready').length;
    const toggle = () => send(on ? 'autoSwitchOff' : 'autoSwitchOn');
    return h(
      'div',
      { class: 'auto' },
      h('span', { class: 'tile', 'aria-hidden': 'true' }, icon('swap')),
      h(
        'div',
        { class: 'auto-text', onClick: toggle },
        h('div', { class: 'auto-title', text: 'Auto-switch' }),
        h(
          'div',
          { class: 'auto-sub' },
          others.length ? h('span', { class: 'backups', 'aria-hidden': 'true' }, others.map((a) => h('span', { class: `backup ${a.health}` }))) : null,
          h('span', { class: 'auto-desc', text: on ? `${ready} of ${others.length} ready to take over` : 'Asks you before switching' }),
        ),
      ),
      h(
        'button',
        {
          class: 'switch',
          role: 'switch',
          'aria-checked': String(on),
          'aria-label': 'Auto-switch when the account in use hits its usage limit',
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
    const r = menu.getBoundingClientRect();
    const left = Math.max(4, Math.min(anchor ? x - r.width : x, window.innerWidth - r.width - 4));
    const below = y + r.height <= window.innerHeight - 4;
    const top = below ? y : Math.max(4, (anchor ? anchor.getBoundingClientRect().top - 4 : y) - r.height);
    menu.style.setProperty('left', `${left}px`);
    menu.style.setProperty('top', `${top}px`);
    menuReturn = anchor || /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="card:${CSS.escape(a.id)}"]`));
    anchor?.setAttribute('aria-expanded', 'true');
    /** @type {HTMLElement | null} */ (menu.querySelector('.menu-item:not([disabled])'))?.focus();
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
   */
  function openAddMenu(anchor, withPaste, focusAt = 0) {
    closeMenu();
    const ways = withPaste ? ADD_WAYS : ADD_WAYS.filter((w) => w[1] !== 'addPaste');
    menu = h(
      'div',
      { class: 'menu add-menu', role: 'menu', 'aria-label': 'Add an account', 'data-paste': withPaste ? 'yes' : 'no' },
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
    const r = menu.getBoundingClientRect();
    const left = Math.max(4, Math.min(a.left, window.innerWidth - width - 4));
    const top = a.bottom + 4 + r.height <= window.innerHeight - 4 ? a.bottom + 4 : Math.max(4, a.top - 4 - r.height);
    menu.style.setProperty('left', `${left}px`);
    menu.style.setProperty('top', `${top}px`);
    menuReturn = anchor;
    menuToggle = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    const items = /** @type {HTMLElement[]} */ (Array.from(menu.querySelectorAll('.menu-item')));
    (items[focusAt] || items[0])?.focus();
  }

  /** @param {HTMLElement | null} [focus] where focus goes back to; defaults to what opened the menu */
  function closeMenu(focus) {
    if (!menu) return;
    menu.remove();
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
  });
  window.addEventListener('blur', () => closeMenu(null));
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
    closeMenu(null);
    const active = document.activeElement;
    const focused = /** @type {HTMLElement | null} */ (active)?.getAttribute?.('data-key');
    // A text box being typed in keeps its caret across the redraw.
    const caret = active instanceof HTMLInputElement ? [active.selectionStart, active.selectionEnd] : null;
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
      tgShowToken = false;
    }
    const bots = t?.bots || [];
    if (tgSwitching && !bots.some((b) => b.id === tgSwitching && !b.active)) {
      tgSwitching = null;
      clearTimeout(tgSwitchTimer);
    }
    if (tgPage && !bots.length) tgPage = null;
    const page = tgPage?.bot ? bots.find((b) => b.id === tgPage?.bot) : undefined;
    if (tgPage?.bot && !page) tgPage = {};
    const parts = [];
    if (su) {
      parts.push(telegramSetup(su), footer(s));
    } else if (tgPage && t) {
      parts.push(page ? botPage(page, bots.length) : telegramPage(t), footer(s));
    } else if (!s.accounts.length) {
      parts.push(s.signIn ? signInView(s.signIn) : emptyState(), footer(s));
    } else {
      if (s.signIn) parts.push(signInBanner(s.signIn));
      parts.push(hero(s), sectionHead(s), accountList(s), addCard(), footer(s));
    }
    rendering = true;
    try {
      app.replaceChildren(...parts);
    } finally {
      rendering = false;
    }
    fitChips();
    updateClocks();
    const again = focused ? /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="${CSS.escape(focused)}"]`)) : null;
    again?.focus();
    if (caret && again instanceof HTMLInputElement) again.setSelectionRange(caret[0], caret[1]);
    const anchor = addOpen?.key ? /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="${CSS.escape(addOpen.key)}"]`)) : null;
    if (addOpen && anchor) openAddMenu(anchor, addOpen.paste, Math.max(0, addOpen.at));
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m && m.type === 'state') {
      state = m.state;
      vscode.setState(state);
      render();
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
