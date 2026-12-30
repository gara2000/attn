#!/usr/bin/env node
// `npm run demo [-- <directory>]`: the walk-through shown in the README (ADR 0019, decision 14), recorded on the real page.
// It plays one scenario, the proofs in order, in a throwaway home with the fake agent and the fake `gh`, and leaves the
// recording in the directory (default `docs/`): `demo.webp`, the animated picture the README shows, and `demo.webm`,
// Playwright's video it is made from (ignored by git). Build first (`npm run build`), `npx playwright install chromium` once,
// and the converter once: `brew install ffmpeg webp` (ffmpeg takes the frames, img2webp makes the WebP; an ffmpeg with a WebP
// encoder, such as `ffmpeg-full`, does both). Recorded again by hand before a release. Never part of `npm test` or `npm run verify`.
//   1. you create a task of your own and an agent's task that waits for it;
//   2. you close yours and the agent starts;
//   3. it writes its plan in a doc and asks a decision with options; you read the plan and pick one;
//   4. its pull request fails CI and it goes back to the agent by itself;
//   5. a comment on a line of the pull request goes back to the agent by itself;
//   6. you approve, the queue waits for CI and merges; the task closes.
// The daemon runs in this process (`startDaemon` from dist/), its pull request check every second instead of every minute,
// so the scenario does not wait a minute for GitHub's answer; nothing of the daemon or the page is changed. Every wait is on
// the page or on the daemon; the only holds are a caption's reading time, after the page shows what the caption says.
import { chromium } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const ROOT = join(import.meta.dirname, "..");
const { positionals } = parseArgs({ allowPositionals: true });
const OUT = resolve(positionals[0] ?? join(ROOT, "docs"));
const KEY = "demo-page-key-0123456789abcdefghijklmnopqrstuvw";
const SIZE = { width: 1280, height: 800 };
// The picture: this wide, this many frames a second (the WebP's size, about a minute, stays fit for git).
const PICTURE_WIDTH = 960;
const FPS = 10;
const PR = "https://github.com/acme/widgets/pull/42";
const HEAD_RED = "3f9c2e1" + "0".repeat(33);
const HEAD_GREEN = "8b41d07" + "0".repeat(33);
const HEAD_QUOTED = "c5e7a90" + "0".repeat(33);
const PLAN = [
  "# Plan: export the board as CSV",
  "",
  "## Acceptance criteria",
  "",
  "- `sameboard export` prints every open task as one CSV line: id, title, type, state, priority.",
  "- `--closed` adds the closed tasks.",
  "- A field holding a comma or a quote is quoted, as RFC 4180 says.",
  "",
  "## How",
  "",
  "1. A function `exportRows` in the core, reading `listTasks`.",
  "2. The command in `src/cli.ts`, writing where the decision below says.",
  "3. Tests: an empty board, a board with each state, a title with a comma.",
].join("\n");
const DECISIONS = [
  {
    title: "Where the export is written",
    options: [
      { label: "A file beside the store", detail: "No new setting; the path is printed." },
      { label: "Standard output", detail: "Piped by the user wherever they like." },
    ],
    recommended: 1,
  },
];

