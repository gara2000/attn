import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSwitch, type Switch } from "./switch.js";

let daemon: Switch;
test.beforeAll(async () => {
  daemon = await startSwitch();
});
test.afterAll(() => daemon.stop());

test("a doc written in the page is a doc for the CLI, and the page follows a doc written from the CLI", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const { url, sw } = daemon;
  sw("project", "add", "demo");

  await page.goto(`${url}/docs?project=demo`);
  await expect(page.getByText("No project docs yet.")).toBeVisible();

  // Write one in the page, through New doc, with a look at the preview first.
  await page.getByRole("link", { name: "New doc" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Notes");
  await page.getByRole("textbox", { name: "Text (Markdown)" }).fill("Some **notes**.\n\n```\nA ──▶ B\n      │\n      ▼\n      C\n```");
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.locator("[data-preview] strong")).toHaveText("notes");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Notes" })).toBeVisible();
  await expect(page.locator(".markdown pre")).toHaveText("A ──▶ B\n      │\n      ▼\n      C");

  // The CLI sees it, as the developer wrote it.
  expect(sw("doc", "list", "--project", "demo")).toMatch(/^1\s+Notes\s+demo\s/m);
  expect(sw("doc", "show", "1")).toContain("last written by developer");

  // A doc written from the CLI appears in the list by itself.
  await page.getByRole("link", { name: "← Docs of demo" }).click();
  await expect(page.locator("[data-doc]")).toHaveCount(1);
  const dir = mkdtempSync(join(tmpdir(), "switch-e2e-doc-"));
  try {
    writeFileSync(join(dir, "roadmap.md"), "# Roadmap\n\nFirst A, then B.");
    sw("doc", "add", "--project", "demo", "--title", "Roadmap", "--file", join(dir, "roadmap.md"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  await expect(page.locator("[data-doc] a")).toHaveText(["Roadmap", "Notes"], { timeout: 5_000 });
  expect(problems).toEqual([]);
});
