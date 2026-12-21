# ADR 0017 Asks on the phone, through a Telegram bot

Status: **accepted**, 20 Dec 2026 ("Approved."). Designed in task phone-integration#319, slice 1 of the lead task phone-integration#311 (its doc `Brief`, decisions 1 to 4 and m1 to m8, confirmed by the developer on 19 Dec 2026).
The developer took the five open choices of round 1 on 19 Dec 2026 (decisions 5 to 9 below).
Built by slices #320 (pair), #321 (asks sent), #322 (text and Approve), #323 (picks), #324 (docs).
Extends ADR 0002, ADR 0005, ADR 0006 and ADR 0012; follows ADR 0009, ADR 0010 and ADR 0013; reverses none (section "Recorded decisions touched").

## Context

The problem: attn waits on the developer at their desk.
Away from it an ask sits unanswered and its agent idle.
A `notify.command` script can push an ask's first line to a phone, but its link is a loopback address, the phone cannot read the whole ask, and it cannot answer.

What exists today (main at `7dbf61b`):

- **The page** listens on `127.0.0.1` only, with Host and origin checks (ADR 0005, decision 9) and the page key (`page.key` in the home, 0600, `ensurePageKey` in `src/daemon/control.ts`, named in the confined runs' `hidden` list at `src/daemon/index.ts`).
- **Notifications**: `choose` in `src/daemon/notify.ts` says where a notification goes (`notify.command`, an open tab, `osascript`); `createNotifier` drops it when `notify.enabled` is off or its event is not in `notify.events`.
  An ask is notified when it is recorded for the developer (`onAsk`) and when a lead passes it on (`onPassed`), in `src/daemon/index.ts`.
- **The developer's asks** are `listOpenAsks` (`src/core/index.ts`): open, task in Attention, not waiting to merge, not with its lead (`WAITS_FOR_LEAD`), never a `waiting` ask.
  An ask with its lead can come back to the developer and leave again: `WAITS_FOR_LEAD` depends on whether the lead can act.
- **Answering** is `tellTask` (`src/core/index.ts`): a text, or picks (`{ ask, picks, comment }`) composed by `composeAnswer` (`src/core/decisions.ts`) into one line per decision and `Comment: …`.
  Picks name the ask they answer and are refused with `AskNotWaitingError` when it is not the one waiting; a text names none, and a text sent after the ask was answered becomes context for the working task, not a refusal.
  Approving a plan or a hand-back is the text `Approved.`, today the constant `APPROVED` of `web/src/MessageBox.tsx`.
  The page offers "Accept all recommended" (`picks: "recommended"`) only when every decision has a recommended option.
  Any message withdraws the task's pull request approvals (ADR 0009).
- **Decisions** on an ask: at most 5, each 2 to 4 options with a one-line label and a detail of at most 5 lines, an optional recommended one.
- **Docs**: a task's docs are listed with each ask by `GET /api/asks`; a doc is at most 200 000 characters (`MAX_DOC_BODY`).
- **The daemon makes no network call of its own** today; runtime dependencies are `@hono/node-server`, `@modelcontextprotocol/sdk`, `hono`, `zod`.
- **Confined agents** cannot read the data directory (decision 2026-12-13, store hidden whole); `page.key` is also named by name, because a person's allow lists may open a path inside the store.

What constrains the design (from the Brief):

- Telegram, a bot of the developer's own, outbound calls only: `sendMessage` and friends, and long polling with `getUpdates`; nothing listens for the outside, no server of ours (Brief, decision 1).
- Asks go to the phone always, at once, beside today's notification (decision 2).
- Pairing by a one-time code printed on the Mac; every other chat is ignored (decision 3).
- The docs of the asking task readable on demand (decision 4).
- Names agreed and no others: `attn phone pair|status|test|remove`, the setting `phone.asks` (on/off, default on, user and project levels), `ATTN_TELEGRAM_API`, the bot commands `/asks` and `/help`.
- Two tables and no more; the token a file in the home; one component, `src/daemon/telegram.ts`, the only caller of Telegram; meaning and storage in the core; Node's built-in `fetch`.
- Untouched: `src/daemon/confinement.ts`, `src/daemon/channel.ts`, the agents' instruction text, the page's `protection`.

## Decision

1. **Telegram, through a bot the developer creates, is attn's phone** (Brief, decision 1).
   The daemon sends with the Bot API over HTTPS to `api.telegram.org` (or `ATTN_TELEGRAM_API`) and receives by long polling `getUpdates`; it opens no port.
   These are the daemon's first outbound calls of its own.
2. **Every ask that waits for the developer is sent at once** to the paired chat when `phone.asks` is on for its task's project (Brief, decision 2).
   Asks with a lead are never sent; an ask a lead passes on is sent then, saying so.
3. **One chat, paired by a one-time code** printed by `attn phone pair` (Brief, decision 3); every update from any other chat is dropped without an answer, the right code apart.
4. **The docs of the asking task are read on demand** from a button under the ask (Brief, decision 4); nothing else of the store is reachable from the phone.
5. **Only the daemon polls; the CLI calls Telegram for `getMe` and the test message** (the developer, round 1).
   `attn phone pair` needs the daemon running, since only the daemon reads the code the phone sends; `phone status`, `phone test` and `phone remove` work without it.
   Every call, from either process, goes through `src/daemon/telegram.ts`.
   Why: one poller (two `getUpdates` callers on one bot conflict, fact F12, not verified), and the token is checked before it is kept.
   Rejected: everything through the daemon (the test becomes a request-and-wait through the store, and the token cannot be checked before keeping it); `pair` polling by itself without a daemon (two polling paths and a handover).
6. **Only `phone.asks` governs the phone; `notify.enabled` and `notify.events` do not** (the developer, round 1).
   `choose` names the phone as a destination of the `ask` event, decided before the `notify.enabled` and `notify.events` filters, which keep acting on `notify.command`, the tab and `osascript` exactly as today.
   Why: the phone is where an ask is answered, not a banner; `ATTN_NOTIFY=off` or `ask` removed from `notify.events` silences the desk, not the phone.
   Rejected: one switch for both (silencing banners would silently stop the phone, and `phone.asks` would duplicate it).
7. **Several decisions are picked by tapping, staged, then sent** (the developer, round 1).
   One row of buttons per decision; a tap marks the pick and the message is edited to show it; "Add a comment" opens a reply prompt whose reply is kept with the picks; nothing reaches the task until Send.
   An ask with one decision is answered by its tap at once, so its comment is added first.
   Rejected: replying with numbers (mistyped easily, no taps).
8. **A message that replies to no ask, with several open, is kept and a button per open ask offered** (the developer, round 1).
   The bot answers "Which ask is this for?" with one button per open ask sent to the phone; a tap sends the kept text to that ask; only the latest such text is kept, for 10 minutes, in the pairing row.
   Rejected: refusing and naming the asks (the text retyped on the phone).
9. **A doc is sent one part at a time, with a "More" button** (the developer, round 1).
   A tap on a doc's button sends its first part; each part but the last carries "More ▸ n/N", which sends the next.
   The position travels in the button's data, so nothing is stored.
   Rejected: at most 10 parts then a line (a long plan cannot be read whole); the whole doc at once (up to 53 messages at one per second, flooding the chat).

The details of each are the sections below.

### How the developer sets it up and uses it

1. **Create the bot**, once, on the phone: in Telegram, open @BotFather, send `/newbot`, give it a name and a username ending in `bot`.
   BotFather answers with the token (`123456789:AA…`, F13); copy it.
2. **Open the bot's chat** from BotFather's link (`t.me/<username>`) and tap **Start**.
   A bot cannot write first (F2); the bot answers nothing yet, as the chat is not paired.
3. **On the Mac**, with the daemon running (`attn start`): `attn phone pair`.
   With no daemon it says `No daemon runs: start it with attn start, then run attn phone pair again.` and exits 1, before asking anything.
   With no token kept it asks `Paste your bot's token (from @BotFather):` on its input, echo off; never as an argument.
   It checks the token with `getMe` and refuses a wrong one saying why (`Telegram refused this token. Copy it again from @BotFather.`), keeping nothing; Telegram unreachable is said as such (`Telegram could not be reached: <reason>. Nothing was kept.`).
   A good token is written to `telegram.token` in the home, owner-only.
   It then prints:
   ```
   Bot: @firas_attn_bot
   Send this code to @firas_attn_bot from your phone within 10 minutes:

       482 913

   Waiting for it… (Ctrl-C stops waiting; the code stays valid until 15:43)
   ```
4. **On the phone**, send `482913` (spaces ignored) in the bot's chat.
   The bot answers: `Paired with attn on this Mac. Asks that wait for you will arrive here. Reply to an ask to answer it; /asks shows the open ones, /help says the rest.`
   With slice #320 alone (before #321 sends asks and adds the commands) it answers `Paired with attn on this Mac.`, and names no command.
   The command on the Mac prints `Paired with the Telegram chat of Firas. attn phone test sends a test message.` and exits 0.
   Asks already open are not sent by themselves; `/asks` lists them and a tap on one's button sends it.
5. **Try it**: `attn phone test` sends `attn: test message. Asks that wait for you arrive in this chat.` and prints `Sent to the Telegram chat of Firas.`
   With no phone paired it says `No phone is paired: run attn phone pair.`
6. **From then on**, each ask that waits for the developer arrives at once (section "The messages"), beside today's notification.
   The developer replies with text, taps Approve, taps options, or taps a doc's button to read it.
   The bot confirms each answer (`Sent to attn#312. Its agent resumes.`) and marks the ask answered; on the Mac the task leaves the queue and its agent resumes as if answered on the page.
   An ask answered at the desk, or no longer waiting for the developer, is marked so on the phone and its buttons removed.
7. **Check or stop**:
   - `attn phone status` says one of: `Nothing is set up: run attn phone pair.`; `Bot @x, no phone paired: run attn phone pair.` ; `Paired with the Telegram chat of Firas (@x) since 19 Dec 2026 15:33.`
     After either, about the last code: `A code is waiting, valid until 15:43.` (with `1 wrong code was sent; 4 attempts left.` once one was); `The last code was voided after 5 wrong codes: run attn phone pair again.`; `The last code expired unused at 15:43.` The last two stay until the next `phone pair`.
     It adds `Telegram refused the token on <date>: run attn phone remove, then attn phone pair with a new token.` when that happened, and `phone.asks is off.` when it is off at the user level. It never prints the token.
   - `attn config set phone.asks off` (or `--project <name>`) stops sending asks and keeps the pairing.
   - `attn phone remove` forgets the token and the pairing.

### Pairing

- **The code**: 6 digits from `crypto.randomInt`, printed `482 913`, kept in the pairing row with its expiry, **valid 10 minutes**, **used once**.
  A text from a private chat that is 6 digits once spaces are removed is an attempt; **5 wrong attempts, from any chats, void the code**.
  While a code is pending, a 6-digit text from the paired chat is an attempt too, unless it replies to an ask's message (then it answers that ask); a wrong one from the paired chat is answered `That is not the code attn printed; nothing was sent to any ask.`, the paired chat being the developer's own.
  A wrong attempt from a chat that is not paired gets **no answer on Telegram** (Brief, decision 3, "extends to": a stranger learns neither that the bot is attn's nor that a code is pending); the waiting `attn phone pair` on the Mac prints it instead, `A wrong code was sent to the bot (4 attempts left).`, and `Too many wrong codes: the code is void. Run attn phone pair again.` at the fifth; `phone status` says it as step 7 lists.
  A code-shaped text with no code pending gets nothing either.
  Why 6 digits: typed on a phone without switching keyboards; with 5 attempts in 10 minutes, a stranger who finds the bot guesses it with odds of 1 in 200 000.
- **What pairs**: the right code from a chat whose `type` is `private` binds that chat (its id, and its first name for the Mac's lines); a group or channel is never paired, even with the right code, and gets nothing.
  From slice #321 on (which adds `/asks` and `/help`, Brief, slice 3's criterion 6), the daemon calls `setMyCommands` with them at pairing, and at each start while a chat is paired (so a chat paired under #320 alone gets them), with the scope of the paired chat alone (`BotCommandScopeChat`, F17), so only that chat's menu shows them; anyone else who opens the bot sees no command list, and nothing in it reveals what the bot is.
  At a new pairing or `phone remove`, the old chat's list is removed with `deleteMyCommands` in the same scope, best effort.
- **A chat that is not paired** gets no answer to anything (`/start`, text, taps, a wrong code), except the right code while it is pending (Brief, decision 3).
- **Pairing again** (`attn phone pair` while paired) prints `Paired with the Telegram chat of Firas; a new code replaces it once sent from a phone.` and a new code; the old chat stays paired until the code is sent.
  Then the new chat is bound, the old chat (if another) is told `This chat is no longer paired with attn.`, and, from slice #321 on (which adds the table of what was sent), its open asks' buttons are removed, best effort, and the rows of what was sent to it deleted.
  The token kept is reused; changing it is `phone remove`, then `phone pair`.
- **`attn phone remove`** works with or without the daemon: it tells the paired chat `attn is no longer connected to this chat.`, best effort within 5 seconds, then deletes `telegram.token` and empties the pairing row; from slice #321 on it also removes the buttons of the chat's open asks (within the same 5 seconds) and deletes the rows of what was sent.
  The daemon stops calling Telegram within a second of the pairing row changing (it watches the store's `PRAGMA data_version`, as the page's events do, and aborts its poll).
- **Waiting in `phone pair`**: the command reads the pairing row each second until the chat is bound, the code expires or is voided; Ctrl-C stops the wait and leaves the code valid; `phone status` says so.
- **With nothing set up** (no token file), the daemon makes no call to Telegram at all.

### Receiving

- **The loop**: one loop in the daemon, started when a token file exists and stopped when it goes.
  It calls `getUpdates` with `offset` = last update read + 1, `timeout` = **50 seconds**, `allowed_updates` = `["message", "callback_query"]`, under a `fetch` time limit of 60 seconds, and loops at once when it returns.
  Each update is handled in order; its effect and its `update_id` as the last read are written in one transaction, so an update is acted on once; the Telegram calls it leads to (a confirmation, an edit) are made after the commit.
- **Where the last update read is kept**: the pairing row (`last_update_id`, and when it was read).
  Telegram confirms an update once `getUpdates` is called with a higher offset (F4).
  After a week without updates the next `update_id` is random (F5): when the last update read is more than 6 days old the loop calls once without `offset`, which returns updates "starting with the earliest unconfirmed update" (F18), and the stale id is not used to skip updates (open question Q20).
- **An error**: Telegram unreachable, a time-out or a 5xx: wait 5 seconds, doubling up to 5 minutes, and try again; `daemon.log` says `Telegram: unreachable (<reason>); retrying.` once per outage and `Telegram: reachable again.` at its end.
  A 429 waits the `retry_after` it gives (F9).
  A 409 (another `getUpdates` on the same bot, or a webhook set by hand; not verified, F12) waits 1 minute, logged once.
- **A revoked or wrong token** (a call fails with 401 or 404, then `getMe` fails with 401 or 404 too; the codes not verified, F12): the loop and every send stop; `token_refused_at` is written in the pairing row; `daemon.log` says `Telegram refused the bot's token: run attn phone remove, then attn phone pair.` once; `phone status` says it.
  Nothing else is notified (a new notification event is not agreed: open question Q6).
  The daemon tries again only when the token file changes.
- **The daemon stopped, then started again**: Telegram keeps unread updates up to 24 hours (F3).
  At start the loop reads them in order: each answer is applied if its ask is still the developer's and open, else refused as an answer to an ask already answered (section "Ambiguous cases"), the bot saying why.
  The bot's confirmation is the developer's proof: an answer sent while the Mac was asleep gets none until the daemon reads it.
  Updates older than 24 hours are lost without trace; the developer saw no confirmation for them.
  Asks recorded meanwhile are sent at start (the outbox below).
- **Sending is an outbox**: when an ask is chosen for the phone, a row is written in the table of what was sent, not yet sent; the sender sends the rows whose ask is still open and the developer's, oldest first, at most one message per second (F9), and records the message ids.
  Each part of an ask is recorded as soon as Telegram answers it; a daemon stopped in the middle sends at start only the parts not recorded, so a daemon stopped between one message's send and its record sends that one message again (at least once, never lost; Q9).
  A row whose ask left `listOpenAsks` before it was sent is dropped unsent.

### The messages

Parse mode HTML (F15): attn's own words carry `<b>` and `<i>`; every text not attn's own (task names, questions, decisions, a lead's recommendation, doc titles and text) is escaped (`&`, `<`, `>`), so it shows as written; Markdown is not rendered.
Button labels are plain text, cut at 40 characters with `…`.
Every message names its task as `<project>#<n> <task name>` (`taskName`).
The icons: ❓ question, 📋 plan to approve, 📦 hand-back to check.
No link to the page: its address is loopback, useless on the phone.

**A question, no decisions:**
```
❓ Question · attn#312 Pairing code
The token check passes, but getMe is slow on the first call (about 3 s).
Should `phone pair` wait for it, or print the code first and check after?

Docs: Plan
Reply to this message to answer.
[📄 Plan]
```

**A plan:**
```
📋 Plan to approve · attn#320 Pair a phone with a Telegram bot
The plan is in the doc Plan: a schema step for the pairing table, the four commands, telegram.ts with getMe, getUpdates and sendMessage, tests against the fake Telegram.

Docs: Plan
Approve, or reply to this message to answer.
[✅ Approve]
[📄 Plan]
```

**A hand-back:**
```
📦 Hand-back to check · attn#320 Pair a phone with a Telegram bot
Done: pairing, status, test and remove, tested against the fake Telegram. npm run verify passes.

Pull requests: https://github.com/gara2000/attn/pull/281
Docs: Plan
Approve, or reply to this message to answer.
[✅ Approve]
[📄 Plan]
```
Approve answers the hand-back as the page's Approve does (`Approved.`); it does not approve the pull request (Brief, Out).

**An ask passed on by a lead:**
```
❓ Question, passed on by its lead attn#311 · attn#321 Asks reach the phone in full
Its lead recommends: Keep the 120-character first line for notify.command; the phone gets the full text.

Should notify.command still receive the ask when a phone is paired?

Reply to this message to answer.
```

**An ask with several decisions:**
```
❓ Question · attn#323 Pick an ask's choices from the phone
Two layout choices for the option buttons.

1. Button text
   1.1 The option's label ★
       Cut at 40 characters.
   1.2 Its number only
       The labels stay in the message.
2. Where Send goes
   2.1 Last row ★
   2.2 First row

Picked: none yet
Tap an option per decision, then Send; or reply to this message to answer in words.
[1.1 The option's label] [1.2 Its number only]
[2.1 Last row] [2.2 First row]
[★ All recommended] [💬 Add a comment]
[📨 Send]
```
After taps the message is edited: `Picked: 1 → The option's label · 2 → none yet`, the picked button shown `● 1.1 The option's label`; after a comment, `Comment: <its text>` below it.
"All recommended" is shown only when every decision has one, as on the page, and sends at once (with the comment if one was added).
With one decision there is no Send: a tap answers.

**An ask with attachments:**
```
❓ Question · attn#312 Pairing code
Is this the layout you meant? The screenshot shows the Mac's output.

📎 2 files attached (pictures and PDFs are not sent here): open them on the Mac.
Reply to this message to answer.
```

**An ask over one message's length** (4096 characters after entities, F6): split at the last blank line, else line break, else space, before **3 800 characters** of visible text (room for the parts' marks and a later "answered" line), each part marked `(1/3)`, the heading on the first, the facts and buttons on the last:
```
(1/3) 📋 Plan to approve · attn#320 Pair a phone with a Telegram bot
## Plan
… 3 800 characters …
```
```
(2/3) … 3 800 characters …
```
```
(3/3) … the rest of the question …

Docs: Plan
Approve, or reply to any part to answer.
[✅ Approve]
[📄 Plan]
```
A reply to any part answers the ask: every part's message id is recorded.

**Marked answered** (the last part edited: its text plus one line, its buttons removed, F7):
- `✔️ Answered from this phone.`
- `✔️ Answered on the Mac.` (the page, the CLI, or its lead) — the answer's text is not sent to Telegram.
- `↩️ No longer waiting for you (with its lead again).`, `↩️ No longer waiting for you (task closed).`, `↩️ No longer waiting for you.` for any other way it left `listOpenAsks`.
The daemon finds these by comparing the rows not yet marked with `listOpenAsks` each time the store's `PRAGMA data_version` moves.

**Bot commands** (amended 2026-12-21, slice #343, the developer's decision: Q13 reversed): `/asks` answers with a short list of the open asks of the developer whose project has `phone.asks` on: a line each (`attn#312 Pairing code · Question: first line of the question`, cut at 120 UTF-16 units), oldest first, and a button each (`l:<ask>:<pairing's time, base 36>`), or `No ask waits for you.`
A long list is several messages of at most 50 buttons, marked `(1/2)`; a message Telegram refuses leaves `The list could not be shown whole: send /asks again.`
A tap on a button sends that ask again in full, as new messages with its buttons, the older copy of that ask alone losing its buttons and getting `↓ Sent again below.`; an ask no longer waiting for the developer is refused with its line; a list answers nothing and reaches no task.
A button made under an earlier pairing is out of date.
`/help` (and `/start` from the paired chat, and any other `/command`) answers:
```
attn sends here the asks that wait for you.
• Reply to an ask's message to answer it in words.
• Tap ✅ Approve to approve a plan or a hand-back.
• Tap options, then 📨 Send, to answer an ask's decisions.
• Tap a doc's button to read it.
/asks lists the open asks, a button each: tap one to read it.
```

### Answering, mapped to `tellTask`

Every answer is one call of `tellTask(db, task, …)`, the same entry and effects as the page's (approvals withdrawn included), and names the ask it answers, so an ask answered meanwhile is refused rather than turned into context.
For that, `tellTask` takes the ask's label for a text too (`{ ask }` in its options, refused with `AskNotWaitingError` as picks are), and the phone's core function checks that the ask is still in `listOpenAsks`, in the same transaction.

| On the phone | `tellTask` gets |
|---|---|
| A text reply to an ask's message (any part) | the text, `{ ask }` |
| A plain text, exactly one ask open (sent to the phone), unless it is 6 digits while a pairing code is pending (then a pairing attempt, section "Pairing") | the text, `{ ask }` of that one |
| A kept text, then a tap on an ask's button (decision 8) | the text, `{ ask }` of the one tapped |
| ✅ Approve on a plan or a hand-back | `APPROVED` (`Approved.`, moved from `web/src/MessageBox.tsx` into the core, the page importing it), `{ ask }` |
| One decision: a tap on option n | `{ ask, picks: [n], comment }`, the comment if one was added |
| Several decisions: taps, then 📨 Send | `{ ask, picks: [p1, …], comment }`, a decision not picked is `null` (allowed only with a comment, `composeAnswer`'s rule) |
| ★ All recommended | `{ ask, picks: "recommended", comment }` |
| 💬 Add a comment, then a reply to its prompt | nothing yet: the comment is kept on the row and shown in the message |

The comment's prompt is a message with `ForceReply` (F14): `Your comment for attn#323 (sent with the picks when you tap Send):`.
A refusal of the core (`PicksError`, `AskNotWaitingError`, `TaskIsClosedError`) is answered with its message, and nothing is sent.
A text reply to an ask with decisions answers it in words, as the page's free text does; picks staged are dropped.
A tap is acknowledged with `answerCallbackQuery` at once (F10), its toast saying the outcome (`Sent to attn#323.`, `Picked 1.1.`).

### Ambiguous cases

- **Several asks open, a message that replies to none**: decision 8. `Which ask is this for?` and one button per open ask sent to the phone (`attn#312 Pairing code`); the text is kept 10 minutes; a newer such text replaces it; a tap after that gets `That text expired: send it again as a reply to the ask.`
- **Exactly one open**: a plain text answers it, the bot saying `Sent to attn#312 (the only ask open).`
- **A 6-digit text while a pairing code is pending**: a pairing attempt, not an answer, whatever asks are open, unless it replies to an ask's message, which it then answers (section "Pairing").
- **None open**: `No ask waits for you.`; nothing reaches any task (Brief, Out: "anything but asks").
- **A reply to a message that is not an ask** (a confirmation, a doc part): taken as a plain text, as above (Q17).
- **A text reply while picks are staged**: answers in words, the picks dropped (Q18).
- **A reply or a tap on an ask already answered**: refused, `attn#312: this ask was already answered. Nothing was sent.`, and its message marked if it was not yet.
  A newer ask of the same task is a different ask: the reply to the old one is refused all the same.
- **The same update delivered twice**: an `update_id` at or below the last one read is skipped (fresh ids only, section "Receiving"); a tap on a row already finished is refused as above; `tellTask` with `{ ask }` refuses a second answer.
- **An ask taken back by its lead** (it is with its lead again): refused, `attn#321: this ask is with its lead again. Nothing was sent.`, and the message marked.
- **The task closed**: refused with `TaskIsClosedError`'s message.
- **Not text** (a photo, a file, a voice message, a sticker): `Only text answers an ask here: files stay on the Mac.`; nothing reaches the task.
- **An edited message**: not read (`edited_message` is not in `allowed_updates`).
- **`phone.asks` turned off for a project** with its asks already on the phone: they stay and can be answered; new ones are not sent.
- **A daemon restart mid-picking**: picks and comment are columns of the row, so they are kept; a tap continues from them.

### Reading a doc of the asking task

- **Which docs get a button**: every doc of the asking task (the docs `GET /api/asks` lists with the ask), one button each, in the order made, two to a row, labelled with `📄` and the doc's title (slice #324's criterion 1 as agreed; Telegram documents no limit on a keyboard's buttons, F19).
  No project doc, no other task's doc.
- **A tap**: the button carries the ask's message id and the doc's id; the daemon checks that the ask's row is of the paired chat and that the doc belongs to the ask's task now, then reads the doc as it is now.
  A doc removed: `This doc was removed.`; a doc moved to another task: the same.
- **Sending**: the doc's title in bold, then its text as plain escaped text, in parts of at most 3 800 characters split as asks are, `📄 Plan (1/5)`; each part but the last carries `More ▸ 2/5` (decision 9).
  "More" sends part n of the doc as it is at that tap; when the doc changed meanwhile the part says `(the doc changed since part 1)`.
- **Reading changes nothing**: no conversation entry, the ask stays open, nothing written in the store.
- Docs can be read from an ask's message until it is marked answered (its buttons go); a tap on its button in the `/asks` list brings back an open ask's buttons.

### What protects it

- **The token** is `telegram.token` in the home, written `0600` with `wx` like `page.key`, outside the database and so outside its backups (Brief, m1).
  It is never an argument, never in `daemon.json`, never in the settings, never in a route's answer, never printed.
  It is added to the `hidden` files of confined runs beside `page.key` (`src/daemon/index.ts`), so a person's allow list opening a path inside the store never opens it; `src/daemon/confinement.ts` does not change.
- **The token is in every request's URL** (`https://api.telegram.org/bot<token>/<method>`, F13): `telegram.ts` never logs a URL, a request or an error object as it is; every error text leaving it has the token replaced by `<token>`, and a test checks the daemon's log and the CLI's output for it.
- **The paired chat alone**: every update is checked against the paired chat's id (a message's `chat.id`, a tap's `message.chat.id`), and `chat.type` `private`; the one exception is a pairing attempt from a private chat while a code is pending, which pairs only with the right code and is otherwise not answered; a button's data is never trusted alone: the ask's row must belong to the paired chat and carry that message id.
  Agents cannot send to the phone except through their ask, which is sent only when it waits for the developer.
- **Never logged, never served**: the token; the texts of asks, answers and docs are not written to `daemon.log` (only `Telegram: sent ask 312-2`, `Telegram: answer to 312-2 from the phone`); no route of the page names the phone.
- **What passes through Telegram's servers, plainly**: the bot's chat is a cloud chat, encrypted between each device and Telegram's servers and stored on them, readable by Telegram; it is not end-to-end encrypted (F8, F16).
  What attn sends there: task numbers, names and project names; the whole text of every ask sent, its decisions and a lead's recommendation; the titles of the asking task's docs, its pull requests' links, the count of attachments; the text of each doc the developer taps to read.
  What the developer sends there: their answers and comments, and the pairing code.
  Telegram also knows the developer's Telegram account and when they use the bot.
  Never sent: attachments, the page's key or address, settings, other tasks' docs, the answers given on the Mac.
  Anyone holding the token can read the bot's unread updates and write to the chat: `phone remove` and BotFather's `/revoke` end that.

### Storage and code

**The pairing table** (`phone_pairing`, one row, `id = 1`), slice #320:
the chat's id and first name, when paired; the bot's username; the pending code, its expiry and its wrong attempts; the last `update_id` read and when; when the token was refused; the kept text of decision 8 and when it was kept (created with the table by #320, first used by #322).

**The table of what was sent** (`phone_asks`), slice #321: one row per ask sent to the phone:
the ask (`messages.id`, unique); the chat it went to; when it was chosen and when sent; its Telegram message ids, in order (JSON); how it ended (`phone`, `elsewhere`, `lead`, `closed`, `gone`) and when it was marked; the picks in progress (JSON) and the comment, and the comment prompt's message id (created with the table by #321, first used by #323).
Rows of a chat no longer paired are deleted; the others are kept, small, and cascade with the ask's message.

**`src/daemon/telegram.ts` owns** every call to Telegram, and nothing else does: the base address (`ATTN_TELEGRAM_API`, read through `env` in `src/core/env.ts`, else `https://api.telegram.org`), `fetch` with time limits, the methods' JSON, the HTTP errors turned into kinds (unreachable, refused token, conflict, slow down, refused request), the token kept out of every text; the polling loop and the sender's pace and retries in the daemon; reading the token file (with `control.ts`'s helpers for the home).
**The core owns** what things mean: whether a phone is set up and paired, the code and its attempts, which asks are sent (`listOpenAsks` and `phone.asks`), the message texts and buttons (pure functions, tested without Telegram), what an incoming update means (a function from an update and the store to the effects and the replies), the answers through `tellTask`, the rows of both tables.
`choose` in `src/daemon/notify.ts` gains the phone as a destination of `ask`; the `Notification` of an ask gains the ask's id, not passed to `notify.command`.
`ARCHITECTURE.md` gains the component, with its two arrows: asks out to Telegram, answers in from it.

**The fake Telegram** (`test/fixtures/fake-telegram.mjs`, a local HTTP server, as `fake-gh.mjs` is for `gh`) answers, under `/bot<token>/`: `getMe`, `getUpdates` (long poll with `offset` and `timeout`), `sendMessage` (`parse_mode`, `reply_markup` with `inline_keyboard` or `force_reply`, `reply_parameters`), `editMessageText`, `editMessageReplyMarkup`, `answerCallbackQuery`, `setMyCommands` and `deleteMyCommands` (with a chat's scope).
It refuses unknown tokens with 401, enforces 4096 characters and 64-byte button data, and can be told to answer 429 with `retry_after`, 409, or not at all; tests put updates in its queue and read what it was sent through a side door of its own, never through the Bot API.

### Recorded decisions touched

- **ADR 0002, where the data lives**: extended. The two tables are in the one database; the token is a file in the home beside it, like `page.key`; nothing in repositories.
  "Sharing needs a server": not reached, one developer and their own bot, no server of ours; but some of the store's text now leaves the machine, to Telegram, on the developer's choice.
- **ADR 0005, the web interface**: untouched in its page: still on `127.0.0.1`, same checks, no new route.
  Extended on decision 6 ("the CLI keeps opening the database directly and works with the daemon stopped"): `attn phone pair` needs the daemon, the only reader of the code; the other `phone` commands do not.
- **ADR 0006, talking to an agent**: extended. The phone is one more way to tell a task, through `tellTask`; `tellTask` gains the ask's label for a text.
- **ADR 0009, approve and merge**: unchanged. An answer from the phone withdraws approvals as any message does; no pull request is approved from the phone.
- **ADR 0010, the lead type**: followed. `WAITS_FOR_LEAD` decides; asks with a lead are never sent; a passed-on ask is sent with the lead's recommendation; one taken back is marked.
- **ADR 0012, settings**: extended by one option, `phone.asks`, onoff, default on, levels user and project, group `Notifications`, through `SETTING_OPTIONS`; `ATTN_TELEGRAM_API` is not a setting's variable.
- **ADR 0013, agent permissions**: followed. The data directory stays denied whole; the token's file is named in `hidden` beside `page.key`, which narrows the profile; `confinement.ts` unchanged; agents reach the phone only through `ask`.
- **The notification decisions** (2026-12-08 notify settings, 2026-12-16 browser notifications): unchanged for `notify.command`, the tab and `osascript`; `choose` names the phone (decision 6).

### Telegram's facts

Read in Telegram's documentation on 19 Dec 2026.

- **F1 Long polling, no webhook.** https://core.telegram.org/bots/api#getupdates: "This method will not work if an outgoing webhook is set up."
- **F2 A bot cannot write first.** https://core.telegram.org/bots#how-are-bots-different-from-users: "Bots can't start conversations with users. A user must either add them to a group or send them a message first." The error a bot gets for it: not verified.
- **F3 Updates kept 24 hours.** https://core.telegram.org/bots/api#getting-updates: "they will not be kept longer than 24 hours."
- **F4 Confirmation by offset.** https://core.telegram.org/bots/api#getupdates: "An update is considered confirmed as soon as getUpdates is called with an offset higher than its update_id."; timeout: "Timeout in seconds for long polling. Defaults to 0, i.e. usual short polling." The highest timeout accepted: not verified (50 seconds is the common use).
- **F5 Update ids.** https://core.telegram.org/bots/api#update: "Update identifiers start from a certain positive number and increase sequentially." and "If there are no new updates for at least a week" … "the identifier of the next update will be chosen randomly instead of sequentially."
- **F6 Message length.** https://core.telegram.org/bots/api#sendmessage: "Text of the message to be sent, 1-4096 characters after entities parsing".
- **F7 Editing a sent message.** https://core.telegram.org/bots/api#updating-messages: "The following methods allow you to change an existing message in the message history" and "it is currently only possible to edit messages without reply_markup or with inline keyboards."; https://core.telegram.org/bots/api#editmessagereplymarkup: "Use this method to edit only the reply markup of messages." The 48-hour limit there is for "business messages that were not sent by the bot"; that a bot's own messages in a private chat have no time limit: not verified (inferred).
- **F8 Not end-to-end encrypted.** https://telegram.org/faq#q-so-how-do-you-encrypt-data: "Server-client encryption is used in Cloud Chats (private and group chats)"; https://telegram.org/faq#q-why-not-just-make-all-chats-39secret-39: "Cloud Chats use client-server/server-client encryption and are stored encrypted in the Telegram Cloud"; https://telegram.org/privacy#6-3-what-data-bots-receive: "Bots will obviously get your messages when you send them something." A sentence saying in so many words that bot chats are not end-to-end encrypted: not found; it follows from these three.
- **F9 Sending limits.** https://core.telegram.org/bots/faq#my-bot-is-hitting-limits-how-do-i-avoid-this: "In a single chat, avoid sending more than one message per second." and "eventually you'll begin receiving 429 errors."; https://core.telegram.org/bots/api#responseparameters: "In case of exceeding flood control, the number of seconds left to wait before the request can be repeated".
- **F10 Answering a tap.** https://core.telegram.org/bots/api#callbackquery: the client "will display a progress bar until you call" answerCallbackQuery; "It is, therefore, necessary to react by calling" it. How long a tap can wait for its answer: not verified.
- **F11 Button data.** https://core.telegram.org/bots/api#inlinekeyboardbutton: "Data to be sent in a callback query to the bot when the button is pressed, 1-64 bytes". The longest data here, `d:<message id>:<doc id>:<part>`, is under 30 bytes.
- **F12 Errors.** https://core.telegram.org/bots/api#making-requests: "The response contains a JSON object, which always has a Boolean field 'ok'" and "An Integer 'error_code' field is also returned, but its contents are subject to change in the future." That a revoked token gets 401, and that a second `getUpdates` gets 409: not verified. So the loop judges a refused token by a call failing with 401 or 404 and `getMe` then failing with 401 or 404 too (section "Receiving"), and slice #320's "Test it yourself" includes revoking a token.
- **F13 The token and getMe.** https://core.telegram.org/bots/api#authorizing-your-bot: "The token looks something like `123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11`"; https://core.telegram.org/bots/api#getme: "A simple method for testing your bot's authentication token."; https://core.telegram.org/bots#how-do-i-create-a-bot: "message @BotFather on Telegram to register your bot and receive its authentication token."
- **F14 Replies.** https://core.telegram.org/bots/api#forcereply: "Upon receiving a message with this object, Telegram clients will display a reply interface to the user"; https://core.telegram.org/bots/api#message, `reply_to_message`: "For replies in the same chat and message thread, the original message."
- **F15 HTML.** https://core.telegram.org/bots/api#html-style: "All `<`, `>` and `&` symbols that are not a part of a tag or an HTML entity must be replaced"; "Only the tags mentioned above are currently supported."
- **F16 Cloud storage.** https://telegram.org/faq#q-do-you-process-data-requests: "Cloud chat data is stored in multiple data centers around the globe that are controlled by different legal entities".
- **F17 Commands and their scope.** https://core.telegram.org/bots/api#setmycommands: "Use this method to change the list of the bot's commands."; its `scope`: "describing scope of users for which the commands are relevant" and "Defaults to BotCommandScopeDefault"; https://core.telegram.org/bots/api#botcommandscopedefault: "Default commands are used if no commands with a narrower scope are specified for the user."; https://core.telegram.org/bots/api#botcommandscopechat: "Represents the scope of bot commands, covering a specific chat."; https://core.telegram.org/bots/api#determining-list-of-commands: "The first list of commands which is set is returned", for a private chat the chat's scope first and the default last. So with no default list set, a chat other than the paired one gets none: inferred from these, not stated in so many words.
- **F18 getUpdates without offset.** https://core.telegram.org/bots/api#getupdates, `offset`: "By default, updates starting with the earliest unconfirmed update are returned."
- **F19 Keyboard size and sending once.** https://core.telegram.org/bots/api#inlinekeyboardmarkup: `inline_keyboard` is an "Array of button rows, each represented by an Array of InlineKeyboardButton objects"; a limit on the number of buttons: not found. https://core.telegram.org/bots/api#sendmessage: no parameter that makes a repeated send idempotent (no client id): not found in its parameters.

Not verified, and for the developer to see with the real bot (Brief, U2): that bot chats are not end-to-end encrypted (F8, inferred from three quotes, not stated), the error of a revoked token and of two pollers (F12), editing without time limit (F7), the error for a chat not started (F2), how long a tap can wait (F10), the longest poll timeout (F4), that a chat other than the paired one sees no command list (F17, inferred from the scope rules), and that a keyboard has no button limit and `sendMessage` no idempotency key (F19, not found rather than stated).

### Open questions

Choices the Brief does not settle.
Q1 to Q5 were taken by the developer (decisions 5 to 9); Q6 to Q22 were settled by the designer, each with its options, and are the developer's to change at the design's approval.
Q9 and Q12 change agreed text, each saying which.

- **Q1 Who calls Telegram, does `pair` need the daemon**: decision 5.
- **Q2 The phone and `notify.enabled`/`notify.events`**: decision 6.
- **Q3 Picking several decisions**: decision 7.
- **Q4 A message to no ask with several open**: decision 8.
- **Q5 A long doc**: decision 9.
- **Q6 A refused token, told how?** (a) `daemon.log` and `phone status` only (chosen: no new notification event, none agreed); (b) a notification of a new event `phone` (a new name and a change to `notify.events`); (c) `attn status` naming it (out of the agreed names).
- **Q7 An ask answered on the Mac: what the phone shows.** (a) `Answered on the Mac.` without the text (chosen: least text to Telegram); (b) the answer's first line.
- **Q8 Answers sent while the daemon was stopped.** (a) Applied if the ask is still open, however old within Telegram's 24 hours (chosen: the developer meant them, and a stale one is refused by the ask's check); (b) ignored after an hour (a meant answer lost silently).
- **Q9 Sending once.** (a) Outbox, at least once (chosen); (b) at most once, recorded as sent before the call: an ask may be lost; (c) exactly once: not reachable, as `sendMessage` has no idempotency key (F19) and a bot cannot read its chat's history to check, so it would cost a guess either way.
  **Changes agreed text**: slice #321's criterion 4, "No ask is sent twice, a daemon restart included", becomes "no ask is sent twice, except one message of it when the daemon stops between Telegram's answer to that message and its record; never lost".
  Each part of an ask is recorded as soon as Telegram answers it (the parts go one a second, F9, so a long ask is several sends, each with its own record): a daemon stopped in the middle of a long ask sends at start only the parts not recorded, and the window for a duplicate is the few milliseconds after each one message's send, never the whole ask's seconds.
  When it happens the developer sees one message of the ask twice (the whole ask, if it fits in one message; one part of a long ask otherwise); the first copy's message id is unknown to attn, so a reply to it is taken as a plain text (one ask open: it answers it; several: decision 8), and its buttons, if it is the part that carries them, are refused as `This message is out of date: use the copy below.`; the second copy works fully.
  A restart by `attn stop` waits for a send in flight, so only a crash or a kill can cause it.
- **Q10 How `tellTask` refuses a stale text.** (a) `tellTask` takes the ask's label for a text too (chosen: one rule, in the transaction); (b) the phone checks before calling (a window where the answer becomes context).
- **Q11 Where `Approved.` lives.** (a) Moved to the core, the page importing it (chosen: CLAUDE.md asks tests and code to import texts, and the page and phone must send the same); (b) copied (two texts to keep equal).
- **Q12 The token from confined runs.** (a) Named in `hidden` beside `page.key`: `confinement.ts`'s code unchanged, its settings gaining one `denyRead` entry in both forms (chosen); (b) left to the store's denial alone.
  **Changes agreed text**: the Brief's m1 says the denied data directory is enough and nothing more is needed.
  The case it covers that the denied directory does not: a person's read list (`permissions.*`) may open a path inside the store (decision 2026-12-13, "the person's lists still open a path inside the store, never the store itself nor the key"), and a run whose working directory lies in the store has it opened again; a path listed that is the token's file itself, as written or as resolved, would open it, while `hidden` wins over every list (`open` in `src/daemon/confinement.ts` drops hidden paths).
  It is narrow (the person must name the file, or a symlink to it), and it narrows the profile only; it is kept for the same reason the key is named (decision 2026-12-12-page-key-hidden-by-name), the token being a secret of the same weight: whoever holds it writes to the developer's phone as attn.
- **Q13 `/asks`**: (a) the open asks again, in full, older messages losing their buttons (the Brief's wording, "send my open asks again"); (b) a short list with a button each, a tap sending that ask in full (chosen 2026-12-21 at the developer's request: sending every ask in full overwhelmed the conversation with several asks open; it reversed (a), chosen first).
- **Q14 Doc buttons**: (a) a button per doc of the asking task, no cap, two to a row (chosen: slice #324's criterion 1 as agreed, a task rarely has more than three docs, and Telegram documents no button limit, F19); (b) at most 6 then `…and 3 more docs on the Mac.` (a shorter keyboard, but it changes the criterion; dropped); (c) only the docs the ask's text names (the Brief's A4 says no parsing).
- **Q15 `/start` and unknown commands from the paired chat.** (a) Answered with `/help`'s text (chosen: the paired developer gets a way forward from anything they type); (b) `/start` answered, others ignored; (c) all ignored but `/asks` and `/help`. From any other chat, nothing (decision 3).
- **Q16 The bot's command list.** (a) `setMyCommands` at pairing, scope of the paired chat only (chosen: the developer's menu shows `/asks` and `/help`; strangers see no list, F17); (b) default scope (every user sees `/asks` and `/help`, which hints the bot is attn's); (c) not set (typed by hand only).
- **Q17 A reply to a message that is not an ask's** (a confirmation, a doc part, the bot's help). (a) Taken as a plain text, under decision 8's rules (chosen: the developer replied to the nearest message; the text is not lost); (b) refused, `Reply to the ask's message.`
- **Q18 A text reply while picks are staged.** (a) Answers in words, the staged picks dropped, the bot saying `Answered in words: the picks were not sent.` (chosen: a reply to an ask is an answer everywhere, as the page's free text is; the comment button is the way to add words to picks); (b) taken as the comment (a reply would mean two things depending on earlier taps).
- **Q19 Pairing again: when the old chat stops.** (a) The old chat stays paired until the new code is sent (chosen: running `phone pair` and giving up leaves the phone working); (b) unpaired at once when the command starts (a stray `phone pair` cuts the phone off).
- **Q20 The update offset after a week.** (a) Over 6 days since the last update read, one call without `offset` (F18), the stale id not used to skip (chosen: F5 says the next id may be random after a week, so it could be lower than the one kept and be skipped); (b) always trust the kept id (an answer silently lost after a quiet week); (c) never skip by id, relying on Telegram's confirmation alone (a duplicate after a crash between the effect and the next call; the kept id is written in the effect's transaction to prevent that).
- **Q21 The ask's id in the `Notification`.** (a) The `Notification` of an ask gains the ask's id, for the phone's outbox, never passed to `notify.command` nor shown (chosen: `choose` stays the one place deciding destinations, and the phone needs to know which ask); (b) the phone hooked beside `notify` in `onAsk` and `onPassed` (a second place saying where an ask goes, against the Brief's m7).
- **Q22 Where decision 8's kept text lives.** (a) A column pair of the pairing row, the text and when it was kept (chosen: it belongs to the conversation with the chat, not to any ask, since which ask it answers is what is not known yet; one text at a time is one row's columns); (b) a column of the table of what was sent (every open row would hold a copy, or one row arbitrarily). Both stay within the two agreed tables (Brief, Contracts, common, Stored data).

## Rejected

- **A webhook**, a relay or any listener: against the Brief's decision 1.
- **A platform-neutral phone layer**: one user (Brief, contracts).
- **JSON files in the home** for the pairing or what was sent: no backups, no upgrade steps (Brief, contracts).
- **The token in the database or the settings**: it would be in backups and `config list`.
- **Everything through the daemon; `pair` polling by itself** (decision 5).
- **The phone following `notify.enabled` and `notify.events`** (decision 6).
- **Replying with numbers** for decisions (decision 7).
- **Refusing a message to no ask with several open** (decision 8).
- **A doc capped at 10 parts; a doc sent whole** (decision 9).
- **Sending a doc or an attachment as a file**: attachments are out (Brief, Out).
- **Markdown parse mode**: its escaping is easy to get wrong for text written by agents; HTML needs three characters.
- **A link to the page in each message**: a loopback address, useless on the phone.
- **An 8-letter code**: harder to type on a phone, and 6 digits with 5 attempts in 10 minutes is enough for a bot that answers nothing else.

## Consequences

- The daemon makes outbound calls to `api.telegram.org`, its first of its own, only once a token is kept.
- The whole text of asks sent, and of docs read, is stored on Telegram's servers and readable by Telegram (section "What protects it"); README says so where it explains the set-up.
- Two schema steps (`phone_pairing` with #320, `phone_asks` with #321), each creating its table with every column this design names, those first used by #322 (the kept text) and #323 (picks, comment, the comment prompt's id) included, so #322, #323 and #324 add no schema step; no dependency, one component (`src/daemon/telegram.ts`), one setting, four commands, one variable, two bot commands.
- `attn phone pair` is the one CLI command that needs the daemon.
- `tellTask` takes the ask's label for a text; `APPROVED` moves to the core; `choose` gains the phone; the confined runs' `hidden` list gains `telegram.token`.
- With nothing set up, nothing changes, and no call is made.
- A Mac asleep or a daemon stopped sends and reads nothing; answers older than 24 hours are lost (Brief, A3).
- What Telegram does that is not verified is seen with the real bot in each slice's "Test it yourself"; a difference comes back as a correction to that slice (Brief, U2).

## Smaller points settled by the designer

- The polling timeout is 50 seconds, under a 60-second `fetch` limit; retries from 5 seconds doubling to 5 minutes.
- The code: 6 digits, 10 minutes, once, 5 wrong attempts; no wrong attempt from a chat that is not paired is answered on Telegram, the waiting command on the Mac says it; one from the paired chat is answered (section "Pairing").
- Messages in HTML parse mode, escaped; parts of 3 800 visible characters; buttons cut at 40 characters.
- The icons ❓ 📋 📦, ✔️ for answered, ↩️ for no longer waiting.
- The sender sends at most one message a second (F9).
- The kept text of decision 8 lives 10 minutes, one at a time.
- `phone remove` tells the chat and removes buttons best effort within 5 seconds, then forgets.
- `daemon.log` names asks by label only, never their text.
- `phone.asks` is in the Settings screen's `Notifications` group.
- `setMyCommands` registers `/asks` and `/help` for the paired chat alone, at pairing and at each start, from slice #321 on (Q16).
- The fake Telegram has a side door of its own for tests, not part of the Bot API.

## The slices

They exist already, created by the lead #311 from its Brief, which holds their contracts; this design adds to them only what is listed for each.
Each is one task and one pull request.

- **#320 Pair a phone with a Telegram bot** — `builder`. Depends on #319 (this design).
  Adds: `telegram.ts` (getMe, getUpdates, sendMessage), the token file and its place in `hidden`, the pairing table, the polling loop handling pairing and refused chats, `attn phone pair|status|test|remove`, `ATTN_TELEGRAM_API`, the fake Telegram, the ADR as `docs/adr/0017-asks-on-the-phone-through-telegram.md`, a line in `decisions/`.
  After it: the developer pairs their phone and receives a test message.
- **#321 Asks reach the phone in full** — `builder`. Depends on #320.
  Adds: the table of what was sent, the outbox and sender, the message texts and parts, `choose` naming the phone, `phone.asks`, marking asks answered or no longer waiting (editMessageText), `/asks`, `/help` and their registration for the paired chat (setMyCommands, deleteMyCommands), the pairing confirmation's full text, and removing open asks' buttons at a new pairing or `phone remove`.
  After it: every ask that waits arrives whole, and one answered at the desk is marked.
- **#322 Answer an ask from the phone by text, and approve** — `builder`. Depends on #321.
  Adds: replies and plain texts as answers, decision 8's kept text and its buttons, Approve, `tellTask`'s `{ ask }` for a text, `APPROVED` in the core, the refusals of "Ambiguous cases", answerCallbackQuery.
  After it: the outcome's "reached when" holds for asks without choices.
- **#323 Pick an ask's choices from the phone** — `builder`. Depends on #322.
  Adds: option buttons, staged picks, the comment's prompt, Send, All recommended (decision 7), picks kept across a restart.
  After it: the outcome holds whole.
- **#324 Read an ask's docs on the phone** — `builder`. Depends on #323.
  Adds: doc buttons, parts with "More" (decision 9).
  After it: a plan can be read on the phone before approving it.

```
#319 design ──> #320 pair ──> #321 asks sent ──> #322 text + approve ──> #323 picks ──> #324 docs
```
