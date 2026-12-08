# Claude Auto Switcher

Keep several Claude Code accounts in VS Code and switch to the next one automatically when the account in use hits its usage limit.

![The Accounts view: the account in use with its 5-hour and weekly usage, the auto-switch toggle and the list of accounts](docs/images/overview.png)

> An independent, unofficial extension. Not made by or affiliated with Anthropic.

## Features

- **Auto-switch** when the account in use hits its 5-hour or weekly limit, or its token is rejected.
- **Switch back** when an account gets its usage back and the one in use is still blocked.
- **Usage at a glance:** percent used and time to reset for every account, in the view and the status bar.
- **Browser sign-in:** add an account without copying tokens by hand.
- **Chats keep going:** after a switch, Claude chats restart on the new account once they finish their answer. Only Claude's tabs are closed and reopened; nothing else restarts.
- **Picks up where it stopped:** a chat cut off by a usage limit carries on by itself on the new account, with no need to type "continue".
- **Tokens stored encrypted** by your operating system.

## Requirements

- VS Code 1.94 or later, with the Claude Code extension.
- The `claude` command on your PATH, for sign-in and usage checks.

## Quick start

1. Open **Claude Accounts** in the activity bar.
2. Click **Sign in with browser**, sign in and click **Authorize**. Name the account: its email is a good name.
3. Repeat for each account. Drag the rows to set the order: auto-switch tries them from top to bottom.
4. Click **Use** on the account you want to start with.

Is your browser signed in to a different Claude account? Choose **Add account → Copy sign-in link** and open the link in a private window. You can also **Paste a token** you made with `claude setup-token`.

## How it works

- Each account is a one-year token from `claude setup-token`.
- Switching writes that token to `CLAUDE_CODE_OAUTH_TOKEN` in `claudeCode.environmentVariables`. Your other variables stay.
- The extension watches Claude Code's transcripts. When a session reports a usage limit, it marks that account until the reset time and switches to the next ready account.
- Claude Code reads the token only when a chat starts, so after a switch each VS Code window restarts its Claude chats once none is mid-answer: it closes and reopens Claude's tabs. Where a chat was stopped by a usage limit, it restarts the extensions instead, because only then does Claude Code continue the step (`claudeCode.continueAfterReload`). It does the same when Claude is in the side bar, which cannot be reopened from outside.
- Usage is checked with `/usage`, which is free, for your `/login` account and any account you sign in with **Check usage for free** in its **⋯** menu. For the other accounts it sends one tiny request, which costs a few tokens.

## Remote Control

Remote Control does not work with `setup-token` tokens. To use it, choose **Use Claude Code Login**, under the account in use or from the status bar. If your `/login` account is also in the list, name it with its email, or choose **This is my /login account** in its **⋯** menu, so the two share one usage limit.

## Shortcuts

- `Ctrl+Alt+]`: next account
- `Ctrl+Alt+[`: previous account

All commands are in the Command Palette under **Claude Accounts**.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeAccounts.autoSwitch` | `true` | Switch when the account in use hits a usage limit |
| `claudeAccounts.switchOnAuthError` | `true` | Switch when Claude Code rejects the token in use |
| `claudeAccounts.switchBackWhenReset` | `true` | Switch to an account that gets its usage back while the one in use is still blocked |
| `claudeAccounts.afterSwitch` | `restartClaude` | After a switch: `restartClaude` (reopen Claude's tabs; restart the extensions where a chat was stopped by a limit or Claude is in the side bar), `restartExtensions`, `reloadWindow`, `notify` or `none` |
| `claudeAccounts.fallbackCooldownMinutes` | `60` | How long an account stays blocked when the reset time is unknown |
| `claudeAccounts.projectsDir` | (empty) | Folder of Claude Code transcripts. Empty means `~/.claude/projects` |

## Privacy

- No telemetry and no server. The only network traffic goes through Claude Code to Anthropic.
- Tokens are kept in VS Code SecretStorage. The token in use is the exception: it is plain text in your user `settings.json`, so check whether Settings Sync syncs it.
- Tokens never appear in the log or in notifications.

## Troubleshooting

- **Still out of usage after a switch:** that chat started on the old account. It restarts once every Claude chat in the window finishes its answer (**Log** says which one it waits for). A chat in another tool, such as `claude` in a terminal, keeps the old account: start a new one.
- **A chat stopped by a limit did not carry on:** Claude Code continues a stopped step only within an hour of the stop, at most twice per chat, and only with `claudeCode.continueAfterReload` on. Otherwise type "continue" in the chat.
- **A Claude tab went missing after a switch:** run **Claude Code: Reopen Closed Session**. **Log** names the tab.
- **Token rejected:** choose **Update token…** in the account's **⋯** menu.
- **Browser sign-in fails:** run `claude setup-token` in a terminal and choose **Paste a token**.
- **Why did it switch?** Open **Log** at the bottom of the view.

## Known limits

- It only affects Claude Code in VS Code, not `claude` run in a terminal.
- Browser sign-in needs the browser on the same machine. With Remote SSH, WSL or containers, paste a token instead.

## License

[MIT](LICENSE)
