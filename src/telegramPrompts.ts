import * as crypto from 'crypto';
import * as http from 'http';
import { AddressInfo } from 'net';
import { editHtml, editRich, InlineButton, isBotCommandText, PROMPT_BUTTON_PREFIX, sendHtml, sendRich } from './telegramSetup';

// The Telegram session's permission prompts and questions, on Telegram, with every choice they have.
//
// Claude Code relays to the plugin only some permission prompts, with Allow and Deny, and never its questions
// (AskUserQuestion). So the session runs with a PermissionRequest hook (hookSettings) that hands VS Code each prompt and
// question as it opens in the terminal. VS Code sends it to the people allowed to message the bot, with a button for each
// choice, and answers the hook with what they pick. The terminal's prompt stays open meanwhile: whichever answer comes
// first counts, and Claude Code ends the hook's request when the prompt is answered there.
//
// The plugin, patched (pluginWithVsCodePrompts), hands VS Code the presses of these buttons, a message that answers a
// question, and each prompt Claude Code relays to it, so that it does not send its own Allow and Deny as well. A prompt
// Claude Code does not relay is one that a hook may refuse but not allow (an MCP tool that requires the user's own
// interaction): its Yes is typed into the terminal, as the person on Telegram would at the keyboard.
//
// A question, and a permission prompt with more than Yes and No, goes as a rich message, its buttons in it, on the left,
// each option with what it says under it; if Telegram does not take one, as a plain message with buttons under it.

/** How long a permission prompt waits to see whether Claude Code relays it to the plugin too. */
export const RELAY_WAIT_MS = 2_000;
/** How long a prompt may take to close after VS Code typed a choice into the terminal. */
const KEYS_WAIT_MS = 5_000;
/** The hook's own time limit, in seconds: an answer from Telegram may come hours later. */
export const HOOK_TIMEOUT_S = 24 * 60 * 60;
/**
 * A space is written on a hook's answer this often while it waits: the answer is JSON, which may start with spaces, and
 * HTTP clients give up on a request that stays quiet for minutes.
 */
const KEEP_ALIVE_MS = 60_000;
const MAX_BODY = 2 * 1024 * 1024;
/** Telegram takes 4096 characters a message; what is left over goes to option previews. */
const TEXT_BUDGET = 3_600;
const BUTTON_MAX = 60;
/** A button in a rich message is as wide as the message, so a choice can read whole. */
const RICH_BUTTON_MAX = 120;

/** What a PermissionRequest hook gets: the parts used here. */
export interface HookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  permission_suggestions?: PermissionUpdate[];
  mcp_server?: { name?: string };
}

/** A permission update Claude Code suggests for a prompt (an option such as "don't ask again"), handed back as is. */
export interface PermissionUpdate {
  type?: string;
  behavior?: string;
  destination?: string;
  rules?: Array<{ toolName?: string; ruleContent?: string }>;
  mode?: string;
  directories?: string[];
}

/** One question of AskUserQuestion. */
export interface Question {
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string; preview?: string }>;
  multiSelect?: boolean;
}

/** The decision a PermissionRequest hook answers with. */
export type Decision =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown>; updatedPermissions?: PermissionUpdate[] }
  | { behavior: 'deny'; message: string };

/** A choice of a permission prompt: what the hook answers, or keys typed into the terminal (see the top). */
export interface Choice {
  label: string;
  answer: Decision | { keys: string };
}

/** What Claude reads when the person on Telegram picks No. Claude goes on, so it can tell them on Telegram. */
export const DENIED = 'The person on Telegram said no to this. Do not do it another way: tell them on Telegram, and wait for what they say.';

/** Tools that Claude Code lets a hook allow only with their input handed back. */
const ALLOW_WITH_INPUT = new Set(['ExitPlanMode']);

/** The settings that give the session the hook, for --settings. */
export function hookSettings(port: number, key: string): object {
  return {
    hooks: {
      PermissionRequest: [{ hooks: [{ type: 'http', url: `http://127.0.0.1:${port}/hook`, timeout: HOOK_TIMEOUT_S, headers: { Authorization: `Bearer ${key}` } }] }],
    },
  };
}

/** The hook's answer. */
export function hookOutput(d: Decision): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } });
}

