# Types of your own

## Types of your own

You can define types of task of your own, beside the five built in (ADR 0016).
A type of yours has a name, an icon, a one-line summary, what it hands back (a pull request, or a doc whose title you choose), an optional opening text and one to twenty phases, each a title and a text, in the order of the options.
Each text is read once from its file when the command runs and kept in sameboard's store; the file is never read again.
No agent can create, change or remove a type.

```bash
sameboard type add reviewer --instructions opening.txt --phase "Read the change" read.txt --phase "Write the review" write.txt --hands-back doc --doc-title Review --summary "Reviews a pull request" --icon 🔎
                                     # Added the type 🔎 reviewer.
sameboard type list                       # 👷 builder       a pull request       built in
                                     # …
                                     # 🔎 reviewer      a doc titled Review  Reviews a pull request
sameboard type show reviewer              # its icon, summary and hand-back, then its opening text and each phase, numbered, in full
sameboard type edit reviewer --summary "Reviews a change"     # only what is given changes; --phase options replace all the phases
sameboard type remove reviewer            # Removed the type reviewer.
sameboard type edit builder --summary x   # "builder" is built into sameboard: it cannot be changed.
```

A name is lower-case letters, digits and dashes, starting with a letter, at most 30 characters, and never a built-in type's name or an old one (`feature`, …); a type is never renamed.
The icon is one emoji, 🧩 when none is given.
The limits: a summary of 200 characters, an opening text of 10 000, a phase's title of 80 on one line and its text of 10 000.
A type that hands back a doc needs `--doc-title`; one that hands back a pull request takes none, and a change to a pull request drops it.
What breaks a rule is refused with the reason, and nothing is stored.
The name `new` is refused too: `/types/new` is the page's form.
The page does the same from its Types screen (`/types`, "Types" in the sidebar): the built-in types read only, your own with a form for the same fields, phases added, removed and moved up or down, a removal that asks first, and the instructions an agent of the type gets.
A refusal is shown with its reason and nothing is saved.

A task can have a type of yours, given to `task create --type` and `task edit --type` as a built-in one is:

```bash
sameboard type show reviewer --instructions          # the instructions its agent gets, exactly (as in a worktree)
sameboard task create --type reviewer --title "Review X" "Review the last commit"
sameboard type remove reviewer                       # refused: open tasks have it (default#7)
sameboard task reopen 7                              # once closed and the type removed: refused, add the type again first
```

A type of yours is offered wherever a built-in one is.
The New task form lists it with its summary and what it hands back, its badge shows its icon on the board and on the task's page, and the board's Type filter lists it.
`task list` and `task show` show its icon and name, and `--help` and the refusal of an unknown type name it.
Agents see it in the `type` argument of `create_task`, `file_triage` and `edit_task`, with its summary and what it hands back, and a lead may give it to a slice.
A type added while sameboard runs is offered by the page after a reload, and to the agents started after it.

