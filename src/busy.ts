import * as fs from 'fs';
import * as path from 'path';

/** A session that wrote nothing for this long is not working, though its transcript stops mid-turn: it was closed or it crashed. */
export const IDLE_AFTER_MS = 15 * 60 * 1000;
/**
 * Claude Code continues a step cut short (claudeCode.continueAfterReload) when it restarts its sessions after an
 * extension restart, unless the step stopped more than this long ago.
 */
export const CONTINUE_MAX_AGE_MS = 60 * 60 * 1000;
/** Subagents of a session are looked at only when its transcript changed within this: a subagent does not run longer. */
const SUBAGENT_WINDOW_MS = 6 * 60 * 60 * 1000;
/** Bytes read from the end of a transcript to find its last message. */
const TAIL_BYTES = 512 * 1024;
/** Stop reasons that end a turn. tool_use, pause_turn and a missing one (still streaming) do not. */
const TURN_ENDS = new Set(['end_turn', 'stop_sequence', 'refusal']);
/** User lines of a local command (/model, ! bash): no request to the model follows them. */
const LOCAL_COMMAND = /^<(command-name|command-message|command-args|local-command-[a-z]+|bash-input|bash-stdout|bash-stderr)>/;

export type TurnState = 'working' | 'idle';

export interface Turn {
  state: TurnState;
  /** The session's folder, from its last message. */
  cwd?: string;
  /** The turn ended on a usage limit or a rejected token: the account's fault, not the step's. Only when true. */
  stopped?: true;
}

interface Line {
  type?: string;
  cwd?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isApiErrorMessage?: boolean;
  error?: string;
  message?: { stop_reason?: string | null; content?: unknown };
}

/**
 * Whether a Claude Code session is in the middle of a turn, from the end of its transcript: the last message of the
 * main chain. Claude is working after a prompt or a tool result (waiting for the model) and after a tool call (running
 * it, or waiting for permission). It is idle after a final answer, an API error (a usage limit is one) or an
 * interruption. System lines, meta lines, compact summaries and local commands are skipped: they neither start nor end
 * a turn. Undefined when the text holds no message.
 */
export function turnState(text: string): Turn | undefined {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i].trim();
    if (!raw) continue;
    let o: Line;
    try {
      o = JSON.parse(raw) as Line;
    } catch {
      continue; // the first line of a tail is usually cut
    }
    if (!o || typeof o !== 'object' || o.isSidechain || o.isMeta || o.isCompactSummary) continue;
    if (o.type === 'assistant') {
      const stop = o.message?.stop_reason;
      if (o.isApiErrorMessage) {
        const stopped = o.error === 'rate_limit' || o.error === 'authentication_failed';
        return stopped ? { state: 'idle', cwd: o.cwd, stopped } : { state: 'idle', cwd: o.cwd };
      }
      const ended = typeof stop === 'string' && TURN_ENDS.has(stop);
      return { state: ended ? 'idle' : 'working', cwd: o.cwd };
    }
    if (o.type !== 'user') continue; // system lines and Claude Code's own records
    const content = o.message?.content;
    const parts: unknown[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    const texts = parts
      .filter((p): p is { type: 'text'; text: string } => (p as { type?: unknown })?.type === 'text' && typeof (p as { text?: unknown }).text === 'string')
      .map((p) => p.text.trimStart());
    if (texts.some((t) => t.startsWith('[Request interrupted by user'))) return { state: 'idle', cwd: o.cwd };
    if (parts.some((p) => (p as { type?: unknown })?.type === 'tool_result')) return { state: 'working', cwd: o.cwd };
    if (texts.length && texts.every((t) => LOCAL_COMMAND.test(t))) continue;
    return { state: 'working', cwd: o.cwd }; // a prompt, or a task notification Claude answers
  }
  return undefined;
}

/**
 * Finds the Claude Code sessions that are working now: their transcript (<dir>/<project>/<session>.jsonl) ends
 * mid-turn, and the session or one of its subagents (<dir>/<project>/<session>/subagents/) wrote within IDLE_AFTER_MS.
 * Also the ones stopped by the account, and the ones used lately. A transcript is read again only when it changed.
 */
