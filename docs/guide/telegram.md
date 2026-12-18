# Telegram

Chat with Claude Code from your phone. What you send your Telegram bot goes to a Claude session running in VS Code; Claude answers in Telegram, and asks there before it runs a command.

The extension uses Claude Code's official `telegram` plugin (Channels, a research preview) and runs the session for you, in a VS Code terminal.

Watch it in action: [demo video](../demo-telegram.mp4).

## Set it up

1. **Turn on the Telegram switch.** It is in the **Telegram** row of the view, under **Auto-switch**.
   - If this computer lacks something (Claude Code, Bun or the Telegram plugin), a box lists it. Click **Install**: the official installers run, and their output goes to **Log**. **Cancel** stops.
   - With nothing missing, the next step opens at once.
2. **Make a bot.** In Telegram, send `/newbot` to [@BotFather](https://t.me/BotFather) and follow its questions. It replies with a token.
3. **Paste the token** in the popup and click **Next**. The extension checks it with Telegram.
4. **Send your bot any message**, such as "hi", from your phone.
5. **Allow yourself.** The popup shows who sent the message. Click **Allow** if it is you. **Deny** waits for another message.
6. The popup closes and the session starts in a VS Code terminal, in your workspace folder. The first time, answer Claude Code's questions there.

Only accounts you allow can use the bot. Everyone else is ignored.

## Use it from your phone

- **Send a prompt:** write to the bot as you would in a Claude chat. While Claude works, the bot shows "typing…".
- **Approve a command:** when Claude needs your permission, the bot sends the prompt with a button for each choice the terminal shows, such as **✅ Yes**, **✅ Yes, and don't ask again for …** and **❌ No**. Tap one.
- **Answer a question:** when Claude asks you to choose, the bot sends each question with its options numbered, what each means, and under them a button for each, on the left. With **Pick one**, tap it. With **Pick one or more**, tap each option you want (it turns green with ✓), then **Done**. The option Claude recommends has ⭐. An option with a preview (a sketch, a diagram, code) shows it under its name. To answer in your own words, send them as a message.
- **Answer in VS Code instead:** the prompt stays open in the session's terminal too. Whichever answer comes first counts, and the bot's message then says **Answered in VS Code**.
- **Read along in VS Code:** each answer is also in the session's terminal and in Claude Code's panel.

## Check usage and switch accounts from your phone

**With buttons.** Under the message box, the bot shows four buttons:

| 📊 Quota | 📋 Accounts |
| :---: | :---: |
| **⬅️ Previous** | **Next ➡️** |

- **📊 Quota**: the usage of the account in use.
- **📋 Accounts**: the list of accounts, and a button for each: ✅ in use, 🔄 ready, ⏳ out of usage, ⛔ cannot be used. Tap one to switch to it; **« Back** brings the four buttons back.
- **⬅️ Previous** / **Next ➡️**: switch to the previous or next ready account.

The buttons appear with the bot's first answer after you are allowed, and after any command below. Send `/menu` to bring them back, or `/start` (or `/help`) for a short guide with them.

**Or type a command:**

| Send the bot | It does |
| --- | --- |
| `/quota` (or `/usage`) | Shows the usage of the account in use: 5-hour and weekly, and when each resets |
| `/next` | Moves Claude to the next ready account (same as `/switch`) |
| `/previous` (or `/prev`) | Moves Claude to the previous ready account |
| `/switch 2` | Moves to account number 2, as `/accounts` numbers them |
| `/switch work` | Moves to the account whose name is, starts with or contains "work" |
| `/accounts` | Lists your accounts, with which is in use, which are ready, and their usage |

`/quota` reads the usage again first when the last reading is over a minute old.

- The bot answers at once (**Switching to “personal@example.com”…**). Once Claude has started again on the new account, in the same chat, it says **Claude Code switched to …**.
- These commands work even when the account in use is out of usage and Claude cannot answer: VS Code reads them, not Claude.
- An account that is out of usage, turned off or has a rejected token is not switched to; the bot says why.
- They are all in the bot's **/** menu in Telegram.

## The Telegram row

The switch starts and stops the session. The bot answers only while the session runs; closing its terminal stops it too.

The line under **Telegram** says what is going on:

| Line | Meaning | What to do |
| --- | --- | --- |
| **@my_claude_bot** | Running, waiting for your messages | Nothing |
| **Running a prompt…** | Claude is working on your message | Wait |
| **@my_claude_bot · replied just now** | Claude answered | Nothing |
| **Paused** | The session is stopped | Turn the switch on |
| **No one allowed yet** | Nobody may message the bot | Allow someone (see below) |
| **Token rejected** | Telegram refused the bot's token | Paste a new token |
| **Stopped with an error** | The session failed | Its terminal says why |
| **Runs in another window** | Another VS Code window runs this bot | The switch offers to stop the other one |

## Several bots

You can save several bots, for example one for home and one for work. One is in use at a time.

- **See your bots:** click the line under **Telegram**. The one in use has a check.
- **Switch bots:** click another bot. A running session starts again on it, in the same chat.
- **Add a bot:** **Add a bot** at the end of the menu.
- **Remove a bot:** the trash button beside it.

Each bot keeps its own list of who may message it.

## The Telegram menu

**Telegram…** in the view's **⋯** menu (or **Claude Accounts: Telegram…** in the Command Palette) has the rest:

- **Show the Session** / **Stop the Session** / **Start a Claude Session**
- **Open the Bot in Telegram**
- **Allow Someone Else…**: lets one more person use the bot. They send it a message, and you click **Allow**.
- **Remove Someone…**: takes a person off the list. It takes effect at once.
- **Use @another_bot**, **Add a Bot…**, **Remove @my_claude_bot…**

## When the account switches

The session follows the account in use. After a switch it starts again on the new account, in the same chat, once Claude is not in the middle of an answer, and the bot tells you. If the old account ran out of usage mid-answer, send "continue" to finish what was cut short.

## Safety

- Anyone you allow can send Claude work to do on this computer and approve its commands. Allow only yourself and people you trust.
- The bot token is kept in VS Code's encrypted SecretStorage and given only to the Telegram session's terminal.
- A token found in the plugin's `.env` file (from `/telegram:configure`) is moved into VS Code. Otherwise every Claude chat would start the bot, and they would take each other's messages.
- Prompts and questions reach Telegram through a hook given to the Telegram session only. It calls VS Code on this computer (127.0.0.1) with a key of its own. Some prompts, such as reading an artifact someone else wrote, can only be answered at the keyboard: when you tap **Yes** on one of those, VS Code types it into the session's terminal for you. It does so only when that prompt is the only one open.
- The plugin answers `/start`, `/help` and `/status` itself, with steps for pairing codes that this extension does not use. So the extension edits the plugin's `server.ts` on this computer: in the extension's Telegram session only, the plugin passes these commands on, and VS Code answers them. Run anywhere else, the plugin answers them as before. The same edit lets the plugin hand VS Code the prompts and questions above, the taps on their buttons, and a message that answers a question. After a plugin update, the edit is made again when the session next starts.

## If something goes wrong

- **The bot does not answer:** check the Telegram row. The switch must be on, and the line under it must name the bot. Amber or red text says what is wrong.
- **Two windows fight over the bot:** two sessions running the same bot take each other's messages. The row says **Runs in another window**; let the switch stop the other one.
- **Other Claude chats say the telegram plugin failed to start:** expected. The plugin is on for every chat, but only the Telegram session gets the bot token.
- **A prompt reached Telegram with only Allow and Deny, or a question came as a numbered list:** the plugin could not be edited (**Log** says so), for example after an update that changed its code. Prompts then work as Claude Code relays them, and you answer a question by sending a number.
- **Bun went missing:** starting the session offers to install it (with winget on Windows).
