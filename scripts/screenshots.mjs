#!/usr/bin/env node
// `npm run screenshots [-- [--screen <name>[,<name>]] [<directory>]]`: pictures of every screen of the page, in light and in dark,
// 1440 pixels wide, on the same sample data each time, for a change of look shown before it is made.
// Light and dark run at the same time, each in a process of its own with a daemon of its own from dist/ (`npm run build` first) and the
// fake agent, in a throwaway home (removed, its daemon stopped, however the run ends); each fills it with sample data through the CLI (tasks in each state, an open ask, a long description,
// a doc, two projects; at least two tasks in each state), saves one PNG per screen and scheme into the directory (default `screenshots/`,
// ignored by git), names it, and stops its daemon; what both printed comes at the end, light's first, then one report. Not part of
// `npm test` or `npm run verify`.
// It also measures, on each picture, the contrast of every visible text with its background and names
// each text below WCAG AA (4.5:1, 3:1 for large text; disabled controls are exempt).
// `--screen board` (or task, attention, docs, projects, status, settings, types; several comma-separated) takes only that screen's
// pictures and runs only its measures; the report then names only what was measured. `SAMEBOARD_SCREENSHOTS_ONLY=name,name` takes only the
// pictures of those names, their contrast measured at rest, and runs no other measure.
import { chromium } from "@playwright/test";
import { fork, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PAGE_KEY_HEADER } from "../dist/daemon/control.js";
import { SETTING_VARIABLES } from "../dist/core/settings.js";

const ROOT = join(import.meta.dirname, "..");
const CLI = join(ROOT, "dist", "cli.js");
const { values: OPTIONS, positionals: POSITIONALS } = parseArgs({ options: { screen: { type: "string" } }, allowPositionals: true });
const OUT = resolve(POSITIONALS[0] ?? join(ROOT, "screenshots"));
// The screens `--screen` chooses from; a picture belongs to the screen its name starts with (`not-found` and `locked` to none: a full run's only).
const SCREENS = ["board", "task", "attention", "docs", "projects", "status", "settings", "types"];
// Rules near the 500 characters a rule may hold, to show how a long one wraps on the Settings screen.
const LONG_RULE =
  "When you write anything that people outside this machine will read (a pull request, its description, a commit message, a review reply, an issue, a ticket in Jira, a message in Slack or an email), never mention sameboard, its tasks, its docs, its projects or its leads, and never quote a task's number or a doc's title; describe the change in the terms of the repository and of the issue it solves, as a developer of the team would write it by hand, with no trace of the tool that organised the work.";
const LONG_PROJECT_RULE =
  "Before you open a pull request in this project, run the full test suite and the linter with the repository's own commands, fix every failure you caused, and say in the description which commands you ran and what they printed at the end; when a test fails that you did not touch, do not fix it or skip it, but name it in the description, say how you saw that it failed before your change as well, and leave it to the maintainers, who keep a list of the known flaky tests and decide on each of them.";
const CHOSEN = OPTIONS.screen === undefined ? null : OPTIONS.screen.split(",").map((s) => s.trim()).filter((s) => s !== "");
const unknown = CHOSEN?.filter((s) => !SCREENS.includes(s)) ?? [];
if (CHOSEN !== null && (CHOSEN.length === 0 || unknown.length > 0)) {
  console.error(`--screen takes one or more of ${SCREENS.join(", ")}, comma-separated${unknown.length > 0 ? `, not ${unknown.join(", ")}` : ""}.`);
  process.exit(1);
}
const ONLY = process.env.SAMEBOARD_SCREENSHOTS_ONLY?.split(",");
// SAMEBOARD_SCREENSHOTS_ONLY=docs-row runs Attention's docs row checks alone.
const DOCS_ROW_ONLY = process.env.SAMEBOARD_SCREENSHOTS_ONLY === "docs-row";
// SAMEBOARD_SCREENSHOTS_ONLY=docs-checks (alone or beside picture names) runs the Docs screens' checks.
const DOCS_CHECKS_ONLY = ONLY?.includes("docs-checks") ?? false;
const screenOf = (name) => {
  if (name === "doc" || name.startsWith("doc-")) return "docs";
  if (name === "type" || name.startsWith("type-")) return "types";
  return SCREENS.find((s) => name === s || name.startsWith(`${s}-`)) ?? null;
};
/** Whether the picture of that name is taken in this run. */
const pictured = (name) => (CHOSEN === null || CHOSEN.includes(screenOf(name))) && (ONLY === undefined || ONLY.includes(name));
/** Whether that screen's measures run in this run. */
const measuring = (screen) => ONLY === undefined && (CHOSEN === null || CHOSEN.includes(screen));
const KEY = "screenshots-page-key-0123456789abcdefghijklmnopqrst";
const WIDTH = 1440;
const HEIGHT = 900;
const TALL = 1700;

if (!existsSync(join(ROOT, "dist", "web", "index.html"))) {
  console.error("Run npm run build first.");
  process.exit(1);
}

/**
 * Types into a Markdown box (web/src/MarkdownField.tsx) as e2e/sameboard.ts's `typeInBox` does: what it holds replaced,
 * key by key, each `\n` the Enter key, so that it is formatted as the developer sees it.
 */
async function typeMarkdown(box, text) {
  await box.click();
  await box.press("ControlOrMeta+a");
  await box.press("Delete");
  for (const [i, line] of text.split("\n").entries()) {
    if (i > 0) await box.press("Enter");
    if (line !== "") await box.pressSequentially(line);
  }
}

/**
 * Runs in the page: each visible text below WCAG AA, with its contrast. Colours are read through a canvas,
 * whatever their notation, and a background is the ancestors' colours laid over each other (images and
 * gradients are not seen).
 */
function lowContrast({ only = false, fields = false } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const rgba = (colour) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = colour;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, under) => {
    const a = top[3];
    return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1);
  };
  const luminance = ([r, g, b]) => {
    const c = [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const background = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) layers.push(rgba(getComputedStyle(e).backgroundColor));
    return layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255, 1]);
  };
  const found = [];
  // Under hover or keyboard focus (`only`): the element marked `data-measure` and its children, and its focus ring against what lies behind it (3:1).
  if (only) {
    const target = document.querySelector("[data-measure]");
    const style = getComputedStyle(target);
    if (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) {
      const bg = background(target.parentElement);
      const fg = over(rgba(style.outlineColor), bg);
      const [l1, l2] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
      const ratio = (l1 + 0.05) / (l2 + 0.05);
      if (ratio < 3) found.push(`${ratio.toFixed(2)}:1 focus ring of "${target.textContent.trim().slice(0, 40) || target.getAttribute("aria-label")}"`);
    }
  }
  // Fields: the value typed, or the placeholder when empty, and a select's chosen option, against the field's own ground.
  for (const el of fields || only ? document.querySelectorAll(only ? "[data-measure]:is(input, textarea, select)" : "input, textarea, select") : []) {
    if (el.disabled || el.getClientRects().length === 0 || ["checkbox", "radio", "range", "hidden"].includes(el.type)) continue;
    const empty = el.tagName !== "SELECT" && el.value === "";
    if (empty && !el.placeholder) continue;
    const style = getComputedStyle(el, empty ? "::placeholder" : null);
    const bg = background(el);
    const fg = over(rgba(style.color), bg);
    const [l1, l2] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
    const ratio = (l1 + 0.05) / (l2 + 0.05);
    if (ratio < 4.5) found.push(`${ratio.toFixed(2)}:1 ${empty ? "placeholder" : "value"} of a field "${(empty ? el.placeholder : el.value).slice(0, 40)}"`);
    window.__fields = (window.__fields ?? 0) + 1;
  }
  // A Markdown box's placeholder while it is empty, drawn by its `::before`, against the box's ground.
  for (const el of fields || only ? document.querySelectorAll(only ? "[data-measure] .markdown-field-input.is-empty, .markdown-field-input.is-empty[data-measure]" : ".markdown-field-input.is-empty") : []) {
    if (el.getAttribute("aria-disabled") === "true" || el.getClientRects().length === 0 || !el.dataset.placeholder) continue;
    const bg = background(el);
    const fg = over(rgba(getComputedStyle(el, "::before").color), bg);
    const [l1, l2] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
    const ratio = (l1 + 0.05) / (l2 + 0.05);
    if (ratio < 4.5) found.push(`${ratio.toFixed(2)}:1 placeholder of a field "${el.dataset.placeholder.slice(0, 40)}"`);
    window.__fields = (window.__fields ?? 0) + 1;
  }
  for (const el of document.querySelectorAll(only ? "[data-measure], [data-measure] *" : "body *")) {
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== "");
    if (!own || el.closest(":disabled, [aria-disabled=true], option, select") || el.getClientRects().length === 0) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden") continue;
    const bg = background(el);
    const fg = over(rgba(style.color), bg);
    const [l1, l2] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
    const ratio = (l1 + 0.05) / (l2 + 0.05);
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) found.push(`${ratio.toFixed(2)}:1 "${el.textContent.trim().slice(0, 50)}"`);
  }
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() {
  const server = createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return port;
}
// The page's own requests to the daemon still waiting for their answer, per browser context; those held open until there is something to
// say (the event stream, and a tab's wait for a notification to show) left out.
const HELD_OPEN = ["/api/events", "/api/notify/next"];
// A request for a task's activity that carries a position is held by the daemon while the task works (task 384).
const heldOpen = (url) => HELD_OPEN.includes(url.pathname) || (/^\/api\/tasks\/\d+\/activity$/.test(url.pathname) && url.searchParams.has("after"));
const pending = new WeakMap();
// Why the browser went, when it goes before the run's end (task 354): the kind of close, what was under way, and the page's last errors, on stderr
// as it happens, since the error the run then ends with names neither.
const underWay = { scheme: "", what: "the start" };
const pageErrors = [];
/** The pages, contexts and browser the script closes itself, marked before the close: their close is no failure. */
const closing = new WeakSet();
const markClose = (target) => {
  const close = target.close.bind(target);
  target.close = (...args) => {
    closing.add(target);
    return close(...args);
  };
};
function closedEarly(kind, page) {
  const at = page === undefined ? "" : ` at ${page.url()}`;
  const errors = pageErrors.length === 0 ? "No page error before it." : `The last page errors:\n${pageErrors.map((e) => `  ${e}`).join("\n")}`;
  console.error(`The browser closed early (${underWay.scheme}): ${kind}, during ${underWay.what}${at}.\n${errors}`);
}
function watchBrowser(browser) {
  markClose(browser);
  browser.on("disconnected", () => {
    if (!closing.has(browser)) closedEarly("browser disconnected");
  });
}
function watchPage(page) {
  markClose(page);
  page.on("pageerror", (err) => {
    pageErrors.push(`${page.url()}: ${err.message}`);
    if (pageErrors.length > 5) pageErrors.shift();
  });
  page.on("crash", () => closedEarly("page crash", page));
  page.on("close", () => {
    const context = page.context();
    if (!closing.has(page) && !closing.has(context) && !closing.has(context.browser())) closedEarly("page closed, not by the script", page);
  });
}
async function newContext(browser, options) {
  const context = await browser.newContext(options);
  markClose(context);
  context.on("page", watchPage);
  const open = new Set();
  pending.set(context, open);
  context.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith("/api/") && !heldOpen(url)) open.add(r);
  });
  for (const event of ["requestfinished", "requestfailed"]) context.on(event, (r) => open.delete(r));
  return context;
}
/** The next frame drawn after what was just done: a change made by a click or a key, a scroll, a new window size, is on the screen. */
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** A scroll ended: no scroll event anywhere in the page for 200 ms (a smooth scroll, or the wheel's, moves a little at each frame). */
const scrolled = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        let timer;
        const quiet = () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            document.removeEventListener("scroll", quiet, true);
            resolve();
          }, 200);
        };
        document.addEventListener("scroll", quiet, true);
        quiet();
      }),
  );
/**
 * The page settled after a load or a reload: every answer it asked the daemon for has come, none for 100 ms (a read started on another's answer
 * starts within a frame), its fonts loaded, and the result drawn. It replaces a wait for a quiet network (500 ms at the least) and a fixed delay.
 */
async function settle(page) {
  const open = pending.get(page.context());
  const end = Date.now() + 10_000;
  let quiet = Date.now();
  for (;;) {
    if (open.size > 0) quiet = Date.now();
    else if (Date.now() - quiet >= 100) break;
    if (Date.now() > end) {
      console.error(`Still waiting after 10 s for ${[...open].map((r) => new URL(r.url()).pathname).join(", ")} on ${page.url()}; going on.`);
      break;
    }
    await sleep(20);
  }
  await page.evaluate(() => document.fonts.ready);
  await frames(page);
}
async function until(what, check, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

// The fake agent's runs, in the order the tasks are made Ready below, one at a time.
const RUNS = [
  // An open plan ask with decisions; it files a triage task on the way.
  {
    ask: "Plan: restyle the board's columns.\n\nThe columns keep their order; each card gains its type and priority marks.\nRead the doc **Plan** before answering.",
    askKind: "plan",
    decisions: [
      { title: "Card density", options: [{ label: "Compact", detail: "Two lines per card" }, { label: "Roomy" }], recommended: 1 },
    ],
    notes: ["Read the Brief; starting with the board."],
    calls: [{ name: "file_triage", arguments: { title: "The doc list scrolls past its header", description: "Seen on the Docs screen with many docs.", type: "fixer" } }],
  },
  // A question without kind. It shows its activity too (task-activity-waits): its run's start and first step, before it asks.
  { ask: "Which port should the dev server use when 4747 is taken?", activity: true },
  // Two runs that fail.
  { exit: 1 },
  { exit: 1 },
  // Three that keep working: two stay Doing, one is paused. The second shows its activity (task-activity): its run's start and first step.
  { sleepMs: 3_600_000 },
  { sleepMs: 3_600_000, activity: true },
  { sleepMs: 3_600_000 },
];

// Two decisions, each recommending an option, put on an ask in the browser for the message box's pictures.
const DECIDE = [
  { title: "Sound on a new ask", options: [{ label: "None", detail: "The system's banner only" }, { label: "The system's default sound" }], recommended: 1 },
  { title: "Hand-backs notify", options: [{ label: "Yes, like a question" }, { label: "No, they wait on the page", detail: "Fewer interruptions; you see them on Attention" }], recommended: 1 },
];

const LONG = [
  "Give the page a theme in light and dark, following the system's setting.",
  "",
  "## What to build",
  "",
  "- The theme as Tailwind variables in `web/src/index.css`.",
  "- The header, the navigation and the shared marks on it.",
  "- A script that takes pictures of every screen.",
  "",
  "## Why",
  "",
  "Today every screen names Tailwind's default slate colours inline, so a change of look means going over every file. ".repeat(3),
  "",
  "> Nothing is loaded from another host: the content security policy holds.",
  "",
  "| Screen | Slice |",
  "| --- | --- |",
  "| Board | 2 |",
  "| Attention | 3 |",
  "",
  "```",
  "1 Theme ─▶ 2 Board ─▶ 3 Attention",
  "```",
].join("\n");

const DOC = [
  "# Brief",
  "",
  "The page works but looks unstyled. This doc says what changes, for whom, and what stays.",
  "",
  "## Outcome",
  "",
  "1. One theme, in light and in dark.",
  "2. Each screen redesigned on it, one at a time.",
  "",
  "Read [the architecture](https://example.invalid) first; run `npm run verify` before review.",
].join("\n");

// The Docs screens: a title that wraps in the doc's bar and is cut in the tree, and a doc long enough to scroll.
// A title of 200 characters with no space: it can break only anywhere.
const LONG_WORD = "Measurements-of-the-confinement-profile-on-every-platform-the-daemon-supports-with-the-reason-for-each-path-it-opens-and-the-hosts-it-reaches-and-the-servers-it-starts-and-what-each-costs-at-start-up";
const LONG_TITLE = "The confinement profile, measured on every platform the daemon supports, with the reason for each path it opens";

const LONG_ADR = [
  "# 0005 Web page stack",
  "",
  "Status: accepted, 2026-11-02. Supersedes nothing; amended by 0011 (the page key).",
  "",
  "## Context",
  "",
  "The daemon serves a page on the developer's machine. It shows the tasks, the asks and the docs, and lets the developer answer, approve and edit. It is used daily, for hours, beside a terminal and an editor. ".repeat(2),
  "",
  "Three constraints shaped the choice:",
  "",
  "1. Nothing is loaded from another host: the content security policy allows scripts and images from the page's own address only.",
  "2. The page follows the store without a reload: the daemon sends a `changed` event and the page reads again.",
  "3. One developer reads every line of it: the fewer moving parts, the better.",
  "",
  "## Decision",
  "",
  "- **React** for the components, with **React Router** for the addresses and **TanStack Query** for what is read from the daemon.",
  "- **Tailwind 4** through `@tailwindcss/vite`, the theme as variables in `web/src/index.css`.",
  "- Built by Vite into `dist/web`, served by the daemon from there.",
  "",
  "| Concern | Chosen | Rejected |",
  "| --- | --- | --- |",
  "| Components | React | Preact, Svelte |",
  "| Data | TanStack Query | Redux, SWR |",
  "| Styles | Tailwind | CSS modules, a component library |",
  "",
  "```",
  "browser ──▶ /api/* (key) ──▶ daemon ──▶ store",
  "   ▲                                  │",
  "   └──────────── /api/events ◀────────┘",
  "```",
  "",
  "## Consequences",
  "",
  "Every screen is a component in `web/src`, tested with jsdom beside it, and the flows run in Chromium through Playwright. A change of look is a change of `index.css` and of the screens' classes, never of the daemon. ".repeat(3),
  "",
  "### What it costs",
  "",
  "- A build step before the page can be served.",
  "- Two typecheck configurations, one for `src/`, one for `web/`.",
  "",
  "### What it rules out",
  "",
  "> A second styling or state library, a component library, a font or an icon from a CDN.",
  "",
  "## Alternatives considered",
  "",
  "Server-rendered HTML from the daemon was the cheapest start, but every screen that follows the store would need its own refresh logic. A static page with plain scripts was rejected for the same reason. ".repeat(2),
  "",
  "## Notes",
  "",
  "- [x] The content security policy written and tested.",
  "- [x] The page key checked on every `/api` route.",
  "- [ ] The page's own fonts subset to Latin.",
].join("\n");

// Measures taken beyond the pictures, which later screens reuse. A screen whose name starts with one of MEASURED has each control of its
// `main` hovered and then focused with the keyboard's ring, and each state's texts, field values and focus ring measured.
const MEASURED = ["projects", "status", "types", "type-"];
// The Docs screens measured the same way: the tree, the list, a doc, a task's doc, Delete's popover open.
const DOCS_MEASURED = ["docs", "docs-empty", "doc-long", "doc-task", "doc-delete", "doc-missing", "doc-narrow", "doc-edit", "doc-new"];
// The Settings screens measured the same way: the full pages and the editors, not the same page again at another width.
const SETTINGS_MEASURED = ["settings", "settings-project", "settings-repo", "settings-choice", "settings-multi", "settings-onoff", "settings-warn", "settings-refused", "settings-list-add"];
const lows = [];
const problems = [];
let measured = 0;
let fieldsMeasured = 0;
/**
 * Runs in the page: what decides a control's contrast under hover and focus, read at rest. Its own HTML (the texts, tags, classes and
 * attributes of it and its children), the computed look of it and of each child, and each ancestor's tag, attributes, colour and background
 * (which its focus ring and its texts are measured against). The page's CSS has no hover or focus rule that depends on the window's width
 * (no `md:hover:` and the like; its media queries are the colour scheme and reduced motion) nor on a sibling (`peer`, `~`, `+`), so two
 * controls with the same signature in the same scheme measure the same.
 */
function controlSignature(el) {
  const look = (e) => {
    const s = getComputedStyle(e);
    return [s.color, s.backgroundColor, s.display, s.visibility, s.opacity, s.fontSize, s.fontWeight, s.outlineStyle, s.outlineWidth, s.outlineColor].join(" ");
  };
  const parts = [el.outerHTML, ...[el, ...el.querySelectorAll("*")].map(look)];
  for (let e = el.parentElement; e; e = e.parentElement) {
    const s = getComputedStyle(e);
    parts.push(`${e.tagName} ${[...e.attributes].map((a) => `${a.name}=${a.value}`).join(" ")} ${s.color} ${s.backgroundColor} ${s.opacity}`);
  }
  return parts.join("\n");
}
// The controls measured under hover and focus, by scheme: one measured on an earlier picture of the scheme is not measured again.
const measuredControls = { light: new Set(), dark: new Set() };
async function measureHoverAndFocus(page, name, scheme) {
  const controls = page.locator("main a:visible, main button:visible, main input:visible, main select:visible, main summary:visible");
  const n = Math.min(await controls.count(), 120);
  for (let i = 0; i < n; i++) {
    const c = controls.nth(i);
    if (await c.isDisabled().catch(() => true)) continue;
    // A link in the text of a Markdown box is the text's, not a control: the editor takes back an attribute set on it.
    if (await c.evaluate((el) => el.closest("[contenteditable]") !== null).catch(() => true)) continue;
    const signature = await c.evaluate(controlSignature).catch(() => null);
    if (signature !== null) {
      if (measuredControls[scheme].has(signature)) continue;
      measuredControls[scheme].add(signature);
    }
    for (const how of ["hover", "focus"]) {
      if (how === "hover") {
        if (!(await c.hover({ timeout: 800 }).then(() => true, () => false))) continue;
      } else await c.evaluate((el) => el.focus({ focusVisible: true }));
      await c.evaluate((el) => el.setAttribute("data-measure", ""));
      // The hover and focus colours change with a transition (120 ms in index.css): measured once it has run.
      await page.waitForTimeout(120);
      measured++;
      for (const low of await page.evaluate(lowContrast, { only: true })) lows.push(`${name}-${scheme} (${how} on ${i}): ${low}`);
      await c.evaluate((el) => el.removeAttribute("data-measure")).catch(() => {});
    }
    await page.mouse.move(0, 0);
  }
}
// The fields counted on each screen, read after its measures and reset, so the next page starts from 0.
const countFields = async (page) => {
  fieldsMeasured += await page.evaluate(() => {
    const n = window.__fields ?? 0;
    window.__fields = 0;
    return n;
  });
};
const active = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el === document.body ? "body" : (el.getAttribute("aria-label") ?? el.labels?.[0]?.textContent.trim() ?? el.textContent.trim().slice(0, 30)) || el.tagName;
  });
/**
 * What the Projects screen must hold at each width (checked in both schemes): no sideways scroll with the sidebar open and collapsed, nothing poking out of its
 * cards, every row's ⋯ menu inside the content at 700 and 820, a kept refusal moving neither a row's links nor its ⋯, and the focus after each close.
 */
async function projectsChecks(page, base, scheme) {
  const tag = `projects-${scheme}`;
  for (const width of [700, 820, 900, 1024, 1440]) {
    for (const collapsed of [false, true]) {
      await page.setViewportSize({ width, height: HEIGHT });
      await page.goto(base + "/projects");
      await page.getByRole("table", { name: "Active projects" }).waitFor();
      if (collapsed) await page.getByRole("button", { name: "Collapse the sidebar" }).click();
      await frames(page);
      const r = await page.evaluate(() => {
        const out = [];
        const doc = document.documentElement;
        if (doc.scrollWidth > doc.clientWidth) out.push(`page scrolls sideways (${doc.scrollWidth} > ${doc.clientWidth})`);
        const cards = document.querySelectorAll("main .rounded-\\(--radius-card\\)");
        if (cards.length === 0) out.push("no card found to check");
        for (const card of cards) {
          const box = card.getBoundingClientRect();
          for (const el of card.querySelectorAll("*")) {
            const b = el.getBoundingClientRect();
            if (b.width > 0 && (b.right > box.right + 1 || b.left < box.left - 1)) out.push(`<${el.tagName.toLowerCase()}> "${el.textContent.trim().slice(0, 20)}" pokes out of its card`);
          }
        }
        return out.slice(0, 5);
      });
      for (const m of r) problems.push(`${tag} ${width}${collapsed ? " collapsed" : ""}: ${m}`);
      // Under about 880 px a row's second line holds its waiting count, links and ⋯: the count is below the name, not beside it.
      const wrapped = await page.evaluate(() => {
        const pill = document.querySelector("main [data-field=waiting]");
        const name = pill?.closest("tbody")?.querySelector("[title]");
        // Only where the table is under 36 rem (its head is hidden): a collapsed sidebar at 820 leaves it wider.
        if (getComputedStyle(document.querySelector("main thead")).display !== "none") return true;
        return pill && name ? pill.getBoundingClientRect().top >= name.getBoundingClientRect().bottom - 1 : null;
      });
      if (width <= 820 && wrapped !== true) problems.push(`${tag} ${width}${collapsed ? " collapsed" : ""}: the waiting count is not on the row's second line`);
      // Every row's ⋯ menu stays inside the content (a window of 820 or less puts the sidebar beside it).
      if (width <= 820) {
        const menus = page.locator("button[aria-label^='Menu of']");
        for (let i = 0; i < (await menus.count()); i++) {
          await menus.nth(i).click();
          const box = await page.evaluate(() => {
            const pop = document.querySelector(".popover").getBoundingClientRect();
            const main = document.querySelector("main").getBoundingClientRect();
            return { left: pop.left, right: pop.right, mainLeft: main.left, width: innerWidth };
          });
          if (box.left < box.mainLeft - 0.5 || box.right > box.width + 0.5) problems.push(`${tag} ${width}${collapsed ? " collapsed" : ""}: the menu of row ${i} opens outside the content (${Math.round(box.left)}..${Math.round(box.right)}, content from ${Math.round(box.mainLeft)})`);
          await page.keyboard.press("Escape");
        }
      }
      if (collapsed) await page.getByRole("button", { name: "Expand the sidebar" }).click();
    }
    // A refusal kept under the row moves neither its links nor its ⋯.
    await page.setViewportSize({ width, height: HEIGHT });
    await page.goto(base + "/projects");
    await page.getByRole("table", { name: "Active projects" }).waitFor();
    const places = () =>
      page.locator("[data-project=docs-site]").first().evaluate((tbody) => {
        const row = tbody.querySelector("tr");
        return [...row.querySelectorAll("a, button")].map((el) => {
          const b = el.getBoundingClientRect();
          return `${Math.round(b.left)},${Math.round(b.top)}`;
        }).join(" ");
      });
    const before = await places();
    await page.getByRole("button", { name: "Menu of docs-site" }).click();
    await page.getByRole("button", { name: "Archive…" }).click();
    await page.getByRole("button", { name: "Yes, archive" }).click();
    await page.getByText("has 1 open task").first().waitFor();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.keyboard.press("Escape");
    await frames(page);
    const after = await places();
    if (before !== after) problems.push(`${tag} ${width}: a kept refusal moved the row's links or ⋯ (${before} → ${after})`);
    const refusal = await page.getByRole("alert").first().boundingBox();
    const table = await page.getByRole("table", { name: "Active projects" }).boundingBox();
    if (refusal === null || refusal.width < table.width * 0.5) problems.push(`${tag} ${width}: the kept refusal is not full width (${Math.round(refusal?.width ?? 0)} of ${Math.round(table.width)})`);
  }
  // The keyboard, with where the focus is after each close, read from document.activeElement.
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  await page.goto(base + "/projects");
  await page.getByRole("table", { name: "Active projects" }).waitFor();
  const expect = async (what, wanted) => {
    const got = await active(page);
    console.log(`  focus ${what}: ${got}`);
    if (got !== wanted) problems.push(`${tag}: focus ${what} is "${got}", wanted "${wanted}"`);
  };
  await page.getByRole("button", { name: "New project" }).focus();
  await page.keyboard.press("Enter");
  await expect("after New project", "Name");
  await page.keyboard.press("Escape");
  await expect("after Escape in the dialog", "New project");
  await page.getByRole("button", { name: "Menu of website" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect("on Archive… by Tab", "Archive…");
  await page.keyboard.press("Enter");
  await expect("after Archive…", "Cancel");
  await page.keyboard.press("Enter");
  await expect("after Cancel", "Archive…");
  await page.keyboard.press("Escape");
  await expect("after Escape in the menu", "Menu of website");
}

/**
 * What the Settings screen must hold (checked in both schemes): no sideways scroll at each width with the sidebar open and collapsed, nothing poking out of
 * its panels, the pinned bar's line from the sidebar to the window's edge, a panel's rows stacked when narrow, no jump of the page under the pinned bar at
 * 900, 600 and 400 high (each action twice, by `window.scrollY`), and the focus after each editor closes.
 */
/** What the rows of "This browser" must hold: a label on one line and never over its value, a button's words on one line. */
const browserRows = (page) =>
  page.evaluate(() => {
    const out = [];
    // The lines an element's text runs over (its text alone: an icon beside the words is not a line).
    const lines = (el) => {
      const tops = new Set();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) if (r.width > 0) tops.add(Math.round(r.top / 4));
      }
      return tops.size;
    };
    const rows = document.querySelectorAll("main ul[aria-label='This browser'] > li");
    if (rows.length !== 3) out.push(`${rows.length} rows, not 3`);
    for (const li of rows) {
      const label = li.querySelector("p");
      const name = label.textContent.trim();
      if (lines(label) > 1) out.push(`the label "${name}" is broken over ${lines(label)} lines`);
      const words = document.createRange();
      words.selectNodeContents(label);
      const a = words.getBoundingClientRect();
      for (const el of li.querySelectorAll(":scope > :not(p), :scope > :not(p) *")) {
        const b = el.getBoundingClientRect();
        if (b.width > 0 && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) {
          out.push(`the label "${name}" overlaps "${el.textContent.trim().slice(0, 30)}"`);
          break;
        }
      }
      for (const button of li.querySelectorAll("button")) if (lines(button) > 1) out.push(`the button "${button.textContent.trim()}" wraps over ${lines(button)} lines`);
    }
    return out;
  });
