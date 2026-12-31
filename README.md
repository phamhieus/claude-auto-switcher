# Claude Auto Switcher

Keep several Claude Code accounts in VS Code and switch to the next one automatically when the account in use hits its usage limit.

![The Accounts view, dark and light: the account in use with its usage and whether Remote Control works, the auto-switch toggle and the list of accounts](docs/images/overview.png)

> An independent, unofficial extension. Not made by or affiliated with Anthropic.

**User guide:** [a page for each feature](docs/guide/README.md), with steps, what each label means and fixes.

## Features

- **Auto-switch** when the account in use hits its 5-hour or weekly limit, or its token is rejected.
- **Switch back** when an account gets its usage back and the one in use is still blocked.
- **Switch before the limit**, if you want: at a percent of the 5-hour or weekly usage you choose.
- **Terminals too:** `claude` run in VS Code's terminals uses the account in use.
- **Usage at a glance:** percent used and time to reset for every account, in the view and the status bar. A plan with only a weekly limit, such as Ultra, shows it as one large figure, with an **Ultra** tag.
- **Remote Control at a glance:** under the account in use, **Remote ready** says new chats can use Remote Control; **Remote off** says they cannot, and clicking it switches to your `/login` account.
- **Browser sign-in:** add an account without copying tokens by hand.
- **Telegram:** chat with a Claude session from your phone and approve what it runs, through Claude Code's telegram plugin. The session follows the account in use, and from your phone `/quota` shows its usage while `/next` and `/previous` switch accounts.
- **All open chats reload:** after each account switch, every VS Code window restarts its extensions once Claude finishes its answer. Claude Code restores its chats on the new account, including chats in the side bar and unnamed tabs. While Claude is still answering, **Switch queued** says so.
- **Picks up where it stopped:** a chat cut off by a usage limit carries on by itself on the new account, with no need to type "continue".
- **Tokens stored encrypted** by your operating system.

## Requirements

- VS Code 1.94 or later, with the Claude Code extension.
- The `claude` command, for sign-in and usage checks. If it is not on your PATH, the one that comes with the Claude Code extension is used.

## Install and update