export class BusySessions {
  private readonly seen = new Map<string, { mtimeMs: number; size: number; turn: Turn | undefined }>();

  constructor(private readonly dir: string) {}

  /** The transcripts of working sessions whose folder owns(cwd) accepts. */
  async working(owns: (cwd: string | undefined) => boolean, now = Date.now()): Promise<string[]> {
    const out: string[] = [];
    for (const { file, st } of await this.transcripts(now, SUBAGENT_WINDOW_MS)) {
      let last = st.mtimeMs;
      // While a subagent runs, the session waits for its result and writes nothing to its own transcript.
      if (now - last > IDLE_AFTER_MS) last = Math.max(last, await newestWrite(path.join(file.slice(0, -'.jsonl'.length), 'subagents')));
      if (now - last > IDLE_AFTER_MS) continue;
      const turn = await this.turnOf(file, st);
      // No message found (a last line too long to read whole): count it as working until it goes quiet.
      if ((turn?.state ?? 'working') === 'working' && owns(turn?.cwd)) out.push(file);
    }
    return out;
  }

  /**
   * The transcripts of sessions whose folder owns(cwd) accepts that stopped on a usage limit or a rejected token within
   * CONTINUE_MAX_AGE_MS: Claude Code continues them after an extension restart.
   */
  async stopped(owns: (cwd: string | undefined) => boolean, now = Date.now()): Promise<string[]> {
    const out: string[] = [];
    for (const { file, st } of await this.transcripts(now, CONTINUE_MAX_AGE_MS)) {
      const turn = await this.turnOf(file, st);
      if (turn?.stopped && owns(turn.cwd)) out.push(file);
    }
    return out;
  }

  /** The transcripts of sessions whose folder owns(cwd) accepts that wrote within withinMs. */
  async recent(owns: (cwd: string | undefined) => boolean, withinMs: number, now = Date.now()): Promise<string[]> {
    const out: string[] = [];
    for (const { file, st } of await this.transcripts(now, withinMs)) {
      if (owns((await this.turnOf(file, st))?.cwd)) out.push(file);
    }
    return out;
  }

  /** The transcripts (<dir>/<project>/<session>.jsonl) changed within withinMs. */
  private async transcripts(now: number, withinMs: number): Promise<Array<{ file: string; st: fs.Stats }>> {
    const out: Array<{ file: string; st: fs.Stats }> = [];
    for (const project of await dirents(this.dir)) {
      if (!project.isDirectory()) continue;
      const pd = path.join(this.dir, project.name);
      for (const e of await dirents(pd)) {
        if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
        const file = path.join(pd, e.name);
        try {
          const st = await fs.promises.stat(file);
          if (now - st.mtimeMs <= withinMs) out.push({ file, st });
        } catch {
          /* file vanished */
        }
      }
    }
    return out;
  }

  private async turnOf(file: string, st: fs.Stats): Promise<Turn | undefined> {
    const known = this.seen.get(file);
    if (known && known.mtimeMs === st.mtimeMs && known.size === st.size) return known.turn;
    let turn: Turn | undefined;
    try {
      turn = turnState(await readTail(file, st.size));
    } catch {
      turn = undefined;
    }
    this.seen.set(file, { mtimeMs: st.mtimeMs, size: st.size, turn });
    return turn;
  }
}

async function dirents(dir: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** The latest modification time of the files in dir, 0 when there are none. */
async function newestWrite(dir: string): Promise<number> {
  let newest = 0;
  for (const e of await dirents(dir)) {
    if (!e.isFile()) continue;
    try {
      newest = Math.max(newest, (await fs.promises.stat(path.join(dir, e.name))).mtimeMs);
    } catch {
      /* file vanished */
    }
  }
  return newest;
}

async function readTail(file: string, size: number): Promise<string> {
  const length = Math.min(size, TAIL_BYTES);
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, size - length);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}
