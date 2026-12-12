# Remote Control

Remote Control is a Claude Code feature: you control a Claude chat running on this computer from claude.ai or the Claude app on your phone. This page explains how to keep it working when the extension switches accounts.

## The rule

Remote Control needs a **login**. It does not work with a token made by `claude setup-token`.

| New chats use | Remote Control |
| --- | --- |
| A login (Claude Code's `/login`, or an account's saved login) | Works |
| An account's token | Does not work |

## How to tell

Look at the chip under the account in use:

- **Remote ready** (green): new chats can use Remote Control.
- **Remote off**: they cannot. Click it to switch to your `/login` account, where it works.

The chip changes only what new chats use. A chat already open keeps what it started with until it restarts.

## Way 1: save a login for each account (recommended)

Works on Windows and Linux.

1. Accounts added with **Sign in with browser** already have a login. Nothing to do.
2. For an account added with a token, choose **Save a login for Remote Control…** in its **⋯** menu.
3. Sign in to that account in your browser.

From then on, switching to that account, by hand or automatically, moves its login into Claude Code's `/login`. Remote Control works, and nothing opens in your browser when you switch.

Good to know:

- A login works in one place at a time. Moving it signs the other side in and retires the old copy, as Claude Code does when it renews a login.
- The login is checked before it moves. If moving it fails, the previous login is put back.
- `/login` is replaced only if its account is in your list, so its login can be kept. Otherwise the account's token is used, and you are told why.
- If a saved login stops working (signed out elsewhere), you are asked to sign in again. An account with a token uses its token meanwhile.
- On macOS, or where Claude Code keeps logins in Windows Credential Manager, logins cannot be moved: the token is used.
- Turn this off with `claudeAccounts.switchLogins`.

## Way 2: use Claude Code's own login as it is

- Click **Remote off** under the account in use, or
- Click the status bar item and choose **Claude Code login**, or
- Choose **Use Claude Code Login (for Remote Control)** in the view's **⋯** menu.

If your `/login` account is also in your list, choose **This is my /login account** in its **⋯** menu (or give it the same name as its email). The two then share one usage limit.

## If something goes wrong

- **Remote Control says "Claude.ai login expired":** that chat started while a token was in use, and keeps it until it restarts. Wait for the chats to restart after the switch (**Switch queued** shows meanwhile), or run **Developer: Reload Window**.
- **Switching used the token, not the saved login:** **Log** says why. Usually the saved login no longer works (choose **Remove saved login**, then save it again), or `/login` holds an account that is not in your list.
- **Remote off cannot be clicked:** nobody is signed in to Claude Code. Run `/login` in a Claude chat.
