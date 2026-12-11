# ADR 0014 The licence, and what "open" means for attn

Status: **accepted**, 6 Dec 2026 (Firas). Decided in task business#117, in three rounds; the options and what was rejected are kept below.
Written as the doc `Decision` of that task before the rename to attn; "Switch" is read as "attn" here.

## Context

**What exists today**

- The repository `gara2000/switch` is private. It has no LICENSE file, and `package.json` has `"private": true` and no `license` field, so nobody outside may legally use the code.
- One human author (333 commits, all under one personal email address), most of them co-authored by Claude. No outside contributor, no company.
- Four runtime dependencies (`hono`, `@hono/node-server`, `@modelcontextprotocol/sdk`, `zod`), all permissively licensed: none constrains the choice.
- Everything attn is runs on the user's machine (ADR 0002: one store, one daemon, localhost). Nothing is a server. ADR 0002 says sharing "needs a server, which is a later step".
- The one-pager excludes teams, accounts and billing "for now". The doc `Findings` of task 116 sees no revenue in local orchestration and a possible paid team layer later; it names the missing licence as one of three things blocking outreach, with the install from a checkout and unconfined agents.

**What constrains the design**

- The positioning is "your machine, your subscription, no lock-in", aimed first at solo Claude Code users after a year of shutdowns and acquisitions (Vibe Kanban, Conductor, HumanLayer, Terragon). The licence has to make that claim true, not just say it.
- A licence only binds for copies someone has received. While the repository is private and no copy has left, the LICENSE file can be changed freely. The first copy out (repository made public, an npm publish, a collaborator, a tarball to a tester) is held under the licence of that day, and a permissive licence cannot be withdrawn for it.
- Making the repository public exposes the whole history, and cannot be undone.
- How far copyright covers agent-written code is unsettled in law. No licence choice changes that; the copyright line names who holds whatever rights exist. None of this ADR is legal advice.

**What rivals chose, checked on GitHub on 4 Dec 2026**

| Product | Licence today | History | Contribution terms |
|---|---|---|---|
| Orchestrator | Apache-2.0 | unchanged | none stated |
| Emdash | Apache-2.0 | unchanged | none stated |
| Cline Kanban | Apache-2.0 | unchanged | not checked |
| Vibe Kanban | Apache-2.0 | company shut down Apr 2026; the code lives on, community-maintained | none stated |
| Superset (now Paradev) | **MIT** | Apache → ELv2 on 4 Feb 2026 → **MIT on 4 Nov 2026** | CLA |
| Nimbalyst | MIT | proprietary (Jan 2026) → MIT on 28 Apr 2026; its sync server is a separate project outside the repository | not checked |
| cmux | **GPL-3.0-or-later**, server directories under BUSL-1.1 | AGPL (14 Feb 2026) → AGPL plus commercial (24 Mar) → GPL-3.0 (30 Mar) → BUSL for the server (28 Sept) | CLA |
| Aperant | AGPL-3.0 | unchanged | CLA |
| Claude Squad | AGPL-3.0 | unchanged | not checked |
| Happy | MIT | unchanged | not checked |

Two of the task's premises were out of date:

- Superset did move from Apache to ELv2, but came back to MIT nine months later. Its relicensing pull request rewords comparison-page lines "that sent readers to a competitor because it was open source and Paradev wasn't".
- cmux is no longer AGPL. Its pull request leaving AGPL after six weeks gives the reason: "AGPL's network-use clause is irrelevant for a desktop app but triggers blanket corporate bans. Multiple companies have emailed saying their org bans AGPL".

What the field shows: restrictive terms on a local tool were tried twice this year and dropped twice; the products with a paid layer (Nimbalyst, cmux) keep the server apart from the open application; and Vibe Kanban outliving its company is the "no lock-in" case working as promised.

## Decisions

### 1. "Open" means open source

**Chosen:** an OSI-approved licence for everything that runs on the user's machine. Anyone, companies included, may use, change, fork and redistribute attn.

**Why:** it is the only reading that backs "no lock-in" literally: if attn stops, a fork can continue. The risk source-available terms guard against (someone offering attn as a hosted service) does not exist for a local tool, and no revenue is expected from local orchestration.

### 2. attn says nothing about a later paid team layer

**Chosen:** no statement, in the README or elsewhere, about what licence a future team or hosted component would carry.

**Why:** nothing of the kind exists or is planned in the one-pager; a promise either way binds a product not yet designed.

### 3. The licence is MIT

**Chosen:** the MIT License, standard text, so GitHub and npm detect it; `"license": "MIT"` in `package.json`.

**Why:** the same freedoms as Apache-2.0 in twenty lines every developer of the first niche already knows; it is where Superset and Nimbalyst ended. For a sole author holding no patents, Apache-2.0's written patent grant covers nothing today. A later paid layer is unaffected: closed code can be built on MIT code by anyone, the author included.

