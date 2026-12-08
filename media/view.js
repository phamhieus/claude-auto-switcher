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
   *   health: 'ready'|'limited'|'rejected'|'disabled', limitLabel?: string, limitedUntil?: number,
   *   windowMs?: number, authError?: string, checking?: boolean, login?: boolean, loginActive?: boolean,
   *   usageLogin?: boolean, usageEmail?: string, usage?: Usage }} Card
   * @typedef {{ until: number, label: string, windowMs: number | null }} LoginLimit
   * @typedef {{ title: string, stage: 'starting'|'waiting', url?: string }} SignIn
   * @typedef {{ accounts: Card[], autoSwitch: boolean, signIn: SignIn | null, usageLoading?: boolean,
   *   using?: 'account'|'login'|'other', loginLimit?: LoginLimit | null, loginEmail?: string | null, loginName?: string | null,
   *   loginSignedOut?: boolean, version?: string }} State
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
    // The activity bar icon (media/accounts.svg): a spark inside two turning arrows.
    logo: S(
      '<path fill="currentColor" stroke-width=".5" d="M12.1 12L12.69 7.68Q12.48 5.82 12 6Q11.52 5.82 11.31 7.68L11.9 12ZM12.08 12.06L14.4 10.03Q15.03 8.87 14.57 8.68Q14.27 8.28 13.3 9.19L11.92 11.94ZM12.05 12.09L15.9 10.67Q17.33 9.65 16.95 9.3Q16.87 8.8 15.24 9.45L11.95 11.91ZM11.98 12.1L14.56 13.26Q15.76 13.31 15.75 12.81Q15.97 12.36 14.85 11.91L12.02 11.9ZM11.94 12.08L14.74 14.84Q16.22 15.65 16.37 15.17Q16.79 14.87 15.55 13.72L12.06 11.92ZM11.9 12.02L12.11 15.44Q12.64 16.8 13.08 16.55Q13.58 16.58 13.45 15.12L12.1 11.98ZM11.9 11.98L10.33 16.04Q10.1 17.9 10.61 17.84Q11.04 18.12 11.67 16.36L12.1 12.02ZM11.94 11.92L9.22 13.16Q8.31 14.07 8.7 14.39Q8.88 14.86 10.03 14.28L12.06 12.08ZM11.98 11.9L7.97 12.16Q6.34 12.73 6.6 13.16Q6.54 13.67 8.26 13.51L12.02 12.1ZM12.05 11.91L9.29 9.74Q7.89 9.21 7.78 9.71Q7.43 10.06 8.63 10.95L11.95 12.09ZM12.09 11.94L10.5 8.62Q9.44 7.46 9.13 7.86Q8.65 8.01 9.37 9.41L11.91 12.06Z"/>' +
        '<path d="M3.31 14.33A9 9 0 0 1 18.36 5.64M15.4 5.64h2.96V2.7M20.69 9.67A9 9 0 0 1 5.64 18.36M8.6 18.36H5.64v2.94"/>',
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
    vscode.postMessage({ type: 'command', command, id });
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

  /** "just now", "3m ago", "2h ago" */
  function ago(ts) {
    const ms = Date.now() - ts;
    return ms < 60000 ? 'just now' : `${rel(ms)} ago`;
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

  /** Status of an account: its words, its colour class, and what the line above the name in use says. */
  const HEALTH = {
    ready: { tone: '', text: 'Ready', inUse: 'In use' },
    limited: { tone: 'warn', text: 'Limited', inUse: 'In use · out of usage' },
    rejected: { tone: 'err', text: 'Token rejected', inUse: 'In use · token rejected' },
    disabled: { tone: 'muted', text: 'Off', inUse: 'In use · turned off' },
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

  /** Initials on a neutral disc; the large one carries a status dot. @param {Card} a @param {boolean} [large] */
  function avatar(a, large) {
    return h(
      'span',
      { class: `avatar${large ? ' lg' : ''}`, 'aria-hidden': 'true' },
      initials(a.label),
      large ? h('span', { class: `avatar-dot ${HEALTH[a.health].tone}` }) : null,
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

  /** Large usage figures for the account in use. @param {Card} a */
  function heroUsage(a) {
    const u = a.usage;
    if (!u || !u.windows.length) return h('div', { class: 'usage-empty', text: usageProblem(u) || 'No usage data yet' });
    return h(
      'div',
      { class: 'stats' },
      u.windows.map((w) =>
        h(
          'div',
          { class: `stat lvl-${level(w.percent)}`, title: w.resetsAt ? `${w.label} window resets ${clock(w.resetsAt)}` : null },
          h('div', { class: 'stat-label', text: w.label }),
          h('div', { class: 'stat-value' }, String(Math.round(w.percent)), h('span', { class: 'stat-unit', text: '%' })),
          h('div', { class: 'bar' }, h('div', { class: 'bar-fill', style: { '--p': `${w.percent}%` } })),
          h('div', { class: 'stat-foot' }, w.resetsAt ? countdown(w.resetsAt, 'Resets in ') : w.percent > 0 ? 'Reset time unknown' : 'Not started'),
        ),
      ),
    );
  }

  /** One line under an account's name: its usage ("5h 62% · 7d 24%"), or what is wrong with it. @param {Card} a */
  function rowStatus(a) {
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
    for (const el of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.js-ago'))) {
      el.textContent = `Updated ${ago(Number(el.dataset.at))}`;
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
            text: si.stage === 'starting' ? 'Getting the sign-in page ready…' : 'Sign in to the account you want, then click Authorize.',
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
      h('h2', { class: 'empty-title', text: si.title }),
      h('p', {
        class: 'empty-desc',
        text: si.stage === 'starting' ? 'Getting the sign-in page ready…' : 'Sign in to the account you want to add, then click Authorize.',
      }),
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
      h('div', { class: 'empty-links' }, h('button', { class: 'link', 'data-key': 'si-cancel', onClick: () => vscode.postMessage({ type: 'signIn', action: 'cancel' }) }, 'Cancel')),
    );
  }

  /** The account in use: who it is, how much usage it has left, and the auto-switch switch. @param {State} s */
  function hero(s) {
    const cur = s.accounts.find((a) => a.current);
    if (!cur || !cur.login) tokenNote = null; // shown again the next time its token comes into use
    // Only the other accounts can take over: the one in use (or linked to the login in use) does not count.
    const others = s.accounts.filter((a) => !inUse(a));
    const ready = { ready: others.filter((a) => a.health === 'ready').length, of: others.length };
    return h(
      'section',
      { class: 'now', 'aria-label': 'Account in use' },
      cur
        ? h(
            'div',
            { class: 'now-head' },
            avatar(cur, true),
            h(
              'div',
              { class: 'now-text' },
              h('div', { class: `now-eyebrow ${HEALTH[cur.health].tone}`, text: HEALTH[cur.health].inUse }),
              h('div', { class: 'now-name', title: `${cur.label}  ·  ${cur.tokenHint}`, text: cur.label }),
            ),
          )
        : s.using === 'login'
          ? loginHero(s)
          : h(
              'div',
              { class: 'now-text' },
              h('div', { class: 'now-name', text: 'No account in use' }),
              h('div', { class: 'now-sub', text: 'Claude Code is not using any account from this list. Pick one below.' }),
            ),
      cur && cur.health === 'limited' && cur.limitedUntil ? limitNote(cur) : null,
      cur && cur.health === 'rejected' ? h('div', { class: 'now-note', text: cur.authError || REJECTED }) : null,
      // The /login account on its token: the same account, but Remote Control works only through the login.
      cur && cur.login ? tokenInUseNote(cur.id) : null,
      cur ? heroUsage(cur) : null,
      s.using !== 'login'
        ? h(
            'button',
            {
              class: 'link now-link',
              'data-key': 'use-login',
              title: "Remote Control does not work with account tokens. New sessions use the account you signed in to with /login instead.",
              onClick: () => send('useLogin'),
            },
            'Use Claude Code login for Remote Control',
          )
        : null,
      autoSwitch(s, ready),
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
      text: 'Its token is in use, not /login, so Remote Control does not work. Use Claude Code login below: it is the same account.',
    });
  }

  /**
   * Claude Code's own login in use. With a linked account (the same Claude account) it shows that account and its usage.
   * @param {State} s
   */
  function loginHero(s) {
    const l = s.accounts.find((a) => a.login);
    const lim = s.loginLimit;
    const email = s.loginEmail || '';
    const name = s.loginName || '';
    const note = s.loginSignedOut
      ? h('div', { class: 'now-note', text: 'Nobody is signed in to Claude Code. Run /login in a Claude chat.' })
      : lim
        ? limitNote({ limitedUntil: lim.until, limitLabel: lim.label, windowMs: lim.windowMs })
        : null;
    if (l) {
      return [
        h(
          'div',
          { class: 'now-head' },
          avatar(l, true),
          h(
            'div',
            { class: 'now-text' },
            h('div', { class: `now-eyebrow ${lim ? 'warn' : ''}`, text: lim ? 'In use · Claude Code login · out of usage' : 'In use · Claude Code login' }),
            h('div', { class: 'now-name', title: [l.label, "Claude Code's own login (/login)", name, email].filter(Boolean).join('  ·  '), text: l.label }),
            h('div', { class: 'now-sub', title: 'Signed in with /login in Claude Code, so Remote Control works.', text: signedInAs(l.label) }),
          ),
        ),
        note,
        heroUsage(l),
      ];
    }
    return [
      h(
        'div',
        { class: 'now-text' },
        h('div', { class: `now-eyebrow ${lim ? 'warn' : ''}`, text: lim ? 'In use · Claude Code login · out of usage' : 'In use · Claude Code login' }),
        h('div', { class: 'now-name', title: [name, email].filter(Boolean).join('  ·  ') || null, text: name || email || 'Claude Code login' }),
        name && email ? h('div', { class: 'now-sub', text: email }) : null,
        h('div', {
          class: 'now-sub',
          text: 'New sessions use the account you signed in to with /login, so Remote Control works. Pick an account below to switch.',
        }),
        s.loginSignedOut
          ? null
          : h('div', {
              class: 'now-sub',
              text: email
                ? `Is it in the list too? Name it ${email}, or choose "This is my /login account" in its ⋯ menu.`
                : 'Is that account in the list too? Choose "This is my /login account" in its ⋯ menu.',
            }),
      ),
      note,
    ];

    /** "Hieu · me@example.com · Remote Control on", leaving out what the label already says. @param {string} label */
    function signedInAs(label) {
      const same = (/** @type {string} */ x) => x.toLowerCase() === label.trim().toLowerCase();
      return [name, email].filter((x) => x && !same(x)).concat('Remote Control on').join(' · ');
    }
  }

  /** @param {State} s @param {{ ready: number, of: number }} ready */
  function autoSwitch(s, ready) {
    const on = s.autoSwitch;
    const toggle = () => send(on ? 'autoSwitchOff' : 'autoSwitchOn');
    return h(
      'div',
      { class: 'auto' },
      h(
        'div',
        { class: 'auto-text', onClick: toggle },
        h('div', { class: 'auto-title', text: 'Auto-switch' }),
        h('div', { class: 'auto-desc', text: on ? `${ready.ready} of ${ready.of} ready to take over` : 'Asks you before switching' }),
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

  /** "Accounts 5 · Updated 3m ago ↻" @param {State} s */
  function sectionHead(s) {
    const times = s.accounts.map((a) => a.usage?.fetchedAt || 0).filter(Boolean);
    const newest = times.length ? Math.max(...times) : 0;
    return h(
      'div',
      { class: 'section-head' },
      h('span', { class: 'section-title', text: 'Accounts' }),
      h('span', { class: 'count', text: String(s.accounts.length) }),
      h('span', { class: 'grow' }),
      newest ? h('span', { class: 'js-ago section-hint', 'data-at': newest }) : null,
      h(
        'button',
        {
          class: `icon-btn${s.usageLoading ? ' is-loading' : ''}`,
          'data-key': 'refresh',
          title: s.usageLoading ? 'Checking usage…' : 'Refresh usage',
          'aria-label': 'Refresh usage',
          'aria-busy': s.usageLoading ? 'true' : null,
          onClick: () => send('refreshUsage'),
        },
        icon(s.usageLoading ? 'loader' : 'refresh'),
      ),
    );
  }

  /** @param {Card} a @param {number} i @param {number} n */
  function accountCard(a, i, n) {
    return h(
      'li',
      {
        class: `card health-${a.health}${a.current ? ' is-current' : ''}${a.checking ? ' is-checking' : ''}`,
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
          if (!inUse(a)) send('use', a.id);
        },
      },
      h('span', { class: 'grip', title: 'Drag to reorder' }, icon('grip')),
      avatar(a),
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
        // Shown on hover or focus, floating over the end of the row text. Hidden while a check runs: the bar under the row shows it.
        h(
          'span',
          { class: 'row-actions' },
          a.checking
            ? null
            : h(
                'button',
                {
                  class: 'icon-btn row-refresh',
                  'data-key': 'refresh:' + a.id,
                  title: `Refresh usage of ${a.label}`,
                  'aria-label': `Refresh usage of ${a.label}`,
                  onClick: (e) => {
                    e.stopPropagation();
                    send('refreshUsage', a.id);
                  },
                  onDblclick: (e) => e.stopPropagation(), // a double click on the card switches to the account
                },
                icon('refresh'),
              ),
          inUse(a)
            ? null
            : h(
                'button',
                {
                  class: 'btn small use',
                  'data-key': 'use:' + a.id,
                  title: a.login
                    ? `Use ${a.label} through Claude Code's own login (/login), so Remote Control works`
                    : `Use ${a.label} in Claude Code`,
                  onClick: (e) => {
                    e.stopPropagation();
                    send('use', a.id);
                  },
                },
                'Use',
              ),
        ),
        a.current
          ? h('span', { class: 'in-use', text: 'In use' })
          : a.loginActive
            ? h('span', { class: 'in-use', title: "In use through Claude Code's own login (/login)", text: 'In use' })
            : null,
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
    const free = a.usageLogin ? `  ·  usage checked for free${a.usageEmail ? ` as ${a.usageEmail}` : ''}` : '';
    return h('span', { class: 'name', title: `${a.label}  ·  ${a.tokenHint}${free}`, text: a.label });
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
      h('div', { class: 'empty-logo', 'aria-hidden': 'true' }, icon('logo')),
      h('h2', { class: 'empty-title', text: 'No accounts yet' }),
      h('p', {
        class: 'empty-desc',
        text: 'Add each Claude Code account once. When one runs out of usage, the next one takes over.',
      }),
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
      ),
      h(
        'div',
        { class: 'empty-links' },
        h('button', { class: 'link', 'data-key': 'empty-paste', onClick: () => send('addWithToken') }, 'Paste a token'),
        h('span', { class: 'link-sep', 'aria-hidden': 'true', text: '·' }),
        h('button', { class: 'link', 'data-key': 'empty-import', onClick: () => send('importCurrent') }, 'Import current token'),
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
    items.push(['Rename…', 'rename', 'edit'], ['Update token…', 'updateToken', 'key']);
    items.push(a.login ? ['Unlink from /login', 'toggleLogin', 'link'] : ['This is my /login account', 'toggleLogin', 'link']);
    // The account linked to /login already checks its usage through the login, for free.
    if (a.usageLogin) items.push(['Stop free usage checks', 'usageSignOut', 'close']);
    else if (!a.login) items.push(['Check usage for free (sign in)…', 'usageSignIn', 'external']);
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
    const parts = [];
    if (!s.accounts.length) {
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
    } else if (m && m.type === 'startRename' && typeof m.id === 'string') {
      startRename(m.id, m.fresh === true, typeof m.suggested === 'string' ? m.suggested : undefined);
    }
  });
  setInterval(updateClocks, 20_000);
  render();
  vscode.postMessage({ type: 'ready' });
})();
