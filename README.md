# Claude Auto Switcher

A VS Code extension that keeps several Claude Code accounts, lets you pick the one in use, and switches to the next account automatically when one hits its usage limit.

## How it works

- Each account is a long-lived token (`sk-ant-oat01-…`, valid for one year) made by `claude setup-token`.
- Tokens are stored in VS Code SecretStorage (encrypted). The account list lives in the extension's global state.
- The account in use is the one whose token is in the `claudeCode.environmentVariables` setting, as `CLAUDE_CODE_OAUTH_TOKEN`. The Claude Code extension reads that setting each time it starts a session. Note that this setting is plain text in your user `settings.json`.
- Switching accounts replaces the token in that setting. **Open Claude sessions keep the old token** until you start a new chat or reload the window.
- The extension watches Claude Code transcripts (`~/.claude/projects/**/*.jsonl`). When a session reports `You've hit your … limit`, it marks that account as limited until the reset time Claude gave, then switches to the next enabled account that has usage left.
- When the reset time passes, the account is ready again. If the account in use is still blocked, the extension switches to the account that just came back.

## The Accounts view

Open **Claude Accounts** in the activity bar.

- **In use** at the top: the account in use (a dot on its avatar shows its status), its usage (5-hour and weekly, in percent, with a countdown to each window's reset), and a countdown bar when it is limited.
- **Auto-switch** switch, below that. Turn it off to get a prompt with a **Switch Account** button instead of an automatic switch. When it is off, the status bar item shows a crossed-out sync icon.
- **Account rows**, one per account, in priority order. The line under each name shows its usage (`5h 62% · 7d 24%`), or why it can't be used: limited (with a countdown to its reset), token rejected, or off. The refresh button above the rows checks usage again.
- **Add account**, below the rows.
  - Hover a row and click **Use** to switch to it, or double-click the row.
  - Drag a row to change its priority. Auto-switch tries accounts in this order.
  - The **⋯** button, or a right-click, opens: Use this account, Rename, Update token, Enable/Disable, Clear limit or error, Move up/down, Remove.
  - Keyboard: arrow keys move between rows, Alt+Up/Down reorders, Enter uses, Delete removes, Shift+F10 opens the menu.
- **Settings** and **Log** links at the bottom.

The view follows your color theme (dark, light and high contrast).

The status bar item `Claude 38% 2h 10m` shows the usage of the account in use, from the last usage check: the percent used of the window closest to its limit (5-hour or weekly), then the time until that window resets. Hover it to see which account and which window. It turns yellow at 90%. Click it for a quick pick of the accounts, with Add Account and the auto-switch toggle.

## Keyboard shortcuts

| Keys | Command | What it does |
| --- | --- | --- |
| `Ctrl+Alt+[` | Claude Accounts: Switch to Previous Account | Uses the account above the current one in the list |
| `Ctrl+Alt+]` | Claude Accounts: Switch to Next Account | Uses the account below the current one in the list |

- Both shortcuts wrap around the list. They skip accounts that are limited, disabled or have a rejected token. To use one of those anyway, pick it from the status bar quick pick.
- VS Code has no default binding for these keys. Arrow-key combinations were left alone: `Ctrl+Alt`, `Shift+Alt`, `Ctrl+Shift` and `Ctrl+Shift+Alt` with Up/Down already add cursors, copy lines, extend or column-select. `Win+Shift+Up/Down` never reach VS Code on Windows, which uses them to resize the window.
- When the terminal has focus, the terminal gets the keys. To switch from there, add `claudeAccounts.switchNext` and `claudeAccounts.switchPrevious` to `terminal.integrated.commandsToSkipShell`.
- On keyboard layouts where `Ctrl+Alt` acts as AltGr and `AltGr+[` types a character, rebind the keys.
- The switch behaves like any other: `claudeAccounts.afterSwitch` decides between a notification, a window reload or nothing.
- To change the keys, open **Keyboard Shortcuts** (`Ctrl+K Ctrl+S`) and search for `claudeAccounts.switch`.

## Usage

To see how much of each account's 5-hour and weekly windows is used, the extension runs Claude Code once per account: `claude -p` with the account's token, for one tiny Haiku request (no tools, no hooks or plugins, no saved session). Claude Code reports the windows it reads from the answer's rate-limit headers, the same check Claude Code makes for its own quota. The token is passed to the `claude` process in its environment, never on its command line.

- Each check uses a few tokens of the account's quota and takes a few seconds. On an account that has not been used for a while, it also starts the 5-hour window.
- The focused window checks every account that has not been checked for 10 minutes, one account at a time. The refresh button checks again at once.
- The last reading is kept, so it shows right after a reload, and the bars turn amber from 70% and red from 90%.
- Why not Anthropic's usage endpoint (`/api/oauth/usage`, what Claude Code's `/usage` reads)? It needs the `user:profile` scope, and tokens from `claude setup-token` only have `user:inference`, so it refuses them.