- **From the Marketplace:** install [Claude Auto Switcher](https://marketplace.visualstudio.com/items?itemName=phamhieus.claude-auto-switcher), or search for it in the Extensions view. VS Code keeps it up to date.
- **From a `.vsix` file:** in the Extensions view, choose **⋯ → Install from VSIX…** and pick the file. A newer file installed over the old one updates it; reload the window when VS Code asks.

Your accounts, tokens and saved logins stay when you update.

## Quick start

1. Open **Claude Accounts** in the activity bar.
2. Click **Sign in with browser**, sign in and click **Authorize**. The account is named with its email; change the name if you like.
3. Repeat for each account.
4. Drag the rows to set the order: auto-switch tries them from top to bottom.
5. Point at the account you want to start with and click **Use**, or double-click it.

Is your browser signed in to a different Claude account? Choose **Add account → Copy sign-in link** and open the link in a private window. You can also **Paste a token** you made with `claude setup-token`.

## How it works

- An account added with the browser is a login from `claude auth login`, saved in a folder of its own: one sign-in gives its email, Remote Control and free usage checks. Switching to it moves that login into Claude Code's own login (`/login`); see [Remote Control](#remote-control).
- Where Claude Code keeps logins out of reach of the extension (macOS, or Credential Manager on Windows), or with `claudeAccounts.switchLogins` off, a second sign-in follows, for a one-year token from `claude setup-token`. A token can also be pasted, or added later with **Add a token** in the account's **⋯** menu.
- Switching to an account with a token, and no login to move, writes the token to `CLAUDE_CODE_OAUTH_TOKEN` in `claudeCode.environmentVariables`. Your other variables stay.
- VS Code's integrated terminals get the same variable, so `claude` run there uses the same account. New terminals get it at once; VS Code offers to relaunch the ones already open.
- It can also switch before the limit, at auto-switch thresholds you set: a percent of the 5-hour usage and one of the weekly usage, whichever comes first, to the next account whose usage is under both. Both are 100% by default, so it switches only at the usage limit. Click the line under the Auto-switch switch to change them: drag a slider, or click its figure to type a percent. A mark across each usage bar shows a threshold under 100%, and a note says **Switched to …** after an automatic switch.
- The extension watches Claude Code's transcripts. When a session reports a usage limit, it marks that account until the reset time and switches to the next ready account.
- Claude Code reads the account only when a chat starts. By default, every account switch, manual or automatic, restarts the extensions in each VS Code window once no Claude chat there is mid-answer. Claude Code restores all open chats with the new account, including side-bar chats and unnamed tabs, so the switch does not depend on finding a tab by its title or detecting its process. This also restarts the other extensions; the window, editors and terminals stay open. New chats use the new account at once; while Claude is still answering, the window where you switched shows **Switch queued**, the others show it in the status bar, and it goes away when the chats restart. A recently interrupted step can continue when `claudeCode.continueAfterReload` is on. Set `claudeAccounts.afterSwitch` to `restartClaude` if you prefer reopening named Claude tabs first, with an extension restart only for detected chats left on the old account or chats stopped by an account limit.
- Usage is checked with `/usage`, which is free, for your `/login` account and any account with a saved login (**Save a login for Remote Control** in its **⋯** menu). For the other accounts it sends one tiny request, which costs a few tokens. Refresh them all from the view's title bar, or one account with **Refresh usage** in its **⋯** menu.

## Remote Control

Remote Control does not work with `setup-token` tokens: it needs a login. Under the account in use, **Remote ready** shows that new chats have Remote Control; **Remote off**, that they do not. There are two ways to get it.

**Save a login for each account** (Windows and Linux). Accounts added with the browser have one already. For accounts added with a token, choose **Save a login for Remote Control** in the account's **⋯** menu and sign in to that account in your browser. From then on, switching to the account, by hand or automatically, moves its login into Claude Code's own login (`/login`), so Remote Control works on it. The login that was in `/login` goes back to its own account first. Nothing opens in your browser when you switch.

- Each login works in one place at a time: moving it signs the other side in and retires the old copy, as Claude Code does when it renews a login.
- Before anything moves, the account's saved login is checked. If moving it into `/login` fails, the previous login is put back.
- `/login` is replaced only if its account is in your list, so its login can be kept. Otherwise the account's token is used, and you are told why. An account added with a login only has no token, so it is not switched to.
- If an account's saved login stops working (signed out elsewhere, or `/login` signed in to another account by hand while it was there), you are asked to sign in to it again. An account with a token goes back to its token meanwhile.
- It needs Claude Code to keep logins in a file, as it does on Windows and Linux. On macOS, or where Claude Code keeps logins in Credential Manager, the account's token is used instead.
- Turn it off with `claudeAccounts.switchLogins`.

**Or use Claude Code's own login as it is.** Click the struck-out remote mark under the account in use, or click the account in the status bar and choose **Claude Code login**. If your `/login` account is also in the list, name it with its email, or choose **This is my /login account** in its **⋯** menu, so the two share one usage limit.

## Telegram

Claude Code's `telegram` plugin (Channels, a research preview) connects a Telegram bot to a running `claude` session: what you send the bot goes to the session, and Claude answers in Telegram. The extension runs that session for you, in a VS Code terminal, and sends its permission prompts and questions to Telegram with a button for each choice (one or several, with previews), so you can answer from your phone.

1. Find the **Telegram** row of the view, under **Auto-switch**, and turn its switch on. If this computer lacks something Telegram remote needs (Claude Code, Bun or the plugin), the box under it lists what is missing. **Install** installs it with the official installers; their output goes to **Log**. **Cancel**, or turning the switch off, closes the box and stops an install under way. With nothing missing, the next step opens at once.
2. In Telegram, send `/newbot` to [@BotFather](https://t.me/BotFather) and copy the token it gives you. Paste it in the popup that opens, and click **Next**.
3. Send any message to your bot. The popup shows who sent it: click **Allow** if it is you (**Deny** waits for another message). Everyone else is ignored.
4. The popup closes and the session starts in a VS Code terminal, in the workspace folder; the first time, answer Claude Code's questions there.

- The row's switch starts and stops the session. The bot answers only while the session runs; closing its terminal stops it too.
- The row says what the session is doing (**Running a prompt…**, **Replied just now**), or what needs doing first, with a button for it: **Token rejected** (paste a new one), **Stopped with an error** (its terminal says why), **No one allowed yet**. **Runs in another window**: the switch offers to stop the other one.
- Click the line under **Telegram** for the bot menu: every bot you saved, with a check on the one in use. Click a bot to put it in use, the trash button beside it to remove it, or **Add a bot**.
- You can save several bots (say, one for home and one for work); one is in use at a time. Picking another in the menu puts it in use: a session running starts again on it, in the same chat. Each bot keeps its own list of who may message it.
- **Telegram…** in the view's **⋯** menu (or the Command Palette) has the rest: show or stop the session, open the bot in Telegram, **Allow Someone Else…** and **Remove Someone…**.
- The plugin runs on [Bun](https://bun.sh). If Bun goes missing later, starting the session offers to install it (winget on Windows).
- Buttons under the bot's message box show the usage left (**📊 Quota**), list the accounts with a button for each (**📋 Accounts**), and switch to the previous or next one. You can type commands too: `/quota` for the usage of the account in use, `/next` or `/previous` to move Claude to another ready account, `/switch 2` or `/switch work` for a given one, and `/accounts` to list them with their usage. VS Code answers these itself, so they work even when the account in use is out of usage.
- Claude writes each answer in the session too, so you can read the chat in its terminal or in Claude Code's panel.
- While Claude works on your message, the bot shows "typing…" until it answers, however long that takes.
- After a switch of accounts the session starts again on the new account, in the same chat, once it is not mid-answer, and the bot tells you. If the old account ran out of usage, send "continue" to finish what was cut short.
- `/start` and `/help` get a short guide with the buttons. To answer them in place of the plugin, whose answer explains pairing codes this extension does not use, the extension edits the plugin's `server.ts` so that, in its own Telegram session only, the plugin passes these commands on. Elsewhere the plugin is unchanged.
- Only this session gets the bot token. A token in the plugin's `.env` (from `/telegram:configure`) is moved into VS Code, because every Claude session reads that file: each tab would start the bot, and they would take each other's messages.

## Shortcuts

- `Ctrl+Alt+]`: next account
- `Ctrl+Alt+[`: previous account

All commands are in the Command Palette under **Claude Accounts**.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeAccounts.autoSwitch` | `true` | Switch when the account in use hits a usage limit |
| `claudeAccounts.switchAt5HourPercent` | `100` | Also switch when the account in use has used this percent of its 5-hour usage, to the next account whose usage, read in the last 30 minutes, is under both thresholds. `100`, the default, waits for the usage limit. Usage is read about every 10 minutes, so a usage limit can still come first. An account you pick yourself while it is past a threshold is kept until those windows reset |
| `claudeAccounts.switchAtWeeklyPercent` | `100` | The same for the weekly usage. Whichever threshold is reached first switches. The older `claudeAccounts.switchAtPercent` still counts for both while neither is set |
| `claudeAccounts.switchOnAuthError` | `true` | Switch when Claude Code rejects the token in use |
| `claudeAccounts.switchBackWhenReset` | `true` | Switch to an account that gets its usage back while the one in use is still blocked |
| `claudeAccounts.afterSwitch` | `restartExtensions` | After each manual or automatic switch, restart the extensions in every VS Code window once Claude is idle, restoring all open Claude chats with the new account. Other choices: `restartClaude` (reopen named Claude tabs first, with an extension restart when needed), `reloadWindow` (reload the whole window), `notify` or `none` |
| `claudeAccounts.switchLogins` | `true` | Switching to an account with a saved login moves that login into Claude Code's `/login`, so Remote Control works on it |
| `claudeAccounts.useInTerminals` | `true` | Give VS Code's integrated terminals the account in use, so `claude` run there uses it |
| `claudeAccounts.fallbackCooldownMinutes` | `60` | How long an account stays blocked when the reset time is unknown |
| `claudeAccounts.projectsDir` | (empty) | Folder of Claude Code transcripts. Empty means `~/.claude/projects` |

## Privacy

- No telemetry and no server. The only network traffic goes through Claude Code to Anthropic, and, once you connect a Telegram bot, to Telegram's Bot API (checking the token when you connect it and when VS Code starts, waiting for a message when you allow someone, and telling you about a switch).
- The Telegram bot token is kept in VS Code SecretStorage, and given only to the Telegram session's terminal. Anyone you allow to message the bot can approve commands on this computer. The session's prompts reach VS Code through a hook on 127.0.0.1, with a key of their own.
- Tokens are kept in VS Code SecretStorage. The token in use is the exception: it is plain text in your user `settings.json`, so check whether Settings Sync syncs it.
- Saved logins are kept by Claude Code itself, each in a Claude Code config folder of its own inside VS Code's storage for this extension. Claude Code keeps them the way it keeps `/login`: on Windows and Linux in a plain-text `.credentials.json` in your user folder.
- The token in use is also in the environment of VS Code's terminals, where any program you run there can read it. VS Code is told not to save it. Turn `claudeAccounts.useInTerminals` off if you do not want that.
- Tokens never appear in the log or in notifications.

## Troubleshooting

- **Still out of usage after a switch:** that chat started on the old account. With the default `claudeAccounts.afterSwitch: restartExtensions`, all open Claude chats reload once every Claude chat in the window finishes its answer (**Log** says which one it waits for). If you previously selected another mode, choose `restartExtensions` to reload all chats after each switch. A chat in another tool keeps the old account: start a new chat.
- **A chat stopped by a limit did not carry on:** Claude Code can continue a stopped step after an extension restart, within an hour of the stop, at most twice per chat, and only with `claudeCode.continueAfterReload` on. In `restartClaude` mode, switching by hand only reopens tabs, so a stopped chat may need a message. Otherwise type "continue" in the chat.
- **Remote Control says "Claude.ai login expired":** that chat started while an account token was in use, and keeps the token until it restarts, even after you switch to your `/login` account. Wait for the chats to restart after the switch (**Switch queued** shows while Claude finishes its answer), or run **Developer: Reload Window**.
- **A Claude tab went missing after a switch:** run **Claude Code: Reopen Closed Session**. **Log** names the tab.
- **`claude` in a VS Code terminal still uses the old account:** that terminal was open before the switch. Relaunch it from the warning on its tab, or open a new one.
- **Token rejected:** choose **Update token…** in the account's **⋯** menu.
- **Switching used the token, not the saved login:** **Log** says why. Usually the saved login no longer works (choose **Remove saved login**, then save it again), or `/login` holds an account that is not in your list.
- **A resumed chat asks which account it belongs to:** it started on another account. Answer it, or set `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` in `claudeCode.environmentVariables`.
- **Browser sign-in fails:** run `claude setup-token` in a terminal and choose **Paste a token**.
- **Why did it switch?** Open **Log** at the bottom of the view.
- **Other Claude chats say the telegram plugin failed to start:** expected. The plugin is on for every session, but only the Telegram session gets the bot token.
- **The bot does not answer:** check the **Telegram** row: its switch on, and the line under it naming the bot. Amber or red text says what is wrong. Two sessions running the same bot (in two windows, say) take each other's messages: the row says **Runs in another window**, and its switch offers to stop the other one.

## Known limits

- It only affects Claude Code in VS Code and `claude` run in VS Code's terminals. In a terminal outside VS Code, `claude` keeps using `/login`. That login changes only when you switch to an account with a saved login.
- Browser sign-in needs the browser on the same machine. With Remote SSH, WSL or containers, paste a token instead.

## License

[MIT](LICENSE)
