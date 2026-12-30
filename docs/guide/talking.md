# Talking to your agents

## Talking to a task from the page

A task's page shows its whole conversation, newest first (**Newest first ↓** above it reverses it to oldest first and back, and the choice is kept as the setting `page.conversation-order`; a task page opens newest first until you choose otherwise), each message a card with a header bar (an icon, who, what, when) over its text and attachments:

- the agent's questions, headed "Agent asked 3-1" with their kind as a small label; the open one is in the panel headed "Waiting for you", under the switch; one the task left without an answer says "Never answered";
- the agent's notes, headed "Agent noted", with nothing to answer (a sighting is headed "Seen again by other#7");
- your messages, tinted and set apart from the agent's cards: headed "You answered ask 3-1" when one answered a question, "You wrote" otherwise, "sent now" when it cut in, and whether the agent has it: "not handed over yet", or "handed over at 14:02" (an answer says "handed over" with no time, as sameboard knows only that the run carrying it has started);
- an automatic answer of sameboard's, headed "Sameboard wrote", and an answer your task's lead wrote, headed "Answered by lead demo#9";
- sameboard's lines, such as "Paused by you", centred between two rules.

The latest question is shown in full; older answered ones are folded to their header and the question's first line, their answers folded with them: **Show** at the right of the header opens one (**Fold** closes it again), **Expand all** opens them all and **Collapse** folds them again.
Times are relative ("2 h ago"), the exact time on hover.

Every open task has one message box, the same as `sameboard task tell`: in the panel under the switch while a question waits or the task is paused, in a card above the conversation otherwise.
Its hint says what sending will do, from the task's situation as the daemon reads it:

| The task is … | The hint says |
|---|---|
| waiting on a question | Answers the question above |
| paused by you | Resumes the paused agent |
| working | The agent gets this when its current action ends |
| Backlog, Ready, Failed, or being paused | Kept until the agent next runs |