async function settingsChecks(page, base, scheme) {
  const tag = `settings-${scheme}`;
  const ready = (path) => page.goto(base + path).then(() => page.locator("[data-setting=model]").waitFor());
  for (const width of [700, 820, 900, 1024, 1440, 1680]) {
    for (const collapsed of [false, true]) {
      for (const path of ["/settings", "/settings?project=sameboard"]) {
        await page.setViewportSize({ width, height: HEIGHT });
        await ready(path);
        if (collapsed) await page.getByRole("button", { name: "Collapse the sidebar" }).click();
        await frames(page);
        const r = await page.evaluate(() => {
          const out = [];
          const doc = document.documentElement;
          if (doc.scrollWidth > doc.clientWidth) out.push(`page scrolls sideways (${doc.scrollWidth} > ${doc.clientWidth})`);
          const panels = document.querySelectorAll("main .card, main ul[aria-label='This browser']");
          if (panels.length === 0) out.push("no panel found to check");
          for (const panel of panels) {
            const box = panel.getBoundingClientRect();
            for (const el of panel.querySelectorAll("*")) {
              const b = el.getBoundingClientRect();
              if (b.width > 0 && (b.right > box.right + 1 || b.left < box.left - 1)) out.push(`<${el.tagName.toLowerCase()}> "${el.textContent.trim().slice(0, 20)}" pokes out of its panel`);
            }
          }
          // The pinned bar's line runs from the sidebar to the window's edge.
          const bar = document.querySelector("main .sticky").getBoundingClientRect();
          const main = document.querySelector("main").getBoundingClientRect();
          if (Math.abs(bar.left - main.left) > 1 || Math.abs(bar.right - doc.clientWidth) > 1) out.push(`the bar runs ${Math.round(bar.left)}..${Math.round(bar.right)}, not ${Math.round(main.left)}..${doc.clientWidth}`);
          // Under 48 rem a row puts its key across, its value under it; from 48 rem, beside it.
          const row = document.querySelector("[data-setting=model]");
          const key = row.querySelector("p").getBoundingClientRect();
          const value = row.querySelector("[data-field=value]").getBoundingClientRect();
          const stacked = value.top >= key.bottom - 1;
          if (stacked !== row.parentElement.getBoundingClientRect().width < 48 * 16) out.push(`a row is ${stacked ? "" : "not "}stacked in a panel ${Math.round(row.parentElement.getBoundingClientRect().width)} px wide`);
          return out.slice(0, 5);
        });
        for (const m of r) problems.push(`${tag} ${width}${collapsed ? " collapsed" : ""} ${path}: ${m}`);
        if (collapsed) await page.getByRole("button", { name: "Expand the sidebar" }).click();
      }
    }
  }
  // The rows of "This browser" in each state of the browser's permission (not asked has the widest button), at each width, the sidebar open and collapsed.
  for (const state of ["blocked", "allowed", "not asked"]) {
    const p = await page.context().newPage();
    if (state !== "blocked")
      await p.addInitScript((s) => Object.defineProperty(window.Notification, "permission", { get: () => s }), state === "allowed" ? "granted" : "default");
    for (const width of [700, 820, 900, 1024, 1440]) {
      for (const collapsed of [false, true]) {
        await p.setViewportSize({ width, height: HEIGHT });
        await p.goto(base + "/settings");
        await p.getByTestId("notify-browser").waitFor();
        if (collapsed) await p.getByRole("button", { name: "Collapse the sidebar" }).click();
        await frames(p);
        const shown = await p.getByTestId("notify-browser").locator("[data-field=permission]").textContent();
        if (shown !== state) problems.push(`${tag} This browser: the permission shows "${shown}", wanted "${state}"`);
        for (const m of await browserRows(p)) problems.push(`${tag} ${width}${collapsed ? " collapsed" : ""} This browser (${state}): ${m}`);
        if (collapsed) await p.getByRole("button", { name: "Expand the sidebar" }).click();
      }
    }
    await p.close();
  }
  // Long names in the bar's select (a repository of 63 characters, a project of 32), answered by the browser: the page never scrolls sideways.
  const longRepo = "acme-corporation-platform/customer-billing-and-invoicing-service";
  const longProject = "quarterly-infrastructure-reviews";
  await page.route((u) => u.pathname === "/api/repositories", async (route) => route.fulfill({ json: [...(await (await route.fetch()).json()), longRepo] }));
  await page.route((u) => u.pathname === "/api/projects", async (route) => {
    const r = await route.fetch();
    const j = await r.json();
    await route.fulfill({ response: r, json: [...j, { ...j[0], name: longProject, isDefault: false }] });
  });
  for (const width of [700, 820, 900]) {
    for (const collapsed of [false, true]) {
      for (const path of [`/settings?repo=${encodeURIComponent(longRepo)}`, `/settings?project=${longProject}`]) {
        await page.setViewportSize({ width, height: HEIGHT });
        await page.goto(base + path);
        await page.locator("main select").waitFor();
        if (collapsed) await page.getByRole("button", { name: "Collapse the sidebar" }).click();
        await frames(page);
        const wide = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
        if (wide[0] > wide[1]) problems.push(`${tag} ${width}${collapsed ? " collapsed" : ""} ${path}: a long name scrolls the page sideways (${wide[0]} > ${wide[1]})`);
        if (collapsed) await page.getByRole("button", { name: "Expand the sidebar" }).click();
      }
    }
  }
  await page.unrouteAll({ behavior: "ignoreErrors" });
  // The pinned bar does not make the page jump: each action twice, with the row just under the bar and with the row at the window's bottom. An editor opened
  // at the bottom scrolls the page only as far as it needs to be whole in view (its bottom then at the window's), and Cancel or Save moves nothing.
  for (const height of [900, 600, 400]) {
    await page.setViewportSize({ width: WIDTH, height });
    await ready("/settings");
    const steps = [
      ["Change of model", "model", "Change"],
      ["Cancel", "model", "Cancel"],
      ["Change of notify.events", "notify.events", "Change"],
      ["Cancel", "notify.events", "Cancel"],
      ["Change of plan.approval", "plan.approval", "Change"],
      ["Save", "plan.approval", "Save"],
    ];
    for (const place of ["under the bar", "at the bottom"]) {
      for (const round of [1, 2]) {
        for (const [what, key, button] of steps) {
          const row = page.locator(`[data-setting="${key}"]`);
          if (button === "Change") {
            await row.evaluate((el, bottom) => {
              const r = el.getBoundingClientRect();
              const bar = document.querySelector("main .sticky").getBoundingClientRect().height;
              window.scrollTo(0, window.scrollY + (bottom ? r.bottom - window.innerHeight : r.top - bar - 8));
            }, place === "at the bottom");
            await frames(page);
          }
          const before = await page.evaluate(() => window.scrollY);
          await row.getByRole("button", { name: button, exact: true }).click();
          await settle(page);
          const after = await page.evaluate(() => window.scrollY);
          const where = `${tag} ${height} high, the row ${place}: ${what} (round ${round})`;
          if (button === "Change") {
            const box = await row.locator("form").evaluate((f) => {
              const r = f.getBoundingClientRect();
              return { top: r.top, bottom: r.bottom, bar: document.querySelector("main .sticky").getBoundingClientRect().bottom, height: window.innerHeight };
            });
            if (box.top < box.bar - 1 || box.bottom > box.height + 1) problems.push(`${where} leaves the editor out of view (${Math.round(box.top)}..${Math.round(box.bottom)})`);
            if (after - before > 1 && Math.abs(box.bottom - box.height) > 2) problems.push(`${where} scrolled the page ${after - before} px, more than the editor needs (its bottom at ${Math.round(box.bottom)} of ${box.height})`);
            if (before - after > 1) problems.push(`${where} scrolled the page up ${before - after} px`);
            console.log(`  ${where}: scrolled ${after - before} px`);
          } else if (Math.abs(after - before) > 1) problems.push(`${where} moved the page from ${before} to ${after}`);
        }
      }
    }
  }
  // The keyboard, with where the focus is after each editor closes, read from document.activeElement.
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  await ready("/settings");
  const expect = async (what, wanted) => {
    const got = await active(page);
    console.log(`  focus ${what}: ${got}`);
    if (got !== wanted) problems.push(`${tag}: focus ${what} is "${got}", wanted "${wanted}"`);
  };
  const row = (key) => page.locator(`[data-setting="${key}"]`);
  await page.getByRole("group", { name: "Level" }).getByRole("button", { name: "User" }).focus();
  const order = [];
  for (let i = 0; i < 4; i++) {
    order.push(await active(page));
    await page.keyboard.press("Tab");
  }
  console.log(`  Tab from User: ${order.join(" | ")}`);
  if (order.join("|") !== "User|Repository|Project|Change") problems.push(`${tag}: Tab from User goes ${order.join(" | ")}`);
  // A control the keyboard reaches while it is under the bar is brought just below it.
  await row("agents.max").evaluate((el) => window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - 60));
  await page.locator("[data-setting='usage.hold-at']").getByRole("button", { name: "Change" }).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await frames(page);
  const hidden = await page.evaluate(() => {
    const r = document.activeElement.getBoundingClientRect();
    return { name: document.activeElement.textContent.trim(), top: Math.round(r.top), bar: Math.round(document.querySelector("main .sticky").getBoundingClientRect().bottom) };
  });
  console.log(`  Shift+Tab under the bar: ${hidden.name} at ${hidden.top}, the bar ending at ${hidden.bar}`);
  if (hidden.top < hidden.bar) problems.push(`${tag}: a control reached by the keyboard stays under the pinned bar (${JSON.stringify(hidden)})`);
  await row("model").getByRole("button", { name: "Change" }).focus();
  await page.keyboard.press("Enter");
  await expect("after Change of model", "New value of model");
  await page.keyboard.press("Tab");
  await expect("by Tab", "Cancel");
  await page.keyboard.press("Enter");
  await expect("after Cancel", "Change");
  await row("agents.max").getByRole("button", { name: "Change" }).focus();
  await page.keyboard.press("Enter");
  await expect("after Change of agents.max", "New value of agents.max");
  await page.keyboard.press("Enter");
  await settle(page);
  await expect("after Save by Enter", "Change");
  await row("plan.approval").getByRole("button", { name: "Change" }).focus();
  await page.keyboard.press("Enter");
  await expect("after Change of plan.approval", "when-needed");
  await row("notify.events").getByRole("button", { name: "Change" }).focus();
  await page.keyboard.press("Enter");
  await expect("after Change of notify.events", "ask");
  // An on/off option is its switch (task 412): Space turns it at once, and the focus stays on it; a second Space turns it back.
  await row("review.conflicts").getByRole("switch").focus();
  await page.keyboard.press("Space");
  await settle(page);
  await expect("after Space on review.conflicts", "review.conflicts at this level");
  await page.keyboard.press("Space");
  await settle(page);
  await expect("after a second Space on review.conflicts", "review.conflicts at this level");
  await row("permissions").getByRole("button", { name: "Change" }).focus();
  await page.keyboard.press("Enter");
  await expect("after Change of permissions", "confined");
  await row("permissions").getByRole("button", { name: "full" }).focus();
  await page.keyboard.press("Enter");
  await row("permissions").getByRole("button", { name: "Save" }).focus();
  await page.keyboard.press("Enter");
  await expect("after Save of full", "Cancel");
  await page.keyboard.press("Enter");
  await expect("after the warning's Cancel", "full");
  await row("permissions").getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Enter");
  await expect("after the editor's Cancel", "Change");
  await ready("/settings?project=sameboard");
  await row("permissions.hosts").getByRole("button", { name: "Add" }).focus();
  await page.keyboard.press("Enter");
  await expect("after Add", "Entry to add to permissions.hosts");
  await page.keyboard.type("files.pythonhosted.org");
  await page.keyboard.press("Enter");
  await page.locator("[data-entry='files.pythonhosted.org']").waitFor();
  await settle(page);
  await expect("after Add by Enter", "Add");
  await page.getByRole("button", { name: "Remove files.pythonhosted.org" }).focus();
  await page.keyboard.press("Enter");
  await page.locator("[data-entry='files.pythonhosted.org']").waitFor({ state: "detached" });
  await settle(page);
  await expect("after Remove", "Add");
}

/**
 * Status's data for the pictures, coherent: the hold ends when the 5-hour window resets, at the same minute everywhere; the counts carry a lead, a slice
 * with its lead and an approved pull request (each counted once by `countOpenTasks`). `mode` is "near" (the threshold's hold), "limit" (the limit's, a build
 * installed under the daemon, a limit never seen), "turns" or "stop" (task 345's holds), or "empty" (nothing to say). `options.liftFails`: Lift the hold is
 * refused, and tried; `options.lifts`: Lift the hold lifts it, as the daemon does.
 */
const statusData = (mode, options = {}) => async (page) => {
  const h = Date.now();
  const fiveReset = new Date(h + (mode === "limit" ? 3_600_000 : 5_400_000));
  const hhmm = fiveReset.toTimeString().slice(0, 5);
  const seen = (ms) => new Date(h - ms).toISOString();
  const longKey = "x".repeat(26) + "_unknown_limit_" + "y".repeat(11);
  const limits = options.real
    ? [
        { key: "five_hour", name: "5-hour", used: 0, resetsAt: fiveReset.toISOString(), seenAt: seen(120_000), reset: false },
        { key: "seven_day", name: "Weekly", used: 1.0, resetsAt: new Date(h + 3 * 86_400_000).toISOString(), seenAt: seen(120_000), reset: false },
        { key: "seven_day_opus", name: "Opus weekly", used: 1.04, resetsAt: new Date(h + 3 * 86_400_000).toISOString(), seenAt: seen(120_000), reset: false },
        { key: "seven_day_overage_included", name: "Fable weekly", used: null, resetsAt: null, seenAt: null, reset: false },
        { key: longKey, name: longKey, used: 0.5, resetsAt: new Date(h + 86_400_000).toISOString(), seenAt: seen(60_000), reset: false },
      ]
    : mode === "empty"
      ? [
          { key: "five_hour", name: "5-hour", used: null, resetsAt: null, seenAt: null, reset: false },
          { key: "seven_day", name: "Weekly", used: null, resetsAt: null, seenAt: null, reset: false },
        ]
      : mode === "near"
        ? [
            { key: "five_hour", name: "5-hour", used: 0.93, resetsAt: fiveReset.toISOString(), seenAt: seen(120_000), reset: false },
            { key: "seven_day", name: "Weekly", used: 0.71, resetsAt: new Date(h + 3 * 86_400_000).toISOString(), seenAt: seen(120_000), reset: false },
            { key: "seven_day_overage_included", name: "Fable weekly", used: 0.18, resetsAt: new Date(h + 3 * 86_400_000).toISOString(), seenAt: seen(3_600_000), reset: false },
          ]
        : [
            { key: "five_hour", name: "5-hour", used: 1.0, resetsAt: fiveReset.toISOString(), seenAt: seen(60_000), reset: false },
            { key: "seven_day", name: "Weekly", used: 0.44, resetsAt: new Date(h + 4 * 86_400_000).toISOString(), seenAt: seen(60_000), reset: false },
            { key: "seven_day_overage_included", name: "Fable weekly", used: null, resetsAt: null, seenAt: null, reset: false },
          ];
  const base = { key: "five_hour", name: "5-hour", until: fiveReset.toISOString() };
  const holds = {
    near: { ...base, kind: "threshold", since: seen(600_000), text: `Held: 5-hour at 93%, starts after ${hhmm}` },
    limit: { ...base, kind: "limit", since: seen(60_000), text: `Held: 5-hour limit reached, resumes after ${hhmm}` },
    turns: { ...base, kind: "turns", since: seen(60_000), text: `Held: 5-hour at 100%, resumes after ${hhmm}` },
    stop: { ...base, kind: "stop", since: seen(60_000), text: `Held: 5-hour at 100%, stopped until ${hhmm}` },
    empty: null,
  };
  let lifted = false;
  await page.route((u) => u.pathname === "/api/usage", (route) => route.fulfill({ json: limits }));
  await page.route((u) => u.pathname === "/api/hold", (route) => route.fulfill({ json: lifted ? null : holds[mode] }));
  if (options.liftFails) await page.route((u) => u.pathname === "/api/hold/lift", (route) => route.fulfill({ status: 500, json: { error: "the store is locked by another process" } }));
  if (options.lifts)
    await page.route((u) => u.pathname === "/api/hold/lift", (route) => {
      lifted = true;
      return route.fulfill({ json: null });
    });
  await page.route((u) => u.pathname === "/api/usage/totals", async (route) => {
    const r = await route.fetch();
    const j = await r.json();
    if (mode !== "empty")
      j.today = {
        ...j.today,
        totals: { ...j.today.totals, costUsd: mode === "near" ? 18.4 : 41.2, output: 120000 },
        text: mode === "near" ? "about $18.40 at API prices: 2.1M tokens in, 120k out" : "about $41.20 at API prices: 5.3M tokens in, 310k out",
      };
    await route.fulfill({ response: r, json: j });
  });
  await page.route((u) => u.pathname === "/api/status", async (route) => {
    const r = await route.fetch();
    const j = await r.json();
    if (mode === "empty") j.counts = [];
    else if (options.real) {
      j.counts = ["backlog", "ready", "doing", "doing by you", "attention", "with lead", "leading", "approved", "failed"].map((state) => ({ state, count: 1234 }));
    } else {
      // countOpenTasks' order: backlog, ready, doing, doing by you, attention, with lead, leading, approved, failed.
      const order = ["backlog", "ready", "doing", "doing by you", "attention", "with lead", "leading", "approved", "failed"];
      for (const state of ["with lead", "leading", "approved"]) if (!j.counts.some((c) => c.state === state)) j.counts.push({ state, count: 1 });
      j.counts.sort((x, y) => order.indexOf(x.state) - order.indexOf(y.state));
    }
    if (options.real) {
      j.home = "/Users/firas.gara/work/agentic-workspace/switch-home/some-very-long-directory-name/another-long-directory-name/and-one-more-for-length/sameboard-data-home";
      j.maxAgents = 10;
      j.awake = { holding: false, agents: 0, unavailable: "off", offBy: "SAMEBOARD_KEEP_AWAKE=off" };
      j.installed = "sameboard 0.2.0 (4c1e9aa)";
    } else if (mode === "limit") {
      j.installed = "sameboard 0.2.0 (4c1e9aa)";
      j.awake = { holding: true, agents: 3 };
    }
    await route.fulfill({ response: r, json: j });
  });
  await page.reload();
  await settle(page);
  if (options.liftFails) {
    await page.getByRole("button", { name: "Lift the hold" }).click();
    await settle(page);
  }
  return (after) => after.unrouteAll({ behavior: "ignoreErrors" });
};

/**
 * What the Status screen must hold (checked in both schemes): no sideways scroll at 700, 820, 900, 1024 and 1440 wide with the sidebar open and collapsed,
 * nothing poking out of its cards, the table's dates wrapping and not cut, the page not jumping when Lift the hold is refused (twice, at 900, 600 and 400
 * high), and the keyboard: Tab reaches Lift the hold, Enter lifts it, and where the focus is afterwards (`document.activeElement`).
 */
async function statusChecks(page, base, scheme) {
  const tag = `status-${scheme}`;
  for (const width of [700, 820, 900, 1024, 1280, 1440]) {
    for (const collapsed of [false, true]) {
      await page.setViewportSize({ width, height: HEIGHT });
      await page.goto(base + "/status");
      await page.getByRole("heading", { name: "Daemon" }).waitFor();
      const undo = await statusData("limit", { real: true })(page);
      if (collapsed) await page.getByRole("button", { name: "Collapse the sidebar" }).click();
      await frames(page);
      const r = await page.evaluate(() => {
        const out = [];
        const doc = document.documentElement;
        if (doc.scrollWidth > doc.clientWidth) out.push(`page scrolls sideways (${doc.scrollWidth} > ${doc.clientWidth})`);
        const cards = document.querySelectorAll("main .rounded-\\(--radius-card\\), main .card");
        if (cards.length < 2) out.push(`only ${cards.length} cards found to check`);
        for (const card of cards) {
          const box = card.getBoundingClientRect();
          for (const el of card.querySelectorAll("*")) {
            const b = el.getBoundingClientRect();
            if (b.width > 0 && (b.right > box.right + 1 || b.left < box.left - 1)) out.push(`<${el.tagName.toLowerCase()}> "${el.textContent.trim().slice(0, 20)}" pokes out of its card`);
          }
        }
        for (const td of document.querySelectorAll("table[aria-label='Claude usage'] td")) if (td.scrollWidth > td.clientWidth + 1) out.push(`a cell of the usage table is cut: "${td.textContent.trim().slice(0, 20)}"`);
        return out.slice(0, 5);
      });
      for (const m of r) problems.push(`${tag} ${width}${collapsed ? " collapsed" : ""}: ${m}`);
      await undo(page);
      if (collapsed) await page.getByRole("button", { name: "Expand the sidebar" }).click();
    }
  }
  // The chips read as two words each to a screen reader ("Backlog 1234"), by the accessibility tree.
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  await page.goto(base + "/status");
  await page.getByRole("heading", { name: "Daemon" }).waitFor();
  const undoReal = await statusData("near", { real: true })(page);
  const tree = await page.getByRole("list", { name: "Open tasks" }).ariaSnapshot();
  if (/[A-Za-z]\d{4}/.test(tree)) problems.push(`${tag}: a chip reads as one word to a screen reader:\n${tree}`);
  await undoReal(page);
  // A refused lift, twice, at each height: the page stands where it was.
  for (const height of [900, 600, 400]) {
    await page.setViewportSize({ width: WIDTH, height });
    await page.goto(base + "/status");
    await page.getByRole("heading", { name: "Daemon" }).waitFor();
    const undo = await statusData("near", { liftFails: true })(page);
    await page.evaluate(() => window.scrollTo(0, 40));
    for (let i = 0; i < 2; i++) {
      const before = await page.evaluate(() => window.scrollY);
      await page.getByRole("button", { name: "Lift the hold" }).click();
      await settle(page);
      const after = await page.evaluate(() => window.scrollY);
      if (before !== after) problems.push(`${tag} ${height} high: the page jumped from ${before} to ${after} when a lift was refused`);
    }
    await undo(page);
  }
  // The keyboard: Tab reaches Lift the hold with a ring, Enter lifts it; where the focus stands then is reported.
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  await page.goto(base + "/status");
  await page.getByRole("heading", { name: "Daemon" }).waitFor();
  const undo = await statusData("limit", { lifts: true })(page);
  await page.getByRole("button", { name: "Lift the hold" }).focus({ focusVisible: true });
  const ring = await page.evaluate(() => {
    const s = getComputedStyle(document.activeElement);
    return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
  });
  if (!ring) problems.push(`${tag}: Lift the hold shows no ring when focused`);
  await page.keyboard.press("Enter");
  await page.getByRole("status").filter({ hasText: "Held:" }).waitFor({ state: "detached", timeout: 5000 }).catch(() => problems.push(`${tag}: Enter on Lift the hold did not lift it`));
  console.log(`Status (${scheme}): after Enter on Lift the hold, the focus is on ${await active(page)}.`);
  await undo(page);
}