/**
 * The choices of a permission prompt, as the terminal shows them: Yes, each option Claude Code suggests (don't ask again,
 * allow all edits…), No. relayed: Claude Code relayed the prompt to the plugin, so the hook may allow it; else Yes is
 * typed into the terminal, and only Yes and No are offered.
 */
export function permissionChoices(input: HookInput, relayed: boolean): Choice[] {
  const no: Choice = { label: 'No', answer: { behavior: 'deny', message: DENIED } };
  const tool = input.tool_name ?? '';
  if (!relayed && !ALLOW_WITH_INPUT.has(tool)) return [{ label: 'Yes', answer: { keys: '1' } }, no];
  const yes: Decision = ALLOW_WITH_INPUT.has(tool) ? { behavior: 'allow', updatedInput: input.tool_input ?? {} } : { behavior: 'allow' };
  const more = (input.permission_suggestions ?? []).flatMap((s): Choice[] => {
    const label = suggestionLabel(s);
    return label ? [{ label, answer: { ...yes, updatedPermissions: [s] } }] : [];
  });
  return [{ label: 'Yes', answer: yes }, ...more, no];
}

/** The words of an option Claude Code suggests, as a choice. Undefined for one that is not a way to say yes. */
export function suggestionLabel(s: PermissionUpdate): string | undefined {
  const where =
    s.destination === 'session'
      ? ' this session'
      : s.destination === 'userSettings'
        ? ' in every project'
        : s.destination === 'projectSettings' || s.destination === 'localSettings'
          ? ' in this project'
          : '';
  if (s.type === 'addRules' && s.behavior === 'allow') {
    const rules = (s.rules ?? []).map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)).filter(Boolean);
    return rules.length ? `Yes, and don't ask again for ${rules.join(', ')}${where}` : undefined;
  }
  if (s.type === 'setMode' && s.mode) return s.mode === 'acceptEdits' ? 'Yes, and allow all edits this session' : `Yes, and switch to ${s.mode} mode`;
  if (s.type === 'addDirectories' && s.directories?.length) return `Yes, and allow access to ${s.directories.join(', ')}${where}`;
  return undefined;
}

