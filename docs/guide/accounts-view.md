# The Accounts view

Everything happens in **Claude Accounts**, in the activity bar. This page explains the view from top to bottom, then the status bar.

## Title bar

- **Refresh** (circular arrow): checks the usage of every account.
- **⋯** menu:
  - **Use Claude Code Login (for Remote Control)**: switches new chats to Claude Code's own login. See [Remote Control](remote-control.md).
  - **Mark Out of Usage & Switch**: marks the account in use as out of usage for an hour (`claudeAccounts.fallbackCooldownMinutes`) and moves to the next one. Use it when Claude says you are out of usage but the extension has not noticed yet.
  - **Turn Off Auto-Switch** / **Turn On Auto-Switch**.
  - **Telegram…**: everything about the Telegram bot. See [Telegram](telegram.md).
  - **Run setup-token in Terminal**: makes a token by hand, to paste with **Paste a token**.
  - **Show Log**: what the extension did and why.

## The account in use

The card at the top shows the account new chats use.

**Name and line under it.** The line under the name shows the account's email, its token ending (**Token …k3Q**), or **Claude Code's login**.

**Chips.** Small labels under the name:

| Chip | Meaning |
| --- | --- |
| **In use** | The account is working normally. |
| **Out of usage** | It hit its 5-hour or weekly limit. A countdown shows when it comes back. |
| **Token rejected** | Claude Code refused its token. Choose **Update token…** in its **⋯** menu. |
| **Turned off** | You disabled the account. |
| **via token** | New chats get this account's token. |
| **via /login** | New chats use Claude Code's own login. |
| **Ultra** | Claude Ultra plan: one weekly limit, no 5-hour limit. |
| **Remote ready** (green) | New chats can use Remote Control. |
| **Remote off** | New chats cannot use Remote Control. Click it to switch to your `/login` account, where it works. |

**Usage.** The **5-hour** and **Weekly** figures, each with a bar and the day and time it resets (**Resets today 14:00**, **Resets Sat, Jan 2, 10:29**; point at it for how long until then and the full date). While auto-switch is on with a threshold under 100%, a short mark across the bar shows it, and the figure turns amber 10 points under its threshold and red at it. Otherwise figures turn amber at 70% and red at 90%. See [Usage](usage.md).

## Auto-switch row

The switch turns automatic switching on or off; clicking **Auto-switch** does the same. The line under it, after a dot for each other account (green ready, amber out of usage or past a threshold, red rejected, grey off), says when auto-switch moves on:

- **Switch at the usage limit**: the default. Auto-switch moves on when the account in use hits its 5-hour or weekly limit.
- **Switch at 5h 95% · 7d 90%**: with thresholds set, once the account in use has used 95% of its 5-hour usage or 90% of its weekly usage, whichever comes first.
- **Off · asks before switching**: auto-switch is off. When the account runs out, you get a message with **Switch Account** and **Turn On Auto-Switch**.

Click the line to change the thresholds: a slider for **5-hour usage reaches** and one for **Weekly usage reaches**, from 50% to 100%. Click a slider's figure to type any whole percent from 1 to 100 instead (**Enter** sets it, **Escape** cancels). 100% waits for the usage limit. Under them it says how many other accounts could take over now. **Reset to 100%** puts back the defaults; **Done**, **Escape** or a click outside saves. See [Auto-switch thresholds](auto-switch.md#auto-switch-thresholds).

## After an automatic switch

A note above the footer says which account is in use now and why, for example **Switched to Personal** · **Work at 96% · resets 14:00**, or **Work hit its 5-hour limit · resets 14:00**. Click **×** to dismiss it; it also goes at the next switch.

## Telegram row

Turns the Telegram session on and off, and shows what it is doing. See [Telegram](telegram.md).

## Accounts list

Every account you added, in the order auto-switch uses them.

**Each row shows:**

- The name, and small usage figures (**5h 38% · 7d 24%**).
- After a dot, what keeps it from taking over: **Over 95% · resets 14:00** (past an auto-switch threshold), **5-hour limit · back in 1h 25m**, **Token rejected · update it from ⋯**, or **Off**.
- **In use** on the account in use.

**What you can do:**

- **Switch to an account:** point at it and click **Use**, or double-click it.
- **Change the order:** drag a row up or down.
- **Open its menu:** click **⋯**, or right-click the row.

**The account menu (⋯):**

| Item | What it does |
| --- | --- |
| **Use this account** | Switches to it. |
| **Refresh usage** | Checks this account's usage now. |
| **Rename…** | Changes the name shown. |
| **Update token…** / **Add a token…** | Replaces the token, or adds one to an account that has only a login. |
| **This is my /login account** / **Unlink from /login** | Says this account is the one Claude Code's `/login` is signed in to, so the two share one usage limit. |
| **Save a login for Remote Control…** | Signs in once in the browser, so Remote Control works when you switch to this account. |
| **Use saved login for Remote Control** | Lets an older saved login move into `/login` too. |
| **Remove saved login** | Forgets the saved login. The token stays. |
| **Sign in again…** | For an account with only a login, after that login stopped working. |
| **Disable** / **Enable** | A disabled account is never switched to. |
| **Clear limit or error** | Forgets an out-of-usage mark or a token error, for when you know it is wrong. |
| **Move up** / **Move down** | Changes the order, like dragging. |
| **Remove…** | Deletes the account from the extension. |

Only the items that apply to the account show.

## Add account

At the end of the list. See [Getting started](getting-started.md#2-add-your-accounts).

## Footer

- **Settings**: opens the extension's settings. See [Settings and shortcuts](settings.md).
- **Log**: the same as **Show Log**.
- The version number.

## Status bar

The item at the bottom of VS Code shows the account in use at a glance, for example **Claude 38% 2h 10m**: the usage closest to its limit and the time until it resets.

- **Claude login …**: new chats use Claude Code's own login.
- **Claude ?** on an amber background: Claude Code uses a token that is not in your list. Click to pick an account.
- An amber background: the account is out of usage, or past 90%.
- A crossed-out sync icon: auto-switch is off.
- While switching: **Claude: switching to personal@example.com…**.

Click it to pick another account. Point at it for details.

## Shortcuts

- `Ctrl+Alt+]`: next account
- `Ctrl+Alt+[`: previous account