## Adding an account

1. Click **Add account** (or **Sign in with browser** when the list is empty), then choose:
   - **Sign in with the default browser**: when your browser is signed in to the account you want to add, or to no account.
   - **Copy the sign-in link**: when your browser is signed in to another account. Paste the link into a private window or another browser profile.
2. Sign in to **the account you want to add** and click **Authorize**. While you sign in, the view shows **Open browser**, **Copy link** and a way to cancel (a banner above the list, or the whole view while the list is empty).
3. The extension picks up the token and asks for a display name (the account email is a good choice). Leave it empty to use a default name.

Behind the scenes the extension runs `claude setup-token` out of sight (Windows: under `conhost --headless`; macOS and Linux: under `script`) and reads the token from its screen. The token stays in memory until it is saved to SecretStorage, and the log never shows it. If sign-in fails, the error has a **Run in Terminal** button for the manual way: run `claude setup-token`, copy the token, then use **Paste a token**.

Other ways to add an account:

- **Paste a token** (in the **Add account** list, or the Command Palette): a token you already made with `claude setup-token`.
- **Import the Token in Use** (Command Palette): the token already in `claudeCode.environmentVariables`.

When a token is rejected or about to expire, open the account's **⋯** menu, choose **Update token…** and sign in again.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `claudeAccounts.autoSwitch` | `true` | Switch accounts when the one in use hits a usage limit (the Auto-switch switch changes this) |
| `claudeAccounts.switchOnAuthError` | `true` | Switch accounts when Claude Code rejects the token in use |
| `claudeAccounts.switchBackWhenReset` | `true` | Switch to an account that just got its usage back when the one in use is still blocked |
| `claudeAccounts.afterSwitch` | `notify` | `notify`: a notification with New Chat and Reload Window. `reloadWindow`: reload at once. `none`: nothing |
| `claudeAccounts.fallbackCooldownMinutes` | `60` | Minutes to block an account when the reset time is unknown |
| `claudeAccounts.projectsDir` | (found automatically) | Folder of Claude Code transcripts |

## Known limits

- It only affects Claude Code sessions run by the VS Code extension, which reads `claudeCode.environmentVariables`. Claude running in a separate terminal is not affected.
- Each session is tied to the account in use when the extension first sees its transcript. If you reopen an old chat (one active in the last 6 hours) after switching, without reloading the window, a limit error from that chat may be blamed on the old account. Reloading the window after a switch is the safest choice.
- With several VS Code windows open, only the window that has the session's folder open reacts to that session's errors.
- Browser sign-in needs the `claude` command on your PATH, and the browser must run on the same machine, because the sign-in page reports back to `localhost`. With VS Code Remote, use the manual way. The macOS and Linux path (`script`) follows its documentation and has not been tried yet.
- When you run `claude setup-token` yourself, use a tall terminal. If its screen is taller than the terminal, `claude` draws only the bottom rows, and in a short terminal panel the token line is never printed. **Run in Terminal** opens the terminal in the editor area for this reason. Browser sign-in is not affected: it uses a hidden 200×60 console.
- The token is read from the `claude setup-token` screen. If a later Claude Code release changes the text on that screen, sign-in reports an error and you can use the manual way.

## Development

```bash
npm install
npm test          # compile and run the unit tests
npm run package   # build claude-auto-switcher.vsix
code --install-extension claude-auto-switcher.vsix
```