/** "Bash", or "claude-artifacts › read_shared_artifact" for an MCP tool. */
export function toolTitle(input: HookInput): string {
  const name = input.tool_name ?? 'a tool';
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${input.mcp_server?.name || m[1]} › ${m[2]}` : name;
}

/** The tool's input, a line a field ("command: npm test"), but its description, which is shown on its own. */
export function inputLines(input: Record<string, unknown> | undefined, max = 1_500): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(input ?? {})) {
    if (k === 'description' && typeof v === 'string') continue;
    lines.push(`${k}: ${cut(typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v)), 600)}`);
  }
  return cut(lines.join('\n'), max);
}

/** A permission prompt as a Telegram message (HTML). The choices are listed when there are more than Yes and No. */
export function permissionHtml(input: HookInput, choices: Choice[]): string {
  const desc = input.tool_input?.description;
  const fields = inputLines(input.tool_input);
  const parts = [`🔐 <b>Claude asks to use ${esc(toolTitle(input))}</b>`];
  if (typeof desc === 'string' && desc.trim()) parts.push(`<i>${esc(cut(desc.trim(), 300))}</i>`);
  if (fields) parts.push(`<pre>${esc(fields)}</pre>`);
  if (choices.length > 2) parts.push(choices.map((c, i) => `${i + 1}. ${esc(c.label)}`).join('\n'));
  return parts.join('\n\n');
}

/**
 * A button for each choice, coloured as the demo shows them: ✅ Yes in green, the other ways of saying yes in blue, ❌ No in
 * red. Yes and No side by side; longer lists one a row.
 */
export function permissionButtons(id: string, choices: Choice[], max = BUTTON_MAX): InlineButton[][] {
  const buttons = choices.map((c, i): InlineButton => {
    const no = 'behavior' in c.answer && c.answer.behavior === 'deny';
    return {
      text: cut(`${no ? '❌' : '✅'} ${c.label}`, max),
      callback_data: buttonData(id, 0, i),
      style: no ? 'danger' : i === 0 ? 'success' : 'primary',
    };
  });
  return buttons.length <= 2 ? [buttons] : buttons.map((b) => [b]);
}

/**
 * A permission prompt as a rich message: the tool, what it is for and its input, then a button for each choice, one a
 * line, on the left, each in full. end: what it shows once answered, in place of the buttons.
 */
export function permissionRich(id: string, input: HookInput, choices: Choice[], end?: string): string {
  const desc = input.tool_input?.description;
  const fields = inputLines(input.tool_input);
  const parts = [`<h4>🔐 Claude asks to use ${esc(toolTitle(input))}</h4>`];
  if (typeof desc === 'string' && desc.trim()) parts.push(`<p><i>${esc(cut(desc.trim(), 300))}</i></p>`);
  if (fields) parts.push(`<pre>${esc(fields)}</pre>`);
  if (end !== undefined) parts.push(`<p>${end}</p>`);
  else parts.push(...permissionButtons(id, choices, RICH_BUTTON_MAX).flat().map((b) => richRow([b])));
  return parts.join('\n');
}

/**
 * One question of AskUserQuestion as a Telegram message (HTML): what to pick, each option with its description and its
 * preview (a sketch, a diagram, code), shortened to fit one message.
 */
export function questionHtml(q: Question, index: number, total: number): string {
  const head = `❓ <b>${esc(q.header?.trim() || 'Question')}</b>${total > 1 ? ` · ${index + 1} of ${total}` : ''}`;
  const option = (o: Question['options'][number], n: number) => `<b>${esc(optionName(o.label, n))}</b>${o.description ? ` — ${esc(o.description)}` : ''}`;
  const room = previewRoom(q, index, total);
  const options = q.options.map((o, n) => (o.preview?.trim() ? `${option(o, n)}\n<pre>${previewText(o.preview, room)}</pre>` : option(o, n)));
  return [head, esc(q.question), ...options, howToAnswer(q)].join('\n\n');
}

/**
 * One question of AskUserQuestion as a rich message, read as a list of options: the options numbered, each with its
 * description and its preview, when any has one; under them a button for each option, together, on the left, then Done
 * when several may be picked (the buttons of questionButtons). end: what it shows once answered or no longer asked: the
 * options as a list, the ones in picked ticked, and end under them unless it is empty.
 */
export function questionRich(id: string, index: number, total: number, q: Question, picked: ReadonlySet<number> = new Set(), end?: string): string {
  const parts = [`<h4>❓ ${esc(questionTitle(q, index, total))}</h4>`, paragraphs(q.question)];
  if (end !== undefined) {
    parts.push(`<ul>${q.options.map((o, n) => `<li><input type="checkbox"${picked.has(n) ? ' checked' : ''}>${esc(o.label)}</li>`).join('')}</ul>`);
    if (end) parts.push(`<p>${end}</p>`);
    return parts.join('\n');
  }
  if (q.options.some((o) => o.description?.trim() || o.preview?.trim())) {
    const room = previewRoom(q, index, total);
    for (const [n, o] of q.options.entries()) {
      parts.push(`<p><b>${esc(optionName(o.label, n))}</b>${o.description?.trim() ? ` — <i>${esc(o.description.trim())}</i>` : ''}</p>`);
      if (o.preview?.trim()) parts.push(`<pre>${previewText(o.preview, room)}</pre>`);
    }
  }
  parts.push(...questionButtons(id, index, q, picked).map(richRow));
  parts.push(`<footer>${esc(howToAnswer(q))}</footer>`);
  return parts.join('\n');
}

const questionTitle = (q: Question, index: number, total: number) => `${q.header?.trim() || 'Question'}${total > 1 ? ` · ${index + 1} of ${total}` : ''}`;
const howToAnswer = (q: Question) => `${q.multiSelect ? 'Pick one or more, then tap Done.' : 'Pick one.'} Or send your own answer as a message.`;

/** How many characters each option's preview may take, for the question to fit in one message. */
function previewRoom(q: Question, index: number, total: number): number {
  const previews = q.options.filter((o) => o.preview?.trim()).length;
  if (!previews) return 0;
  const plain = [questionTitle(q, index, total), q.question, ...q.options.map((o, n) => `${n + 1}. ${o.label} — ${o.description ?? ''}`), howToAnswer(q)].join('\n\n').length;
  return Math.max(200, Math.floor((TEXT_BUDGET - plain) / previews) - 15);
}

const previewText = (preview: string, room: number) => esc(cut(preview.replace(/\s+$/, ''), room));

/** Text as paragraphs of a rich message, a line each. */
function paragraphs(text: string): string {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => `<p>${esc(l)}</p>`)
    .join('\n');
}

/** Buttons in a line of their own in a rich message, on the left. */
function richRow(buttons: InlineButton[]): string {
  const button = (b: InlineButton) => `<tg-button type="callback_data"${b.style ? ` style="${b.style}"` : ''} data="${esc(b.callback_data)}">${esc(b.text)}</tg-button>`;
  return `<tg-button-row align="left">${buttons.map(button).join('')}</tg-button-row>`;
}

/**
 * A button for each option, one a line, numbered as the options are listed, all alike, as options look: plain, the one
 * Claude recommends with ⭐ (not in colour, which would read as picked). Picked (when several may be): green, with ✓.
 * Then Done in blue, with how many are picked.
 */
export function questionButtons(id: string, index: number, q: Question, picked: ReadonlySet<number> = new Set()): InlineButton[][] {
  const rows = q.options.map((o, n): InlineButton[] => {
    const name = optionName(o.label, n);
    const text = picked.has(n) ? `✓ ${name}` : name;
    return [{ text: cut(text, BUTTON_MAX), callback_data: buttonData(id, index, n), ...(picked.has(n) ? { style: 'success' as const } : {}) }];
  });
  if (!q.multiSelect) return rows;
  return [...rows, [{ text: picked.size ? `Done (${picked.size})` : 'Done', callback_data: buttonData(id, index, 'd'), style: 'primary' }]];
}

/** "2. Blue", and "1. Deploy now ⭐" for "Deploy now (Recommended)". */
export function optionName(label: string, n: number): string {
  const plain = label.replace(RECOMMENDED, ' ').trim();
  return plain && plain !== label.trim() ? `${n + 1}. ${cut(plain, BUTTON_MAX - 6)} ⭐` : `${n + 1}. ${label}`;
}

const RECOMMENDED = /\s*\(recommended\)\s*/i;

/** The questions of AskUserQuestion, if its input has them as expected. */
export function readQuestions(input: Record<string, unknown> | undefined): Question[] | undefined {
  const qs = input?.questions;
  if (!Array.isArray(qs) || !qs.length) return undefined;
  const ok = qs.every(
    (q) =>
      q &&
      typeof q.question === 'string' &&
      Array.isArray(q.options) &&
      q.options.length > 0 &&
      q.options.every((o: unknown) => !!o && typeof (o as { label?: unknown }).label === 'string'),
  );
  return ok ? (qs as Question[]) : undefined;
}

/**
 * AskUserQuestion's input with the answers in it, for the hook to allow it with: each question's text to the label
 * picked (several joined with ", ") or the words typed, and the preview of the option picked.
 */
export function withAnswers(input: Record<string, unknown> | undefined, answered: ReadonlyArray<{ question: string; answer: string; preview?: string }>): Record<string, unknown> {
  const answers: Record<string, string> = {};
  const annotations: Record<string, { preview: string }> = {};
  for (const a of answered) {
    answers[a.question] = a.answer;
    if (a.preview) annotations[a.question] = { preview: a.preview };
  }
  return { ...(input ?? {}), answers, ...(Object.keys(annotations).length ? { annotations } : {}) };
}

/** Text for Telegram's HTML: only &, < and > need escaping. */
export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** s in at most n characters (whole code points), with … at the end when it was longer. */
export function cut(s: string, n: number): string {
  const chars = Array.from(s);
  return chars.length <= n ? s : `${chars.slice(0, Math.max(0, n - 1)).join('')}…`;
}

const buttonData = (id: string, part: number, choice: number | 'd') => `${PROMPT_BUTTON_PREFIX}${id}:${part}:${choice}`;
const BUTTON_DATA = new RegExp(`^${PROMPT_BUTTON_PREFIX}([a-z0-9]+):(\\d+):(\\d+|d)$`);

// ------------------------------------------------------------------ the server

/** The bot the session runs on, and the chats of the people allowed to message it. */
export interface PromptTarget {
  token: string;
  chats: string[];
}

export interface PromptRelayDeps {
  /** Undefined while no session of this window runs on a bot. */
  target(): PromptTarget | undefined;
  /** Types keys into the session's terminal. False when it is not open in this window. */
  press(keys: string): boolean;
  log: { info(msg: string): void; warn(msg: string): void };
  /** Telegram, replaced in tests. */
  send?: typeof sendHtml;
  edit?: typeof editHtml;
  sendRich?: typeof sendRich;
  editRich?: typeof editRich;
  relayWaitMs?: number;
  keysWaitMs?: number;
  keepAliveMs?: number;
}

/** A message sent for a prompt: part is the question it shows (0 for a permission prompt). */
interface Sent {
  chat: string;
  id: number;
  part: number;
  /** Sent as a rich message (its buttons in it), not a plain one. */
  rich: boolean;
  /** Shows the answer already: left as it is. */
  final?: boolean;
}

/** What a message of a prompt shows: as a rich message, when it is one, and as a plain one with its buttons. */
interface View {
  rich?: string;
  html: string;
  buttons: InlineButton[][];
}

interface QuestionState {
  q: Question;
  /** The options picked; the one, when only one may be. */
  picked: Set<number>;
  answer?: string;
  /** The answer is words sent on Telegram, not an option. */
  typed?: boolean;
  preview?: string;
}

/** A prompt or question waiting in the session, while its hook's request is open. */
interface Ask {
  id: string;
  input: HookInput;
  res: http.ServerResponse;
  token: string;
  questions?: QuestionState[];
  choices?: Choice[];
  /** Whether Claude Code relayed it to the plugin; undefined until that is known. */
  relayed?: boolean;
  sent: Sent[];
  /** Answered, or no longer asked. */
  done: boolean;
  /** What its messages say once done. */
  outcome?: string;
  /** The choice typed into the terminal, while the prompt closes. */
  typing?: string;
  keepAlive?: NodeJS.Timeout;
}

/**
 * The server the session's hook and the patched plugin call, on 127.0.0.1 with a key of its own (see the top). One per
 * window; it runs on while the window does.
 */
export class PromptRelay {
  private server?: http.Server;
  private port?: number;
  private key = crypto.randomBytes(24).toString('hex');
  private readonly asks = new Map<string, Ask>();
  private readonly send: typeof sendHtml;
  private readonly edit: typeof editHtml;
  private readonly sendRich: typeof sendRich;
  private readonly editRich: typeof editRich;

  constructor(private readonly deps: PromptRelayDeps) {
    this.send = deps.send ?? sendHtml;
    this.edit = deps.edit ?? editHtml;
    this.sendRich = deps.sendRich ?? sendRich;
    this.editRich = deps.editRich ?? editRich;
  }

  /**
   * Listens, if it does not yet, and tells where, with the key to give. saved: where a session started before still
   * calls (the extension host restarted while it ran), taken again if the port is free.
   */
  async listen(saved?: { port: number; key: string }): Promise<{ port: number; key: string }> {
    if (this.server && this.port !== undefined) return { port: this.port, key: this.key };
    const server = http.createServer((req, res) => void this.handle(req, res));
    // A request comes whole at once; only the hook's answer takes long, and that is the server's own.
    server.requestTimeout = 0;
    server.timeout = 0;
    let port: number | undefined;
    if (saved) {
      try {
        port = await listenOn(server, saved.port);
        this.key = saved.key;
      } catch (e) {
        this.deps.log.warn(`Telegram prompts: port ${saved.port} is taken (${(e as Error).message}); the session started before cannot reach VS Code.`);
      }
    }
    port ??= await listenOn(server, 0);
    this.server = server;
    this.port = port;
    return { port, key: this.key };
  }

  dispose(): void {
    for (const a of this.asks.values()) clearInterval(a.keepAlive);
    this.asks.clear();
    this.server?.closeAllConnections();
    this.server?.close();
    this.server = undefined;
    this.port = undefined;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      if (req.method !== 'POST' || !this.authorized(req.headers.authorization)) return void res.writeHead(403).end();
      const body = parse(await readBody(req));
      switch (req.url) {
        case '/hook':
          return await this.onHook(body as HookInput, res);
        case '/relay':
          return reply(res, (await this.onRelay(body as { tool_name?: string })) ? 200 : 404);
        case '/button':
          return reply(res, 200, await this.onButton(body as { data?: string; from?: string }));
        case '/text':
          return reply(res, (await this.onText(body as { from?: string; chat?: string; text?: string })) ? 200 : 204);
        default:
          return void res.writeHead(404).end();
      }
    } catch (e) {
      this.deps.log.warn(`Telegram prompts: ${(e as Error).message}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  }

  private authorized(header: string | undefined): boolean {
    const want = Buffer.from(`Bearer ${this.key}`);
    const got = Buffer.from(header ?? '');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }

  /** A prompt or question opened in the session: on Telegram until it is answered there or in the terminal. */
  private async onHook(input: HookInput, res: http.ServerResponse): Promise<void> {
    const target = this.deps.target();
    const questions = input?.tool_name === 'AskUserQuestion' ? readQuestions(input.tool_input) : undefined;
    const usable = input?.hook_event_name === 'PermissionRequest' && typeof input.tool_name === 'string' && (input.tool_name !== 'AskUserQuestion' || questions);
    // Nothing to show it with: the terminal alone asks.
    if (!usable || !target?.chats.length) return void res.writeHead(200).end();

    const ask: Ask = { id: crypto.randomBytes(4).toString('hex'), input, res, token: target.token, sent: [], done: false };
    this.asks.set(ask.id, ask);
    res.on('close', () => {
      if (!ask.done) void this.closed(ask);
    });
    const keepAliveMs = this.deps.keepAliveMs ?? KEEP_ALIVE_MS;
    res.writeHead(200, { 'content-type': 'application/json' });
    ask.keepAlive = setInterval(() => res.write(' '), keepAliveMs);

    if (questions) {
      ask.questions = questions.map((q) => ({ q, picked: new Set<number>() }));
      for (const i of questions.keys()) await this.sendAll(ask, target, i);
    } else {
      ask.relayed = await this.relayOf(ask);
      ask.choices = permissionChoices(input, ask.relayed);
      if (!ask.done) await this.sendAll(ask, target, 0);
    }
    if (!ask.sent.length && !ask.done) {
      // Telegram took none of the messages: the terminal alone asks.
      this.forget(ask);
      res.end();
    }
  }

  /** Waits a moment for Claude Code to relay the prompt to the plugin (onRelay). */
  private async relayOf(ask: Ask): Promise<boolean> {
    const until = Date.now() + (this.deps.relayWaitMs ?? RELAY_WAIT_MS);
    while (ask.relayed === undefined && !ask.done && Date.now() < until) await sleep(50);
    return ask.relayed ?? false;
  }

  /**
   * Claude Code relayed a prompt to the plugin. True: it is one shown here (the plugin sends nothing of its own). False:
   * none is, so the plugin sends its Allow and Deny.
   */
  private async onRelay(params: { tool_name?: string }): Promise<boolean> {
    const until = Date.now() + (this.deps.relayWaitMs ?? RELAY_WAIT_MS);
    for (;;) {
      const ask = [...this.asks.values()].find((a) => !a.done && a.relayed === undefined && a.input.tool_name === params?.tool_name);
      if (ask) {
        ask.relayed = true;
        return true;
      }
      if (Date.now() >= until) return false;
      await sleep(50);
    }
  }

  /** A press of one of the buttons: what Telegram shows the person who pressed it. */
  private async onButton(p: { data?: string; from?: string }): Promise<string> {
    const m = BUTTON_DATA.exec(String(p?.data ?? ''));
    if (!m) return 'Unknown button.';
    if (!this.deps.target()?.chats.includes(String(p.from))) return 'You may not answer this.';
    const ask = this.asks.get(m[1]);
    if (!ask || ask.done) return 'This was answered already.';
    if (ask.questions) return this.pick(ask, Number(m[2]), m[3]);
    const choice = m[3] === 'd' ? undefined : ask.choices?.[Number(m[3])];
    if (!choice) return 'Unknown choice.';
    if ('keys' in choice.answer) return this.type(ask, choice.label, choice.answer.keys);
    const outcome = choice.answer.behavior === 'allow' ? `✅ ${choice.label}` : `❌ ${choice.label}`;
    this.finish(ask, choice.answer, esc(outcome));
    return outcome;
  }

  /** A question's option pressed, or Done. */
  private async pick(ask: Ask, part: number, which: string): Promise<string> {
    const s = ask.questions?.[part];
    if (!s || s.answer !== undefined) return 'This was answered already.';
    if (which === 'd') {
      if (!s.picked.size) return 'Pick at least one first, or send your own answer.';
      s.answer = [...s.picked].sort((a, b) => a - b).map((n) => s.q.options[n].label).join(', ');
      await this.answered(ask, part);
      return `✅ ${s.answer}`;
    }
    const n = Number(which);
    const o = s.q.options[n];
    if (!o) return 'Unknown choice.';
    if (s.q.multiSelect) {
      if (s.picked.has(n)) s.picked.delete(n);
      else s.picked.add(n);
      await this.editPart(ask, part);
      return `${s.picked.has(n) ? '✓' : '○'} ${o.label}`;
    }
    s.picked = new Set([n]);
    s.answer = o.label;
    s.preview = o.preview;
    await this.answered(ask, part);
    return `✅ ${o.label}`;
  }

  /**
   * A message from someone allowed, while a question waits in their chat: the answer to the first question not answered
   * yet. False when no question waits, and for the extension's own commands.
   */
  private async onText(p: { from?: string; chat?: string; text?: string }): Promise<boolean> {
    const text = typeof p?.text === 'string' ? p.text.trim() : '';
    if (!text || isBotCommandText(text) || !this.deps.target()?.chats.includes(String(p.from))) return false;
    const ask = [...this.asks.values()].find((a) => !a.done && a.questions?.some((s) => s.answer === undefined) && a.sent.some((s) => s.chat === String(p.chat)));
    if (!ask?.questions) return false;
    const part = ask.questions.findIndex((s) => s.answer === undefined);
    ask.questions[part].answer = text;
    ask.questions[part].typed = true;
    await this.answered(ask, part);
    return true;
  }

  /** A question got its answer: its messages show it, and once all have one, the hook answers with them. */
  private async answered(ask: Ask, part: number): Promise<void> {
    const s = ask.questions![part];
    await this.editPart(ask, part, `✅ <b>${esc(cut(s.answer ?? '', 500))}</b>`);
    if (ask.questions!.every((x) => x.answer !== undefined)) {
      const answers = ask.questions!.map((x) => ({ question: x.q.question, answer: x.answer!, preview: x.preview }));
      this.finish(ask, { behavior: 'allow', updatedInput: withAnswers(ask.input.tool_input, answers) });
    }
  }

  /**
   * Types a choice into the terminal, for a prompt a hook may not allow. Only when it is the one prompt open, so the keys
   * reach it; it counts once Claude Code ends the hook's request (the prompt closed).
   */
  private async type(ask: Ask, label: string, keys: string): Promise<string> {
    if ([...this.asks.values()].some((a) => a !== ask && !a.done)) return 'Another prompt is open in VS Code: answer there.';
    if (ask.typing) return 'Answering in VS Code…';
    ask.typing = label;
    if (!this.deps.press(keys)) {
      ask.typing = undefined;
      return 'The session is not open in VS Code.';
    }
    const until = Date.now() + (this.deps.keysWaitMs ?? KEYS_WAIT_MS);
    while (!ask.done && Date.now() < until) await sleep(100);
    if (ask.done) return `✅ ${label}`;
    ask.typing = undefined;
    return 'VS Code could not answer it: answer in VS Code.';
  }

  /** Answers the hook; outcome: what its messages say from now on (questions show theirs already). */
  private finish(ask: Ask, d: Decision, outcome?: string): void {
    this.forget(ask);
    ask.res.end(hookOutput(d));
    if (outcome) void this.settle(ask, outcome);
  }

  /** The hook's request ended before an answer from here: the prompt was answered in the terminal, or went. */
  private async closed(ask: Ask): Promise<void> {
    this.forget(ask);
    await this.settle(ask, ask.typing ? `✅ ${esc(ask.typing)}` : '⏹ Answered in VS Code.');
  }

  private forget(ask: Ask): void {
    ask.done = true;
    clearInterval(ask.keepAlive);
    this.asks.delete(ask.id);
  }

  /** Puts outcome under each message of the ask that does not show an answer yet, and takes their buttons away. */
  private async settle(ask: Ask, outcome: string): Promise<void> {
    ask.outcome = outcome;
    for (const s of ask.sent) await this.finalize(ask, s);
  }

  private async finalize(ask: Ask, s: Sent): Promise<void> {
    if (s.final || !ask.outcome) return;
    s.final = true;
    await this.show(ask, s, ask.outcome);
  }

  /** The messages of one question show its picks, or, with outcome, its answer, and no buttons. */
  private async editPart(ask: Ask, part: number, outcome?: string): Promise<void> {
    for (const s of ask.sent) {
      if (s.part !== part || s.final) continue;
      if (outcome) s.final = true;
      await this.show(ask, s, outcome);
    }
  }

  /** Puts on a message sent what it shows now. */
  private async show(ask: Ask, s: Sent, end?: string): Promise<void> {
    const v = this.view(ask, s.part, end);
    const edited = s.rich && v.rich ? this.editRich(ask.token, s.chat, s.id, v.rich) : this.edit(ask.token, s.chat, s.id, v.html, v.buttons);
    await edited.catch((e) => {
      if (!/not modified/i.test((e as Error).message)) this.deps.log.warn(`Telegram prompts: could not update a message: ${(e as Error).message}`);
    });
  }

  /**
   * What a message of the ask shows for one part: its buttons, or, with end, what it shows once answered or no longer
   * asked. A question that was answered with its buttons shows the options picked, ticked, not end.
   */
  private view(ask: Ask, part: number, end?: string): View {
    const s = ask.questions?.[part];
    if (s) {
      const total = ask.questions!.length;
      const html = questionHtml(s.q, part, total);
      if (end === undefined) return { rich: questionRich(ask.id, part, total, s.q, s.picked), html, buttons: questionButtons(ask.id, part, s.q, s.picked) };
      const picked = s.answer !== undefined && !s.typed;
      return { rich: questionRich(ask.id, part, total, s.q, picked ? s.picked : new Set(), picked ? '' : end), html: `${html}\n\n${end}`, buttons: [] };
    }
    const choices = ask.choices ?? [];
    const html = permissionHtml(ask.input, choices);
    const rich = choices.length > 2 ? permissionRich(ask.id, ask.input, choices, end) : undefined;
    return end === undefined ? { rich, html, buttons: permissionButtons(ask.id, choices) } : { rich, html: `${html}\n\n${end}`, buttons: [] };
  }

  /**
   * Sends a part of the ask to each chat: as a rich message when it is one, else, or if Telegram does not take that, as a
   * plain one. One sent after the ask was done gets its outcome at once.
   */
  private async sendAll(ask: Ask, target: PromptTarget, part: number): Promise<void> {
    for (const chat of target.chats) {
      const v = this.view(ask, part);
      let s: Sent | undefined;
      if (v.rich) {
        try {
          s = { chat, id: (await this.sendRich(ask.token, chat, v.rich)).message_id, part, rich: true };
        } catch (e) {
          this.deps.log.warn(`Telegram prompts: Telegram did not take a rich message (${(e as Error).message}); sending a plain one.`);
        }
      }
      try {
        s ??= { chat, id: (await this.send(ask.token, chat, v.html, v.buttons)).message_id, part, rich: false };
      } catch (e) {
        this.deps.log.warn(`Telegram prompts: could not message ${chat}: ${(e as Error).message}`);
        continue;
      }
      ask.sent.push(s);
      if (ask.done) await this.finalize(ask, s);
    }
  }
}

function listenOn(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const failed = (e: Error) => {
      server.off('listening', listening);
      reject(e);
    };
    const listening = () => {
      server.off('error', failed);
      resolve((server.address() as AddressInfo).port);
    };
    server.once('error', failed);
    server.once('listening', listening);
    server.listen(port, '127.0.0.1');
  });
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('request too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function reply(res: http.ServerResponse, code: number, text = ''): void {
  res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(text);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