### 4. The copyright line is "Copyright (c) 2026 Firas Gara"

**Why:** it is true today: one human author, no company. The holder can assign the rights to a company later, alone.

### 5. Contributions are accepted, with a DCO sign-off

**Chosen:** outside pull requests are accepted under the project's licence (MIT in, MIT out). Each commit carries `Signed-off-by:`, by which the contributor certifies the Developer Certificate of Origin 1.1: that they have the right to give the code.

**Why:** under a permissive licence, relicensing is not a concern (MIT contributions can be carried into any licence), so a CLA buys nothing and costs friction and a signal of future relicensing. MIT is silent on contributions, so the DCO and a CONTRIBUTING file write the rule down.

### 6. The repository becomes public together with the one-command install and the safe permission default

**Chosen:** LICENSE, the `license` field, the README wording and CONTRIBUTING are merged now, in private. The switch to public is one held step, taken when a stranger can install attn with one command and agents no longer run unconfined by default, and after the history has been scanned.

**Why:** going public early gains little, since outreach waits for those two anyway; the first stranger who finds the repository can then install it safely; and the licence stays reversible until that day.

## Rejected

- **Source-available (ELv2 or similar).** Cannot be called open source, reads as a lock-in signal to the very niche, and protects against a risk a local tool does not have. Superset tried it and reverted in nine months.
- **Staying unlicensed until later.** Keeps outreach blocked for no gain: a licence in a private repository binds nobody.
- **Stating now that a team server would be a separate component with its own licence** (the agent's recommendation, the Nimbalyst and cmux pattern), or **promising that everything will be open**. The first was declined in favour of saying nothing; the second would give away the only place revenue is seen, or force a broken promise.
- **Apache-2.0** (the agent's mild recommendation). Adds a written patent grant, a rule for contributions and an explicit "no right to the name"; pays off when contributors and companies arrive. Declined for MIT's simplicity. Moving to it for future versions stays easy while authorship is sole.
- **AGPL-3.0 (or GPL-3.0).** Stops closed forks, but many companies ban it (cmux's experience), which hurts the second niche, startups; and keeping the author's own right to a closed layer would require a CLA from every contributor.
- **"The attn Authors"** as holder: names no legal person. **A company's name:** no company exists.
- **No outside contributions:** reads as less open, and a user who fixed a bug could not send it. **A CLA:** see decision 5.
- **Public as soon as the licence is merged** (the agent's first recommendation, withdrawn once reversibility was weighed), and **private with no trigger**: the first makes MIT irreversible before anyone can safely use attn; the second leaves the step to memory.

## Consequences

- From the day the repository is public (or any copy is handed out), every released version is MIT forever. Future versions can be relicensed by the copyright holder, but the released ones cannot be taken back, and anyone may fork them, sell them or build a closed product on them. This is accepted: it is what "no lock-in" means.
- A rival or a vendor can take attn's code. attn's defence is being the maintained original, not the licence.
- A later team or hosted layer remains possible as separate code under any licence. Because nothing is said now (decision 2), a closed component arriving later may be read as a change of terms; the README sentence that would have prevented this was declined, and can be added at any time before that layer exists.
- Until the public day, anyone given access (a collaborator, a tester with a tarball, an npm publish) receives their copy under MIT, irrevocably. Inviting a tester early is therefore the same decision as going public, for that copy.
- The public history will show the author's personal email address on every commit, and everything any commit ever contained. The scan comes before the public step and says whether anything must be dealt with first, while it still can be.
- "Open source" may be said in outreach only once the repository is public. Before that the README states the licence, which is true, to a reader who is only the author.
- The licence gives no right to the name "attn"; the name is not decided here (ADR 0011 renamed the product).
- Review load from strangers' pull requests is accepted; CONTRIBUTING asks for an issue first.

## Smaller points

- The LICENSE file is the unmodified MIT text with the one copyright line, named `LICENSE` (no extension), at the repository root.
- `"private": true` stays in `package.json`: it only prevents an accidental `npm publish`, and removing it belongs to the install design.
- `LICENSE` is added to the `files` list of `package.json` so that the packed tarball (`npm run install-global`) carries it; npm includes it by default, the entry makes it explicit.
- No licence header in source files: MIT does not ask for one.
- No NOTICE, no third-party licence listing for now: attn ships no vendored code; the built web page bundles MIT-licensed libraries, whose notices are a point for the install design (what the published package contains).
- The DCO text is not copied into the repository; CONTRIBUTING links to developercertificate.org and says how to sign (`git commit -s`).
- The decision is recorded in git as this ADR and one line in `decisions/`, by the pull request that adds the licence.
- The rivals' licences above are the verified ones; the Findings of task 116 are not edited (another task's doc).