if (!existsSync(join(ROOT, "dist", "web", "index.html"))) {
  console.error("Run npm run build first.");
  process.exit(1);
}
const has = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8" });
const ffmpegEncoders = has("ffmpeg", ["-hide_banner", "-encoders"]);
if (ffmpegEncoders.error !== undefined) {
  console.error("The demo needs ffmpeg to make the picture: brew install ffmpeg webp");
  process.exit(1);
}
const FFMPEG_WEBP = /libwebp_anim/.test(ffmpegEncoders.stdout);
if (!FFMPEG_WEBP && has("img2webp", ["-version"]).error !== undefined) {
  console.error("This ffmpeg has no WebP encoder, and img2webp is missing: brew install webp");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, timeout = 30_000) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Gave up waiting for ${what}.`);
    await sleep(100);
  }
}

// The home, and everything the daemon reads from the environment, set before the daemon's modules load.
const home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-demo-")));
const repo = join(home, "widgets");
mkdirSync(repo);
const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
git("init", "-q", "-b", "main");
git("-c", "user.name=Sameboard", "-c", "user.email=sameboard@example.invalid", "commit", "-q", "--allow-empty", "-m", "init");
writeFileSync(join(home, "page.key"), KEY + "\n", { mode: 0o600 });
const ghStates = join(home, "gh.json");
const github = (head, checks) =>
  writeFileSync(ghStates, JSON.stringify({ [PR]: { state: "OPEN", headRefOid: head, baseRefName: "main", statusCheckRollup: checks, mergeable: "MERGEABLE" } }));
const FAILED = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
const RUNNING = [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }];
const PASSED = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
github(HEAD_RED, FAILED);
// The comments on the pull request's lines: none until the script writes one, as a reviewer would.
const ghComments = join(home, "gh-comments.json");
const comment = () =>
  writeFileSync(
    ghComments,
    JSON.stringify({
      "acme/widgets#42": [
        {
          id: "PRRT_1", isResolved: false, isOutdated: false, path: "src/export.ts", line: 12, originalLine: 12, subjectType: "LINE",
          comments: [{ databaseId: 1, author: { login: "you" }, authorAssociation: "OWNER", body: "Quote a field that holds a comma, or the CSV breaks.", createdAt: new Date().toISOString(), state: "SUBMITTED" }],
        },
      ],
    }),
  );
const { SETTING_VARIABLES } = await import("../dist/core/settings.js");
for (const name of SETTING_VARIABLES) delete process.env[name];
Object.assign(process.env, {
  SAMEBOARD_HOME: home,
  SAMEBOARD_DAEMONS_DIR: join(home, "daemons"),
  SAMEBOARD_PORT: "0",
  SAMEBOARD_CLAUDE_BIN: join(ROOT, "test", "fixtures", "fake-agent.mjs"),
  SAMEBOARD_GH_BIN: join(ROOT, "test", "fixtures", "fake-gh.mjs"),
  SAMEBOARD_TELEGRAM_API: "http://127.0.0.1:0",
  SAMEBOARD_NOTIFY: "off",
  SAMEBOARD_KEEP_AWAKE: "off",
  FAKE_GH_STATES: ghStates,
  FAKE_AGENT_RECORD: join(home, "agent.jsonl"),
  FAKE_GH_COMMENTS: ghComments,
  // The agent's four runs: its plan in a doc and a decision; its pull request and its hand-back; sent back by the failed check, a fix
  // and its hand-back; sent back by a comment on a line, a change and its hand-back.
  FAKE_AGENT_RUNS: JSON.stringify([
    { sleepMs: 2500, calls: [{ name: "doc_write", arguments: { title: "Plan", body: PLAN } }], ask: "My plan is in the doc Plan. One choice before I build it:", decisions: DECISIONS },
    { sleepMs: 3000, pullRequests: [PR], ask: "The export is in acme/widgets#42. Please check it.", askKind: "handback" },
    { sleepMs: 3500, ask: "The failing test is fixed in acme/widgets#42. Please check it again.", askKind: "handback" },
    { sleepMs: 3500, ask: "Fields with a comma are quoted now, as your comment asked. Please check acme/widgets#42.", askKind: "handback" },
  ]),
});
const { startDaemon } = await import("../dist/daemon/index.js");
const { PAGE_KEY_HEADER } = await import("../dist/daemon/control.js");

const said = [];
let daemon;
let browser;
let cleaned;
const cleanup = () =>
  (cleaned ??= (async () => {
    await browser?.close().catch(() => {});
    await daemon?.stop().catch(() => {});
    rmSync(home, { recursive: true, force: true });
  })());
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => cleanup().finally(() => process.exit(130)));

/**
 * Runs in the page, from its first script: the caption bar and a pointer that follows the mouse, drawn over the page by the recording only.
 * Styled through the CSSOM: the page's Content-Security-Policy (`style-src 'self'`) refuses a `<style>` or a `style` attribute.
 */
function overlay() {
  const show = (caption) => {
    const html = window.__demoCaption ?? "";
    caption.innerHTML = html;
    caption.style.opacity = html === "" ? "0" : "1";
    for (const b of caption.querySelectorAll("b")) Object.assign(b.style, { color: "#a5b4fc", fontWeight: "700", whiteSpace: "nowrap" });
  };
  window.__demoShow = () => {
    const caption = document.getElementById("demo-caption");
    if (caption) show(caption);
  };
  const install = () => {
    if (document.getElementById("demo-caption")) return;
    const caption = document.createElement("div");
    caption.id = "demo-caption";
    caption.popover = "manual";
    Object.assign(caption.style, {
      inset: "auto", margin: "0", border: "0", overflow: "visible",
      position: "fixed", left: "50%", bottom: "28px", transform: "translateX(-50%)", zIndex: "2147483647", pointerEvents: "none",
      maxWidth: "940px", padding: "14px 22px", borderRadius: "12px", background: "rgba(17, 24, 39, 0.92)", color: "#fff",
      font: '500 20px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif', boxShadow: "0 10px 30px rgba(0,0,0,.25)",
      display: "flex", gap: "14px", alignItems: "baseline", transition: "opacity .25s",
    });
    const pointer = document.createElement("div");
    pointer.id = "demo-pointer";
    pointer.popover = "manual";
    Object.assign(pointer.style, { inset: "auto", margin: "0", border: "0", padding: "0", background: "transparent", overflow: "visible", position: "fixed", left: "0", top: "0", zIndex: "2147483647", pointerEvents: "none", width: "22px", height: "22px" });
    pointer.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 13.8 L10.6 20.5 L13.4 19.2 L10.4 12.6 L16.5 12.4 Z" fill="#111827" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    const at = window.__demoPointer ?? { x: -100, y: -100 };
    pointer.style.transform = `translate(${at.x}px, ${at.y}px)`;
    document.body.append(caption, pointer);
    show(caption);
    // In the top layer, above the page's own modal dialogs (the New task form, the doc viewer): shown again after each one opens.
    const raise = () => {
      for (const el of [caption, pointer]) {
        if (el.matches(":popover-open")) el.hidePopover();
        el.showPopover();
      }
    };
    raise();
    new MutationObserver((changes) => {
      if (changes.some((c) => c.target instanceof HTMLDialogElement && c.target.open)) raise();
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
  };
  addEventListener("mousemove", (e) => {
    window.__demoPointer = { x: e.clientX, y: e.clientY };
    const p = document.getElementById("demo-pointer");
    if (p) p.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
  }, true);
  const press = (scale) => () => {
    const svg = document.querySelector("#demo-pointer svg");
    if (svg) svg.style.transform = `scale(${scale})`;
  };
  addEventListener("mousedown", press(0.8), true);
  addEventListener("mouseup", press(1), true);
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", install);
  else install();
}

try {
  const started = await startDaemon({ pollMs: 500, pullRequestCheckMs: 1000, reviewQuietMs: 500, print: (line) => said.push(line), version: "sameboard demo" });
  if (!("daemon" in started)) throw new Error(`A daemon already runs in ${home}.`);
  daemon = started.daemon;
  const base = new URL(daemon.pageUrl).origin;
  const api = async (path) => (await fetch(base + path, { headers: { [PAGE_KEY_HEADER]: KEY } })).json();
  const state = async (id) => (await api(`/api/tasks/${id}`)).state;

  const videos = join(home, "video");
  // The browser is closed by `cleanup`, not by Playwright on a signal: Playwright would end the process before the daemon stops.
  browser = await chromium.launch({ slowMo: 60, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  const context = await browser.newContext({
    viewport: SIZE,
    colorScheme: "light",
    extraHTTPHeaders: { [PAGE_KEY_HEADER]: KEY },
    recordVideo: { dir: videos, size: SIZE },
  });
  await context.addInitScript(overlay);
  const page = await context.newPage();
  // The pointer is where the last caption left it, across navigations.
  let pointer = { x: SIZE.width / 2, y: SIZE.height / 2 };
  // The caption on the screen, put back after each navigation.
  let shown = "";

  /** Shows a caption, and holds it for as long as it takes to read once the page shows what it says. */
  const caption = async (step, text) => {
    const html = step === null ? text : `<b>${step}</b><span>${text}</span>`;
    shown = html;
    await page.evaluate((h) => {
      window.__demoCaption = h;
      window.__demoShow();
    }, html);
  };
  const hold = (text, extra = 0) => sleep(900 + text.length * 38 + extra);
  /** Moves the pointer to the element in visible steps. */
  const point = async (locator, steps = 18) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.move(to.x, to.y, { steps });
    pointer = to;
  };
  /** Moves the pointer to the element, then clicks it: `steps` sets the pointer's pace, `before` how long it rests on the element first. */
  const click = async (locator, { steps = 18, before = 150 } = {}) => {
    await point(locator, steps);
    await sleep(before);
    await locator.click();
  };
  const type = async (locator, text) => {
    await click(locator);
    await locator.pressSequentially(text, { delay: 18 });
  };
  const goto = async (path) => {
    await page.goto(base + path);
    await page.evaluate((h) => {
      window.__demoCaption = h;
      window.__demoShow();
    }, shown);
    await page.mouse.move(pointer.x, pointer.y);
  };
  const createTask = async ({ title, description, type: kind, dependsOn }) => {
    await click(page.getByRole("button", { name: "New task" }));
    const form = page.getByRole("form", { name: "New task" });
    await type(form.getByLabel("Title (optional)"), title);
    await type(form.getByLabel(/^Description/), description);
    await click(form.getByLabel("Type"));
    await form.getByLabel("Type").selectOption(kind);
    await form.getByLabel("Directory").fill(repo);
    if (dependsOn !== undefined) {
      await type(form.getByLabel(/^Depends on/), String(dependsOn));
      await page.keyboard.press("Escape").catch(() => {});
      if (!(await form.isVisible())) throw new Error("Escape closed the New task form.");
    }
    await click(form.getByRole("button", { name: "Create task" }));
    await form.waitFor({ state: "detached" });
    let id;
    await until(`the task "${title}"`, async () => {
      id = (await api("/api/tasks")).find((t) => t.title === title)?.id;
      return id !== undefined;
    });
    return id;
  };

  // 0. The empty board.
  await goto("/");
  await page.getByRole("button", { name: "New task" }).waitFor();
  const opening = "Sameboard: one board for you and your agents. Every task has an outcome.";
  await caption(null, opening);
  await hold(opening);

  // 1. A task of yours, and an agent's task that waits for it.
  const one = "You add a task of your own, and an agent's task that needs it.";
  await caption("1/6", one);
  const mine = await createTask({ title: "Grant read access to the exports bucket", description: "The export job writes to the bucket; it needs the role first.", type: "human" });
  await goto("/");
  const agents = await createTask({
    title: "Export the board as CSV",
    description: "Add `sameboard export` writing every task as CSV.",
    type: "builder",
    dependsOn: mine,
  });
  await goto("/");
  const waited = page.getByRole("region", { name: "Agents wait for you" });
  await waited.locator(`li[data-task='${mine}']`).waitFor();
  await page.locator(`li[data-task='${agents}'] [data-field=held]`).first().waitFor();
  const oneSeen = "The board says so: the agent's task waits for yours, under Agents wait for you.";
  await caption("1/6", oneSeen);
  await point(waited.locator(`li[data-task='${mine}'] [data-field=waited-for-by]`));
  await hold(oneSeen);

  // 2. You close yours; the agent starts.
  const two = "You close yours. The agent's task is no longer held, and an agent starts on it.";
  await caption("2/6", two);
  await goto(`/tasks/${mine}`);
  const rail = page.getByRole("complementary", { name: "Task rail" });
  await click(rail.getByRole("button", { name: "Start" }));
  await click(rail.getByRole("button", { name: "Close as done" }));
  await click(rail.getByRole("button", { name: "Yes, close as Done" }));
  await until("your task to close", async () => (await state(mine)) === "done");
  await rail.getByRole("button", { name: "Reopen" }).waitFor();
  await goto("/");
  await until("the agent's task to start", async () => ["doing", "attention"].includes(await state(agents)));
  await page.locator(`[data-state=doing] [data-task='${agents}'], [data-state=attention] [data-task='${agents}']`).first().waitFor();
  await hold(two);

  // 3. Its plan in a doc, and a decision with options; you read the plan and pick one.
  const three = "It writes its plan in a doc and asks you a decision. You read the plan, then pick an option.";
  await caption("3/6", three);
  await until("the agent's question", async () => (await state(agents)) === "attention", 60_000);
  await goto(`/tasks/${agents}`);
  const box = page.getByRole("form", { name: /^Message to / });
  await box.getByRole("group", { name: /Where the export is written/ }).waitFor();
  await hold(three);
  await click(page.getByRole("region", { name: "Docs" }).getByRole("link", { name: "Plan" }));
  const viewer = page.locator("dialog[data-viewer]");
  await viewer.getByText("Acceptance criteria").first().waitFor();
  await hold("The plan opens over the page: its acceptance criteria and how it will be built.", 1200);
  await click(viewer.getByRole("button", { name: "Close" }));
  await viewer.waitFor({ state: "hidden" });
  await box.getByRole("group", { name: /Where the export is written/ }).waitFor();
  await click(box.getByRole("radio", { name: /^Standard output/ }));
  await click(box.getByRole("button", { name: "Send" }));
  await page.locator(`[data-answer="${agents}-1"]`).waitFor();
  await until("the agent to resume", async () => (await state(agents)) === "doing");
  await hold("The agent goes on with your choice.");

  // 4. Its pull request fails CI, and goes back to the agent by itself.
  const four = "Its pull request fails CI. Sameboard sends it back to the agent by itself; you are not asked.";
  await caption("4/6", four);
  const record = join(home, "agent.jsonl");
  const prompts = () => (existsSync(record) ? readFileSync(record, "utf8").split("\n").filter((l) => l.includes('"event":"prompt"')).length : 0);
  // The third run's prompt is the nudge: the failed check, answered on the agent's hand-back without the developer.
  await until("the nudge for the failed check", async () => prompts() >= 3, 60_000);
  await page.getByRole("region", { name: "Pull requests" }).getByRole("link", { name: "acme/widgets#42" }).waitFor();
  const nudge = page.locator("[data-message]").filter({ hasText: "CI failed on" }).first();
  await nudge.waitFor();
  await point(nudge);
  // The agent pushes its fix: GitHub now says the new head is green.
  github(HEAD_GREEN, PASSED);
  await hold(four, 800);

  // 5. A comment on a line of the pull request goes back to the agent by itself.
  const five = "You leave a comment on a line of the pull request, on GitHub. Sameboard sends it to the agent by itself.";
  await caption("5/6", five);
  await until("the hand-back after the fix", async () => (await state(agents)) === "attention", 60_000);
  comment();
  // The fourth run's prompt is the comment, sent on the agent's hand-back.
  await until("the comment sent to the agent", async () => prompts() >= 4, 60_000);
  const sent = page.locator("[data-message]").getByText("Quote a field that holds a comma").first();
  await sent.waitFor();
  await sent.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await point(sent);
  // The agent pushes the change; its checks run.
  github(HEAD_QUOTED, RUNNING);
  await hold(five, 1200);

  // 6. You approve; the queue waits for CI, then merges; the task closes.
  const six = "It hands back. You approve the pull request: the queue waits for its checks, merges it, and the merge closes the task.";
  await caption("6/6", six);
  await until("the hand-back after the comment", async () => (await state(agents)) === "attention", 60_000);
  const prs = page.getByRole("region", { name: "Pull requests" });
  // The ask's own Approve, at the head GitHub gave last: the one in view, at the top of the conversation.
  await box.getByText(`head ${HEAD_QUOTED.slice(0, 7)}`).waitFor({ timeout: 30_000 });
  const approve = box.getByRole("button", { name: "Approve PR #42" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await hold(six);
  await click(approve, { steps: 45, before: 900 });
  await prs.locator("[data-field=pr-approved]").waitFor();
  await page.locator("[data-field=pr-queue]").filter({ hasText: "waiting for CI" }).first().waitFor();
  await hold("Approved: next in the queue, waiting for CI.", 800);
  // The checks pass: the queue merges it at its next round.
  github(HEAD_QUOTED, PASSED);
  await until("the merge to close the task", async () => (await state(agents)) === "done", 60_000);
  await page.locator("[data-message=system]").filter({ hasText: /merged/i }).first().waitFor();
  await hold("Merged, and the task is Done.", 800);
  await goto("/");
  await page.getByRole("checkbox", { name: "Show closed" }).click();
  await page.getByRole("region", { name: "Done" }).locator(`li[data-task='${agents}']`).waitFor();
  const end = "Both tasks Done: yours, and the agent's, closed by its merged pull request.";
  await caption(null, end);
  await hold(end, 600);

  const video = page.video();
  await context.close();
  const webm = join(OUT, "demo.webm");
  mkdirSync(OUT, { recursive: true });
  renameSync(await video.path(), webm);
  const webp = join(OUT, "demo.webp");
  const filter = `fps=${FPS},scale=${PICTURE_WIDTH}:-1:flags=lanczos`;
  if (FFMPEG_WEBP) {
    const r = has("ffmpeg", ["-y", "-loglevel", "error", "-i", webm, "-vf", filter, "-c:v", "libwebp_anim", "-lossless", "0", "-q:v", "70", "-loop", "0", "-an", webp]);
    if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
  } else {
    const frames = join(home, "frames");
    mkdirSync(frames);
    const r = has("ffmpeg", ["-loglevel", "error", "-i", webm, "-vf", filter, join(frames, "%05d.png")]);
    if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
    const files = readdirSync(frames).sort().map((f) => join(frames, f));
    const w = has("img2webp", ["-loop", "0", "-lossy", "-q", "70", "-m", "4", "-d", String(1000 / FPS), "-o", webp, ...files]);
    if (w.status !== 0) throw new Error(`img2webp: ${w.stderr}`);
  }
  const mb = (statSync(webp).size / 1e6).toFixed(1);
  console.log(`The walk-through: ${webp} (${mb} MB), from ${webm}.`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  console.error(`What the daemon said:\n${said.slice(-30).join("\n")}`);
  process.exitCode = 1;
} finally {
  await cleanup();
}