Its agent gets sameboard's base instruction, then sameboard's opening (where it works), your opening text, step 1 reading the repository's rules, your phases in order, each a numbered step under its title, and the steps of its hand-back.
Your text goes in as you wrote it: only its ends are trimmed and a phase's further lines indented under its step.
A type that hands back a pull request works on the branch `sameboard/task-<id>` in a git repository, opens and registers its pull request, makes it green and hands back, as a builder does, without the builder's plan step (`plan.approval` does not act on it).
A type that hands back a doc works in a worktree with no branch, or in the task's directory outside a repository, cannot register a pull request, and its hand-back is refused until the task has a doc titled exactly as the type says.
A change to a type reaches each of its tasks at its next start or resume.
A type cannot be removed while an open task has it, and what it hands back (a doc's title included) cannot change while an open task of it has started.
A closed task keeps its type's name once the type is removed, and cannot be reopened until a type of that name is added again.

A task's directory can be changed while no agent has worked on it, in the Backlog or Ready and never started:

```bash
sameboard task edit 5 --dir ../other-app                    # Task 5 works in /work/other-app now.
```

A relative path is taken from the shell's directory, as with `task create --dir`.
The directory must exist, and be in a git repository for a `builder` or `fixer` task.
Once the task has started, `task edit --dir` is refused (`Task 5 has started or left the Backlog and Ready, so its directory can no longer change: …`).
On the web page, the ✎ beside Directory, in a task's details, does the same.

A task can depend on other tasks: released, it waits until each of them is Done, then starts by itself, so a chain released in one go runs in order.
A Ready task waiting this way is **held**: still Ready, not started.
Only Done counts (a merged pull request makes a task Done, or `task close`); a Failed task holds until it is retried and ends Done, and a Dropped one holds for good, until you remove the dependency or drop the held task.
Nothing is released or dropped for you: a Backlog task stays in the backlog whatever its dependencies, and a task that has already started is never held.
Tasks of different projects can depend on each other.

```bash
sameboard task create --backlog --type builder "Add the store"        # Created task default#3 (backlog, builder) in /work/app
sameboard task create --depends-on 3 --type builder "Add the command" # Created task default#4 (ready, builder) in /work/app
                                                    # Depends on: default#3 (backlog)
sameboard task list                                    # default#4  ready  [👷 builder] Add the command  (depends on default#3)
sameboard task show 4                                  # Depends on: default#3 (backlog)
                                                    # Held: waiting for default#3 to be Done.
sameboard task show 3                                  # Needed by: default#4 (ready)
sameboard task edit 4 --depends-on 3,2                 # replaces the list (any open task)
sameboard task edit 4 --no-depends-on                  # clears it: Task 4 depends on nothing now.
```

`--depends-on` takes task numbers separated by commas.
Refused, with nothing changed: a task that does not exist, a task depending on itself, and a dependency that would close a circle (`That would close a circle: default#3 depends on default#4, which depends on default#3.`).
`sameboard task list` names, on a held task's line, the tasks it still waits for; `sameboard task show` lists every dependency with its state, and says in words when one was dropped.
The page shows and sets the same (see The board and The task page, below).

A longer description can come from a file, or from standard input with `--file -`; it is stored as written (line breaks kept, trimmed at both ends), and `sameboard task list` shows its first non-empty line without a leading `#`.
Give either text or `--file`, not both; a missing file or an empty one is refused:

```bash
sameboard task create --type builder --file task.md
cat task.md | sameboard task create --type builder --file -
```

`sameboard task show <task-id>` prints everything about one task:

- its state and when it was created
- its project
- its type when it has one
- the task that created it if an agent did
- its failure reason
- directory
- its GitHub repository once the daemon has started it in one (`Repository: acme/demo`)
- the model its next run takes and where it comes from (`Model: opus (project demo)`; see [Settings](page.md#settings)), `default` when nothing chooses one
- worktree and branch when it has them
- its pull requests with their state (`open`, `merged`, `closed`)
- for an approved pull request, the commit approved (`approved at 1a2b3c4`), and `Approved: waits to merge, not for you.` when the task no longer waits for you
- for an approved open pull request, its place in its merge queue after the commit (`approved at 1a2b3c4, 2nd to merge`, or at the head what it waits for, `approved at 1a2b3c4, waiting for CI`)
- the full description
- then the conversation in order:
  - every ask with its kind and your answer, an unanswered one marked `(waiting for your answer)`
  - the messages you sent as context, under `Your message`
  - the agent's notes, under `Note from the agent`
  - Sameboard's own lines, under `sameboard` (`Paused by you`)
  - an entry with attachments is followed by one line naming them, `Attached: "shot.png" (PNG, 12 kB); "spec.pdf" (PDF, 1.2 MB)`, each name quoted so that it cannot pass for text of sameboard: the files are named there, not shown, as in the agent's `task_read` and the notification of an ask that carries them

An answer or message the agent does not have yet is marked `(not handed over yet)`; a message it has says `(handed over at <time>)`.

Every ask says what the agent wants from you, its kind: `question` (it needs a decision or information), `plan` (a plan waits for your approval) or `handback` (the work is finished: please check it).
A fourth kind, `waiting`, asks nothing of you: a lead ends its turn on it while it waits for its slices, and it is in no list of what waits for you.
The agent chooses it when it asks; it never changes.
`sameboard ask list` shows it after the ask's name (`Ask 3-2 · plan · task default#3 · …`), and so do `sameboard ask show` and `sameboard task show`; the page shows it as a small label on the Attention screen and the task page.
Asks recorded before kinds existed show as `question`.
`sameboard ask list --kind <kind>` lists only the asks of one kind (`sameboard ask list --kind plan`: every plan waiting for approval), and says `No open plan asks.` when there is none; a word that is not a kind is refused.
On the page, the Attention screen has the same choice (below).

`sameboard ask show <ask>` prints one ask: its kind, its task with its state, when it was asked, the question, then your answer, `Waiting for your answer.` while the task is in Attention, or `Never answered.`

Task commands are grouped under `sameboard task` and ask commands under `sameboard ask`.
The old top-level names (`sameboard create`, `sameboard tasks`, `sameboard answer`, …) are refused with the command that replaces them, and so is `sameboard ask answer`, replaced by `sameboard task tell`.

You talk to a task, never to a question: `sameboard task tell <task-id> "<text>"`.
What the message is depends on the task's situation when you send it, and the command says which in one line:

| The task is … | The message … | `task tell` says |
|---|---|---|
| waiting on a question (Attention) | is its answer: the task goes back to Ready and the agent resumes with it | `Answered demo#4 (question 4-2). Its agent resumes.` |
| paused by you (Attention) | resumes the agent, in the same session | `Sent to demo#4. Its agent resumes.` |
| working (Doing) | is context, handed to the agent when its current action ends | `Sent to demo#4. Its agent gets it when its current action ends.` |
| working (Doing), with `--now` | is urgent: the agent's action is stopped and it gets the message at once | `Sent now to demo#4. Its current action is being stopped.` |
| Backlog, Ready or Failed | is kept and given to the agent when it next runs; it never starts anything by itself | `Kept for demo#4. Its agent gets it when it next runs.` |
| Done or Dropped | is refused | `demo#4 is closed.` |

Only the first message after a question is its answer; a second one is context for the same resumed run.

A plain message to a working agent does not interrupt it: the daemon writes it to the agent within about two seconds, and the agent gets it when its current action ends (the command it is running, the file it is writing), together with that action's result, and carries on with it in mind.
A message is marked as handed over at that moment, not when you send it.
One that arrives too late, when the agent has no action left before its run ends, stays `(not handed over yet)` and goes first in its next run.
Kept messages are given the same way at the start of the agent's next run, after its description (first start), your answer (resume) or the notice that its run was interrupted (retry).
Each message reaches the agent under a line saying it is from you and not an answer to a question.

`sameboard task tell <task-id> --now "<text>"` (or with `--file`) does interrupt it.
The daemon sees the message within about two seconds, cancels what the agent is doing (a running command is killed, a half-written answer dropped) and hands the message over; the agent carries on in the same run, knowing you stopped it on purpose, and the task stays Doing.
Use it when the agent is going the wrong way or is waiting for something pointless; use a plain message for a remark, which should not kill a long build.
Messages not taken yet go with it, in the order you sent them.
Urgent messages the daemon sees together cause one interrupt; one sent a moment later interrupts again.
If the action cannot be stopped within five seconds, the daemon stops the agent and at once starts another that continues its session with the message.
With no agent working, `--now` changes nothing and the command says so: `No agent is working on demo#4, so --now changed nothing.` It does not go with `--pick` or `--recommended`.
`sameboard task show` marks the message `Your urgent message`.

An agent can also speak without stopping, with its `note` tool: to say what it understood of a message you sent while it worked, or to report a milestone its task asked to be told about.
A note is a line in the task's conversation (`sameboard task show`, and the task page) and nothing else: the agent carries on, the task's state does not change, no notification is sent, and nothing waits for you.
Questions and the final report still come as asks, and an agent that ends its turn after only a note has failed (`exited without asking`).
A note is at most 2,000 characters, and a task has at most 50.
A `lead` task may have 500, since it notes each step of its scoping, each slice it releases and each answer it gives a slice.

`sameboard task pause <task-id>` halts a working agent without saying why: `Pausing demo#4.`
Within about two seconds the daemon cancels what the agent is doing (commands it runs in the background are killed too) and ends the run; the task goes to Attention with the line `Paused by you`, which is not a failure and sends no notification.
`sameboard ask list` shows it, without an ask's name (`demo#4: Paused by you · Add a --json option`; `--kind` leaves it out), and so do the Attention screen and the task page.
It stays paused, through restarts of the daemon, until your next message (`sameboard task tell`, or the page), which resumes the agent in its session with the messages it does not have yet; or close it, as any task in Attention.
If the agent asks a question at that instant, the question wins and the task waits on it instead.
With no agent working, pausing is refused and nothing changes: `demo#4 is in attention, no agent is working.`

When the agent needs a choice, it can attach decisions to its ask: up to 5, each with 2 to 4 options and, if it recommends one, that one marked.
`sameboard ask list` says how many there are (`(2 decisions: sameboard ask show 3-1)`); `sameboard ask show` and `sameboard task show` print them numbered:

```
1. How the agent is nudged
   1) sameboard answers the open ask itself (recommended)
      No schema change; reuses the answer path.
   2) A new nudge concept

2. When CI counts as failed
   1) As soon as any one check fails
   2) When all are done (recommended)
```

Answer by picking one option number per decision, in order, or accept every recommended option at once (refused if a decision recommends none).
Text or `--file` beside them is a comment:

```bash
sameboard task tell 3 --pick 1,1
sameboard task tell 3 --pick 1,1 "and log each nudge"
sameboard task tell 3 --recommended
```

The agent gets your choices as plain sentences (`1. How the agent is nudged: Sameboard answers the open ask itself`, then `Comment: …`), and `task tell` prints them, so you see at once what you picked.
Nothing is chosen unless you choose it, and you can always answer in your own words instead.
Picks that do not fit the question, or sent to a task that is not waiting on one, are refused.
The page shows the same decisions as groups to choose from (below, under the Attention screen).

A longer message, too, can come from a file or standard input; line breaks are kept.
Give either text or `--file`, not both:

```bash
sameboard task tell 1 --file answer.txt
echo "thanks" | sameboard task tell 1 --file -
```

`sameboard task create --dir <path> "<description>"` puts the task's agent in `<path>` instead; a relative path is taken from where you run the command.
The directory must exist, or `task create` refuses.
If it has been removed by the time the agent is about to start or resume, the task ends Failed (`working directory not found: <path>`).
Tasks created before sameboard recorded directories run where the daemon was started.

