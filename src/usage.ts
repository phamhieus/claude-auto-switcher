import { spawn } from 'child_process';
import * as fs from 'fs';
import { parseProbeOutput, redactTokens, UsageWindow } from './core';
import { killTree, system32 } from './signin';

const PROBE_TIMEOUT_MS = 60_000;
const PROBE_MAX_OUTPUT = 2 * 1024 * 1024;

/**
 * One short Haiku request through Claude Code, the way Claude Code checks its own quota. The prompt comes last:
 * --tools takes several values and would swallow it.
 */
const PROBE_ARGS = [
  '-p',
  '--safe-mode', // no hooks, plugins, MCP servers or CLAUDE.md from the user's setup
  '--strict-mcp-config',
  '--no-session-persistence', // no transcript, so the transcript watcher never sees the probe
  '--tools',
  '',
  '--model',
  'haiku',
  '--max-turns',
  '1',
  '--output-format',
  'stream-json',
  '--verbose', // stream-json needs it with -p
  '--system-prompt',
  'Reply with the single word OK.',
  'quota',
];

/** Variables that would win over CLAUDE_CODE_OAUTH_TOKEN, or send the probe to another provider. */
const PROBE_UNSET = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

export type UsageResult = { ok: true; windows: UsageWindow[] } | { ok: false; error: string; retryAt?: number };

/**
 * Reads how much of its 5-hour and weekly windows an account has used, by running `claude -p` with the account's
 * token for one tiny Haiku request: Claude Code reports the windows from the answer's rate-limit headers.
 *
 * Anthropic's usage endpoint (/api/oauth/usage, what Claude Code's /usage reads) cannot be used: it needs the
 * user:profile scope, and tokens from `claude setup-token` only have user:inference, so it answers 403 (or 429,
 * since its rate limit applies before the token is checked).
 *
 * Each check costs a few tokens of the account's quota and a few seconds. The token goes to the claude process in
 * its environment only, never on its command line. workDir is the process's working folder.
 */
export function fetchUsage(token: string, workDir: string): Promise<UsageResult> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token };
    for (const name of PROBE_UNSET) delete env[name];
    try {
      fs.mkdirSync(workDir, { recursive: true });
    } catch {
      /* spawn reports it */
    }
    // The storage folder as working directory: no project settings. cmd /c also finds claude.cmd installs.
    const child =
      process.platform === 'win32'
        ? spawn(system32('cmd.exe'), ['/d', '/c', 'claude', ...PROBE_ARGS], { env, cwd: workDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn('claude', PROBE_ARGS, { env, cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (r: UsageResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish({ ok: false, error: 'Claude Code took too long to report usage' });
    }, PROBE_TIMEOUT_MS);
    child.stdout!.on('data', (d: Buffer) => {
      if (stdout.length < PROBE_MAX_OUTPUT) stdout += d.toString('utf8');
    });
    child.stderr!.on('data', (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString('utf8');
    });
    child.on('error', (e) => finish({ ok: false, error: `Could not start Claude Code (${e.message})` }));
    child.on('close', (code) => {
      const r = parseProbeOutput(stdout);
      if (r) return finish(r);
      const last = redactTokens(stderr).trim().split('\n').pop()?.trim();
      finish({ ok: false, error: `Claude Code did not report usage${last ? `: ${last.slice(0, 150)}` : ` (exit ${code})`}` });
    });
  });
}