/**
 * What the Types screen must hold with real-looking data (checked in both schemes): ten types of the developer's own, one named at the core's limit
 * with no space to break at and one with a summary at its limit, a type with twenty long phases and an opening text of 400 lines; at each width,
 * the sidebar open and collapsed, no sideways scroll, no text out of its card, the page no longer than its content; the pinned bar with a long
 * refusal at 900, 600 and 400 high, each action twice with `window.scrollY` still; the keyboard walked, no control under the bar and no ring cut;
 * and where the focus stands after each close, refusal, save and removal.
 */
async function typesChecks(page, base, scheme) {
  const tag = `types-${scheme}`;
  const headers = { [PAGE_KEY_HEADER]: KEY, Origin: base };
  const LONG = "abcdefghijklmnopqrstuvwxyz0123";
  const noSpaces = "s".repeat(200);
  const spaced = "word ".repeat(40).trim();
  const sentence = (n) => `Phase ${n}: read the whole change and say, in order, which files each package reaches and what has to change in every one of them before it can be upgraded.`;
  const many = {
    summary: "Twenty phases, each with a long title and a long text",
    handsBack: "pull-request",
    opening: Array.from({ length: 400 }, (_, i) => `Line ${i + 1} of the opening.`).join("\n"),
    phases: Array.from({ length: 20 }, (_, i) => ({ title: sentence(i + 1).slice(0, 80), text: `${sentence(i + 1)}\n\n${"A line of the phase's text, long enough to wrap in a narrow box. ".repeat(8)}\n- one\n- two` })),
  };
  const stress = [
    [LONG, { summary: noSpaces, handsBack: "pull-request", opening: "", phases: [{ title: "One", text: "Do it." }] }],
    ["spaced-summary", { summary: spaced, handsBack: "pull-request", opening: "", phases: [{ title: "One", text: "Do it." }] }],
    ["many-phases", many],
    ...Array.from({ length: 8 }, (_, i) => [`own-${i + 1}`, { summary: `The ${i + 1}th type of your own`, handsBack: "pull-request", opening: "", phases: [{ title: "One", text: "Do it." }] }]),
  ];
  for (const [name, body] of stress) {
    const r = await page.request.post(base + "/api/types", { headers, data: { name, ...body } });
    if (!r.ok()) problems.push(`${tag}: could not add ${name}: ${await r.text()}`);
    if (!r.ok()) console.log(problems.at(-1));
  }
  // A click as a hand makes it: at the button's place, with no scrolling first (Playwright's own click scrolls a sticky bar's button into view).
  const pointer = async (locator) => {
    const b = await locator.boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  };
  const check = () =>
    page.evaluate(() => {
      const out = [];
      const doc = document.documentElement;
      if (doc.scrollWidth > doc.clientWidth) out.push(`page scrolls sideways (${doc.scrollWidth} > ${doc.clientWidth})`);
      for (const card of document.querySelectorAll("main .card, main .rounded-\\(--radius-card\\)")) {
        const box = card.getBoundingClientRect();
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (n.textContent.trim() === "" || n.parentElement.closest(".sr-only")) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          const b = range.getBoundingClientRect();
          if (b.width > 0 && (b.right > box.right + 1 || b.left < box.left - 1)) out.push(`text "${n.textContent.trim().slice(0, 20)}" pokes out of its card`);
        }
        for (const el of card.querySelectorAll("table, th, td, input, button, a, span")) {
          const b = el.getBoundingClientRect();
          if (b.width > 0 && !el.closest("pre, textarea") && (b.right > box.right + 1 || b.left < box.left - 1)) out.push(`<${el.tagName.toLowerCase()}> "${el.textContent.trim().slice(0, 20)}" pokes out of its card`);
        }
      }
      // The page no longer than its content: nothing of main lies below the last of what it holds, bar the padding.
      let bottom = 0;
      for (const el of document.querySelectorAll("main *")) bottom = Math.max(bottom, el.getBoundingClientRect().bottom + window.scrollY);
      if (doc.scrollHeight > window.innerHeight && doc.scrollHeight > bottom + 40) out.push(`the page is longer than its content (${doc.scrollHeight} > ${Math.round(bottom)} + 40)`);
      return [...new Set(out)].slice(0, 5);
    });
  const pages = ["/types", `/types/${LONG}`, "/types/many-phases", "/types/spaced-summary", "/types/new"];
  for (const width of process.env.TYPES_QUICK ? [] : [700, 820, 900, 1024, 1280, 1440]) {
    for (const collapsed of [false, true]) {
      for (const path of pages) {
        await page.setViewportSize({ width, height: HEIGHT });
        await page.goto(base + path);
        await page.locator("h1").waitFor().catch((e) => { throw new Error(`${path} at ${width}: ${e.message.split("\n")[0]}`); });
        await page.waitForTimeout(150);
        if (collapsed) await page.getByRole("button", { name: "Collapse the sidebar" }).click();
        if (path.includes("many-phases")) await page.getByRole("heading", { name: "Instructions its agent gets" }).click();
        await page.waitForTimeout(150);
        for (const m of await check()) problems.push(`${tag} ${path} ${width}${collapsed ? " collapsed" : ""}: ${m}`);
        if (collapsed) await page.getByRole("button", { name: "Expand the sidebar" }).click();
      }
    }
  }
  // The pinned bar with a long name and a long refusal, each action twice, the page standing where it was.
  const longRefusal = "The type could not be saved because " + "a very long reason that goes on and on, ".repeat(12) + "end.";
  for (const height of [900, 600, 400]) {
    await page.setViewportSize({ width: WIDTH, height });
    await page.goto(base + `/types/${LONG}`);
    await page.locator("h1").waitFor();
    await page.route((u) => u.pathname === `/api/types/${LONG}` && true, (route) => (route.request().method() === "GET" ? route.fallback() : route.fulfill({ status: 400, json: { error: longRefusal } })));
    await page.evaluate(() => window.scrollTo(0, 40));
    for (let i = 0; i < 2; i++) {
      const before = await page.evaluate(() => window.scrollY);
      await pointer(page.getByRole("button", { name: "Save" }));
      await page.getByRole("alert").waitFor();
      await page.waitForTimeout(300);
      const after = await page.evaluate(() => window.scrollY);
      if (before !== after) problems.push(`${tag} ${height} high: the page jumped from ${before} to ${after} when a save was refused`);
    }
    const share = await page.evaluate(() => Math.round((document.querySelector("form > div").getBoundingClientRect().height / window.innerHeight) * 100));
    console.log(`Types (${scheme}): the pinned bar with a long name and a 500 character refusal takes ${share}% of a window ${height} high.`);
    if (share > 60) problems.push(`${tag} ${height} high: the pinned bar takes ${share}% of the window`);
    for (let i = 0; i < 2; i++) {
      const before = await page.evaluate(() => window.scrollY);
      await pointer(page.getByRole("button", { name: "Remove", exact: true }));
      await page.getByRole("group", { name: `Confirm removing ${LONG}` }).waitFor();
      const mid = await page.evaluate(() => window.scrollY);
      await pointer(page.getByRole("button", { name: "Cancel" }));
      await page.waitForTimeout(200);
      const after = await page.evaluate(() => window.scrollY);
      if (before !== mid || before !== after) problems.push(`${tag} ${height} high: the page moved (${before}, ${mid}, ${after}) when Remove asked and was cancelled`);
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
  // The keyboard walked down and back up the whole page at 900, 600 and 400 high: no control stops under the bar, no ring is cut by a scrolling box or the window.
  for (const height of [900, 600, 400]) {
    for (const key of ["Tab", "Shift+Tab"]) {
      await page.setViewportSize({ width: WIDTH, height });
      await page.goto(base + "/types/many-phases");
      await page.locator("h1").waitFor();
      await page.getByRole("heading", { name: "Instructions its agent gets" }).click();
      if (key === "Tab") await page.getByRole("link", { name: "Types", exact: true }).last().focus();
      else await page.getByRole("region", { name: "Instructions its agent gets" }).focus();
      for (let steps = 0; steps < 160; steps++) {
        await page.keyboard.press(key);
        await page.waitForTimeout(120);
        const r = await page.evaluate((key) => {
          const el = document.activeElement;
          if (el === document.body) return { body: true };
          const bar = document.querySelector("form > div.sticky").getBoundingClientRect();
          const b = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          const grow = (parseFloat(s.outlineWidth) || 0) + (parseFloat(s.outlineOffset) || 0);
          const ring = { top: b.top - grow, bottom: b.bottom + grow, left: b.left - grow, right: b.right + grow };
          // A box taller than the room under the bar cannot show a ring on both its sides: its own height is not a cut.
          const tall = ring.bottom - ring.top > window.innerHeight - bar.bottom;
          let clipped = (!tall && !el.matches("textarea") && ring.bottom > window.innerHeight + 0.5) || ring.left < -0.5 || ring.right > window.innerWidth + 0.5;
          for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
            const o = getComputedStyle(a);
            if (o.overflowX !== "visible" || o.overflowY !== "visible") {
              const r = a.getBoundingClientRect();
              if (ring.left < r.left - 0.5 || ring.right > r.right + 0.5 || (!tall && (ring.top < r.top - 0.5 || ring.bottom > r.bottom + 0.5))) clipped = true;
            }
          }
          const inBar = document.querySelector("form > div.sticky").contains(el);
          return { name: el.getAttribute("aria-label") ?? el.textContent.trim().slice(0, 20), under: !inBar && b.top < bar.bottom - 0.5, clipped, last: key === "Tab" ? el.matches("pre") : el.matches("nav a") };
        }, key);
        if (r.body) break;
        if (r.under) problems.push(`${tag} ${height} high: ${key} reached "${r.name}" under the pinned bar`);
        if (r.clipped) problems.push(`${tag} ${height} high: the focus ring of "${r.name}" (${key}) is cut`);
        if (r.last) break;
      }
    }
  }
  // Cancel in Remove's confirmation, by a click, Enter and Space, with unsaved text in a field: nothing is sent, the focus goes back to Remove.
  {
    await page.setViewportSize({ width: WIDTH, height: HEIGHT });
    const sent = [];
    const onRequest = (rq) => rq.method() !== "GET" && rq.url().includes("/api/types") && sent.push(`${rq.method()} ${new URL(rq.url()).pathname}`);
    page.on("request", onRequest);
    await page.goto(base + "/types/own-2");
    await page.locator("h1").waitFor();
    await page.getByLabel(/^Summary/).fill("Unsaved draft");
    for (const how of ["click", "Enter", "Space"]) {
      await pointer(page.getByRole("button", { name: "Remove", exact: true }));
      await page.waitForTimeout(250);
      if (how === "click") await pointer(page.getByRole("button", { name: "Cancel" }));
      else await page.keyboard.press(how === "Enter" ? "Enter" : " ");
      await page.waitForTimeout(400);
      const where = await active(page);
      console.log(`Types (${scheme}): Cancel by ${how}: ${sent.length} request(s) sent, the focus is on ${where}.`);
      if (sent.length > 0) problems.push(`${tag}: Cancel by ${how} sent ${sent.join(", ")}`);
      if (where !== "Remove") problems.push(`${tag}: after Cancel by ${how} the focus is on ${where}, not Remove`);
    }
    // Yes, remove refused (the buttons swap back): only the removal is sent.
    await page.route((u) => u.pathname === "/api/types/own-2", (route) => (route.request().method() === "DELETE" ? route.fulfill({ status: 409, json: { error: "Open tasks have it." } }) : route.fallback()));
    await pointer(page.getByRole("button", { name: "Remove", exact: true }));
    await page.getByRole("button", { name: "Yes, remove" }).click();
    await page.getByRole("alert").waitFor();
    await page.waitForTimeout(300);
    if (sent.length !== 1 || !sent[0].startsWith("DELETE")) problems.push(`${tag}: a refused removal sent ${sent.join(", ")}`);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    page.off("request", onRequest);
  }
  // A confirmation is never answered by the click that opened it: a double click, and two clicks 150 and 400 ms apart, on Remove at three widths,
  // send no DELETE and leave the type stored; Enter and Space pressed twice land on Cancel; a double click on Cancel reopens the confirmation.
  {
    const deletes = [];
    const onRequest = (rq) => rq.method() === "DELETE" && deletes.push(rq.url());
    page.on("request", onRequest);
    let n = 3;
    for (const width of [1440, 1024, 700]) {
      for (const how of ["double click", "clicks 150 ms apart", "clicks 400 ms apart"]) {
        const name = `own-${n}`;
        n = n === 8 ? 3 : n + 1;
        await page.setViewportSize({ width, height: HEIGHT });
        await page.goto(base + `/types/${name}`);
        await page.locator("h1").waitFor();
        const b = await page.getByRole("button", { name: "Remove", exact: true }).boundingBox();
        const x = b.x + b.width / 2, y = b.y + b.height / 2;
        if (how === "double click") await page.mouse.dblclick(x, y);
        else {
          await page.mouse.click(x, y);
          await page.waitForTimeout(how === "clicks 150 ms apart" ? 150 : 400);
          await page.mouse.click(x, y);
        }
        await page.waitForTimeout(1000);
        const stored = (await page.request.get(base + `/api/types/${name}`, { headers })).ok();
        console.log(`Types (${scheme}): ${how} on Remove at ${width} wide: ${deletes.length} DELETE sent, ${name} ${stored ? "still stored" : "REMOVED"}, the focus is on ${await active(page)}.`);
        if (deletes.length > 0 || !stored) problems.push(`${tag} ${width}: ${how} on Remove removed ${name} (${deletes.length} DELETE)`);
      }
    }
    await page.setViewportSize({ width: WIDTH, height: HEIGHT });
    for (const key of ["Enter", " "]) {
      await page.goto(base + "/types/own-3");
      await page.locator("h1").waitFor();
      await page.getByRole("button", { name: "Remove", exact: true }).focus();
      await page.keyboard.press(key);
      await page.waitForTimeout(150);
      await page.keyboard.press(key);
      await page.waitForTimeout(900);
      console.log(`Types (${scheme}): ${key === " " ? "Space" : key} twice on Remove: ${deletes.length} DELETE sent, the focus is on ${await active(page)}.`);
      if (deletes.length > 0) problems.push(`${tag}: ${key} twice on Remove sent a DELETE`);
    }
    await page.goto(base + "/types/own-3");
    await page.locator("h1").waitFor();
    await pointer(page.getByRole("button", { name: "Remove", exact: true }));
    await page.waitForTimeout(900);
    const c = await page.getByRole("button", { name: "Cancel" }).boundingBox();
    await page.mouse.dblclick(c.x + c.width / 2, c.y + c.height / 2);
    await page.waitForTimeout(400);
    console.log(`Types (${scheme}): a double click on Cancel: the confirmation is ${(await page.getByRole("group", { name: "Confirm removing own-3" }).count()) === 1 ? "open again" : "closed"}, ${deletes.length} DELETE sent.`);
    page.off("request", onRequest);
  }
  // Doc title keeps room: at every width, with a title at the core's limit typed in, its field is at least 150 px wide.
  for (const width of [1440, 1280, 1024, 900, 880, 820, 700]) {
    for (const collapsed of [false, true]) {
      await page.setViewportSize({ width, height: HEIGHT });
      await page.goto(base + "/types/reviewer");
      await page.locator("h1").waitFor();
      if (collapsed) await page.getByRole("button", { name: "Collapse the sidebar" }).click();
      await page.getByLabel("Doc title").fill("d".repeat(200));
      const w = await page.getByLabel("Doc title").evaluate((el) => Math.round(el.getBoundingClientRect().width));
      if (width === 1440 || width === 820 || width === 700) console.log(`Types (${scheme}): the Doc title field is ${w} px wide at ${width}${collapsed ? " collapsed" : ""}.`);
      if (w < 150) problems.push(`${tag} ${width}${collapsed ? " collapsed" : ""}: the Doc title field is ${w} px wide`);
      if (collapsed) await page.getByRole("button", { name: "Expand the sidebar" }).click();
    }
  }
  // A refusal after the wheel and Enter in a field: the focus returns, the window stays.
  {
    await page.setViewportSize({ width: WIDTH, height: 600 });
    await page.goto(base + "/types/many-phases");
    await page.locator("h1").waitFor();
    await page.route((u) => u.pathname === "/api/types/many-phases", (route) => (route.request().method() === "GET" ? route.fallback() : route.fulfill({ status: 400, json: { error: "Not today." } })));
    await page.getByLabel(/^Summary/).fill("Typed");
    await page.mouse.move(700, 400);
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(400);
    await page.getByLabel(/^Summary/).focus({ timeout: 2000 }).catch(() => {});
    await page.evaluate(() => window.scrollTo(0, 900));
    const before = await page.evaluate(() => window.scrollY);
    await page.keyboard.press("Enter");
    await page.getByRole("alert").waitFor();
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => window.scrollY);
    console.log(`Types (${scheme}): a refused save by Enter after scrolling: scrollY ${before} -> ${after}, the focus is on ${await active(page)}.`);
    if (before !== after) problems.push(`${tag}: a refused save by Enter moved the window from ${before} to ${after}`);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
  // Where the focus stands after each close, refusal, save and removal.
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  const report = async (what) => {
    await page.waitForTimeout(250);
    console.log(`Types (${scheme}): ${what}, the focus is on ${await active(page)}.`);
  };
  await page.goto(base + "/types/own-1");
  await page.locator("h1").waitFor();
  const remove = page.getByRole("button", { name: "Remove", exact: true });
  await remove.focus();
  await page.keyboard.press("Enter");
  await report("after Enter on Remove");
  if ((await active(page)) !== "Cancel") problems.push(`${tag}: Enter on Remove did not put the focus on Cancel`);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await report("after Tab leaves the confirmation");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Space");
  await report("after Space on Cancel");
  await page.keyboard.press("Enter");
  await report("after Enter on Remove (again)");
  await page.keyboard.press("Space");
  await report("after Space on Cancel (again)");
  // Holding Enter on Remove: its repeats do not open then cancel the confirmation.
  await remove.focus();
  await page.keyboard.down("Enter");
  for (let i = 0; i < 5; i++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  const held = (await page.getByRole("group", { name: "Confirm removing own-1" }).count()) === 1;
  await report("after Enter held on Remove");
  if (!held) problems.push(`${tag}: a held Enter on Remove closed its confirmation`);
  await page.getByRole("button", { name: "Cancel" }).click();
  await report("after a click on Cancel");
  // A refused save, by Enter in a field and by Save; a save that goes through; the instructions' summary.
  await page.route((u) => u.pathname === "/api/types/own-1", (route) => (route.request().method() === "GET" ? route.fallback() : route.fulfill({ status: 400, json: { error: "Not today." } })));
  await page.getByLabel(/^Summary/).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("alert").waitFor();
  await report("after a refused save by Enter in Summary");
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForTimeout(300);
  await report("after a refused save by Save");
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.getByLabel(/^Summary/).fill("Changed");
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForTimeout(500);
  await report("after a save that went through");
  await page.getByRole("heading", { name: "Instructions its agent gets" }).locator("..").focus();
  await page.keyboard.press("Enter");
  await report("after Enter on the instructions' summary");
  await remove.click();
  await page.getByRole("button", { name: "Yes, remove" }).click();
  await page.waitForURL(/\/types$/);
  await report("after a removal that went through");
  for (const [name] of stress) await page.request.delete(base + `/api/types/${name}`, { headers, data: {} });
}

/** One scheme's run, in a process of its own: its home, its daemon, its sample data, its browser; its results go to the parent. */
async function main(only) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-screenshots-")));
  // The parent removes the home and stops its daemon if this process ends without doing it.
  process.send({ home });
  const work = join(home, "work");
  mkdirSync(work);
  const git = (...args) => spawnSync("git", args, { cwd: work, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("-c", "user.name=Sameboard", "-c", "user.email=sameboard@example.invalid", "commit", "-q", "--allow-empty", "-m", "init");
  writeFileSync(join(home, "page.key"), KEY + "\n", { mode: 0o600 });
  const env = { ...process.env };
  for (const name of SETTING_VARIABLES) delete env[name];
  Object.assign(env, {
    SAMEBOARD_HOME: home,
    SAMEBOARD_DAEMONS_DIR: join(home, "daemons"),
    SAMEBOARD_PORT: String(await freePort()),
    SAMEBOARD_CLAUDE_BIN: join(ROOT, "test", "fixtures", "fake-agent.mjs"),
    SAMEBOARD_GH_BIN: join(ROOT, "test", "fixtures", "fake-gh.mjs"),
    SAMEBOARD_NOTIFY: "off",
    SAMEBOARD_KEEP_AWAKE: "off",
    // The sample's checkout has a GitHub remote, so that the repository acme/sameboard is seen; a fetch from it fails at once instead of reaching the network.
    GIT_ALLOW_PROTOCOL: "file",
    FAKE_AGENT_RECORD: join(home, "agent-record.jsonl"),
    FAKE_AGENT_RUNS: JSON.stringify(RUNS),
  });
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`sameboard ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  const daemon = spawn(process.execPath, [CLI, "daemon", "--skip-checks"], { cwd: work, env, stdio: "ignore" });
  let browser;
  let cleaned;
  const cleanup = () =>
    (cleaned ??= (async () => {
      await browser?.close().catch(() => {});
      daemon.kill("SIGTERM");
      await until("the daemon to stop", () => daemon.exitCode !== null || daemon.signalCode !== null, 20_000).catch(() => daemon.kill("SIGKILL"));
      rmSync(home, { recursive: true, force: true });
    })());
  // Ctrl-C, a kill, or the parent gone: the daemon stopped and the home removed before this process ends.
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => cleanup().finally(() => process.exit(130)));
  process.once("disconnect", () => cleanup().finally(() => process.exit(1)));
  try {
    await until("the daemon", () => existsSync(join(home, "daemon.json")));
    const { pageUrl } = JSON.parse(readFileSync(join(home, "daemon.json"), "utf8"));
    const base = new URL(pageUrl).origin;
    // A GET, tried again when the daemon closed the kept-alive connection as it was reused (its idle time runs out during a slow CLI call).
    const api = async (path, tries = 3) => {
      try {
        return await (await fetch(base + path, { headers: { [PAGE_KEY_HEADER]: KEY } })).json();
      } catch (err) {
        if (tries <= 1) throw err;
        return api(path, tries - 1);
      }
    };
    const state = async (id) => (await api(`/api/tasks/${id}`)).state;

    const create = (description, ...flags) => Number(/(\d+)/.exec(cli("task", "create", "--backlog", ...(flags.includes("--project") ? [] : ["--project", "sameboard"]), ...flags, description))[1]);
    const run = async (id, settled) => {
      cli("task", "ready", String(id));
      await until(`task ${id} to settle`, async () => settled(await state(id)));
    };

    // Before the runs: the repository acme/sameboard is seen when a task runs in it, for the Settings screen's Repository level.
    git("remote", "add", "origin", "https://github.com/acme/sameboard.git");
    cli("project", "add", "sameboard");
    cli("project", "add", "website");
    // Projects: active and archived, one of each with a long name; docs-site has an open task, so its archiving is refused.
    for (const name of ["docs-site", "mobile-app", "customer-research-interviews", "old-cli", "legacy-billing-migration-2019"]) cli("project", "add", name);
    cli("project", "archive", "old-cli");
    cli("project", "archive", "legacy-billing-migration-2019");
    // A type of the developer's own, for the Types screen.
    const phaseFile = join(home, "phase.txt");
    writeFileSync(phaseFile, "Read the diff of the pull request the task names.\n");
    cli("type", "add", "reviewer", "--phase", "Read the change", phaseFile, "--hands-back", "doc", "--doc-title", "Review", "--summary", "Reviews a pull request", "--icon", "\u{1F50E}");
    // Types: one with three phases, one with a long name, a long summary and long phases handing back a doc, and a task of the first (its removal is refused).
    const [p1, p2, p3, op] = ["p1", "p2", "p3", "op"].map((n) => join(home, `${n}.txt`));
    writeFileSync(p1, "List every table the migration touches and what reads each.\nSay which reads break while it runs.\n");
    writeFileSync(p2, "Write the migration as one step of the store's schema, reversible.\n");
    writeFileSync(p3, "Run it on a copy of the developer's store and compare the counts before and after.\n");
    writeFileSync(op, "You change the store's schema. Nothing is lost: every row before is a row after.\n");
    cli("type", "add", "migrator", "--phase", "Map what it touches", p1, "--phase", "Write the step", p2, "--phase", "Prove it on a copy", p3,
      "--hands-back", "pull-request", "--summary", "Changes the store's schema, one reversible step", "--icon", "\u{1F9EC}", "--instructions", op);
    const lp1 = join(home, "lp1.txt"), lp2 = join(home, "lp2.txt");
    writeFileSync(lp1, "Read the lockfile's diff and list every package whose major version changes, with the changelog's breaking changes for each.\n\nFor each one, find every place in the repository that imports it, and say whether the breaking change reaches that place. Do not stop at the first: a package imported in twenty files is checked in twenty files.\n\n- A package used only in tests counts.\n- A package used only by the build counts, and its build is run.\n");
    writeFileSync(lp2, "Write the doc: one section per package, the places it reaches, and what to change in each.\n");
    cli("type", "add", "dependency-upgrade-reviewer", "--phase", "Find what each upgrade breaks, package by package, wherever it is imported", lp1,
      "--phase", "Write it down", lp2, "--hands-back", "doc", "--doc-title", "Upgrade review",
      "--summary", "Reviews a pull request that upgrades dependencies, one package at a time, and says what each upgrade breaks and where", "--icon", "\u{1F4E6}");
    create("Add the column for the task's repository.", "--type", "migrator", "--title", "Repository column");
    // The runs, in RUNS' order.
    const plan = create(LONG, "--type", "builder", "--title", "Theme: light and dark, the header and the shared marks", "--priority", "high");
    await run(plan, (s) => s === "attention");
    const question = create("Run the dev server beside the daemon.", "--type", "investigator", "--title", "Dev server port");
    await run(question, (s) => s === "attention");
    const failing = create("Import the old store's settings.", "--type", "fixer", "--title", "Import old settings", "--priority", "highest");
    await run(failing, (s) => s === "failed");
    const failing2 = create("Read the repository's name from a remote with no .git suffix.", "--type", "fixer", "--title", "Remote name without .git");
    await run(failing2, (s) => s === "failed");
    const doing = create("Measure how long the board takes to load with 500 tasks.", "--type", "investigator", "--title", "Board load time");
    await run(doing, (s) => s === "doing");
    const doing2 = create("Find why the event stream reconnects every minute.", "--type", "investigator", "--title", "Event stream reconnects", "--priority", "high");
    await run(doing2, (s) => s === "doing");
    const paused = create("Compare two ways of storing attachments.", "--type", "designer", "--title", "Attachment storage", "--priority", "low");
    await run(paused, (s) => s === "doing");
    cli("task", "pause", String(paused));
    // Ready and held, by a dependency still open.
    const held = create("Restyle the Attention screen.", "--type", "builder", "--title", "Attention in the new theme", "--depends-on", String(plan));
    cli("task", "ready", String(held));
    const held2 = create("Restyle the Task page.", "--type", "builder", "--title", "Task page in the new theme", "--depends-on", String(held));
    cli("task", "ready", String(held2));
    // The developer's own tasks (human): one Ready, one Doing, one Ready and held by a task still open.
    const humanReady = create("Rotate the deploy key before the release.", "--type", "human", "--title", "Rotate the deploy key");
    cli("task", "ready", String(humanReady));
    const humanDoing = create("Write the launch story for the website.", "--type", "human", "--title", "Write the launch story");
    cli("task", "ready", String(humanDoing));
    cli("task", "start", String(humanDoing));
    // Its notes (slice E): what the developer wrote on it, shown as their notes over the box.
    cli("task", "note", String(humanDoing), "Draft sent to Sam for a first read.");
    cli("task", "note", String(humanDoing), "Sam suggests opening with the board picture, not the CLI.");
    const humanHeld = create("Publish the package once the theme is in.", "--type", "human", "--title", "Publish to npm", "--depends-on", String(held2));
    cli("task", "ready", String(humanHeld));
    // The Backlog, in both projects.
    const backlog = create("Restyle the Docs screen.", "--type", "builder", "--title", "Docs in the new theme", "--priority", "lowest");
    create("Restyle the Settings screen.", "--type", "builder", "--title", "Settings in the new theme");
    create("A landing page for the project.", "--type", "builder", "--project", "website", "--title", "Landing page");
    create("Pick a font for the website.", "--type", "designer", "--project", "website", "--title", "Website typography", "--priority", "high");
    create("Write the getting started page.", "--type", "builder", "--project", "docs-site", "--title", "Getting started");
    // Closed: two Done, two Dropped.
    for (const [title, drop] of [["Rename switch to sameboard", false], ["Self-host the fonts", false], ["A sidebar navigation", true], ["A switch for dark mode", true]]) {
      const id = create(`${title}.`, "--type", "builder", "--title", title);
      cli("task", "close", String(id), ...(drop ? ["--drop"] : []));
    }
    // Human tasks (ADR 0018), the developer's own, beside the agents': one an agent's task waits for (under Needs you), one in Doing,
    // one held by an agent's task at work, one in the Backlog, one Done.
    const key = create("Rotate the deploy key on the CI.", "--type", "human", "--title", "Rotate the deploy key");
    cli("task", "ready", String(key));
    const afterKey = create("Deploy the docs with the new key.", "--type", "investigator", "--title", "Deploy the docs", "--depends-on", String(key));
    cli("task", "ready", String(afterKey));
    const story = create("Write the launch story.", "--type", "human", "--title", "Write the launch story", "--priority", "high");
    cli("task", "ready", String(story));
    cli("task", "start", String(story));
    const review = create("Read the load-time findings.", "--type", "human", "--title", "Read the load-time findings", "--depends-on", String(doing));
    cli("task", "ready", String(review));
    const humanBacklog = create("Publish the release to npm.", "--type", "human", "--title", "Publish to npm");
    cli("task", "close", String(create("Book the domain.", "--type", "human", "--title", "Book the domain")));
    // A doc of the project, and one of the plan's task.
    const docFile = join(home, "doc.md");
    writeFileSync(docFile, DOC);
    cli("doc", "add", "--title", "Brief", "--project", "sameboard", "--folder", "design", "--file", docFile);
    cli("doc", "add", "--title", "Plan", "--task", String(plan), "--file", docFile);
    // Docs (the explorer): docs in folders, task docs, a long doc, a long title; website has none.
    const SAMPLE = [
      ["Glossary", null, null, "# Glossary\n\n- **Ask**: a question an agent puts to the developer.\n- **Slice**: a task a lead created."],
      ["House rules", null, null, DOC],
      ["0005 Web page stack", "adr", null, LONG_ADR],
      ["0009 Approving pull requests", "adr", null, DOC],
      ["0013 Confinement", "adr", null, DOC],
      ["Theme tokens", "design", null, DOC],
      ["Next stages", "roadmap", null, DOC],
      [LONG_TITLE, "design", null, DOC],
      [LONG_WORD, "design", null, DOC],
      ["Findings", null, question, DOC],
      ["Decision", null, paused, DOC],
      ["Prototype", null, paused, DOC],
    ];
    for (const [title, folder, task, body] of SAMPLE) {
      writeFileSync(docFile, body);
      cli("doc", "add", "--title", title, ...(task === null ? ["--project", "sameboard"] : ["--task", String(task)]), ...(folder === null ? [] : ["--folder", folder]), "--file", docFile);
    }
    const docList = await api("/api/projects/sameboard/docs");
    const docNumber = (title) => docList.find((d) => d.title === title).id;
    const docId = docNumber("0005 Web page stack");
    const taskDocId = docNumber("Plan");

    // The Activity view, once the run's first step shows (the fake agent writes it as its run starts).
    const showActivity = async (page) => {
      await page.locator("[data-block=action]").first().waitFor({ timeout: 30_000 });
      await frames(page);
    };
    // A screen's action runs after it loads, before its picture, and may give back what undoes it.
    const collapse = async (page) => {
      await page.getByRole("button", { name: "Collapse the sidebar" }).click();
      await frames(page);
      return (after) => after.getByRole("button", { name: "Expand the sidebar" }).click();
    };
    // The Docs screens' actions: a control pointed at, the keyboard's ring on a control (reached by Shift+Tab then Tab, so that it shows
    // as the keyboard draws it), and the window at another width for the picture, put back after it.
    const hover = (selector) => async (page) => {
      await page.locator(selector).first().hover();
      await frames(page);
    };
    const tabTo = (locate) => async (page) => {
      await locate(page).focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await frames(page);
    };
    const width = (w) => async (page) => {
      await page.setViewportSize({ width: w, height: HEIGHT });
      await page.reload();
      await settle(page);
      return (after) => after.setViewportSize({ width: WIDTH, height: HEIGHT });
    };
    const narrow = width(960);
    const pressDelete = async (page) => {
      await page.locator("article header").getByRole("button", { name: "Delete", exact: true }).click();
      await frames(page);
    };
    // Pictures only: every mark a card can carry, the sample data lacking most (a hold, a lead and its slices, a task with its lead,
    // full permissions, approvals in the merge queue, a dependency on a dropped task, a triage task seen again, a folder, models),
    // put into the API's answers in the browser.
    const marks = async (page) => {
      await page.route((u) => u.pathname === "/api/hold", (route) =>
        route.fulfill({
          json: {
            key: "five_hour",
            kind: "limit",
            name: "5-hour",
            since: new Date().toISOString(),
            until: new Date(Date.now() + 7_200_000).toISOString(),
            text: "Held: 5-hour limit reached, resumes after 14:00",
          },
        }),
      );
      await page.route((u) => u.pathname === "/api/tasks", async (route) => {
        const response = await route.fetch();
        const tasks = await response.json();
        const set = (title, values) => {
          const task = tasks.find((t) => t.title === title);
          if (task !== undefined) Object.assign(task, values);
        };
        const lead = tasks.find((t) => t.title === "Board load time");
        const ref = lead === undefined ? null : { id: lead.id, project: lead.project };
        set("Board load time", { type: "lead", leadWaiting: true, slicesDone: { done: 2, total: 5 }, modelUsed: "opus", folder: "docs" });
        set("Event stream reconnects", { lead: ref, permissions: "full", priority: "highest" });
        set("Dev server port", { approved: true, mergeQueue: "2nd to merge", mergePlace: 2 });
        set("Attachment storage", { approved: true, mergeQueue: "next to merge", mergePlace: 1 });
        set("Settings in the new theme", { withLead: ref, lead: ref });
        set("Task page in the new theme", { heldBy: [{ id: 17, project: "sameboard", state: "dropped", title: "A sidebar navigation" }] });
        set("Website typography", { modelUsed: "sonnet", filedBy: { id: 1, project: "sameboard" }, seen: 3 });
        await route.fulfill({ response, json: tasks });
      });
      await page.reload();
      await settle(page);
      // The answers are put back for the next screens.
      return (after) => after.unrouteAll({ behavior: "ignoreErrors" });
    };
    // The same for a task's page.
    const taskMarks = async (page) => {
      await page.route((u) => u.pathname === `/api/tasks/${plan}`, async (route) => {
        const response = await route.fetch();
        const task = await response.json();
        Object.assign(task, { permissions: "full", priority: "highest", filedBy: { id: 1, project: "sameboard" }, seen: 3 });
        await route.fulfill({ response, json: task });
      });
      await page.reload();
      await settle(page);
      return (after) => after.unrouteAll({ behavior: "ignoreErrors" });
    };
    // The Task page with a fuller conversation (pictures only, put into the API's answer in the browser): two notes, an answered
    // question and its answer, an automatic answer, "Paused by you", a pull request, a usage line and a branch; the real asks'
    // labels are shifted by one so the injected one comes first. `scroll` scrolls the window after loading.
    // The task page with its Rules section opened, and with `expand` its second rule that is cut (the user's long one) clicked open.
    const rulesOpen = (id, expand) => async (page) => {
      const undo = await enrich(id)(page);
      const rules = page.getByRole("region", { name: "Rules" });
      await rules.locator("summary").click();
      await rules.locator("[data-field=rule]").first().waitFor();
      if (expand) await rules.locator("[data-field=rule] button[aria-expanded=false]").nth(1).click();
      await rules.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await frames(page);
      return undo;
    };
    const enrich = (id, scroll = 0) => async (page) => {
      await page.route((u) => u.pathname === `/api/tasks/${id}`, async (route) => {
        const response = await route.fetch();
        const t = await response.json();
        const at = (min) => new Date(Date.now() - min * 60_000).toISOString();
        const extra = [
          { id: 9001, kind: "note", seenBy: null, text: "Read the Brief and the ADRs; the theme lives in `web/src/index.css`.", createdAt: at(95), attachments: [] },
          { id: 9002, kind: "question", label: `${id}-1`, askKind: "question", decisions: [], status: "answered", passedAt: null, recommendation: null, text: "Should the header stay dark in light mode, or follow the page?", createdAt: at(80), attachments: [] },
          { id: 9003, kind: "developer", answers: `${id}-1`, answeredBy: null, automatic: false, urgent: false, handedOver: true, handedOverAt: at(70), text: "Keep it dark: it frames the page.", createdAt: at(72), attachments: [] },
          { id: 9004, kind: "note", seenBy: null, text: "Fonts self-hosted through `@fontsource-variable/ibm-plex-sans`; nothing from a CDN.", createdAt: at(50), attachments: [] },
          { id: 9005, kind: "developer", answers: null, answeredBy: null, automatic: true, urgent: false, handedOver: true, handedOverAt: at(30), text: "The checks of pull request #263 failed: `npm run verify` stopped at the typecheck.", createdAt: at(31), attachments: [] },
          { id: 9006, kind: "system", text: "Paused by you", createdAt: at(25), attachments: [] },
        ];
        const bump = (l) => l?.replace(/-(\d+)$/, (_, n) => `-${Number(n) + 1}`) ?? l;
        for (const m of t.conversation) {
          if (m.kind === "question") m.label = bump(m.label);
          if (m.kind === "developer" && m.answers) m.answers = bump(m.answers);
        }
        t.conversation = [...extra, ...t.conversation];
        if (t.state !== "failed") t.pullRequests = [{ url: "https://github.com/sameboard/sameboard/pull/263", number: 263, state: "open", head: "98b7b32c0ffee", approvedHead: null, approvedAt: null, queue: null }];
        t.usage = t.usage ?? "1.2M tokens, about $4.10";
        t.branch = t.branch ?? `sameboard/task-${id}`;
        await route.fulfill({ response, json: t });
      });
      await page.reload();
      await settle(page);
      if (scroll) {
        await page.evaluate((y) => window.scrollTo(0, y), scroll);
        await frames(page);
      }
      return (after) => after.unrouteAll({ behavior: "ignoreErrors" });
    };
    // A task's answer changed in the browser, for pictures only; what undoes it is given back.
    const changed = (id, change) => async (page) => {
      await page.route((u) => u.pathname === `/api/tasks/${id}`, async (route) => {
        const response = await route.fetch();
        const t = await response.json();
        change(t);
        await route.fulfill({ response, json: t });
      });
      await page.reload();
      await settle(page);
      return (after) => after.unrouteAll({ behavior: "ignoreErrors" });
    };
    // A lead waiting for its slices with every mark, two dependencies (one on a dropped task), a doc, a PDF attached, and five slices.
    const leadTask = changed(plan, (t) => {
      Object.assign(t, { type: "lead", leadWaiting: true, filedBy: { id: 2, project: "sameboard" }, seen: 3, permissions: "full" });
      t.slices = [
        { id: 21, project: "sameboard", title: "Shell: the sidebar", state: "done", withLead: false, approved: false, held: false },
        { id: 22, project: "sameboard", title: "Marks: state icons and chevrons", state: "done", withLead: false, approved: false, held: false },
        { id: 23, project: "sameboard", title: "Board: sections and cards", state: "attention", withLead: true, approved: false, held: false },
        { id: 24, project: "sameboard", title: "Board: the pinned bar", state: "ready", withLead: false, approved: true, held: true },
        { id: 25, project: "sameboard", title: "Board: the New task dialog", state: "backlog", withLead: false, approved: false, held: false },
      ];
      t.dependsOn = [
        { id: 17, project: "sameboard", title: "A sidebar navigation", state: "dropped" },
        { id: 2, project: "sameboard", title: "Dev server port", state: "attention" },
      ];
      t.neededBy = [{ id: 30, project: "sameboard", title: "Docs in the new theme", state: "backlog" }];
      t.conversation.push({ id: 9901, kind: "note", seenBy: null, text: "The board before the change, for comparison.", createdAt: new Date().toISOString(), attachments: [{ id: 9901, name: "board-before.pdf", kind: "application/pdf", size: 182000, missing: false }] });
      t.pullRequests = [
        { url: "https://github.com/sameboard/sameboard/pull/263", number: 263, state: "open", head: "98b7b32c0ffee", approvedHead: null, approvedAt: null, queue: null },
        { url: "https://github.com/sameboard/sameboard/pull/259", number: 259, state: "merged", head: "41c0d2e", approvedHead: null, approvedAt: null, queue: null },
        { url: "https://github.com/sameboard/sameboard/pull/251", number: 251, state: "closed", head: "7a1be90", approvedHead: null, approvedAt: null, queue: null },
      ];
    });
    // A long conversation of comment cards, one of each kind (pictures only): an older answered ask folded, with a recommendation,
    // an answer of the developer's, of the task's lead and of sameboard's, an urgent message, a sighting, a note with a PDF, sameboard's lines.
    const cards = changed(plan, (t) => {
      const at = (min) => new Date(Date.now() - min * 60_000).toISOString();
      const said = (id, min, fields) => ({ id, createdAt: at(min), attachments: [], ...fields });
      const answer = (id, min, to, text, fields = {}) => said(id, min, { kind: "developer", answers: to, answeredBy: null, automatic: false, urgent: false, handedOver: true, handedOverAt: at(min - 1), text, ...fields });
      const ask = (id, min, label, text, fields = {}) => said(id, min, { kind: "question", label, askKind: "question", decisions: [], status: "answered", passedAt: null, recommendation: null, text, ...fields });
      const shift = (l) => l?.replace(/-(\d+)$/, (_, n) => `-${Number(n) + 5}`) ?? l;
      for (const m of t.conversation) {
        if (m.kind === "question") m.label = shift(m.label);
        if (m.kind === "developer" && m.answers) m.answers = shift(m.answers);
      }
      t.lead = { id: 2, project: "sameboard" };
      t.conversation = [
        said(9100, 200, { kind: "note", seenBy: null, text: "Read the Brief and the ADRs; the theme lives in `web/src/index.css`." }),
        ask(9101, 190, `${plan}-1`, "# Which font?\n\nShould the headings use the same family as the text?"),
        answer(9102, 185, `${plan}-1`, "Yes, one family."),
        ask(9103, 150, `${plan}-2`, "# Dark header?\n\nShould the header stay dark in light mode?", { recommendation: "Keep it dark: it frames the page and the sidebar already carries the colour." }),
        answer(9104, 140, `${plan}-2`, "Keep it dark: it frames the page.\n\nAnd **say so** in the plan.", { urgent: true }),
        said(9105, 120, { kind: "note", seenBy: null, text: "Fonts are self-hosted through `@fontsource-variable/ibm-plex-sans`; nothing comes from a CDN.", attachments: [{ id: 9901, name: "board-before.pdf", kind: "application/pdf", size: 182000, missing: false }] }),
        said(9106, 100, { kind: "note", seenBy: { id: 9, project: "web" }, text: "Seen on main abc123." }),
        ask(9107, 80, `${plan}-3`, "# Plan\n\nI will build the cards in `TaskView.tsx` only.", { askKind: "plan", passedAt: at(79) }),
        answer(9108, 70, `${plan}-3`, "Approved.", { answeredBy: { id: 2, project: "sameboard" } }),
        answer(9109, 40, null, "The checks of pull request #263 failed: `npm run verify` stopped at the typecheck.", { automatic: true }),
        said(9110, 30, { kind: "system", text: "Paused by you" }),
        answer(9111, 20, null, "Go on, and show me the pictures first.", { handedOver: false, handedOverAt: null }),
        ask(9112, 10, `${plan}-4`, "# Pictures\n\nHere they are. Which of the two do you prefer?"),
      ];
      t.pullRequests = [];
    });
    // An open pull request approved at its head, second to merge, beside a merged one.
    const approvedTask = changed(plan, (t) => {
      const approvedAt = new Date().toISOString();
      t.pullRequests = [
        { url: "https://github.com/sameboard/sameboard/pull/263", number: 263, state: "open", head: "98b7b32c0ffee", approvedHead: "98b7b32c0ffee", approvedAt, queue: { place: 2, wait: null, words: "2nd to merge" } },
        { url: "https://github.com/sameboard/sameboard/pull/259", number: 259, state: "merged", head: "41c0d2e", approvedHead: null, approvedAt: null, queue: null },
      ];
    });
    const onPill = (page) => page.getByRole("button", { name: /withdraw approval of/i });
    // Projects. The menu of a project's row, by its ⋯.
    const menuOf = (name) => async (page) => {
      await page.getByRole("button", { name: `Menu of ${name}` }).click();
      await frames(page);
    };
    const lastMenu = (table) => async (page) => {
      await page.getByRole("table", { name: table }).locator("button[aria-label^='Menu of']").last().click();
      await frames(page);
    };
    const archiveRefused = async (page) => {
      await menuOf("docs-site")(page);
      await page.getByRole("button", { name: "Archive…" }).click();
      await page.getByRole("button", { name: "Yes, archive" }).click();
      await page.getByText("has 1 open task").first().waitFor();
      await frames(page);
    };
    const refusalKept = async (page) => {
      await archiveRefused(page);
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.keyboard.press("Escape");
      await frames(page);
    };
    const newProject = (typed) => async (page) => {
      await page.getByRole("button", { name: "New project" }).click();
      await page.getByLabel("Name").fill(typed);
      if (typed.includes(" ") || /[A-Z]/.test(typed)) {
        await page.getByRole("button", { name: "Add project" }).click();
        await page.getByRole("alert").waitFor();
      }
      await frames(page);
    };
    // Settings at the user's level and two projects', one of each kind, lists with entries, for the Settings screens.
    for (const a of [
      ["model", "opus"], ["agents.max", "6"], ["notify.events", "ask,failure,hold"], ["plan.approval", "when-needed"],
      ["permissions.hosts", "registry.npmjs.org"], ["permissions.hosts", "api.github.com"], ["permissions.read", "~/work/shared"],
      ["model", "sonnet", "--project", "sameboard"], ["permissions.hosts", "pypi.org", "--project", "sameboard"], ["project.dir", work, "--project", "sameboard"],
      ["lead.conversation-limit", "150000", "--project", "sameboard"], ["model", "haiku", "--project", "website"],
      // The developer's rules (rules-support#482): a short one and one near the 500 characters' limit, at the user's level and a project's.
      ["rules", "Never mention sameboard in anything you write outside it"], ["rules", LONG_RULE],
      ["rules", "Write pull requests in English", "--project", "sameboard"], ["rules", LONG_PROJECT_RULE, "--project", "sameboard"],
    ]) cli("config", "set", ...a);
    // A row's editor opened by its Change (or Add), then `act` inside the row.
    const editor = (key, act, at) => async (page) => {
      const row = page.locator(`[data-setting="${key}"]`);
      if (at !== undefined) await row.scrollIntoViewIfNeeded();
      await row.getByRole("button", { name: /^(Change|Add)$/ }).click();
      await act?.(row, page);
      await settle(page);
    };
    const settingScreens = [
      ["settings", "/settings"],
      ["settings-project", "/settings?project=sameboard"],
      ["settings-repo", "/settings?repo=acme%2Fsameboard"],
      ["settings-choice", "/settings", editor("plan.approval"), "window"],
      ["settings-multi", "/settings", editor("notify.events"), "window"],
      // An on/off option is its switch (task 412): the picture is the row after one click.
      ["settings-onoff", "/settings", async (page) => {
        const row = page.locator('[data-setting="review.conflicts"]');
        await row.scrollIntoViewIfNeeded();
        await row.getByRole("switch").click();
        await settle(page);
      }, "window"],
      ["settings-warn", "/settings", editor("permissions", async (row) => {
        await row.getByRole("button", { name: "full" }).click();
        await row.getByRole("button", { name: "Save" }).click();
      }), "window"],
      ["settings-refused", "/settings", editor("agents.max", async (row) => {
        await row.getByLabel("New value of agents.max").fill("5000");
        await row.getByRole("button", { name: "Save" }).click();
        await row.getByRole("alert").waitFor();
      }), "window"],
      ["settings-list-add", "/settings?project=sameboard", editor("permissions.hosts", async (row) => {
        await row.getByLabel("Entry to add to permissions.hosts").fill("files.pythonhosted.org");
      }), "window"],
      // Taken the size of the window: the bar stays pinned at the top of what is seen, the rows passing under it.
      ["settings-scrolled", "/settings", async (page) => {
        await page.evaluate(() => window.scrollTo(0, 700));
        await frames(page);
      }, "window"],
      ["settings-1680-scrolled", "/settings", async (page) => {
        await page.evaluate(() => window.scrollTo(0, 700));
        await frames(page);
      }, "window", 1680],
      ["settings-focus", "/settings", async (page) => {
        await page.getByRole("group", { name: "Level" }).getByRole("button", { name: "Project" }).evaluate((el) => el.focus({ focusVisible: true }));
      }, "window"],
      // The rows of "This browser", brought into view, at the widths where a panel is under 48 rem.
      ...[700, 820, 1024].map((width) => [`settings-browser-${width}`, "/settings", async (page) => {
        await page.getByRole("list", { name: "This browser" }).evaluate((el) => window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - 260));
        await frames(page);
      }, "window", width]),
      // An editor opened on the last row the window shows, 600 high: the page moves only as far as the editor needs to be whole in view.
      ["settings-editor-bottom-600", "/settings", async (page) => {
        await page.setViewportSize({ width: WIDTH, height: 600 });
        const row = page.locator('[data-setting="notify.events"]');
        await row.evaluate((el) => window.scrollTo(0, window.scrollY + el.getBoundingClientRect().bottom - window.innerHeight));
        await frames(page);
        await row.getByRole("button", { name: "Change" }).click();
        await settle(page);
      }, "window"],
      ["settings-1024", "/settings", undefined, undefined, 1024],
      ["settings-820", "/settings", undefined, undefined, 820],
    ];
    const projectScreens = [
      ["projects", "/projects"],
      ["projects-menu", "/projects", menuOf("website"), "window"],
      ["projects-menu-last", "/projects", lastMenu("Archived projects"), "tall"],
      ["projects-menu-last-active", "/projects", lastMenu("Active projects"), "tall"],
      ["projects-menu-last-700", "/projects", lastMenu("Archived projects"), "tall", 700],
      ["projects-menu-last-820", "/projects", lastMenu("Archived projects"), "tall", 820],
      ["projects-archive", "/projects", async (page) => {
        await menuOf("docs-site")(page);
        await page.getByRole("button", { name: "Archive…" }).click();
        await frames(page);
      }, "window"],
      ["projects-archive-refused", "/projects", archiveRefused, "window"],
      ["projects-refusal-kept", "/projects", refusalKept],
      ["projects-refusal-kept-700", "/projects", refusalKept, undefined, 700],
      ["projects-new", "/projects", newProject("mobile-web"), "window"],
      ["projects-new-refused", "/projects", newProject("Mobile Web"), "window"],
      ["projects-rename", "/projects", async (page) => {
        await menuOf("website")(page);
        await page.getByRole("button", { name: "Rename…" }).click();
        await frames(page);
      }],
      ["projects-focus", "/projects", async (page) => {
        await page.getByRole("button", { name: "Menu of sameboard" }).focus({ focusVisible: true }).catch(() => {});
        await page.getByRole("button", { name: "Menu of sameboard" }).evaluate((el) => el.focus({ focusVisible: true }));
      }],
      ["projects-1024", "/projects", undefined, undefined, 1024],
      ["projects-820", "/projects", undefined, undefined, 820],
      ["projects-700", "/projects", undefined, undefined, 700],
    ];
    const statusScreens = [
      ["status", "/status", statusData("near")],
      ["status-limit", "/status", statusData("limit")],
      ["status-turns", "/status", statusData("turns")],
      ["status-stop", "/status", statusData("stop")],
      ["status-liftfail", "/status", statusData("near", { liftFails: true })],
      ["status-empty", "/status", statusData("empty")],
      ["status-1024", "/status", statusData("near"), undefined, 1024],
      ["status-820", "/status", statusData("limit"), undefined, 820],
      ["status-700", "/status", statusData("limit"), undefined, 700],
      ["status-700-real", "/status", statusData("limit", { real: true }), undefined, 700],
      ["status-1440-real", "/status", statusData("near", { real: true })],
    ];
    // Types: the list, a type's page with its instructions opened, a long name and phase, a doc type, the form refused, in use, asked to remove, missing.
    const openInstructions = async (page) => {
      await page.getByRole("heading", { name: "Instructions its agent gets" }).click();
      await page.waitForTimeout(200);
    };
    const refusedAdd = async (page) => {
      await page.getByLabel(/^Name/).fill("builder");
      await page.getByRole("button", { name: "Add the type" }).click();
      await page.getByRole("alert").waitFor();
    };
    const scrolledRefused = (width) => async (page) => {
      await page.getByLabel(/^Summary/).fill("");
      await page.getByRole("button", { name: "Save" }).click();
      await page.getByRole("alert").waitFor();
      await page.evaluate(() => window.scrollTo(0, 900));
      await page.waitForTimeout(300);
    };
    const typeScreens = [
      ["types", "/types"],
      ["types-empty", "/types", async (page) => {
        await page.route((u) => u.pathname === "/api/types", async (route) => {
          const r = await route.fetch();
          await route.fulfill({ response: r, json: (await r.json()).filter((t) => t.custom !== true) });
        });
        await page.reload();
        await page.getByRole("table", { name: "Your own types" }).waitFor();
        await page.waitForTimeout(300);
        return (after) => after.unrouteAll({ behavior: "ignoreErrors" });
      }],
      ["type", "/types/migrator", openInstructions, "tall"],
      ["type-long", "/types/dependency-upgrade-reviewer"],
      ["type-doc", "/types/reviewer"],
      ["type-new", "/types/new"],
      ["type-refused", "/types/new", refusedAdd, "window"],
      ["type-scrolled-refused", "/types/migrator", scrolledRefused(), "window"],
      ["type-1680-scrolled-refused", "/types/migrator", scrolledRefused(), "window", 1680],
      ["type-inuse", "/types/migrator", async (page) => {
        await page.getByRole("button", { name: "Remove", exact: true }).click();
        await page.getByRole("button", { name: "Yes, remove" }).click();
        await page.getByRole("alert").waitFor();
        console.log(`Types: after a refused removal, the focus is on ${await active(page)}.`);
      }, "window"],
      ["type-remove", "/types/reviewer", async (page) => {
        await page.getByRole("button", { name: "Remove", exact: true }).click();
        await page.waitForTimeout(200);
        console.log(`Types: with Remove asked, the focus is on ${await active(page)}.`);
      }, "window"],
      ["type-missing", "/types/no-such-type"],
      ["type-focus", "/types/reviewer", async (page) => {
        await page.getByRole("radio", { name: "A doc" }).evaluate((el) => el.focus({ focusVisible: true }));
      }, "window"],
      ["type-tab", "/types/migrator", async (page) => {
        await page.getByRole("button", { name: "Add a phase" }).click();
        await page.getByRole("heading", { name: "Instructions its agent gets" }).click();
        const seen = [];
        await page.getByRole("button", { name: "Add a phase" }).focus();
        for (let i = 0; i < 3; i++) {
          await page.keyboard.press("Tab");
          seen.push(await page.evaluate(() => {
            const el = document.activeElement;
            return `${el.tagName}${el.getAttribute("role") ? `[${el.getAttribute("aria-label")}]` : ""}`;
          }));
        }
        console.log(`Types: the Tab order after Add a phase: ${seen.join(" | ")}.`);
      }, "window"],
      ["types-1024", "/types", undefined, undefined, 1024],
      ["type-1024", "/types/migrator", undefined, undefined, 1024],
      ["type-820", "/types/migrator", undefined, undefined, 820],
      ["type-700", "/types/reviewer", undefined, undefined, 700],
      ["type-new-700", "/types/new", undefined, undefined, 700],
      ["types-700", "/types", undefined, undefined, 700],
    ];
    // The open ask of a task changed in the browser (its decisions, its kind, its text), then `act`, for the message box's states.
    const asked = (id, fields, act) => async (page) => {
      const undo = await changed(id, (t) => {
        const open = t.conversation.find((m) => m.kind === "question" && m.status === "waiting");
        if (open !== undefined) Object.assign(open, fields);
      })(page);
      await act?.(page);
      return undo;
    };
    // Attention, pictures only: two entries put into /api/asks in the browser beside the real asks (a question with two decisions,
    // a hand-back with its open pull request and a doc), the ages spread over hours, in the order the daemon gives (priority, then
    // oldest first). `change` alters the queue further; the action `extra` runs after it and may return what undoes it.
    // The page is opened again at `url` once the queue is changed, since a pick the real queue lacks would be replaced in the address.
    const DECIDE_ID = 40;
    const HANDBACK_ID = 41;
    const asksMarks = (extra, change) => async (page, url) => {
      await page.route((u) => u.pathname === "/api/asks", async (route) => {
        const response = await route.fetch();
        const real = await response.json();
        const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
        const base = real.find((a) => a.label !== null) ?? {};
        const decide = {
          ...base, label: `${DECIDE_ID}-1`, taskId: DECIDE_ID, project: "sameboard", title: "Notify on new asks", kind: "question", priority: "high",
          question: "Two things before I wire the notifications:\n\n- the sound, if any, when an ask arrives;\n- whether a hand-back notifies like a question.",
          decisions: DECIDE, attachments: [], passedBy: null, recommendation: null, dismissal: null, pullRequests: [], docs: [],
        };
        const handback = {
          ...base, label: `${HANDBACK_ID}-1`, taskId: HANDBACK_ID, project: "sameboard", title: "Doc list header scrolls away", kind: "handback", priority: "medium",
          question: "Done: the doc list keeps its header in view while scrolling.\n\nPull request #263 is open; `npm run verify` passes (412 tests, 26 flows). Check it on Docs with more than 30 docs.",
          decisions: [], attachments: [], passedBy: null, recommendation: null, dismissal: null, docs: [
            { id: 900, title: "Findings", writtenBy: "agent", updatedAt: ago(17), body: "# Findings\n\nThe list's header is `position: sticky` inside the scrolling panel.\n\n- Checked with 40 docs, light and dark.\n- No change to the doc page.\n" },
          ],
          pullRequests: [{ url: "https://github.com/sameboard/sameboard/pull/263", number: 263, state: "open", head: "98b7b32c0ffee", approvedHead: null, approvedAt: null, queue: null }],
        };
        const minutes = { "Theme: light and dark, the header and the shared marks": 185, "Notify on new asks": 42, "Dev server port": 95, "Doc list header scrolls away": 12, "Attachment storage": 1440, "Why the daemon restarts at night": 30, "Board: drag a card to Ready": 64 };
        const rank = { highest: 5, high: 4, medium: 3, low: 2, lowest: 1 };
        const findings = {
          ...base, label: "42-1", taskId: 42, project: "sameboard", title: "Why the daemon restarts at night", kind: "handback", priority: "medium",
          question: "Done: the restarts come from the Mac's sleep, not the daemon. The doc `Findings` says why and what to change.",
          decisions: [], attachments: [], passedBy: null, recommendation: null, dismissal: null, pullRequests: [], docs: [
            { id: 901, title: "Findings", writtenBy: "agent", updatedAt: ago(30), body: "# Findings\n\nThe daemon is stopped by sleep.\n" },
          ],
        };
        const prTwo = {
          ...handback, label: "43-1", taskId: 43, title: "Board: drag a card to Ready", priority: "high", docs: [],
          question: "Done: a card dragged from the Backlog to Ready makes it Ready. Pull request #270 is open; `npm run verify` passes.",
          pullRequests: [{ url: "https://github.com/sameboard/sameboard/pull/270", number: 270, state: "open", head: "a1b2c3d4", approvedHead: null, approvedAt: null, queue: null }],
        };
        let asks = [...real, decide, handback, findings, prTwo];
        for (const a of asks) if (minutes[a.title] !== undefined) {
          a.createdAt = ago(minutes[a.title]);
          for (const d of a.docs) if (d.id !== 900) d.updatedAt = ago(minutes[a.title] + 5);
        }
        asks.sort((a, b) => rank[b.priority] - rank[a.priority] || Date.parse(a.createdAt) - Date.parse(b.createdAt));
        if (change !== undefined) asks = change(asks) ?? asks;
        await route.fulfill({ response, json: asks });
      });
      if (url === undefined) await page.reload();
      else await page.goto(url);
      await settle(page);
      const undo = await extra?.(page);
      return async (after) => {
        await undo?.(after);
        await after.unrouteAll({ behavior: "ignoreErrors" });
      };
    };
    const emptyAsks = async (page) => {
      await page.route((u) => u.pathname === "/api/asks", (route) => route.fulfill({ json: [] }));
      await page.reload();
      await settle(page);
      return (after) => after.unrouteAll({ behavior: "ignoreErrors" });
    };
    const LONG_DECISIONS = Array.from({ length: 6 }, (_, i) => ({
      title: `Decision ${i + 1} on the notifications`,
      options: [
        { label: "The first way", detail: "A long detail that says what this option costs, what it changes on the page and in the daemon, and why it was offered first." },
        { label: "The second way", detail: "Shorter." },
        { label: "Neither" },
      ],
      recommended: 1,
    }));
    // The decision ask given six long decisions.
    const longDecisions = (asks) => {
      const a = asks.find((x) => x.label === `${DECIDE_ID}-1`);
      if (a) a.decisions = LONG_DECISIONS;
    };
    // A task's docs read in the pane (A3): the plan's task given eleven more docs (twelve with its own) with long titles (its segments scroll), and a doc of many lines.
    const MANY_DOCS = Array.from({ length: 11 }, (_, i) => ({
      id: 950 + i, title: ["Findings of the first round of the investigation", "Plan, second round", "Notes", "Decision", "Prototype", "Concepts", "Review of the pull request", "Questions left open", "Acceptance criteria", "Rollout", "Oldest notes"][i],
      writtenBy: i % 3 === 0 ? "developer" : "agent", updatedAt: new Date(Date.now() - (20 + i * 37) * 60_000).toISOString(), body: `# ${i + 1}\n\nThe ninth doc of a task that writes many.\n`,
    }));
    const manyDocs = (asks) => {
      const a = asks.find((x) => x.label === `${plan}-1`);
      if (a) a.docs = [...a.docs, ...MANY_DOCS];
    };
    // Run by name with SAMEBOARD_SCREENSHOTS_ONLY=docs-row (the checks alone, on the pictures' sample data).
    const docsRowChecks = async (page, base, scheme) => {
    // Twelve docs, the oldest read, at each width: the pressed segment wholly inside the row (a doc is shown, its segment is seen) without
    // the window or a pane moving; the row's fade on the sides that have more. And what the row costs the box in height.
    for (const width of [1440, 1280, 1024, 700]) {
      await page.setViewportSize({ width, height: HEIGHT });
      const undo = await asksMarks(undefined, manyDocs)(page, base + `/attention?ask=${plan}-1&read=960`);
      const seen = await page.evaluate(() => {
        const row = document.querySelector("[data-field=docs-row]");
        const pressed = row.querySelector("[aria-pressed=true]").getBoundingClientRect();
        const frame = row.getBoundingClientRect();
        return {
          inside: pressed.left >= frame.left - 0.5 && pressed.right <= frame.right + 0.5, scrolls: row.scrollWidth > row.clientWidth,
          name: row.querySelector("[aria-pressed=true]").textContent, y: window.scrollY, mask: getComputedStyle(row).maskImage,
        };
      });
      const out = [];
      if (!seen.inside) out.push(`the pressed segment "${seen.name}" is outside the row`);
      if (seen.scrolls && !seen.mask.includes("rgba(0, 0, 0, 0)")) out.push("the row scrolls and shows no fade");
      if (seen.y !== 0) out.push(`the window moved to ${seen.y}`);
      docReport.push(`${width} ${scheme}: oldest of 12 docs read, row ${seen.scrolls ? "scrolls" : "fits"}${out.length ? `; PROBLEMS: ${out.join("; ")}` : ", its pressed segment wholly inside"}`);
      docProblems += out.length;
      await undo(page);
    }
    for (const [width, height] of [[1440, 600], [1024, 600], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      // The two-decision ask without a doc, then with one (the segments' row is 44 px of the pane's height).
      for (const [label, change] of [["no doc", undefined], ["one doc", (asks) => { asks.find((x) => x.label === `${DECIDE_ID}-1`).docs = [MANY_DOCS[2]]; }]]) {
        const undo = await asksMarks(undefined, change)(page, base + `/attention?ask=${DECIDE_ID}-1`);
        const [h, t] = await page.evaluate(() => [
          document.querySelector("[data-box]:not([hidden])").parentElement,
          document.querySelector("[data-pane] [data-message]").closest(".overflow-y-auto"),
        ].map((el) => Math.round(el.getBoundingClientRect().height)));
        docReport.push(`${width}×${height} ${scheme}: the box of the two-decision ask, ${label}: ${h} px, its text ${t} px`);
        await undo(page);
      }
    }
    await page.setViewportSize({ width: WIDTH, height: HEIGHT });
    // The keyboard on the row (twelve docs and three): each segment reached by Tab is wholly inside the row and clear of the fade (but
    // at the row's ends), its 2 px focus ring (offset 2 px) whole on all four sides inside every ancestor that clips; then the row
    // resized with the oldest read (the segment comes back into view) and, once scrolled by hand, left where the hand put it.
    for (const [label, change, width] of [["12 docs", manyDocs, 1440], ["12 docs", manyDocs, 1024], ["12 docs", manyDocs, 700], ["3 docs", (asks) => { asks.find((x) => x.label === `${plan}-1`).docs.push(...MANY_DOCS.slice(0, 2)); }, 1024]]) {
      await page.setViewportSize({ width, height: HEIGHT });
      const undo = await asksMarks(undefined, change)(page, base + `/attention?ask=${plan}-1`);
      const out = [];
      const count = await page.locator("[data-field=docs-row] button").count();
      await page.locator("[data-field=docs-row] button").first().focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const window0 = await page.evaluate(() => window.scrollY);
      for (let i = 0; i < count; i++) {
        await frames(page);
        const seen = await page.evaluate(() => {
          const el = document.activeElement;
          const row = document.querySelector("[data-field=docs-row]");
          if (el === null || !row.contains(el)) return null;
          const r = el.getBoundingClientRect();
          const frame = row.getBoundingClientRect();
          const fade = 24;
          const style = getComputedStyle(el);
          const grow = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
          const ring = { top: r.top - grow, bottom: r.bottom + grow, left: r.left - grow, right: r.right + grow };
          const problems = [];
          if (style.outlineStyle === "none") problems.push("no focus ring");
          const hasBefore = row.scrollLeft > 1;
          const hasAfter = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
          if (r.left < frame.left + (hasBefore ? fade : 0) - 0.5 || r.right > frame.right - (hasAfter ? fade : 0) + 0.5) problems.push("the segment is cut or under the fade");
          for (let a = el.parentElement; a !== null && a !== document.body; a = a.parentElement) {
            const o = getComputedStyle(a);
            if (o.overflowX === "visible" && o.overflowY === "visible") continue;
            const b = a.getBoundingClientRect();
            const inner = { top: b.top + parseFloat(o.borderTopWidth), bottom: b.bottom - parseFloat(o.borderBottomWidth), left: b.left + parseFloat(o.borderLeftWidth), right: b.right - parseFloat(o.borderRightWidth) };
            const cut = [];
            if (ring.top < inner.top - 0.5) cut.push("top");
            if (ring.bottom > inner.bottom + 0.5) cut.push("bottom");
            if (ring.left < inner.left - 0.5) cut.push("left");
            if (ring.right > inner.right + 0.5) cut.push("right");
            if (cut.length) problems.push(`the focus ring is cut at its ${cut.join(", ")} by ${a.getAttribute("data-field") ?? a.tagName.toLowerCase()}`);
          }
          return { name: el.textContent.trim().slice(0, 24), problems };
        });
        if (seen === null) { out.push(`Tab ${i}: the focus left the row`); break; }
        for (const p of seen.problems) out.push(`"${seen.name}": ${p}`);
        await page.keyboard.press("Tab");
      }
      if ((await page.evaluate(() => window.scrollY)) !== window0) out.push("the window moved");
      docReport.push(`keyboard on the row, ${label}, ${width} ${scheme}: ${count} segments${out.length ? `; PROBLEMS: ${[...new Set(out)].join("; ")}` : ", each whole, clear of the fade, its ring whole"}`);
      docProblems += new Set(out).size;
      await undo(page);
    }
    {
      await page.setViewportSize({ width: 1440, height: HEIGHT });
      const undo = await asksMarks(undefined, manyDocs)(page, base + `/attention?ask=${plan}-1&read=960`);
      const out = [];
      for (const width of [1024, 700, 1440]) {
        await page.setViewportSize({ width, height: HEIGHT });
        await frames(page);
        const inside = await page.evaluate(() => {
          const row = document.querySelector("[data-field=docs-row]");
          const p = row.querySelector("[aria-pressed=true]").getBoundingClientRect();
          const f = row.getBoundingClientRect();
          return p.left >= f.left - 0.5 && p.right <= f.right + 0.5 ? true : `segment ${Math.round(p.left)}..${Math.round(p.right)} in a row ${Math.round(f.left)}..${Math.round(f.right)}, scrollLeft ${Math.round(row.scrollLeft)}`;
        });
        if (inside !== true) out.push(`after a resize to ${width} the segment read is outside the row (${inside})`);
      }
      // Scrolled by hand to the start, then resized a little: the row stays where the hand left it.
      const box = await page.locator("[data-field=docs-row]").boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 8; i++) await page.mouse.wheel(-400, 0);
      await scrolled(page);
      await page.setViewportSize({ width: 1400, height: HEIGHT });
      await frames(page);
      if ((await page.locator("[data-field=docs-row]").evaluate((r) => r.scrollLeft)) > 1) out.push("a row scrolled by hand was moved by a resize");
      docReport.push(`resize with the oldest read, ${scheme}: ${out.length ? `PROBLEMS: ${out.join("; ")}` : "the segment read stays inside the row; a row scrolled by hand stays"}`);
      docProblems += out.length;
      await page.setViewportSize({ width: WIDTH, height: HEIGHT });
      await undo(page);
    }
    };
    const LONG_DOC = Array.from({ length: 60 }, (_, i) => `## Step ${i + 1}\n\nWhat the ${i + 1}th step changes in the page, and the test that proves it.\n\n- the list keeps its order\n- the box keeps its draft\n`).join("\n");
    const longDoc = (asks) => {
      const a = asks.find((x) => x.label === `${plan}-1`);
      const d = a?.docs.find((x) => x.title === "Plan");
      if (d) d.body = LONG_DOC;
    };
    // The Plan segment of the plan's ask, and the doc's viewer opened from it.
    const readPlan = (p) => p.locator("[data-field=docs]").getByRole("button", { name: "Plan", exact: true }).click();
    const viewPlan = async (p) => {
      await readPlan(p);
      await p.getByRole("link", { name: "Open in the viewer" }).click();
      await settle(p);
    };
    // Projects named as the developer names theirs: 14 characters with three- and four-digit ids, High and Highest, 13 characters,
    // and 33 characters. Each entry of the queue takes one in turn (its id and label with it).
    const LONG_NAMES = [
      ["ui-improvement", 326, "high"],
      ["ui-improvement", 1326, "highest"],
      ["system-config", 109, "high"],
      ["a-project-whose-name-is-33-chars", 1042, "highest"],
      ["system-config", 2077, "low"],
    ];
    const longNames = (asks) => {
      asks.forEach((a, i) => {
        const [project, id, priority] = LONG_NAMES[i % LONG_NAMES.length];
        Object.assign(a, { project, taskId: id, priority });
        if (a.label !== null) a.label = `${id}-1`;
      });
    };
    // Runs in the page: each list entry's first line in one row, none of its parts broken across lines, the age whole, and every part
    // inside the entry (an id cut with an ellipsis is allowed: its text is whole in its title).
    const firstLines = () => {
      const out = [];
      const lines = document.querySelectorAll("ol[aria-label='Asks waiting for you'] li > button > span:first-child");
      if (lines.length === 0) out.push("no entry's first line found");
      for (const line of lines) {
        const entry = line.closest("button").getBoundingClientRect();
        const parts = [...line.children].filter((c) => c.getBoundingClientRect().width > 0);
        const name = line.textContent.trim().slice(0, 40);
        const tops = parts.map((c) => Math.round(c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2));
        if (Math.max(...tops) - Math.min(...tops) > 3) out.push(`"${name}" spreads over two rows`);
        for (const c of parts) {
          for (const t of [c, ...c.querySelectorAll("*")]) {
            if ([...t.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== "")) {
              const range = document.createRange();
              range.selectNodeContents(t);
              // Several boxes on one row are one line (an id is several text nodes); boxes more than half a line apart are two.
              const half = parseFloat(getComputedStyle(t).lineHeight) / 2 || 8;
              const rows = [];
              for (const r of range.getClientRects()) if (!rows.some((top) => Math.abs(top - r.top) < half)) rows.push(r.top);
              if (rows.length > 1) out.push(`"${t.textContent.trim()}" breaks across lines in "${name}"`);
            }
          }
          const r = c.getBoundingClientRect();
          if (r.left < entry.left - 0.5 || r.right > entry.right + 0.5) out.push(`"${c.textContent.trim()}" passes the entry's edge in "${name}"`);
          // A cut is allowed only where an ellipsis says so and the task's number stays whole: never on the id as a whole.
          if (c.scrollWidth > c.clientWidth + 1 && (c.matches(".task-id") || !c.classList.contains("truncate"))) out.push(`"${c.title || c.textContent.trim()}" is cut in "${name}"${c.matches(".task-id") ? " (the task's number hidden)" : ""}`);
        }
        // One line of text high, as the line's own line height says (a mark wrapped in a block would add its strut).
        const own = parseFloat(getComputedStyle(line).lineHeight);
        if (own && line.getBoundingClientRect().height > own + 0.5) out.push(`"${name}" is ${line.getBoundingClientRect().height} px high, more than one line (${own} px)`);
        const time = line.querySelector("time");
        if (time && (time.scrollWidth > time.clientWidth + 1 || time.getBoundingClientRect().right > entry.right - 8)) out.push(`the age "${time.textContent}" is cut or pushed to the edge in "${name}"`);
      }
      return out;
    };
    // Runs in the page: the header's count line never squeezed beside the kind's filter (more than one row while beside it), at most
    // two rows, and no word of it broken across rows ("hand-back" at its hyphen).
    const countsLine = () => {
      const out = [];
      const line = document.querySelector("[data-field=counts]");
      const filter = document.querySelector("[role=group][aria-label='Kind of ask']");
      if (line === null) return ["no count line found"];
      const rowsOf = (range) => {
        const rows = [];
        const half = parseFloat(getComputedStyle(line).lineHeight) / 2 || 8;
        for (const r of range.getClientRects()) if (r.width > 0 && !rows.some((top) => Math.abs(top - r.top) < half)) rows.push(r.top);
        return rows.length;
      };
      const all = document.createRange();
      all.selectNodeContents(line);
      const rows = rowsOf(all);
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const m of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          if (rowsOf(range) > 1) out.push(`"${m[0]}" breaks across rows`);
        }
      }
      const l = line.getBoundingClientRect();
      const f = filter?.getBoundingClientRect();
      const beside = f !== undefined && f.top < l.bottom && f.bottom > l.top;
      if (beside && rows > 1) out.push(`squeezed beside the filter on ${rows} rows, ${Math.round(l.width)} px wide`);
      if (rows > 2) out.push(`${rows} rows`);
      return out.length ? out : [];
    };
    // The picked entry's box: the only one not hidden.
    const box = (page) => page.locator("[data-box]:not([hidden])");
    // A window of another size for one picture, given back after it.
    const sized = (width, height, act) => async (page, url) => {
      await page.setViewportSize({ width, height });
      await frames(page);
      const undo = await act?.(page, url);
      return async (after) => {
        await undo?.(after);
        await after.setViewportSize({ width: WIDTH, height: HEIGHT });
      };
    };
    // Picks up a card of the Board with the mouse and moves it over a lane, the button kept down: In flight first brought just under
    // the pinned bar (a card low in its lane to the middle of the window), the pointer then taken to the lane's column at the card's height (task 479).
    const boardDrag = async (page, card, laneName) => {
      await page.getByRole("region", { name: "In flight" }).evaluate((el) => {
        const bar = document.querySelector("[data-board-bar]").getBoundingClientRect().bottom;
        window.scrollBy(0, el.getBoundingClientRect().top - bar - 8);
      });
      // A card low in its lane is brought to the middle of the window instead.
      await card.evaluate((el) => el.getBoundingClientRect().bottom > window.innerHeight && el.scrollIntoView({ block: "center" }));
      await frames(page);
      const from = await card.boundingBox();
      const to = await page.getByRole("region", { name: laneName, exact: true }).boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + 14);
      await page.mouse.down();
      await page.mouse.move(from.x + from.width / 2 + 12, from.y + 24, { steps: 3 });
      await page.mouse.move(to.x + to.width / 2, from.y + 30, { steps: 8 });
      await frames(page);
    };
    const screens = [
      ["board", "/"],
      ["board-marks", "/", marks],
      // The developer's task in Doing with its linked pull request approved: it stays in Doing, its card drawing the approval line.
      ["board-human-approved", "/", async (page) => {
        await page.route((u) => u.pathname === "/api/tasks", async (route) => {
          const response = await route.fetch();
          const tasks = await response.json();
          const task = tasks.find((t) => t.title === "Write the launch story");
          if (task !== undefined) Object.assign(task, { mergeQueue: "next to merge", mergePlace: 1 });
          await route.fulfill({ response, json: tasks });
        });
        await page.reload();
        await settle(page);
        return (after) => after.unrouteAll({ behavior: "ignoreErrors" });
      }],
      // The README's picture (docs/board.png, task 365): the three proofs of ADR 0019 on one board, put into the API's answer in the
      // browser. Needs you keeps one ask and "Agents wait for you" (the failed runs and two asks left out of the answer); a lead with
      // its slices, a slice With lead, and two approved pull requests in Merging, one "2nd to merge". Taken the size of a tall window.
      ["board-readme", "/", sized(WIDTH, 1180, async (page) => {
        await page.route((u) => u.pathname === "/api/tasks", async (route) => {
          const response = await route.fetch();
          const tasks = (await response.json()).filter((t) => t.state !== "failed");
          const set = (title, values) => {
            const task = tasks.find((t) => t.title === title);
            if (task !== undefined) Object.assign(task, values);
          };
          const lead = tasks.find((t) => t.title === "Board load time");
          const ref = lead === undefined ? null : { id: lead.id, project: lead.project };
          set("Board load time", { type: "lead", leadWaiting: true, slicesDone: { done: 2, total: 5 } });
          set("Event stream reconnects", { lead: ref });
          set("Dev server port", { approved: true, mergeQueue: "2nd to merge", mergePlace: 2 });
          set("Attachment storage", { approved: true, mergeQueue: "next to merge", mergePlace: 1 });
          set("Settings in the new theme", { withLead: ref, lead: ref });
          await route.fulfill({ response, json: tasks });
        });
        await page.reload();
        await settle(page);
        return (after) => after.unrouteAll({ behavior: "ignoreErrors" });
      }), "window"],
      ["board-closed", "/?closed=1"],
      // Mine / Agents / All (ADR 0018): the developer's own tasks alone, then the agents' alone.
      ["board-mine", "/?who=mine&closed=1"],
      ["board-agents", "/?who=agents"],
      // Taken the size of the window, not the whole page: the bar is pinned at the top of what is seen.
      ["board-scrolled", "/", async (page) => {
        await page.evaluate(() => window.scrollTo(0, 650));
        await frames(page);
      }, "window"],
      // "Show closed" ticked by a click: the Board scrolls to Closed (its smooth scroll waited for to its end). Ticked off again after.
      ["board-closed-jump", "/", async (page) => {
        await page.getByRole("checkbox", { name: "Show closed" }).click();
        await scrolled(page);
        return async (after) => {
          await after.evaluate(() => window.scrollTo(0, 0));
          await after.getByRole("checkbox", { name: "Show closed" }).click();
        };
      }, "window"],
      // The priority chips (task 410): High and Low chosen, then Medium's name hovered, its tooltip "Only Medium" under it.
      ["board-priority", "/?priority=high,low", undefined, "window"],
      ["board-priority-hover", "/?priority=high,low", async (page) => {
        await page.getByRole("group", { name: "Priority" }).getByRole("button", { name: "Medium", exact: true }).hover();
        await frames(page);
        return (after) => after.mouse.move(0, 0);
      }, "window"],
      // A card's ⋯ opened by a click: its popover, headed by the task's name.
      ["board-menu", "/", async (page) => {
        await page.getByRole("button", { name: "Menu of sameboard#3" }).click();
        await page.getByText("Actions for sameboard#3").waitFor();
      }, "window"],
      // The keyboard on a card's ⋯ of Needs you, the page scrolled: the browser brings it below the pinned bar, and its focus ring shows.
      ["board-focus", "/", async (page) => {
        await page.evaluate(() => window.scrollTo(0, 650));
        await page.getByRole("button", { name: "Menu of sameboard#9" }).focus();
        // Shift+Tab out of In flight reaches the cards of Needs you, hidden under the bar before it was cleared by scroll-padding.
        // Pressed until the focus is on a card's ⋯ of Needs you, however many cards come between.
        for (let i = 0; i < 80; i++) {
          await page.keyboard.press("Shift+Tab");
          if (await page.evaluate(() => document.activeElement?.matches(".need-card .menu-btn") === true)) break;
        }
        await frames(page);
        const box = await page.evaluate(() => {
          const r = document.activeElement.getBoundingClientRect();
          return { top: r.top, bar: document.querySelector("[data-board-bar]").getBoundingClientRect().bottom };
        });
        if (box.top < box.bar) throw new Error(`The focused control is under the pinned bar: ${JSON.stringify(box)}`);
      }, "window"],
      // The same on a card low in a lane, which opens upward when the window has no room below.
      ["board-menu-lane", "/", async (page) => {
        await page.evaluate(() => window.scrollTo(0, 650));
        await page.getByRole("button", { name: "Menu of sameboard#11" }).click();
        await page.getByText("Actions for sameboard#11").waitFor();
        await frames(page);
      }, "window"],
      // The ⋯ menus with the moves of task 477 (S1 of dragging-tasks#476): an agent's Ready card never started (held), Put back to Backlog;
      // a human card in Doing, Put back to Ready and to Backlog; a human card in the Backlog, Make ready and Start.
      ...[["board-menu-backlog-ready", held], ["board-menu-human-doing", humanDoing], ["board-menu-human-backlog", humanBacklog]].map(([name, id]) => [name, "/", async (page) => {
        // Scrolled first, the card in the middle of the window: a scroll closes an open popover.
        const menu = page.getByRole("button", { name: `Menu of sameboard#${id}` });
        await menu.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await frames(page);
        await menu.click();
        await page.getByText(`Actions for sameboard#${id}`).waitFor();
        await frames(page);
      }, "window"]),
      // Dragging a card between lanes (task 479, S3 of dragging-tasks#476): the mouse pressed on a card and moved, held down for the
      // picture. The card is brought to the middle of the window first; the target is the lane's column at the card's height.
      ["board-drag", "/", async (page) => {
        await boardDrag(page, page.locator("li[data-task]").filter({ hasText: "Website typography" }), "Ready");
        return async (after) => {
          await after.keyboard.press("Escape");
          await after.mouse.up();
          await after.mouse.move(0, 0);
        };
      }, "window"],
      // The bar docked at the bottom while a card is dragged (task 480, S4): the card held over its Done target.
      ["board-drag-close", "/", async (page) => {
        await boardDrag(page, page.locator("li[data-task]").filter({ hasText: "Website typography" }), "Ready");
        const done = await page.getByRole("group", { name: "Close by dropping" }).getByRole("group", { name: "Done", exact: true }).boundingBox();
        // At the target's lower edge, so that the copy of the card hangs below the bar and leaves its two targets readable.
        await page.mouse.move(done.x + done.width / 2, done.y + done.height - 6, { steps: 8 });
        await frames(page);
        return async (after) => {
          await after.keyboard.press("Escape");
          await after.mouse.up();
          await after.mouse.move(0, 0);
        };
      }, "window"],
      // The same card released over Done: the confirmation, the Board dimmed behind it.
      ["board-drag-confirm", "/", async (page) => {
        await boardDrag(page, page.locator("li[data-task]").filter({ hasText: "Website typography" }), "Ready");
        const done = await page.getByRole("group", { name: "Close by dropping" }).getByRole("group", { name: "Done", exact: true }).boundingBox();
        await page.mouse.move(done.x + done.width / 2, done.y + done.height / 2, { steps: 8 });
        await page.mouse.up();
        await page.getByRole("dialog", { name: "Confirm close" }).waitFor();
        await frames(page);
        return async (after) => {
          await after.getByRole("button", { name: "Cancel" }).click();
          await after.mouse.move(0, 0);
        };
      }, "window"],
      // An agent's card at work dropped on Merging: the daemon refuses, and its sentence shows in the notice, the card in Doing.
      ["board-drag-refused", "/", async (page) => {
        await boardDrag(page, page.locator(`li[data-task='${doing}']`), "Merging");
        await page.mouse.up();
        await page.getByRole("alert", { name: "Move refused" }).waitFor();
        await frames(page);
        return async (after) => {
          await after.getByRole("button", { name: "Dismiss" }).click();
          await after.mouse.move(0, 0);
        };
      }, "window"],
      // After a drop, the whole Board as `board` (its "before"): the developer's Backlog card dropped on Ready, put back afterwards.
      ["board-drag-moved", "/", async (page) => {
        await boardDrag(page, page.locator(`li[data-task='${humanBacklog}']`), "Ready");
        await page.mouse.up();
        await page.getByRole("region", { name: "Ready", exact: true }).locator(`li[data-task='${humanBacklog}']`).waitFor();
        await settle(page);
        await page.mouse.move(0, 0);
        await page.evaluate(() => window.scrollTo(0, 0));
        await frames(page);
        return () => {
          cli("task", "backlog", String(humanBacklog));
        };
      }],
      // Attention, the two-pane inbox: the plan picked, its decision recommended (Accept all recommended the primary).
      ["attention", "/attention", asksMarks()],
      // One option of two chosen: Send the primary, disabled; Accept all recommended beside it; "1 of 2 chosen".
      ["attention-decide-one", `/attention?ask=${DECIDE_ID}-1`, asksMarks((p) => box(p).getByText("No, they wait on the page").click())],
      // Every decision chosen: Send enabled.
      ["attention-decide-all", `/attention?ask=${DECIDE_ID}-1`, asksMarks(async (p) => {
        await box(p).getByText("The system's default sound").click();
        await box(p).getByText("No, they wait on the page").click();
      })],
      // A plain question, nothing typed: Send the primary and disabled, Approve beside it.
      ["attention-question", `/attention?ask=${question}-1`, asksMarks()],
      ["attention-question-typed", `/attention?ask=${question}-1`, asksMarks((p) => typeMarkdown(box(p).locator(".markdown-field-input"), "Take 4748, and say so in the daemon's log."))],
      // Files picked, one refused.
      ["attention-files", `/attention?ask=${question}-1`, asksMarks(async (p) => {
        await typeMarkdown(box(p).locator(".markdown-field-input"), "Here is what I see.");
        await box(p).locator("input[type=file]").setInputFiles([
          { name: "ocelot.png", mimeType: "image/png", buffer: readFileSync(join(ROOT, "scripts", "fixtures", "ocelot.png")) },
          { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("plain text, not a picture") },
        ]);
      })],
      // A hand-back: its doc as a row, its pull request's row with the approval toggle, Approve the box's primary.
      ["attention-handback", `/attention?ask=${HANDBACK_ID}-1`, asksMarks()],
      ["attention-paused", `/attention?ask=paused-${paused}`, asksMarks()],
      // Close task's confirmation: Cancel, focused first, then Close as Done.
      ["attention-close", `/attention?ask=${HANDBACK_ID}-1`, asksMarks((p) => box(p).getByRole("button", { name: "Close task" }).click())],
      // A slice's ask passed on by its lead: the lead's recommendation above the question.
      ["attention-lead", `/attention?ask=${question}-1`, asksMarks(undefined, (asks) => {
        const a = asks.find((x) => x.label === `${question}-1`);
        if (a !== undefined) Object.assign(a, { passedBy: { id: plan, project: "sameboard" }, recommendation: "Take 4748: it is free on every machine I checked, and the log names it." });
      })],
      // Busy: Approve PR #263 pressed on the hand-back, its request held in the browser: every control of its box disabled. Aborted after.
      ["attention-busy", `/attention?ask=${HANDBACK_ID}-1`, asksMarks(async (p) => {
        let held;
        await p.route((u) => u.pathname === `/api/tasks/${HANDBACK_ID}/approve`, (route) => void (held = route));
        await box(p).getByRole("button", { name: "Approve PR #263", exact: true }).click();
        await frames(p);
        return async () => {
          await held?.abort().catch(() => {});
        };
      })],
      // Narrowed to plans: the count inside the pressed segment keeps its ground.
      ["attention-filtered", "/attention?kind=plan", asksMarks()],
      // Narrowed to a kind none of which waits.
      ["attention-filtered-empty", "/attention?kind=plan", asksMarks(undefined, (asks) => asks.filter((a) => a.kind !== "plan" || a.label === null))],
      ["attention-empty", "/attention", emptyAsks],
      // The window narrower than 1024: one column, the list at most 18 rem, the text at most half the window, the box after it.
      ["attention-narrow", `/attention?ask=${DECIDE_ID}-1`, sized(960, HEIGHT, asksMarks())],
      // A low window at 1024 and 1440 wide (the card at its least, 36 rem, the box shrinking and scrolling), and a tall one.
      ["attention-1024-600", `/attention?ask=${DECIDE_ID}-1`, sized(1024, 600, asksMarks()), "window"],
      ["attention-1440-600", `/attention?ask=${DECIDE_ID}-1`, sized(WIDTH, 600, asksMarks()), "window"],
      // The same, the box scrolled to its foot: its footer reached.
      ["attention-1024-600-foot", `/attention?ask=${DECIDE_ID}-1`, sized(1024, 600, asksMarks((p) => box(p).getByRole("button", { name: "Close task" }).scrollIntoViewIfNeeded())), "window"],
      // Six long decisions at 1024×600: the box scrolled to its foot, and the window wheeled to its end (the page's foot, no blank band).
      ["attention-1024-600-long-foot", `/attention?ask=${DECIDE_ID}-1`, sized(1024, 600, asksMarks((p) => box(p).getByRole("button", { name: "Close task" }).scrollIntoViewIfNeeded(), longDecisions)), "window"],
      ["attention-1024-600-long-end", `/attention?ask=${DECIDE_ID}-1`, sized(1024, 600, asksMarks(async (p) => {
        await p.mouse.move(500, 60);
        for (let i = 0; i < 30; i++) await p.mouse.wheel(0, 400);
        await scrolled(p);
      }, longDecisions)), "window"],
      // The list with the developer's kind of project names, at 1024 (18 rem) and 1280 (23 rem).
      ["attention-long-names-1024", "/attention", sized(1024, HEIGHT, asksMarks(undefined, longNames)), "window"],
      ["attention-header-760", "/attention", sized(760, HEIGHT, asksMarks(undefined, longNames)), "window"],
      ["attention-header-1024", "/attention", sized(1024, HEIGHT, asksMarks(undefined, longNames)), "window"],
      ["attention-long-names-1280", "/attention", sized(1280, HEIGHT, asksMarks(undefined, longNames)), "window"],
      ["attention-long-names-1024-hover", "/attention", sized(1024, HEIGHT, asksMarks((p) => p.locator("[data-ask] button").nth(1).hover(), longNames)), "window"],
      ["attention-long-names-1024-focus", "/attention", sized(1024, HEIGHT, asksMarks(async (p) => {
        await p.locator("[data-ask] button").nth(1).focus();
        await p.keyboard.press("Tab");
        await p.keyboard.press("Shift+Tab");
      }, longNames)), "window"],
      ["attention-tall", `/attention?ask=${HANDBACK_ID}-1`, sized(WIDTH, 1200, asksMarks()), "window"],
      // Hover and focus.
      ["attention-hover-item", `/attention?ask=${HANDBACK_ID}-1`, asksMarks((p) => p.locator("[data-ask] button").nth(1).hover())],
      ["attention-hover-toggle", `/attention?ask=${HANDBACK_ID}-1`, asksMarks((p) => box(p).locator(".approve-toggle").hover())],
      ["attention-hover-close", `/attention?ask=${HANDBACK_ID}-1`, asksMarks((p) => box(p).getByRole("button", { name: "Close task" }).hover())],
      ["attention-focus", `/attention?ask=${HANDBACK_ID}-1`, asksMarks(async (p) => {
        await p.locator("[data-ask] button").nth(1).focus();
        await p.keyboard.press("Tab");
        await p.keyboard.press("Shift+Tab");
      })],
      ["attention-focus-toggle", `/attention?ask=${HANDBACK_ID}-1`, asksMarks(async (p) => {
        await box(p).locator(".approve-toggle").focus();
        await p.keyboard.press("Shift+Tab");
        await p.keyboard.press("Tab");
      })],
      // Attention, a doc read in the pane (A3): the plan with its box and its draft; the hand-back's doc; many docs; a long doc; a doc named
      // in the address that is not the task's; one column; and the viewer over the queue, at three window heights, and over the Task page.
      ["attention-doc", `/attention?ask=${plan}-1`, asksMarks(readPlan)],
      ["attention-doc-typed", `/attention?ask=${plan}-1`, asksMarks(async (p) => { await readPlan(p); await typeMarkdown(box(p).locator(".markdown-field-input"), "Looks right, go ahead with the columns."); })],
      ["attention-doc-handback", `/attention?ask=${HANDBACK_ID}-1`, asksMarks((p) => p.locator("[data-field=docs]").getByRole("button", { name: "Findings" }).click())],
      ["attention-doc-many", `/attention?ask=${plan}-1`, asksMarks((p) => p.locator("[data-field=docs]").getByRole("button", { name: "Acceptance criteria" }).click(), manyDocs)],
      // The oldest of twelve docs read (the row scrolls to show it), the row at its start, and mid-scroll; the fade says which side has more.
      ["attention-doc-many-oldest", `/attention?ask=${plan}-1&read=960`, asksMarks(undefined, manyDocs)],
      ["attention-doc-many-start", `/attention?ask=${plan}-1`, asksMarks(undefined, manyDocs)],
      ["attention-doc-many-mid", `/attention?ask=${plan}-1`, asksMarks((p) => p.locator("[data-field=docs-row]").evaluate((r) => { r.scrollLeft = (r.scrollWidth - r.clientWidth) / 2; }), manyDocs)],
      ["attention-doc-many-oldest-1024", `/attention?ask=${plan}-1&read=960`, sized(1024, HEIGHT, asksMarks(undefined, manyDocs)), "window"],
      ["attention-doc-many-start-1024", `/attention?ask=${plan}-1`, sized(1024, HEIGHT, asksMarks(undefined, manyDocs)), "window"],
      ["attention-doc-many-mid-1024", `/attention?ask=${plan}-1`, sized(1024, HEIGHT, asksMarks((p) => p.locator("[data-field=docs-row]").evaluate((r) => { r.scrollLeft = (r.scrollWidth - r.clientWidth) / 2; }), manyDocs)), "window"],
      // The keyboard focus on a segment of a row of twelve docs: the first, the one in the middle, the last (its ring whole on four sides).
      ...[["start", 0], ["mid", 6], ["end", 12]].map(([where, tabs]) => [`attention-doc-focus-${where}`, `/attention?ask=${plan}-1`, sized(1024, HEIGHT, asksMarks(async (p) => {
        await p.locator("[data-field=docs-row] button").first().focus();
        await p.keyboard.press("Shift+Tab");
        await p.keyboard.press("Tab");
        for (let i = 0; i < tabs; i++) await p.keyboard.press("Tab");
        await frames(p);
      }, manyDocs)), "window"]),
      ["attention-doc-long", `/attention?ask=${plan}-1`, asksMarks(readPlan, longDoc)],
      ["attention-doc-gone", `/attention?ask=${plan}-1&read=999999`, asksMarks()],
      ["attention-doc-narrow", `/attention?ask=${plan}-1`, sized(960, HEIGHT, asksMarks(readPlan))],
      ["attention-viewer", `/attention?ask=${plan}-1`, asksMarks(viewPlan, longDoc), "window"],
      ["attention-viewer-600", `/attention?ask=${plan}-1`, sized(WIDTH, 600, asksMarks(viewPlan, longDoc)), "window"],
      ["attention-viewer-400", `/attention?ask=${plan}-1`, sized(WIDTH, 400, asksMarks(viewPlan, longDoc)), "window"],
      ["attention-viewer-delete", `/attention?ask=${plan}-1`, asksMarks(async (p) => { await viewPlan(p); await p.locator("dialog[open]").getByRole("button", { name: "Delete" }).click(); }), "window"],
      ["task-viewer", `/tasks/${plan}`, async (p) => { await enrich(plan)(p); await p.getByRole("link", { name: "Plan", exact: true }).first().click(); await settle(p); }, "window"],
      ["task", `/tasks/${plan}`, enrich(plan), "tall"],
      // The Rules section opened (rules-support#491): the user's two rules and the project's two, a short one and one near 500 characters each, each on one line.
      ["task-rules", `/tasks/${plan}`, rulesOpen(plan, false), "tall"],
      // The same, the user's long rule clicked: shown whole.
      ["task-rules-expanded", `/tasks/${plan}`, rulesOpen(plan, true), "tall"],
      ["task-cards", `/tasks/${plan}`, async (page) => {
        const undo = await cards(page);
        // Two older asks opened by a click on Show: the lead's answer, and the urgent one under a recommendation.
        for (let i = 0; i < 2; i++) await page.getByRole("button", { name: /^Show ask / }).first().click();
        await frames(page);
        return undo;
      }, "tall"],
      ["task-marks", `/tasks/${plan}`, taskMarks],
      ["task-failed", `/tasks/${failing}`, enrich(failing)],
      ["task-human-ready", `/tasks/${humanReady}`, async () => {}],
      ["task-human-doing", `/tasks/${humanDoing}`, async () => {}],
      ["task-human-held", `/tasks/${humanHeld}`, async () => {}],
      // A pull request the developer linked to their own task in Doing, approved, next to merge (slice F of human-tasks#362).
      ["task-human-pr", `/tasks/${humanDoing}`, changed(humanDoing, (t) => {
        t.pullRequests = [
          { url: "https://github.com/sameboard/sameboard/pull/270", number: 270, state: "open", head: "5e1f0aa", approvedHead: "5e1f0aa", approvedAt: new Date().toISOString(), queue: { place: 1, wait: "checks", words: "next to merge, checks are running" } },
        ];
      })],
      // The priority's list opened by a click on its value.
      ["task-lead", `/tasks/${plan}`, leadTask, "tall"],
      // A hand-back's open pull request in the reply box: the row, and Approve PR #n as the primary (it sends nothing to the task).
      ["task-handback-box", `/tasks/${plan}`, changed(plan, (t) => {
        const open = t.conversation.find((m) => m.kind === "question" && m.status === "waiting");
        if (open !== undefined) Object.assign(open, { askKind: "handback", text: "Done: the theme is in. Pull request #263 is open; `npm run verify` passes." });
        t.pullRequests = [{ url: "https://github.com/sameboard/sameboard/pull/263", number: 263, state: "open", head: "98b7b32c0ffee", approvedHead: null, approvedAt: null, queue: null }];
      })],
      // Approved, the pill under the pointer ("Withdraw").
      ["task-approved", `/tasks/${plan}`, async (page) => {
        const undo = await approvedTask(page);
        await onPill(page).hover();
        return undo;
      }, "tall"],
      // The approval's toggle under the pointer.
      ["task-hover-approve", `/tasks/${plan}`, async (page) => {
        const undo = await enrich(plan)(page);
        await page.getByRole("button", { name: /^Approve / }).hover();
        return undo;
      }, "tall"],
      // The pill clicked: the confirmation under the pull request's row, "Keep it" focused.
      ["task-withdraw", `/tasks/${plan}`, async (page) => {
        const undo = await approvedTask(page);
        // By the keyboard, as it is meant to be used: the pill pressed with Enter, the focus on Keep it.
        await onPill(page).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("group", { name: /^Confirm withdraw approval of/ }).waitFor();
        return undo;
      }, "tall"],
      // Below 1024 px (900 wide): the heading, the actions, the details closed, then the sections, open.
      ["task-narrow", `/tasks/${plan}`, async (page) => {
        const undo = await enrich(plan)(page);
        await page.setViewportSize({ width: 900, height: HEIGHT });
        await page.reload();
        await settle(page);
        return async (after) => {
          await after.setViewportSize({ width: WIDTH, height: HEIGHT });
          await undo(after);
        };
      }],
      ["task-priority", `/tasks/${plan}`, async (page) => {
        const undo = await enrich(plan)(page);
        await page.getByRole("button", { name: "Change the priority" }).click();
        await page.getByRole("listbox", { name: "Priority" }).waitFor();
        return undo;
      }],
      // The model's ✎ opened: its form under the row.
      ["task-model-edit", `/tasks/${plan}`, async (page) => {
        await page.getByRole("button", { name: "Change the model" }).click();
        await page.getByRole("textbox", { name: "Model" }).waitFor();
      }],
      // Taken the size of the window, the page scrolled: the left column stays in view.
      ["task-scrolled", `/tasks/${plan}`, enrich(plan, 900), "window"],
      // The right column's switch on Description: the whole text, never clipped, with Edit.
      ["task-description", `/tasks/${plan}`, async (page) => {
        const undo = await enrich(plan)(page);
        const button = page.getByRole("button", { name: /^Description/ });
        if ((await button.count()) > 0) await button.click();
        await frames(page);
        return undo;
      }],
      // The description being edited, formatted as it is typed (MarkdownField, task 458).
      ["task-description-edit", `/tasks/${plan}`, async (page) => {
        const undo = await enrich(plan)(page);
        const button = page.getByRole("button", { name: /^Description/ });
        if ((await button.count()) > 0) await button.click();
        await page.getByRole("button", { name: "Edit description" }).click();
        await typeMarkdown(page.getByRole("textbox", { name: "Description" }), "# Goal\nTake **4748**, and say so in the log.\n- first\nsecond\n\n```\nconst a = 1;");
        await frames(page);
        return undo;
      }],
      // A Backlog task nothing has been said on, with a long description: it opens on Description.
      ["task-backlog", `/tasks/${backlog}`, changed(backlog, (t) => {
        t.description = LONG;
      })],
      // Paused by the developer: the panel "Paused by you" with its box; sameboard's line stays in the conversation.
      ["task-paused", `/tasks/${paused}`, enrich(paused)],
      // At work: the box with Send now and Pause, under the switch.
      ["task-doing", `/tasks/${doing}`, enrich(doing)],
      // At work, on Activity (task 384): the box above, the run's lines as the agent writes them.
      ["task-activity", `/tasks/${doing2}?view=activity`, showActivity],
      // A task in Attention on Activity (task 395): what waits is one line, the run's lines right under it.
      ["task-activity-waits", `/tasks/${question}?view=activity`, showActivity],
      // Held by a dependency, nothing said yet: it opens on Description, the hold above it.
      ["task-held", `/tasks/${held}`],
      // A slice whose ask is with its lead.
      ["task-slice", `/tasks/${question}`, changed(question, (t) => {
        t.lead = { id: plan, project: "sameboard" };
        t.withLead = { id: plan, project: "sameboard" };
      })],
      // The message box: one primary that follows the answer, in each state of its footer.
      // A question with two decisions, every one recommending an option, nothing chosen: Accept all recommended is the primary.
      ["task-box", `/tasks/${question}`, asked(question, { decisions: DECIDE })],
      // One option chosen: Send is the primary, disabled until every decision has a choice; Accept all recommended beside it.
      ["task-box-chosen", `/tasks/${question}`, asked(question, { decisions: DECIDE }, (p) => p.getByText("No, they wait on the page").click())],
      // A decision without a recommendation: no Accept all recommended, Send the primary.
      ["task-box-no-recommended", `/tasks/${question}`, asked(question, { decisions: [DECIDE[0], { ...DECIDE[1], recommended: undefined }] })],
      // A plain question, nothing typed: Send the primary and disabled, Approve beside it.
      ["task-question", `/tasks/${question}`],
      // A message typed with Markdown, formatted as it was typed, not yet sent (MarkdownField, task 456).
      ["task-box-markdown", `/tasks/${question}`, (p) => typeMarkdown(p.locator("form[data-situation] .markdown-field-input"), "# Title\n**bold** words\n- item\n\n```\nconst a = 1;")],
      ["task-box-typed", `/tasks/${question}`, (p) => typeMarkdown(p.locator("form[data-situation] .markdown-field-input"), "Take 4748, and say so in the daemon's log.")],
      // A plan without decisions: Approve the primary, no Send until something is typed.
      ["task-box-plan", `/tasks/${question}`, asked(question, { askKind: "plan", text: "Plan: take the first free port from 4748, and say which in the daemon's log." })],
      // A hand-back with text typed: Send the primary, Approve beside it.
      ["task-box-handback-typed", `/tasks/${question}`, asked(question, { askKind: "handback", text: "Done: the dev server takes the first free port from 4748." },
        (p) => typeMarkdown(p.locator("form[data-situation] .markdown-field-input"), "One more thing first."))],
      // Files picked, one refused: chips with their ×, the refusal under the text.
      ["task-box-files", `/tasks/${question}`, async (p) => {
        await typeMarkdown(p.locator("form[data-situation] .markdown-field-input"), "Here is what I see.");
        await p.locator("form[data-situation] input[type=file]").setInputFiles([
          { name: "ocelot.png", mimeType: "image/png", buffer: readFileSync(join(ROOT, "scripts", "fixtures", "ocelot.png")) },
          { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("plain text, not a picture") },
        ]);
      }],
      // Close task's confirmation: Cancel, focused first, then Close as Done.
      ["task-box-close", `/tasks/${question}`, (p) => p.locator("form[data-situation]").getByRole("button", { name: "Close task" }).click()],
      // Busy: Approve pressed on a plan, its request held in the browser, every control disabled; the request is aborted
      // after the picture, so that it never reaches the daemon and the ask stays open for the next screens.
      ["task-box-busy", `/tasks/${question}`, async (p) => {
        const undo = await asked(question, { askKind: "plan", text: "Plan: take the first free port from 4748." })(p);
        let held;
        await p.route((u) => u.pathname === `/api/tasks/${question}/messages`, (route) => void (held = route));
        await p.locator("form[data-situation]").getByRole("button", { name: "Approve" }).click();
        await frames(p);
        return async (after) => {
          await held?.abort().catch(() => {});
          await undo(after);
        };
      }],
      // The agent at work, text typed: Pause at the left; Attach files, Send now and Send at the right.
      ["task-box-working", `/tasks/${doing}`, (p) => typeMarkdown(p.locator("form[data-situation] .markdown-field-input"), "Also log the reconnects.")],
      // Being paused: "Pausing…" at the left, Send alone.
      ["task-box-pausing", `/tasks/${doing}`, changed(doing, (t) => {
        t.situation = "pausing";
      })],
      // Attention with an option chosen under the plan: Send takes over from Accept all recommended.
      ["attention-chosen", "/attention", (p) => box(p).getByText("Roomy").click()],
      // Docs: the tree beside every Docs screen (ages and writers dressed in the browser, `dressDocs`).
      ["docs", "/docs?project=sameboard"],
      ["docs-empty", "/docs?project=website"],
      ["doc-long", `/docs/${docId}`, undefined, "window"],
      ["doc-long-full", `/docs/${docId}`],
      ["doc-long-scrolled", `/docs/${docId}`, async (page) => { await page.evaluate(() => window.scrollTo(0, 1200)); await frames(page); }, "window"],
      ["doc-task", `/docs/${taskDocId}`, undefined, "window"],
      ["doc-missing", "/docs/999", undefined, "window"],
      ["doc-long-title", `/docs/${docNumber(LONG_TITLE)}`, undefined, "window"],
      ["doc-edit", `/docs/${docNumber("Theme tokens")}/edit`, undefined, "window"],
      ["doc-new", "/docs/new?project=sameboard", undefined, "window"],
      // The editor (DC-2): one formatted box, by width, a long text typed, hover and focus.
      ["doc-edit-700", `/docs/${docNumber("Theme tokens")}/edit`, width(700), "window"],
      ["doc-edit-1024", `/docs/${docNumber("Theme tokens")}/edit`, width(1024), "window"],
      ["doc-edit-1100", `/docs/${docNumber("Theme tokens")}/edit`, width(1100), "window"],
      ["doc-edit-1280", `/docs/${docNumber("Theme tokens")}/edit`, width(1280), "window"],
      ["doc-edit-long", `/docs/${docId}/edit`, undefined, "window"],
      ["doc-edit-hover-cancel", `/docs/${docNumber("Theme tokens")}/edit`, hover("form a.btn-quiet"), "window"],
      ["doc-edit-focus-title", `/docs/${docNumber("Theme tokens")}/edit`, tabTo((p) => p.getByRole("textbox", { name: "Title" })), "window"],
      ["doc-edit-focus-cancel", `/docs/${docNumber("Theme tokens")}/edit`, tabTo((p) => p.getByRole("link", { name: "Cancel" })), "window"],
      ["doc-delete", `/docs/${docNumber("Theme tokens")}`, pressDelete, "window"],
      ["doc-delete-long", `/docs/${docNumber(LONG_TITLE)}`, pressDelete, "window"],
      // The longest titles at a low window, Delete's popover open: the bar scrolls with the text there, the popover where it fits.
      ...[[1024, 400], [700, 400]].flatMap(([w, h]) => [LONG_TITLE, LONG_WORD].map((title, i) => [`doc-delete-${i === 0 ? "long" : "word"}-${w}x${h}`, `/docs/${docNumber(title)}`, async (page) => {
        await page.setViewportSize({ width: w, height: h });
        await page.reload();
        await settle(page);
        await pressDelete(page);
        return (after) => after.setViewportSize({ width: WIDTH, height: HEIGHT });
      }, "window"])),
      // The doc viewer over the task page, its Delete clicked: the confirmation shared with the Docs screen.
      ["viewer-delete", `/tasks/${plan}?doc=${taskDocId}`, async (page) => {
        await page.locator("dialog[data-viewer]").getByRole("button", { name: "Delete", exact: true }).click();
        await frames(page);
      }, "window"],
      ["docs-narrow", "/docs?project=sameboard", narrow, "window"],
      ["doc-narrow", `/docs/${docId}`, narrow, "window"],
      ["docs-hover-doc", `/docs/${docId}`, hover("[data-doc] a:not([aria-current])"), "window"],
      ["docs-hover-folder", `/docs/${docId}`, hover("[data-folder] summary"), "window"],
      ["docs-hover-task", `/docs/${docId}`, hover("a[data-field=task]"), "window"],
      ["docs-hover-recent", "/docs?project=sameboard", hover('[aria-label="Written lately"] li'), "window"],
      ["doc-hover-edit", `/docs/${docId}`, hover("article header a.btn"), "window"],
      ["doc-hover-delete", `/docs/${docId}`, hover("article header button.btn-danger"), "window"],
      ["docs-focus-select", `/docs/${docId}`, tabTo((p) => p.getByRole("combobox", { name: "Project" })), "window"],
      ["docs-focus-new", `/docs/${docId}`, tabTo((p) => p.getByRole("link", { name: "New doc" })), "window"],
      ["docs-focus-doc", `/docs/${docId}`, tabTo((p) => p.locator("[data-doc] a").first()), "window"],
      ["docs-focus-folder", `/docs/${docId}`, tabTo((p) => p.locator("[data-folder] summary").first()), "window"],
      ["docs-focus-task", `/docs/${docId}`, tabTo((p) => p.locator("a[data-field=task]").first()), "window"],
      ["docs-focus-recent", "/docs?project=sameboard", tabTo((p) => p.getByRole("list", { name: "Written lately" }).getByRole("link").nth(1)), "window"],
      ["doc-focus-edit", `/docs/${docId}`, tabTo((p) => p.locator("article header a.btn")), "window"],
      ["doc-focus-cancel", `/docs/${docNumber("Theme tokens")}`, async (page) => {
        await pressDelete(page);
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        await frames(page);
      }, "window"],
      ...projectScreens,
      ...statusScreens,
      ...typeScreens,
      ...settingScreens,
      ["not-found", "/no-such-page"],
      // New task opened by a click, a little typed in it: the dialog, the project preset, the Create button still disabled for lack of a type.
      ["board-new-task", "/", async (page) => {
        await page.getByRole("button", { name: "New task" }).click();
        const dialog = page.locator("dialog[data-new-task]");
        await dialog.getByLabel("Title (optional)").fill("Show the board's load time");
        await typeMarkdown(dialog.locator(".markdown-field-input"), "# Goal\nMeasure how long the board takes to draw with **200 tasks**, and say where the time goes.\n- the board\nthe sidebar");
        await frames(page);
        return async (after) => {
          await after.keyboard.press("Escape");
        };
      }, "window"],
      // The same with the developer's own type chosen: no Model field, and Ready says the developer starts it.
      ["board-new-task-human", "/", async (page) => {
        await page.getByRole("button", { name: "New task" }).click();
        const dialog = page.locator("dialog[data-new-task]");
        await dialog.getByLabel("Title (optional)").fill("Rotate the deploy key");
        await typeMarkdown(dialog.locator(".markdown-field-input"), "Rotate the deploy key before the release.");
        await dialog.getByLabel("Type").selectOption("human");
        await frames(page);
        return async (after) => {
          await after.keyboard.press("Escape");
        };
      }, "window"],
      // The same, the Depends on field suggesting open tasks as a number is typed.
      ["board-new-task-depends", "/", async (page) => {
        await page.getByRole("button", { name: "New task" }).click();
        const dialog = page.locator("dialog[data-new-task]");
        await dialog.getByLabel("Depends on (optional)").pressSequentially("1");
        await dialog.getByRole("listbox", { name: "Suggested tasks" }).waitFor();
        return async (after) => {
          await after.keyboard.press("Escape");
          await after.keyboard.press("Escape");
        };
      }, "window"],
      // The Task page's Add dependency: the same field as the New task form's, its suggestions open.
      ["task-add-dependency", `/tasks/${plan}`, async (page) => {
        await page.getByRole("button", { name: "Add dependency" }).click();
        await page.getByRole("combobox", { name: "Depends on" }).pressSequentially("1");
        await page.getByRole("listbox", { name: "Suggested tasks" }).waitFor();
        await settle(page);
      }, "window"],
      ["board-project", "/?project=sameboard"],
      ["board-website", "/?project=website"],
      ["board-empty", "/?project=website&type=fixer"],
      // The sidebar collapsed, by its button; it is expanded again after the picture, since the browser keeps the choice.
      ["board-nav-collapsed", "/", collapse],
      ["task-nav-collapsed", `/tasks/${plan}`, collapse],
    ];
    // Ages and writers put into the docs' answers in the browser, for the pictures only, on each scheme's context for the whole run,
    // so that the Docs pictures do not all say "now" and "you".
    const AGES = { Glossary: 4 * 1440, "House rules": 12 * 1440, "0005 Web page stack": 3 * 60, "0009 Approving pull requests": 2 * 1440, "0013 Confinement": 6 * 1440, Brief: 26 * 60, "Theme tokens": 40, "Next stages": 9 * 1440, [LONG_TITLE]: 3 * 1440, [LONG_WORD]: 5 * 1440, Plan: 12, Findings: 2 * 60, Decision: 25, Prototype: 27 };
    const AGENT = new Set(["0005 Web page stack", "0013 Confinement", "Theme tokens", "Plan", "Findings", "Decision", "Prototype"]);
    const dress = (d) => Object.assign(d, { updatedAt: new Date(Date.now() - (AGES[d.title] ?? 1) * 60_000).toISOString(), writtenBy: AGENT.has(d.title) ? "agent" : d.writtenBy });
    const dressDocs = (context) =>
      context.route((u) => /^\/api\/(projects\/[^/]+\/docs|docs\/\d+)$/.test(new URL(u).pathname), async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const response = await route.fetch();
        const json = await response.json();
        if (Array.isArray(json)) {
          json.forEach(dress);
          json.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
        } else if ("body" in json) dress(json);
        await route.fulfill({ response, json });
      });
    // What every Docs screen must hold, with a tree longer than the window (400 high): the page no taller than its content
    // (nothing of the tree, its screen-reader words included, stretching it), the pinned tree wholly in the window, and
    // Delete's popover wholly in the window without moving it.
    const docsReport = [];
    const docsChecks = async (page, base, scheme) => {
      const paths = [["docs", "/docs?project=sameboard"], ["doc-short", `/docs/${docNumber("Glossary")}`], ["doc-task", `/docs/${taskDocId}`], ["doc-long", `/docs/${docId}`], ["doc-word", `/docs/${docNumber(LONG_WORD)}`], ["doc-missing", "/docs/999"], ["doc-new", "/docs/new?project=sameboard"], ["doc-edit", `/docs/${docNumber("Glossary")}/edit`]];
      let checked = 0;
      for (const [width, height] of [[1440, 900], [1440, 400], [1024, 400], [960, 400], [700, 400]]) {
        await page.setViewportSize({ width, height });
        for (const [name, path] of paths) {
          await page.goto(base + path);
          await settle(page);
          const found = await page.evaluate(() => {
            const out = [];
            const layout = document.querySelector("main > div");
            const content = layout.getBoundingClientRect().bottom + window.scrollY;
            const tall = document.documentElement.scrollHeight;
            if (tall > Math.max(content, window.innerHeight) + 1) out.push(`page ${tall} px tall for ${Math.round(content)} of content`);
            const pane = document.querySelector('aside[aria-label="Docs of the project"]');
            if (getComputedStyle(pane).position === "sticky") {
              const r = pane.getBoundingClientRect();
              if (r.top < -0.5 || r.bottom > window.innerHeight + 0.5) out.push(`tree out of the window (${Math.round(r.top)}..${Math.round(r.bottom)})`);
            }
            if (document.documentElement.scrollWidth > document.documentElement.clientWidth) out.push("page scrolls sideways");
            return out;
          });
          const trigger = page.locator("article header").getByRole("button", { name: "Delete", exact: true });
          if (await trigger.count()) {
            // Delete brought into view first (a narrow window has the tree above it), then measured: the popover itself moves nothing.
            await trigger.scrollIntoViewIfNeeded();
            const before = await page.evaluate(() => window.scrollY);
            await trigger.click();
            const box = await page.getByRole("group", { name: /^Delete / }).boundingBox();
            if (box === null || box.y < -0.5 || box.y + box.height > height + 0.5 || box.x < -0.5 || box.x + box.width > width + 0.5) found.push(`Delete's popover out of the window ${JSON.stringify(box)}`);
            if ((await page.evaluate(() => window.scrollY)) !== before) found.push("opening Delete's popover moved the window");
            await page.keyboard.press("Escape");
          }
          checked++;
          for (const m of found) docsReport.push(`${width}x${height} ${scheme} ${name}: ${m}`);
        }
      }
      // The editor with a long text typed in (a doc of 60 lines more), at each width and at three heights: how it lays out, and that Save
      // and Cancel are reachable (the page scrolls to them, nothing sideways).
      for (const [width, height] of [[1024, 900], [1100, 900], [1280, 900], [1440, 900], [1440, 600], [1440, 400], [1024, 600], [1024, 400], [1280, 400]]) {
        await page.setViewportSize({ width, height });
        await page.goto(`${base}/docs/${docId}/edit`);
        await page.waitForLoadState("networkidle").catch(() => {});
        const box = page.getByRole("textbox", { name: "Text (Markdown)" });
        await box.focus();
        await page.keyboard.press("Control+End");
        for (let i = 1; i <= 60; i++) {
          await page.keyboard.press("Enter");
          await page.keyboard.insertText(`Line ${i} of the text typed, with bold words.`);
        }
        await page.waitForTimeout(200);
        const found = [];
        const laid = await page.evaluate(() => {
          const rect = (el) => el.getBoundingClientRect();
          const text = document.querySelector("[role=textbox][aria-label='Text (Markdown)']");
          const doc = document.documentElement;
          return { text: rect(text), sideways: doc.scrollWidth > doc.clientWidth, tall: doc.scrollHeight };
        });
        if (laid.sideways) found.push("page scrolls sideways");
        for (const name of ["Save", "Cancel"]) {
          const control = name === "Save" ? page.getByRole("button", { name }) : page.getByRole("link", { name });
          await control.scrollIntoViewIfNeeded();
          const r = await control.boundingBox();
          if (r === null || r.y < -0.5 || r.y + r.height > height + 0.5) found.push(`${name} out of the window after scrolling to it (${JSON.stringify(r)})`);
        }
        editorLines.push(`${width}x${height} ${scheme}: box ${Math.round(laid.text.width)}x${Math.round(laid.text.height)} px${found.length ? `; PROBLEMS: ${found.join("; ")}` : ", Save and Cancel reachable"}`);
        for (const m of found) docsReport.push(`editor ${width}x${height} ${scheme}: ${m}`);
      }
      await page.setViewportSize({ width: WIDTH, height: HEIGHT });
      return checked;
    };
    const editorLines = [];
    mkdirSync(OUT, { recursive: true });
    underWay.scheme = only;
    browser = await chromium.launch();
    watchBrowser(browser);
    let hovered = 0;
    let focused = 0;
    const unfocused = [];
    const sizes = [];
    const unreachableAll = [];
    let shortened = 0;
    const lineReport = [];
    const headerReport = [];
    let headerProblems = 0;
    let lineProblems = 0;
    const docReport = [];
    let docProblems = 0;
    let pictures = 0;
    for (const scheme of [only]) {
      const context = await newContext(browser, { viewport: { width: WIDTH, height: HEIGHT }, colorScheme: scheme, extraHTTPHeaders: { [PAGE_KEY_HEADER]: KEY } });
      const page = await context.newPage();
      await dressDocs(context);
      for (const [name, path, act, size, width] of screens) {
        if (!pictured(name)) continue;
        underWay.what = `the picture ${name}`;
        if (scheme === "light") pictures++;
        await page.setViewportSize({ width: width ?? WIDTH, height: HEIGHT });
        await page.goto(base + path);
        await settle(page);
        // "tall": the window made tall enough that the left column, which scrolls by itself when taller than the window, shows whole.
        if (size === "tall") await page.setViewportSize({ width: width ?? WIDTH, height: TALL });
        const undo = act === undefined ? undefined : await act(page, base + path);
        // What the action changed settles first: a button's colours change with a transition (120 ms in index.css), a delay since nothing says it ended.
        if (act !== undefined) await page.waitForTimeout(250);
        await page.screenshot({ path: join(OUT, `${name}-${scheme}.png`), fullPage: size !== "window" });
        if (size === "tall") await page.setViewportSize({ width: width ?? WIDTH, height: HEIGHT });
        const measures = ONLY === undefined && (MEASURED.some((prefix) => name.startsWith(prefix)) || SETTINGS_MEASURED.includes(name) || DOCS_MEASURED.includes(name));
        for (const low of await page.evaluate(lowContrast, { fields: measures })) lows.push(`${name}-${scheme}: ${low}`);
        if (measures) await measureHoverAndFocus(page, name, scheme);
        await countFields(page);
        await undo?.(page);
      }
      // SAMEBOARD_SCREENSHOTS_ONLY: docs-row runs Attention's docs row checks alone, docs-checks (beside picture names) the Docs screens' checks,
      // and types-checks the Types screens' (it prints its problems, and exits 0 with them as the other checks do).
      underWay.what = "the checks after the pictures";
      if (ONLY !== undefined) {
        if (DOCS_ROW_ONLY) await docsRowChecks(page, base, scheme);
        if (DOCS_CHECKS_ONLY) await docsChecks(page, base, scheme);
        if (ONLY.includes("types-checks")) {
          await typesChecks(page, base, scheme);
          console.log(problems.length === 0 ? `Types (${scheme}): no problem found.` : `Types (${scheme}) problems:\n${problems.join("\n")}`);
        }
        await context.close();
        continue;
      }
      // Each screen's measures, run only for the screens of this run (none with SAMEBOARD_SCREENSHOTS_ONLY).
      await page.setViewportSize({ width: WIDTH, height: HEIGHT });
      underWay.what = "docsChecks";
      if (measuring("docs")) await docsChecks(page, base, scheme);
      underWay.what = "projectsChecks";
      if (measuring("projects")) await projectsChecks(page, base, scheme);
      underWay.what = "settingsChecks";
      if (measuring("settings")) await settingsChecks(page, base, scheme);
      underWay.what = "statusChecks";
      if (measuring("status")) await statusChecks(page, base, scheme);
      underWay.what = "typesChecks";
      if (measuring("types")) await typesChecks(page, base, scheme);
      // The contrast above is measured at rest: the filled buttons (primary, danger) are measured again under the pointer.
      for (const [name, path, open, screen] of [
        ["attention", "/attention", async () => typeMarkdown(box(page).locator(".markdown-field-input"), "Yes."), "attention"],
        ["new-task", "/", async () => {
          await page.getByRole("button", { name: "New task" }).click();
          const dialog = page.locator("dialog");
          await typeMarkdown(dialog.locator(".markdown-field-input"), "A task to look at.");
          await dialog.getByLabel("Directory").fill(ROOT);
          await dialog.getByLabel("Type").selectOption({ index: 1 });
        }, "board"],
        // Docs: Save in the editor, and Delete doc in Delete's popover.
        ["doc-edit", `/docs/${docNumber("Theme tokens")}/edit`, async () => {}, "docs"],
        ["doc-delete", `/docs/${docNumber("Theme tokens")}`, async () => pressDelete(page), "docs"],
      ]) {
        if (!measuring(screen)) continue;
        underWay.what = `the filled buttons of ${name} under the pointer`;
        await page.goto(base + path);
        await settle(page);
        await open();
        await settle(page);
        const buttons = page.locator("button.btn-primary:not(:disabled), button.btn-danger-fill:not(:disabled), a.btn-primary, button[class*=\"bg-sky-700\"]:not(:disabled), button[class*=\"bg-red-700\"]:not(:disabled)");
        for (let i = 0; i < (await buttons.count()); i++) {
          if (!(await buttons.nth(i).isVisible())) continue;
          // A button behind an open dialog cannot be pointed at.
          if (!(await buttons.nth(i).hover({ timeout: 1500 }).then(() => true, () => false))) continue;
          hovered++;
          // Its colours change with a transition (120 ms in index.css): measured once it has run.
          await page.waitForTimeout(200);
          for (const low of await page.evaluate(lowContrast)) lows.push(`${name}-${scheme} (hover on button ${i}): ${low}`);
        }
      }
      // The Task page's left column: every control measured under the pointer and walked with the keyboard, each needing a visible focus.
      underWay.what = "the Task page's left column under the pointer and the keyboard";
      if (measuring("task")) for (const [name, path, open] of [
        ["task", `/tasks/${plan}`, async () => {}],
        ["task-failed", `/tasks/${failing}`, async () => {}],
        ["task-priority", `/tasks/${plan}`, async () => page.getByRole("button", { name: "Change the priority" }).click()],
        ["task-lead", `/tasks/${plan}`, async () => leadTask(page)],
        ["task-approved", `/tasks/${plan}`, async () => approvedTask(page)],
        ["task-withdraw", `/tasks/${plan}`, async () => {
          const undo = await approvedTask(page);
          await onPill(page).click();
          return undo;
        }],
      ]) {
        await page.goto(base + path);
        await settle(page);
        const undo = await open();
        await settle(page);
        const controls = page.locator("aside[aria-label='Task rail'] :is(a, button, [role=option]):visible");
        for (let i = 0; i < (await controls.count()); i++) {
          if (!(await controls.nth(i).hover({ timeout: 1500 }).then(() => true, () => false))) continue;
          hovered++;
          // Its colours change with a transition (120 ms in index.css): measured once it has run.
          await page.waitForTimeout(150);
          for (const low of await page.evaluate(lowContrast)) lows.push(`${name}-${scheme} (hover on control ${i}): ${low}`);
        }
        await page.mouse.move(0, 0);
        // The keyboard: from the breadcrumb through the left column, each focus outlined, a Copy shown while its row has the focus.
        // Focused through the keyboard, so the browser shows the focus as it does for Tab.
        await page.locator("aside[aria-label='Task rail'] nav a").first().focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        for (let i = 0; i < 40; i++) {
          const seen = await page.evaluate(() => {
            const el = document.activeElement;
            if (el === null || el.closest("aside[aria-label='Task rail']") === null) return null;
            const style = getComputedStyle(el);
            return { name: el.getAttribute("aria-label") ?? el.textContent.trim().slice(0, 30), outline: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0, opacity: Number(style.opacity) };
          });
          if (seen === null) break;
          focused++;
          if (!seen.outline || seen.opacity < 1) unfocused.push(`${name}-${scheme}: "${seen.name}" ${seen.outline ? "" : "shows no focus outline"}${seen.opacity < 1 ? " is not shown while focused" : ""}`);
          for (const low of await page.evaluate(lowContrast)) lows.push(`${name}-${scheme} (focus on "${seen.name}"): ${low}`);
          await page.keyboard.press("Tab");
        }
        await undo?.(page);
      }
      // The Task page's right column: the switch, the order, Expand all, Edit and what waits, measured under the pointer and walked
      // with the keyboard from the switch, on each kind of panel and on both views.
      const right = "article > :is(div, section) :is(a, button, textarea, input, [contenteditable=true]):visible";
      underWay.what = "the Task page's right column under the pointer and the keyboard";
      if (measuring("task")) for (const [name, path, open] of [
        ["task", `/tasks/${plan}`, async () => enrich(plan)(page)],
        ["task-paused", `/tasks/${paused}`, async () => {}],
        ["task-doing", `/tasks/${doing}`, async () => {}],
        ["task-activity", `/tasks/${doing2}?view=activity`, async () => showActivity(page)],
        ["task-activity-waits", `/tasks/${question}?view=activity`, async () => showActivity(page)],
        ["task-failed", `/tasks/${failing}`, async () => enrich(failing)(page)],
        ["task-held", `/tasks/${held}`, async () => {}],
        ["task-human-ready", `/tasks/${humanReady}`, async () => {}],
        ["task-human-doing", `/tasks/${humanDoing}`, async () => {}],
        ["task-lead", `/tasks/${plan}`, async () => leadTask(page)],
        ["task-description", `/tasks/${plan}`, async () => page.getByRole("button", { name: /^Description/ }).click()],
        // The message box's footers: a plain question typed, decisions with one chosen, a plan, the close confirmation.
        ["task-box-typed", `/tasks/${question}`, async () => typeMarkdown(page.locator("form[data-situation] .markdown-field-input"), "Take 4748.")],
        ["task-box-chosen", `/tasks/${question}`, async () => asked(question, { decisions: DECIDE }, (p) => p.getByText("No, they wait on the page").click())(page)],
        ["task-box-plan", `/tasks/${question}`, async () => asked(question, { askKind: "plan" })(page)],
        ["task-box-close", `/tasks/${question}`, async () => page.locator("form[data-situation]").getByRole("button", { name: "Close task" }).click()],
      ]) {
        await page.goto(base + path);
        await settle(page);
        const undo = await open();
        await settle(page);
        const controls = page.locator(right);
        for (let i = 0; i < (await controls.count()); i++) {
          if (!(await controls.nth(i).hover({ timeout: 1500 }).then(() => true, () => false))) continue;
          hovered++;
          // Its colours change with a transition (120 ms in index.css): measured once it has run.
          await page.waitForTimeout(150);
          for (const low of await page.evaluate(lowContrast)) lows.push(`${name}-${scheme} (hover on right column control ${i}): ${low}`);
        }
        await page.mouse.move(0, 0);
        await page.getByRole("group", { name: "View" }).getByRole("button").first().focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        for (let i = 0; i < 30; i++) {
          const seen = await page.evaluate(() => {
            const el = document.activeElement;
            if (el === null || el.closest("article > :is(div, section)") === null || el.closest("aside, dialog") !== null) return null;
            const style = getComputedStyle(el);
            return { name: el.getAttribute("aria-label") ?? el.textContent.trim().slice(0, 30), outline: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 };
          });
          if (seen === null) break;
          focused++;
          if (!seen.outline) unfocused.push(`${name}-${scheme}: "${seen.name}" shows no focus outline`);
          for (const low of await page.evaluate(lowContrast)) lows.push(`${name}-${scheme} (focus on "${seen.name}"): ${low}`);
          await page.keyboard.press("Tab");
        }
        await undo?.(page);
      }
      // Attention: every control of the header, the list and the pane measured under the pointer and walked with the keyboard
      // from the kind's first segment, each needing a visible focus, on each kind of entry.
      underWay.what = "Attention's controls under the pointer and the keyboard";
      if (measuring("attention")) for (const [name, path, open] of [
        ["attention", "/attention", async (url) => asksMarks()(page, url)],
        ["attention-decide-one", `/attention?ask=${DECIDE_ID}-1`, async (url) => asksMarks((p) => box(p).getByText("No, they wait on the page").click())(page, url)],
        ["attention-question-typed", `/attention?ask=${question}-1`, async (url) => asksMarks((p) => typeMarkdown(box(p).locator(".markdown-field-input"), "Take 4748."))(page, url)],
        ["attention-handback", `/attention?ask=${HANDBACK_ID}-1`, async (url) => asksMarks()(page, url)],
        ["attention-paused", `/attention?ask=paused-${paused}`, async (url) => asksMarks()(page, url)],
        ["attention-close", `/attention?ask=${HANDBACK_ID}-1`, async (url) => asksMarks((p) => box(p).getByRole("button", { name: "Close task" }).click())(page, url)],
        ["attention-filtered", "/attention?kind=plan", async (url) => asksMarks()(page, url)],
        ["attention-doc", `/attention?ask=${plan}-1`, async (url) => asksMarks(readPlan)(page, url)],
        ["attention-doc-typed", `/attention?ask=${plan}-1`, async (url) => asksMarks(async (p) => { await readPlan(p); await typeMarkdown(box(p).locator(".markdown-field-input"), "Looks right."); })(page, url)],
        // The viewer is modal: only its own controls are reachable, hovered and walked with Tab from its first.
        ["attention-viewer", `/attention?ask=${plan}-1`, async (url) => asksMarks(viewPlan)(page, url)],
      ]) {
        const undo = await open(base + path);
        await settle(page);
        const viewer = name.endsWith("viewer");
        const controls = page.locator(viewer ? "dialog[open] :is(a, button):visible" : "main section :is(a, button, textarea, [contenteditable=true], input[type=radio], label.btn):visible");
        for (let i = 0; i < (await controls.count()); i++) {
          if (!(await controls.nth(i).hover({ timeout: 1500 }).then(() => true, () => false))) continue;
          hovered++;
          // Its colours change with a transition (120 ms in index.css): measured once it has run.
          await page.waitForTimeout(150);
          for (const low of await page.evaluate(lowContrast)) lows.push(`${name}-${scheme} (hover on Attention control ${i}): ${low}`);
        }
        await page.mouse.move(0, 0);
        const first = viewer ? page.locator("dialog[open] a, dialog[open] button").first() : page.getByRole("group", { name: "Kind of ask" }).getByRole("button").first();
        await first.focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        for (let i = 0; i < (viewer ? 6 : 60); i++) {
          const seen = await page.evaluate(() => {
            const el = document.activeElement;
            if (el === null || el.closest("main section") === null) return null;
            const style = getComputedStyle(el);
            // A file input is drawn by its label, which shows the focus.
            const shown = el.matches("input[type=file]") ? getComputedStyle(el.closest("label")) : style;
            const outlined = shown.outlineStyle !== "none" && parseFloat(shown.outlineWidth) > 0;
            return { name: el.getAttribute("aria-label") ?? (el.textContent.trim() || el.getAttribute("name") || el.tagName).slice(0, 30), outline: outlined };
          });
          if (seen === null) break;
          focused++;
          if (!seen.outline) unfocused.push(`${name}-${scheme}: "${seen.name}" shows no focus outline`);
          for (const low of await page.evaluate(lowContrast)) lows.push(`${name}-${scheme} (focus on "${seen.name}"): ${low}`);
          await page.keyboard.press("Tab");
        }
        await undo?.(page);
      }
      underWay.what = "Attention at several window sizes";
      if (measuring("attention")) {
        // Attention at several window sizes, on several boxes (two decisions; files picked, one refused; Close task's confirmation open;
        // six decisions with long details): the list, the text and the box each whole or scrolling by itself, no sideways scroll, and every
        // control of the box reachable (brought into view, it lies inside every box that clips it and inside the window). Then each action
        // done twice (a radio, the comment, Next, Previous), measuring that neither the window nor a pane jumps.
        const variants = [
          ["two decisions", undefined, undefined],
          ["files and a refusal", undefined, async (p) => box(p).locator("input[type=file]").setInputFiles([
            { name: "ocelot.png", mimeType: "image/png", buffer: readFileSync(join(ROOT, "scripts", "fixtures", "ocelot.png")) },
            { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("plain text, not a picture") },
          ])],
          ["the close confirmation", undefined, async (p) => box(p).getByRole("button", { name: "Close task" }).click()],
          ["six long decisions", longDecisions, undefined],
        ];
        const reach = () => {
          const clips = (el) => { const s = getComputedStyle(el); return s.overflowX !== "visible" || s.overflowY !== "visible"; };
          const out = [];
          const controls = [...document.querySelectorAll("[data-box]:not([hidden]) :is(button, textarea, [contenteditable=true], input:not([type=file]), label.btn)")];
          for (const el of controls) {
            el.scrollIntoView({ block: "nearest", inline: "nearest" });
            const r = el.getBoundingClientRect();
            const name = (el.getAttribute("aria-label") ?? el.textContent.trim() ?? el.tagName).slice(0, 30) || el.tagName;
            if (r.top < -1 || r.bottom > window.innerHeight + 1 || r.left < -1 || r.right > window.innerWidth + 1) out.push(`${name} outside the window`);
            for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
              if (!clips(a)) continue;
              const c = a.getBoundingClientRect();
              if (r.top < c.top - 1 || r.bottom > c.bottom + 1 || r.left < c.left - 1 || r.right > c.right + 1) { out.push(`${name} clipped by ${a.tagName.toLowerCase()}.${[...a.classList].slice(0, 2).join(".")}`); break; }
            }
          }
          return { controls: controls.length, unreachable: out };
        };
        const positions = () => page.evaluate(() => {
          const pane = document.querySelector("[data-pane]");
          return { window: Math.round(window.scrollY), most: Math.max(0, Math.round(document.documentElement.scrollHeight - window.innerHeight)), list: Math.round(document.querySelector("ol[aria-label='Asks waiting for you']").scrollTop), text: Math.round(pane.children[1].scrollTop), box: Math.round(pane.children[2].scrollTop) };
        });
        for (const [width, height] of [[1440, 900], [1440, 600], [1440, 400], [1024, 900], [1024, 600], [1024, 400], [960, 900], [960, 600], [960, 400]]) {
          for (const [what, change, act] of variants) {
            await page.setViewportSize({ width, height });
            const undo = await asksMarks(act, change)(page, base + `/attention?ask=${DECIDE_ID}-1`);
            await frames(page);
            const report = await page.evaluate(() => {
              const scrolls = (el) => ["auto", "scroll"].includes(getComputedStyle(el).overflowY);
              const list = document.querySelector("ol[aria-label='Asks waiting for you']");
              const pane = document.querySelector("[data-pane]");
              const problems = [];
              for (const [name, el] of [["the list", list], ["the text", pane.children[1]], ["the box", pane.children[2]]]) {
                if (el.scrollHeight > el.clientHeight + 1 && !scrolls(el)) problems.push(`${name} is clipped`);
              }
              if (document.documentElement.scrollWidth > window.innerWidth + 1) problems.push("the page scrolls sideways");
              const boxEl = pane.children[2];
              const paneH = pane.getBoundingClientRect().height;
              return {
                problems,
                header: Math.round(pane.children[0].getBoundingClientRect().height),
                text: Math.round(pane.children[1].getBoundingClientRect().height),
                box: Math.round(boxEl.getBoundingClientRect().height),
                share: Math.round((100 * boxEl.getBoundingClientRect().height) / paneH),
                boxScrolls: boxEl.scrollHeight > boxEl.clientHeight + 1,
                boxMore: Math.round(boxEl.scrollHeight - boxEl.clientHeight),
              };
            });
            // The page no longer than its content: what a box scrolls out of view must not lengthen the page (a blank band below the
            // card), and the window wheeled to its end still shows the page down to its foot. Then Tab onto every control, the window
            // read after each, which must stay within the page's content.
            const page_ = await page.evaluate(() => {
              const main = document.querySelector("main");
              const content = Math.max(window.innerHeight, Math.ceil(main.getBoundingClientRect().bottom + window.scrollY));
              const length = document.documentElement.scrollHeight;
              window.scrollTo(0, length);
              const blank = Math.max(0, Math.round(window.innerHeight - main.getBoundingClientRect().bottom));
              window.scrollTo(0, 0);
              return { content, length, blank };
            });
            if (page_.length > page_.content + 1) report.problems.push(`the page is ${page_.length - page_.content} px longer than its content`);
            if (page_.blank > 1) report.problems.push(`wheeled to its end, the window shows ${page_.blank} px of blank page`);
            await page.getByRole("group", { name: "Kind of ask" }).getByRole("button").first().focus();
            let tabbed = 0;
            for (let i = 0; i < 80; i++) {
              await page.keyboard.press("Tab");
              const at = await page.evaluate((most) => {
                const el = document.activeElement;
                if (el === null || el.closest("main section") === null) return null;
                return { y: Math.round(window.scrollY), over: window.scrollY > most + 1, name: (el.getAttribute("aria-label") ?? el.textContent.trim()).slice(0, 30) };
              }, page_.content - height);
              if (at === null) break;
              tabbed++;
              if (at.over) report.problems.push(`Tab onto "${at.name}" scrolls the window to ${at.y}, past the page's content`);
            }
            report.tabbed = tabbed;
            await page.evaluate(() => window.scrollTo(0, 0));
            const reached = await page.evaluate(reach);
            report.problems.push(...reached.unreachable);
            // Each action twice, from where it is in view: nothing jumps.
            const jumps = [];
            if (what !== "the close confirmation") {
              const radio = () => box(page).locator("[data-decision='1'] input[type=radio]").first();
              const comment = () => box(page).locator(".markdown-field-input");
              const steps = [
                ["the first option", radio, async () => radio().click()],
                ["the first option again", radio, async () => radio().click()],
                ["the comment", comment, async () => typeMarkdown(comment(), "a")],
                ["the comment again", comment, async () => typeMarkdown(comment(), "ab")],
              ];
              for (const [name, target, step] of steps) {
                // Brought into view first, as a person scrolls to it: what is measured is the action alone.
                await target().scrollIntoViewIfNeeded();
                const before = await positions();
                await step();
                await frames(page);
                const after = await positions();
                const { most: _b, ...was } = before;
                const { most: _a, ...is } = after;
                if (JSON.stringify(was) !== JSON.stringify(is)) jumps.push(`${name}: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
              }
              // Next and Previous twice each: the window stays (the text goes back to its top by design, and the list scrolls only to show
              // the picked entry when it was out of its view).
              for (const name of ["Next ask", "Next ask", "Previous ask", "Previous ask"]) {
                await page.getByRole("button", { name }).scrollIntoViewIfNeeded();
                const before = await positions();
                await page.getByRole("button", { name }).click();
                await settle(page);
                const after = await positions();
                // A shorter entry makes the page shorter: the window then stands at its new end, which the browser does, not the page.
                // Only in one column, where the page follows the entry's height; at 1024 and wider the card fixes it.
              const clamped = width < 1024 && after.window === after.most && after.most < before.window;
                if (before.window !== after.window && !clamped) jumps.push(`${name}: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
                if (clamped) shortened++;
              }
            }
            // Close task's confirmation opened, from where Close task is in view: the window does not move (unless the page got shorter).
            if (what !== "the close confirmation") {
              const close = box(page).getByRole("button", { name: "Close task" });
              await close.scrollIntoViewIfNeeded();
              const before = await positions();
              await close.click();
              await frames(page);
              const after = await positions();
              // Only in one column, where the page follows the entry's height; at 1024 and wider the card fixes it.
              const clamped = width < 1024 && after.window === after.most && after.most < before.window;
              if (before.window !== after.window && !clamped) jumps.push(`Close task: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
              await page.keyboard.press("Escape");
            }
            report.problems.push(...jumps);
            if (report.problems.length > 0) unreachableAll.push(`${width}×${height} ${scheme}, ${what}: ${report.problems.join("; ")}`);
            sizes.push(`${width}×${height} ${scheme}, ${what}: pane header ${report.header} px, text ${report.text} px, box ${report.box} px (${report.share}% of the pane)${report.boxScrolls ? ` scrolling ${report.boxMore} px` : ""}, page ${page_.length}/${page_.content} px, ${reached.controls} controls reachable, ${report.tabbed} reached by Tab${report.problems.length ? `; PROBLEMS: ${report.problems.join("; ")}` : ""}`);
            await undo(page);
          }
        }
        await page.setViewportSize({ width: WIDTH, height: HEIGHT });
        // The header at each width, the sidebar open and collapsed: the count line on its own row when it does not fit beside the filter.
        for (const collapsed of [false, true]) {
          for (const width of [700, 760, 800, 820, 900, 1024, 1100, 1440]) {
            await page.setViewportSize({ width, height: HEIGHT });
            const undo = await asksMarks(undefined, longNames)(page, base + "/attention");
            if (collapsed) await page.getByRole("button", { name: "Collapse the sidebar" }).click();
            await frames(page);
            const problems = await page.evaluate(countsLine);
            const rows = await page.evaluate(() => {
              const r = document.querySelector("[data-field=counts]").getBoundingClientRect();
              return Math.round(r.height / parseFloat(getComputedStyle(document.querySelector("[data-field=counts]")).lineHeight));
            });
            headerReport.push(`${width} ${scheme}, sidebar ${collapsed ? "collapsed" : "open"}: count line on ${rows} row${rows === 1 ? "" : "s"}${problems.length ? `; PROBLEMS: ${problems.join("; ")}` : ""}`);
            headerProblems += problems.length;
            if (collapsed) await page.getByRole("button", { name: "Expand the sidebar" }).click();
            await undo(page);
          }
        }
        await page.setViewportSize({ width: WIDTH, height: HEIGHT });
        // The list's first lines, with the sample names and the long ones, at each width (18 rem below 1280, 23 rem from 1280, one
        // column below 1024), at rest, under the pointer and with the keyboard's focus on each entry.
        for (const width of [700, 960, 1024, 1100, 1279, 1280, 1440]) {
          for (const [names, change] of [["sample names", undefined], ["long names", longNames]]) {
            await page.setViewportSize({ width, height: HEIGHT });
            const undo = await asksMarks(undefined, change)(page, base + "/attention");
            const entries = page.locator("ol[aria-label='Asks waiting for you'] li > button");
            const problems = new Set(await page.evaluate(firstLines));
            for (let i = 0; i < (await entries.count()); i++) {
              await entries.nth(i).hover();
              for (const p of await page.evaluate(firstLines)) problems.add(`under the pointer: ${p}`);
              for (const low of await page.evaluate(lowContrast)) lows.push(`list ${width} ${names} ${scheme} (hover on entry ${i}): ${low}`);
              await entries.nth(i).focus();
              for (const p of await page.evaluate(firstLines)) problems.add(`with the focus: ${p}`);
              for (const low of await page.evaluate(lowContrast)) lows.push(`list ${width} ${names} ${scheme} (focus on entry ${i}): ${low}`);
            }
            const count = await entries.count();
            lineReport.push(`${width} ${scheme}, ${names}: ${count} entries${problems.size ? `; PROBLEMS: ${[...problems].join("; ")}` : ", each first line whole on one row"}`);
            if (problems.size) lineProblems += problems.size;
            await undo(page);
          }
        }
        await page.setViewportSize({ width: WIDTH, height: HEIGHT });
        await docsRowChecks(page, base, scheme);
      }
      underWay.what = "the Task page's priority list from the keyboard";
      if (measuring("task")) {
        // A list opened from the keyboard: each choice reached with the arrows shows its focus.
        await page.goto(base + `/tasks/${plan}`);
        await settle(page);
        await page.getByRole("button", { name: "Change the priority" }).focus();
        await page.keyboard.press("Enter");
        for (let i = 0; i < 5; i++) {
          const seen = await page.evaluate(() => {
            const el = document.activeElement;
            const style = getComputedStyle(el);
            return { name: el.textContent.trim(), role: el.getAttribute("role"), outline: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 };
          });
          focused++;
          if (seen.role !== "option" || !seen.outline) unfocused.push(`task-priority-${scheme}: "${seen.name}" (${seen.role}) shows no focus outline`);
          for (const low of await page.evaluate(lowContrast)) lows.push(`task-priority-${scheme} (focus on "${seen.name}"): ${low}`);
          await page.keyboard.press(i < 2 ? "ArrowUp" : "ArrowDown");
        }
        await page.keyboard.press("Escape");
      }
      await context.close();
      // The screen of a browser without the key.
      if (!pictured("locked")) continue;
      underWay.what = "the picture locked";
      if (scheme === "light") pictures++;
      const locked = await newContext(browser, { viewport: { width: WIDTH, height: HEIGHT }, colorScheme: scheme });
      const lockedPage = await locked.newPage();
      await lockedPage.goto(base + "/");
      await lockedPage.locator('[data-screen="locked"]').waitFor();
      await lockedPage.screenshot({ path: join(OUT, `locked-${scheme}.png`), fullPage: true });
      for (const low of await lockedPage.evaluate(lowContrast)) lows.push(`locked-${scheme}: ${low}`);
      await locked.close();
    }
    return { lows, problems, measured, fieldsMeasured, docsReport, pictures, hovered, focused, unfocused, sizes, unreachableAll, shortened, lineReport, headerReport, headerProblems, lineProblems, docReport, docProblems, editorLines };
  } finally {
    await cleanup();
  }
}

/** The report, from both schemes' results joined: it names only what this run measured, a full run every line, a run of some screens only theirs. */
function printReport({ lows, problems, measured, fieldsMeasured, docsReport, pictures, hovered, focused, unfocused, sizes, unreachableAll, shortened, lineReport, headerReport, headerProblems, lineProblems, docReport, docProblems, editorLines }) {
  const and = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
  if (CHOSEN !== null) console.log(`--screen ${CHOSEN.join(",")}: the pictures and the measures of ${and(CHOSEN)} only, nothing of the other screens.`);
  if (DOCS_ROW_ONLY) console.log("SAMEBOARD_SCREENSHOTS_ONLY=docs-row: Attention's docs row checks alone.");
  else if (ONLY !== undefined) console.log(`Pictures only (SAMEBOARD_SCREENSHOTS_ONLY): their contrast measured at rest, no other measure run${DOCS_CHECKS_ONLY ? " but the Docs screens' checks" : ""}.`);
  const named = [MEASURED.filter((m) => measuring(screenOf(m))).join(", "), measuring("settings") ? SETTINGS_MEASURED.join(", ") : "", measuring("docs") ? DOCS_MEASURED.join(", ") : ""].filter((w) => w !== "");
  if (named.length > 0) {
    console.log(`${measured} hover and focus states measured on the screens of ${and(named)}; ${fieldsMeasured} field values and placeholders.`);
  }
  if (measuring("docs") || DOCS_CHECKS_ONLY) console.log(`The editor with a long text typed:\n${editorLines.join("\n")}`);
  if (measuring("docs") || DOCS_CHECKS_ONLY) console.log(docsReport.length === 0 ? "Docs: every screen no taller than its content, the tree wholly in the window, Delete's popover in the window without moving it, at 1440x900, 1440x400, 1024x400, 960x400 and 700x400." : `Docs problems:\n${docsReport.join("\n")}`);
  // A full run heads the problems of all three "Projects and Settings", as it always has; a run of some screens names those that ran.
  const checked = [measuring("projects") ? "Projects" : "", measuring("settings") ? "Settings" : "", measuring("status") ? "Status" : ""].filter((w) => w !== "");
  if (problems.length > 0) console.log(`${CHOSEN === null ? "Projects and Settings" : and(checked)} problems:\n${problems.join("\n")}`);
  else {
    if (measuring("status")) console.log("Status: no sideways scroll, nothing out of its card, no jump when a lift is refused, the ring on Lift the hold.");
    if (measuring("projects")) console.log("Projects: no sideways scroll, nothing out of its card, menus inside the content, refusals moving nothing, focus where it should be.");
    if (measuring("settings")) console.log("Settings: no sideways scroll, nothing out of its panel, the bar's line across, rows stacked when narrow, no jump under the pinned bar, focus where it should be.");
  }
  console.log(`Pictures of ${pictures} screens, light and dark, in ${OUT}`);
  // Who was measured under the pointer and with the keyboard: the filled buttons (Board's New task dialog, Attention, Docs' Delete), the Task page's
  // columns and Attention's controls.
  const pointed = [measuring("board") || measuring("attention") || measuring("docs") ? "filled buttons" : "", measuring("task") ? "Task page" : "", measuring("attention") ? "Attention" : ""].filter((w) => w !== "");
  const walked = [measuring("task") ? "Task page" : "", measuring("attention") ? "Attention" : ""].filter((w) => w !== "");
  if (pointed.length > 0) {
    const under = `${hovered} ${and(pointed)}${pointed.at(-1) === "filled buttons" ? "" : " controls"} measured under the pointer`;
    console.log(walked.length > 0 ? `${under}; ${focused} ${and(walked)} controls reached with Tab.` : `${under}.`);
  }
  if (walked.length > 0) console.log(unfocused.length === 0 ? `Every ${and(walked)} control shows its keyboard focus.` : `Controls without a visible focus:\n${unfocused.join("\n")}`);
  if (measuring("attention")) {
    console.log(`Attention at several window sizes:\n${sizes.join("\n")}`);
    console.log(unreachableAll.length === 0 ? "Attention: every control of the box reachable at every size, and nothing jumps." : `Attention problems:\n${unreachableAll.join("\n")}`);
    console.log(`Attention: ${shortened} picks made the page shorter, the window standing at its new end.`);
    console.log(`Attention's list, first lines:\n${lineReport.join("\n")}`);
    console.log(`Attention's header, the count line:\n${headerReport.join("\n")}`);
    console.log(headerProblems === 0 ? "Attention's header: the count line never squeezed nor broken, at every width." : `Attention's header: ${headerProblems} problems in the count line.`);
    console.log(lineProblems === 0 ? "Attention's list: every first line whole, on one row, at every width." : `Attention's list: ${lineProblems} problems in the first lines.`);
  }
  if (measuring("attention") || DOCS_ROW_ONLY) {
    console.log(`Attention's docs row:\n${docReport.join("\n")}`);
    console.log(docProblems === 0 ? "Attention's docs row: the doc read is always in view in its row." : `Attention's docs row: ${docProblems} problems.`);
  }
  console.log(lows.length === 0 ? "Every text meets WCAG AA contrast." : `Texts below WCAG AA contrast:\n${lows.join("\n")}`);
}

/** Both schemes' results as one: the lists light's then dark's, as when one ran after the other; the counts added (pictures are counted by light's run). */
const joined = (light, dark) => Object.fromEntries(Object.entries(light).map(([key, value]) => [key, Array.isArray(value) ? [...value, ...dark[key]] : value + dark[key]]));

/** A home a scheme's process left behind (killed before its own cleanup): its daemon stopped, then the home removed. */
function removeHome(home) {
  if (home === null || !existsSync(home)) return;
  if (existsSync(join(home, "daemon.json"))) spawnSync(process.execPath, [CLI, "stop"], { env: { ...process.env, SAMEBOARD_HOME: home, SAMEBOARD_DAEMONS_DIR: join(home, "daemons") }, stdio: "ignore", timeout: 30_000 });
  rmSync(home, { recursive: true, force: true });
}

/**
 * The run: light and dark at the same time, each in a process of its own (`main`) with its own daemon and sample data, since several screens change
 * the data and undo it. What each prints during its run is held and printed when both are done, light's first, then the report.
 */
async function run() {
  const runs = ["light", "dark"].map((scheme) => {
    const child = fork(import.meta.filename, process.argv.slice(2), { silent: true });
    const one = { scheme, child, out: [], home: null, result: null };
    child.stdout.on("data", (d) => one.out.push(d));
    child.stderr.on("data", (d) => process.stderr.write(d));
    child.on("message", (m) => {
      if (m.home !== undefined) one.home = m.home;
      if (m.result !== undefined) one.result = m.result;
    });
    one.ended = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
    child.send({ scheme });
    return one;
  });
  // One that fails stops the other; Ctrl-C or a kill of the run stops both (each stops its daemon and removes its home).
  const stopAll = () => {
    for (const r of runs) if (r.child.exitCode === null && r.child.signalCode === null) r.child.kill("SIGTERM");
  };
  let interrupted = false;
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      interrupted = true;
      stopAll();
    });
  for (const r of runs) r.ended.then((code) => code !== 0 && stopAll());
  const codes = await Promise.all(runs.map((r) => r.ended));
  for (const r of runs) removeHome(r.home);
  if (interrupted || codes.some((code) => code !== 0) || runs.some((r) => r.result === null)) {
    for (const r of runs) if (r.out.length > 0) process.stdout.write(Buffer.concat(r.out));
    process.exit(interrupted ? 130 : 1);
  }
  for (const r of runs) process.stdout.write(Buffer.concat(r.out));
  printReport(joined(runs[0].result, runs[1].result));
}

if (process.send === undefined) run();
else
  process.once("message", ({ scheme }) =>
    main(scheme).then(
      // Ended once its printed lines have reached the parent, through a pipe written asynchronously.
      (result) => process.send({ result }, () => process.stdout.write("", () => process.exit(0))),
      (err) => {
        console.error(err);
        process.stdout.write("", () => process.exit(1));
      },
    ),
  );