**Send** (or Cmd+Enter, Ctrl+Enter) sends it.
The box formats Markdown as you type it, as Slack does: `# ` makes a heading, `**bold**` bold text, `- ` a list, three backticks a code block; what is sent is stored as Markdown, and shown in the conversation as before.
A paste of a table or a list from a web page keeps it, without its colours or alignment, and `[ ] ` typed at a line's start makes a task item whose checkbox a click ticks.
Enter makes a new paragraph or list item, Shift+Enter a line break; empty lines typed between paragraphs are not kept.
The box has one primary button, filled, at its right end, and every button of its footer has an icon.
While nothing is typed and nothing chosen, the answer that needs no typing is the primary: **Accept all recommended** when every decision of the ask recommends an option, else **Approve** on a plan or a hand-back; **Send** is not shown then, as it would send nothing.
As soon as you type or choose an option, **Send** is the primary (enabled once it can send) and that quick answer stays beside it.
On a plain question, and in every other case (paused, at work, not running, a lead waiting for its slices), **Send** is the primary, disabled until you type, with **Approve** beside it on a question.
Cmd+Enter sends only what Send would: it never approves and never accepts the recommendation.
**Close task** is at the box's left, in red, with **Pause** beside it while the agent works; at its right come **Attach files**, **Send now** while the agent works, the quick answer, and the primary last.
While the agent works, two more buttons, neither asking for confirmation: **Send now**, which is `sameboard task tell --now` (the agent's action is stopped and it gets your message at once; the task stays Doing), and **Pause**, which is `sameboard task pause` (the box says "Pausing…" until the agent has stopped, then "Paused by you" appears and the task waits under Attention).
With a question open, the task's docs are named above the box, in the panel, as links ("Docs: Plan · Findings"; nothing when it has none), each opening the doc in the viewer over the page, and what you typed in the box is still there when you close it.
With a question open, **Approve** and **Close task** are there, and the question's decisions, as on the Attention screen (below); a paused task has **Close task** too.
What you type stays in the box while the page follows the task, even when its situation changes under it and the box moves; it is emptied only once sent (Approve sends `Approved.` and leaves it).
Once a message you sent from the task page shows in its conversation, the window scrolls to its top, so that you see it at once (newest first, the agent's last message right under it); the Activity view and the Attention screen do not move.
A Done or Dropped task shows its conversation and no box.

**Attach files**, beside Send, picks pictures (PNG, JPEG, GIF, WebP) and PDFs to go with what you type, in the message box of the task page and of the Attention screen.
The files picked are listed by name under the text, each with × to remove it, until you send.
Each is a small chip with its size.
You can also paste a picture from the clipboard into the box (a screenshot, then Cmd+V; it is named `Pasted picture 1.png` and so on) or drop files on it; pasting text still pastes text.
A paste that holds text pastes the text only, a picture beside it left out.
A pasted file keeps its own name; a picture with none (or the browser's `image.png`) is named `Pasted picture 1.png`, counting again from 1 for each message.
A dropped folder, or a file that cannot be read, is refused by name and the other files are still added.
The box refuses a file of a wrong kind, over its limit, or a sixth, with the reason the daemon gives, before anything is sent; the daemon still judges what is sent.
They go with Send, Send now, and an answer by choices (Accept all recommended included); Approve sends its answer alone.
A file is judged by its content, not its name: anything else (an SVG, a text file named `.png`) is refused, as is a picture over 5 MB, a PDF over 10 MB, a sixth file, or files with no text, each with the reason and nothing sent.
In the conversation, a picture shows under its message's text and a PDF is a link, named by its file, that opens it in a new tab; a file gone from the disk is said to be missing.
The files are kept in `$SAMEBOARD_HOME/attachments/` (`~/.sameboard/attachments`), one per attachment, named by its number; they are never removed.
The agent sees what you attach: a picture goes to it in the message itself, after your text, so it sees it at once.
A PDF is copied into the agent's own home (`runs/task-<n>.home/attachments/`), and your text, as the agent gets it, ends with a line naming it and the path its Read tool opens it at; a confined agent's file tools are opened on that directory alone.
A path named in an earlier run still opens in a later run of the task, as every PDF you attached in its conversation is copied again at each run's start; if one can no longer be copied, the run's first message tells the agent its path no longer opens.
A file gone from the disk, or one that cannot be read, is not given: the agent gets your text with a line saying that attachment could not be read.
A picture is given once, with its message: after the agent's conversation is compacted, only what its summary says of it remains.
A message's hand-over, a note, a pause and a resume show within a few seconds, without reloading.

An agent can attach pictures and PDFs too, to its ask (a hand-back included) or to a note: a screenshot of what it built, a diagram, a PDF.
It names files inside its worktree or the task's directory, and sameboard copies them into `$SAMEBOARD_HOME/attachments/` with the entry; the same kinds and limits apply, and a file outside that directory (through `..` or a link too) is refused.
They show under the entry in the task's conversation, and under the question on the Attention screen.

On a task's page, the left column has a section **Attachments** listing every picture and PDF of its conversation, in two parts: **Input**, what you attached, and **Output**, what the agent attached to its asks and notes.
A part with nothing is left out, and a task with no attachment has no section.
Each item is a row saying its name, kind and size (`PDF, 182 kB`), newest first; a picture has a small preview, and a click opens the file in a new tab.
**Download** beside an item, and beside each attachment in the conversation, saves the file under its own name.
A file gone from the disk is listed as missing, with no preview and no download.

## Answering from the page

**Attention** in the sidebar opens the queue (`http://127.0.0.1:4747/attention`): every ask waiting for you and every task you paused, oldest first, across all projects.
It is an inbox in two panes: the list at the left, and at the right the entry you picked, with its message box at the pane's foot.
Each entry of the list shows its kind with an icon (Question, Plan, Hand-back, or Paused), its task (`demo#12`), its priority when not Medium, how long it has waited (`3 h`), its title as on the board, the first two lines of its question, and chips for what it carries (decisions, docs, pull requests, files).
The pane shows the picked entry whole: its task (`demo#12 › ask 12-1`, a link to the task page), where it stands in the list (`2 of 5`) with **Previous ask** and **Next ask**, **Open task**, its title, kind, priority and how long ago it was asked (`asked 3 h ago`), then the question rendered from Markdown.
The entry picked is in the address (`/attention?ask=12-1`, or `/attention?ask=paused-10` for a paused task), so a reload or a pasted address opens on it; opened without one, the first entry is picked and named there.
It stays picked while the queue changes: an ask arriving later, even of a higher priority, does not take the pane.
Picking does not add to the browser's history: Back leaves Attention, or undoes the last change of kind.
When the picked entry leaves the queue (answered here or elsewhere, approved, closed), the one now at its place is picked, else the last.
Each entry keeps its own box, so what you type, choose or attach under one ask stays while you read another.
Below 1024 px wide the panes stack: the list, scrolling by itself, then the entry and its box.
When the task has docs (its plan, its findings), a row of segments under the title reads **Ask** (**Paused** for a paused task) and one segment per doc, newest first.
A click on a doc reads it in the pane in place of the question, with who last wrote it and when (`an agent, 10 min ago`), and the box stays at the foot: you can read the plan and type the answer on one screen.
The doc read is in the address (`/attention?ask=12-1&read=4`) and is dropped when you pick another entry or change the kind.
**Open in the viewer** opens the same doc in the viewer over the queue, as on a task page (see Docs in the page, below).
An empty queue says "Nothing is waiting for you."
Above the queue, a line counts what waits (`6 waiting for you: 2 questions, 2 plans, 1 pull request, 1 hand-back`), and five choices narrow it to one kind of ask, each with how many wait: **All 6**, **Questions 2**, **Plans 2**, **Pull requests 1**, **Hand-backs 1** (read out as "All (6)", "Question (2)", "Plan (2)", "Pull request (1)", "Handback (1)"), so you can take the quick ones in a row (every plan approval, say).
A hand-back whose task has an open pull request is a **Pull request** in the queue, its row and pane marked so, and is kept apart from the other hand-backs (`/attention?kind=pull-request`); **Hand-backs** keeps the rest (a doc, findings, a task whose pull requests are all merged or closed), and the ask itself stays a `handback` everywhere else.
The queue stays oldest first, the choice is kept in the address (`/attention?kind=plan`), and a kind with nothing waiting says so ("No plan is waiting for you.").
Changing the kind picks the first entry of that kind.
The count in the sidebar is always of the whole queue.
A paused task shows `Paused by you` in place of a question, has no kind (it is under **All** only), and a box whose **Send** resumes its agent with your message, with **Close task** beside it; the task page has the same box.

Under each ask:

- The message box, saying "Answers the question above", and **Send**: what `sameboard task tell` does, sending your text to the task.
  Waiting on this ask, the task takes it as the answer: it goes back to Ready and the daemon resumes its agent with your text.
  (If the ask was answered elsewhere meanwhile, your text is kept for the agent's next run instead.)
- **Approve** sends the answer `Approved.` without typing it (its tooltip says so).
  On a plan or a hand-back it is the primary until you type; on a plain question it is beside **Send**.
- **Close task** closes the task as Done, as `sameboard task close` does, after you confirm (**Close as Done**, or **Cancel**).
  The confirmation shows **Cancel** first, with the focus on it, then **Close as Done**; Escape cancels too, and the focus goes back to Close task.
  The ask stays unanswered and the agent is not resumed.
- On a hand-back, each open pull request of the task not yet approved is a row under the question (`acme/fruit#8`, a link, and `Open, head abc1234`) with **Approve**, read out as "Approve acme/fruit#8 at abc1234": what `sameboard task approve --pr 8` does, the same toggle as on the task page (see Approving a pull request, below).
  Once every open pull request of the task is approved it waits to merge, not for you, and leaves the queue.
  A refusal, such as a head that moved since, is shown under the ask.

When the ask carries decisions, they come first in that box, and you answer by choosing:

- Each decision is a numbered group with its title, its options and each option's detail; the option the agent recommends is marked `recommended`.
  Nothing is chosen until you choose, and clicking a chosen option again takes the choice back.
- The text box below is an optional comment.
- **Send** works once every decision has a choice, or once the comment has text.
  When every decision recommends an option, it shows only once you choose an option or type, **Accept all recommended** being the primary until then.
  A counter beside the hint says how many decisions have a choice (`1 of 2 chosen`).
  Words alone are a plain answer, so the options never trap you.
  Some choices beside a comment send those choices and the comment, which speaks for the decisions you left open.
- **Accept all recommended** sends every recommended option in one click, with the comment if you wrote one.
  It is not there when a decision has no recommended option.
- **Approve** is not there on such an ask: it would not say which options you mean.
  **Close task** is unchanged.

The agent gets the same plain sentences as from `sameboard task tell --pick` (`1. How the agent is nudged: Sameboard answers the open ask itself`, then `Comment: …`), and the task page shows them as your answer.
If the task has asked something else since your screen was drawn, the choices are refused and nothing is sent.

After any of these the ask leaves the queue and the next one is in place, without reloading.
The sidebar shows how many asks and paused tasks wait on every screen, in a pill beside Attention, and the browser tab's title starts with it, `(2) Sameboard`, so a tab left in the background says when it is your turn.
A new ask appears within a few seconds; an ask answered from the command line disappears by itself.

When the daemon refuses, the page says why under the box, in the words of the command line (`Ask 3-1 is already answered.`, `An agent is working on task 3; it can be closed once the agent hands it back.`), and what you typed stays.

Answering resumes an agent, which may run with full permissions, so the daemon takes these requests only from its own page: a request made by another site, or one that does not say where it comes from, is refused and changes nothing.

