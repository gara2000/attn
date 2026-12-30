# Notifications, your phone and keeping the Mac awake

## Notifications

You do not have to watch `sameboard ask list`.
The daemon shows a system notification when an agent asks, when a task fails, and when an approval is dismissed, and, if you choose them, when a pull request is merged and when all is quiet.
Its title names the task, `notifications#241 Improving notifications` (the task's project, number and name).
Its message says what happened, then the first line of the question or the reason (cut at 120 characters):

- `Question — <first line>`, `Plan to approve — <first line>` or `Hand-back to check — <first line>` for an ask.
- `Passed on by its lead: plan to approve — <first line>` for an ask its lead passed on to you.
- `Failed — <reason>` for a task that failed.
- `Approval dismissed — <reason>` for an approval that was dismissed.
- `Merged — <owner>/<repo>#<n>` when a task's pull request is seen merged, by sameboard or by hand, once for each pull request (off by default).
- `sameboard — all quiet`, with how many tasks wait for you, when no agent is running and no Ready task can start, once each time that becomes true after an agent has run (off by default; a daemon that starts with nothing to run sends none, and it is judged on two polls in a row, so the moment between one agent ending and the next starting is not quiet).
- `sameboard — 5-hour limit reached`, with the time tasks start again, once when a run reaches a limit of your Claude subscription and sameboard holds every start (below, in "When a limit is reached"); none when the hold ends.
  While a hold acts sameboard is not quiet.
- `sameboard — 5-hour window at 92%`, with the time new tasks start again, once when a window passes its threshold and sameboard holds tasks never started (below, in "Before the limit").
  The same title, with the time tasks start and resume again, once when a window passes the second or third level of `usage.hold-at` (or `usage.hold-at-weekly`), saying whether agents at work were stopped.

On macOS they appear under "Script Editor", and macOS may ask once for permission to show them; on other systems nothing is sent by default.
With a tab of the page open in a browser that allows them, that tab shows them instead of `osascript`, and a click opens the task (below).
Set these where you run `sameboard start`:

- `sameboard config set notify.enabled off` sends nothing (`on`, the default, sends).
- `sameboard config set notify.events ask,failure` chooses which events notify, from `ask`, `failure`, `dismissal`, `merged`, `quiet`, `hold` and `phone`; the default is `ask,failure,dismissal,hold,phone`, and an unknown event is refused.
- `sameboard config set notify.command <program>` runs your program instead, with two arguments: the title and the message.
- Each acts at the next notification, with no restart.
- `SAMEBOARD_NOTIFY=off` and `SAMEBOARD_NOTIFY_CMD=<program>` replace the stored `notify.enabled` and `notify.command` for the daemon that has them, and `sameboard config list` says so; a `SAMEBOARD_NOTIFY` that is neither `on` nor `off` does nothing.

A `notify.command` also finds these variables in its environment:

- `SAMEBOARD_NOTIFY_EVENT`: `ask`, `failure`, `dismissal`, `merged`, `quiet` or `hold`, or `test` for the Settings screen's test notification.
- `SAMEBOARD_NOTIFY_TASK`: the task, `project#number`.
- `SAMEBOARD_NOTIFY_TASK_NAME`: the task's name.
- `SAMEBOARD_NOTIFY_KIND`: `question`, `plan` or `handback` for an ask (an ask passed on by its lead keeps its kind), empty for any other event.
- `SAMEBOARD_NOTIFY_URL`: the task's page, `<page address>/tasks/<id>` (the Attention screen, `<page address>/attention`, for `quiet`), empty when the daemon serves no page.
- For `quiet` the task variables are empty.

The link carries no key: the page keeps its key in the browser once you have opened it with the address `sameboard status` prints.

To get them on a phone, install the [ntfy](https://ntfy.sh) app, subscribe to a topic only you know, and set a script as `notify.command`:

```sh
#!/bin/sh
# $1 is the title, $2 the message; the link comes in the environment.
curl -s -H "Title: $1" -H "Click: $SAMEBOARD_NOTIFY_URL" -d "$2" https://ntfy.sh/your-secret-topic >/dev/null
```

Make it executable and run `sameboard config set notify.command /path/to/ntfy-notify.sh`.
The link is the address the daemon serves the page on, so a tap on the phone reaches the page only where that address is reachable from it.

A notifier that fails never affects a task; the daemon's log says so once.

To see that it works before the first real ask, open Settings and click **Send a test notification** under Notifications.
The running daemon sends one through the notifier a real event uses, with the title `sameboard — test notification`, `SAMEBOARD_NOTIFY_EVENT=test` and `SAMEBOARD_NOTIFY_URL` the Settings screen.
The line beside the button says which notifier was used (your `notify.command` by its path, or `osascript`), or why nothing was sent or what failed (a program that is missing, a non-zero exit); `notify.events` does not filter the test.
With `notify.enabled` off the line says so and nothing is sent.
On macOS the line cannot say whether the banner was shown, only that `osascript` took it: macOS may need to allow notifications from Script Editor.
To try a `notify.command` script by hand from a terminal: `SAMEBOARD_NOTIFY_EVENT=test SAMEBOARD_NOTIFY_TASK= SAMEBOARD_NOTIFY_TASK_NAME= SAMEBOARD_NOTIFY_KIND= SAMEBOARD_NOTIFY_URL=http://127.0.0.1:4747/settings /path/to/script "sameboard — test notification" "This is a test"`.

### In the browser

An open tab of the page can show the notifications itself, and a click on one brings that tab forward on the task's page (the Attention screen for `quiet`, the Settings screen for a test).
To allow them, open Settings and click **Allow notifications in this browser** under Notifications, then Allow in the browser's prompt; its row, **In this browser**, says whether this browser allows them, blocks them, has not been asked, or cannot show them.
On macOS, System Settings › Notifications must also allow the browser (Google Chrome).
Then, while a tab of the page is open (on any screen, in the background too), each notification is shown by it, with sameboard's icon, the same title and message, and no `osascript` banner beside it.
A later notification of the same task replaces the earlier one, and with several tabs open only one of them shows it.
A `notify.command` still runs for every event, whether a tab showed it or not.
With no tab open, `osascript` shows it as before, without a click target.
A tab closed stops counting as soon as the daemon sees its connection close, so the next notification goes to `osascript` at once.
A permission withdrawn makes the tab drop its connection as soon as the browser tells the page, and it asks for nothing more until it is allowed again; should the browser not tell it, the tab stops at its next request (within 25 seconds), and until then each notification goes to `osascript` 5 seconds late.
A tab says it showed a notification only when the browser fires the notification's `show` event; on its `error` event, or with no `show` in time, it says nothing.
A tab that was given a notification but did not say within about 5 seconds that it showed it (asleep, frozen, or the browser not confirming it) counts as silent: `osascript` then shows it, that much later, and the tab does not show it afterwards.
A tab that showed one but whose word of it was lost on the way leaves `osascript` to show it as well: two banners, rare.
A tab shows nothing older than its opening or its reconnection.
The test's line then says `Shown by an open tab of this page: the browser confirmed it, so osascript was not used.`, or, when a tab was connected but the browser did not confirm it, that it did not and what to check, and that `osascript` was used instead.
Under the browser's permission, a second line says whether this browser is listening to sameboard: this tab is connected and shows the notifications, another tab of this browser does, or why none does (notifications not allowed, no page key, the request to sameboard failing with its status).
The line is green when something was sent (a command that exited with 0, a tab that showed it, or `osascript` that exited with 0), and red when nothing was.
Tested with Chrome and Chromium; other browsers may differ.

### When nothing appears

- The browser's permission: Settings › Notifications, the row **In this browser** says `allowed`; if blocked, allow notifications for the page in the browser's site settings.
- The listening line under it says `Listening`; if it names no page key, open the address `sameboard status` prints; if the request fails, check that the daemon runs (`sameboard status`).
- macOS's permission for that browser: System Settings › Notifications › Google Chrome (or your browser) must allow notifications, with a banner or alert style.
- Focus: a Focus mode (Do Not Disturb) hides every banner, the browser's and Script Editor's alike.
- The browser confirms a notification once it has handed it to macOS, not once macOS showed it: if macOS does not allow the browser, the test's line still says the tab showed it, and nothing appears, which is why the line names these checks.

## Your phone, through Telegram

sameboard can reach your phone through a Telegram bot of your own (ADR 0017).
Each ask that waits for you arrives on the phone at once, whole, beside today's notification, and you answer it there with text or, for a plan or a hand-back, a button.

What passes through Telegram: the bot's chat is a cloud chat, encrypted between each device and Telegram's servers and stored on them, readable by Telegram, not end-to-end encrypted.
The whole text of each ask sent, its choices, the names of its task and project, the titles of its docs and the text of each doc you read on the phone pass through and are stored on Telegram's servers, as do your answers and the pairing code.
Attachments, the page's key or address, your settings and the bot's token are never sent.

To set it up:

1. On the phone, in Telegram, open @BotFather, send `/newbot`, give it a name and a username ending in `bot`, and copy the token it answers with.
2. Open the bot's chat from BotFather's link (`t.me/<username>`) and tap **Start**; the bot answers nothing until the chat is paired.
3. On the Mac, with the daemon running (`sameboard start`), run `sameboard phone pair` and paste the token when it asks (nothing is shown as you paste).
   It checks the token with Telegram, keeps it as `telegram.token` in sameboard's home, readable by you only, and prints the bot's name and a 6-digit code, valid 10 minutes, used once.
4. Send the code to the bot from the phone (spaces are ignored).
   The bot answers `Paired with sameboard on this Mac. Asks that wait for you will arrive here. Reply to an ask to answer it; /asks shows the open ones, /help says the rest.` and the command says which chat it paired.
5. `sameboard phone test` sends a test message to the phone.

The commands:

- `sameboard phone pair` needs the daemon, which alone reads what the phone sends; with none running it says so and asks nothing.
  Ctrl-C stops the wait and leaves the code valid.
  A wrong code sent to the bot gets no answer on Telegram: the waiting command says it, with the attempts left, and 5 wrong codes void the code.
  Run again while a phone is paired, it pairs the chat that sends the new code and tells the old one it is no longer paired.
- `sameboard phone status` says whether a bot is set up, which chat is paired and since when, the last code's state, and whether Telegram refused the token; it never prints the token.
- The page's Status screen shows the same lines in its Phone row, on a warning colour while the token is refused, another program reads the bot's updates, or the chat refuses the asks.
  It also says since when another program reads the bot's updates, and since when Telegram refuses the asks sent to the paired chat, while either lasts (task 359).
- `sameboard phone test` sends `sameboard: test message. Asks that wait for you arrive in this chat.` to the paired chat.
- `sameboard phone remove` tells the paired chat, removes the buttons of the asks sent to it and its command list, then forgets the token and the pairing, all within 5 seconds; the daemon stops calling Telegram within about a second.

What arrives on the phone:

- Each ask that waits for you, as one message or, when it is long, several marked `(1/3)`: the task (`project#n name`), the kind of ask, the whole question, each decision with its options and the recommended one marked ★, how many files are attached (the files stay on the Mac), the names of the task's docs, and a hand-back's pull request links.
- An ask that is with its task's lead is not sent, nor is a lead's own waiting; one the lead passes on is sent, saying so and giving the lead's recommendation.
- Asks already open when you pair are not sent by themselves: `/asks` lists them, and a tap on one's button sends it.
- An ask answered at the desk (the page or the CLI), taken back by its lead or no longer waiting for you is marked so on the phone and its buttons removed; the answer's text is not sent.
- `/asks` answers with a short list: one line per ask waiting for you (`project#n name`, its kind, the first line of its question, the line cut), oldest first, and one button per ask, or says `No ask waits for you.`
  Nothing is sent in full by `/asks` itself, and a list answers no ask.
  Tap an ask's button to have that ask sent again in full, with its buttons: its older copy, if any, loses its buttons and says `↓ Sent again below.`, and the other asks' messages stay as they are.
  A long list comes as several messages marked `(1/2)`, at most 50 buttons each; if Telegram refuses one the bot says `The list could not be shown whole: send /asks again.`
  The line is sent once and never retried: if Telegram is slowing the bot down the line may not arrive either, and only `daemon.log` says so.
  A list's buttons stop working when the chat is paired again (`This button is out of date.`); after `sameboard phone remove` the bot ignores them.
  A button of an ask that no longer waits for you says so and sends nothing.
- `/help`, `/start` and any other bot command from the paired chat get the help text.
- `sameboard config set phone.asks off` stops it for everything, `--project <name>` for that project alone; `sameboard phone status` says when it is off.
  Only `phone.asks` governs the phone: with `notify.enabled` off or `ask` out of `notify.events` the ask still arrives there, and `notify.command` runs as before.
- Telegram unreachable never delays a task or its other notifications: the ask is sent once Telegram answers again, if it still waits for you.
  An ask is sent once; only if the daemon is killed between Telegram's answer to one message and sameboard's record of it can that one message arrive twice.

How to answer, from the paired chat:

- Reply to an ask's message (any part of a long one) with text: it answers that ask, as typing the answer on the page does, and its agent resumes.
  The bot confirms (`Sent to sameboard#312. Its agent resumes.`) and the ask's message is marked `✔️ Answered from this phone.`
  A reply that is only a bot command (`/asks`) is that command; any other reply, one that begins with `/` included, is an answer.
- Tap **✅ Approve** under a plan or a hand-back: it sends `Approved.`, as the page's Approve does.
  It does not approve a pull request to merge.
- Write a text that replies to nothing: with exactly one ask sent to the phone and waiting, it answers that ask (`Sent to sameboard#312 (the only ask open).`); with several, the bot keeps your text for 10 minutes and offers a button per ask, and a tap sends it there; with none, it says `No ask waits for you.`
  Only the latest text is kept, and a button belongs to the text it was offered for.
- An ask already answered (at the desk, or from the phone), taken back by its lead, or whose task is closed refuses the answer and says why; nothing reaches the task.
- An answer sent while the daemon was stopped is read when it starts again, if Telegram still holds it (24 hours) and the ask still waits.
- A photo, a file or a voice message is refused: `Only text answers an ask here: files stay on the Mac.`
- An ask with decisions shows a button per option, `1.1 <label>`, one row per decision; it has no Approve, as on the page.
  With one decision, a tap on an option answers at once.
  With several, a tap picks an option (a second tap on it unpicks it), the message shows `Picked: 1 → <label> · 2 → none yet` and the picked button `● 1.1 <label>`, and nothing reaches the task until you tap **📨 Send**.
  Send with no option picked is refused with the page's own words; a decision left unpicked is allowed only with a comment.
- **💬 Add a comment** opens a reply to the bot's prompt (`Your comment for sameboard#323 (sent with the picks when you tap Send):`); your reply is kept, shown on the ask's message as `Comment: …`, and sent with the picks (with a single decision, add it before tapping the option).
  A new comment replaces the earlier one.
- **★ All recommended**, shown when every decision recommends an option, sends the recommended ones at once, with the comment if you added one.
- The task receives the same text the page composes for the same picks and comment.
- What you picked and your comment are kept by sameboard until you send them, across a restart of the daemon.
- A reply to the ask's message while picks or a comment are staged answers it in words, and what was staged is dropped: the bot says `Answered in words: the picks were not sent.` (or that the comment was not sent).
- A tap on an option of an ask already answered, taken back by its lead or whose task is closed is refused, saying why.
- A 6-digit text is a pairing attempt while a code is pending, unless it replies to an ask's message.
  A reply to a comment prompt is that comment, 6 digits or a text beginning with `/` included; only a reply that is one bot command alone stays the command, and one to the prompt of an ask that no longer waits is refused.
- If the daemon stops right after taking an answer, the ask's message may keep its buttons (Approve, or its options); a tap on one is refused as already answered.
- If the daemon stops right after a tap on an option, the message is shown again with what is picked when it starts.
- Under an ask, a **📄 title** button per doc of its task (no cap, two to a row, after the ask's own buttons, the title cut at 40 characters: two long titles can look alike).
  A tap sends the doc's title and its first part, in parts of at most 3 800 characters, `📄 Plan (1/5)`; each part but the last has **More ▸ 2/5**, which sends the next part of the doc as it is then.
  If the doc was written since part 1, the part says `(the doc changed since part 1)`; a part the doc no longer has is said so; a doc removed, or no longer the task's, says `This doc was removed.`
  Only the docs of the asking task can be read: no project doc, no other task's doc, and no command for it.
  Reading changes nothing: no entry in the task's conversation, the ask stays open, and sameboard stores nothing about where you were in a doc.
  A doc can be read until the ask is answered, at the desk or on the phone, or leaves your queue, even before its message is marked; the buttons of its parts stay on the phone, and a tap on one says the ask no longer waits.
  The text of each doc you read passes through Telegram and is stored on its servers, as the asks do.
  A reply to a doc's part, like a reply to any message that is not an ask, is a plain text: with exactly one ask waiting it answers that ask.
  A doc is read only by its button: there is no command for it, and a doc's title typed as a message is a plain text like any other, so with exactly one ask waiting it answers that ask.
  A doc added after an ask was sent has no button until its message is shown again (a pick, or a tap on its button in the `/asks` list); a doc removed keeps its button, which says so.
  If Telegram refuses an ask's keyboard with the doc buttons (its limit on a very large keyboard is not known, and not verified against the real Telegram), the ask is sent or edited once more without them and says `The docs' buttons could not be shown: read them on the Mac.`
  Any refused request but a message not modified is tried that way, as the refusal's reason is not known.
  A part whose send fails after its tap's toast does not arrive; tap again.

Only the paired chat is listened to: any other chat gets no answer to anything, the right code while it is pending apart, and a group never pairs.
With no token kept, the daemon makes no call to Telegram at all.
When Telegram refuses the token (revoked in BotFather with `/revoke`), the daemon stops polling and sending, says so once in `daemon.log`, notifies the event `phone` once, and `sameboard phone status` says it: run `sameboard phone remove`, then `sameboard phone pair` with a new token.
The daemon checks a refused token again with `getMe` every 5 minutes: when Telegram accepts it again, the phone works again by itself, and the event `phone` notifies that too.
A 401 or 404 that is not Telegram's own answer (a proxy's or a network's sign-in page) is an outage, retried, never a refused token.
When another program reads the bot's updates (Telegram answers 409: a second sameboard daemon, or another client of the bot's token) for 10 minutes, the event `phone` notifies once and `sameboard phone status` says since when; once no 409 has come for 10 minutes, the event `phone` notifies that it works again.
When Telegram refuses the asks sent to the paired chat (the chat blocked the bot, or is gone) for 10 minutes with none accepted, the event `phone` notifies once and `sameboard phone status` says since when, until one is accepted again (notified too) or a chat is paired again.
The token appears in no log, not in `daemon.json`, not in the settings and in no answer of the page.

## Keeping the Mac awake

The setting `keep-awake` chooses when the daemon keeps the Mac from going to sleep by itself:

- `agents` (the default): while at least one agent is working (it runs `caffeinate -i -w <daemon pid>`); with no agent working, the Mac sleeps as usual.
- `adapter`: always, for as long as the daemon runs, while the Mac is on the power adapter (`caffeinate -s -w <daemon pid>`); on battery it falls back to `agents`, holding only while at least one agent is working.
  The daemon reads the power source with `pmset -g batt` at each of its polls, so plugging in or out acts within seconds.
  Choose it to keep the phone's bot answering with the lid open and the display off.
- `always`: always, for as long as the daemon runs, on the adapter or on battery (`caffeinate -i -w <daemon pid>`).
- `off`: never.

Only sleep by itself is prevented: the display can still go dark, the screen can be locked, and a sleep you ask for (closing the lid, the Apple menu) still happens.
It ends with the daemon, however the daemon ends.
`sameboard status` and the Status screen say whether it is on and why: for how many agents, always on the power adapter, or always.
With `adapter` on battery they say so: `(on battery, adapter falls back to agents)`.
`pmset -g assertions` lists sameboard's `caffeinate` while it holds.
Set where you run `sameboard start`:

- `sameboard config set keep-awake adapter` (or `agents`, `always`, `off`) acts with no restart; `on`, as before, is `agents`.
- `SAMEBOARD_KEEP_AWAKE=off` turns it off in the daemon started with it, whatever is stored; it takes the other values too.

Where there is no `caffeinate` (not macOS), nothing changes except that `sameboard status` says the Mac is not being kept awake.

