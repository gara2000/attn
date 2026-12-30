// The two custom types the tests of slice B use (ADR 0016): `reviewer`, a doc type as in
// the guide's "Types of your own" (docs/guide/types.md), and `releaser`, a pull request type whose second phase
// has two lines. Their assembled text is pinned in test/fixtures/instructions/.
import type { DatabaseSync } from "node:sqlite";
import { addCustomType, type CustomType, type CustomTypeInput } from "../src/core/custom-types.js";

export const REVIEWER: CustomTypeInput = {
  icon: "\u{1F50E}",
  summary: "Reviews a pull request",
  handsBack: "doc",
  docTitle: "Review",
  // As `echo … > file` writes them: a newline at the end.
  opening: "You review a pull request and change no code.\n",
  phases: [
    { title: "Read the change", text: "Read the diff of the pull request the task names.\n" },
    { title: "Write the review", text: "Write the review in a doc titled Review.\n" },
  ],
};

export const RELEASER: CustomTypeInput = {
  summary: "Prepares a release",
  handsBack: "pull-request",
  opening: "You prepare a release.\n",
  phases: [
    { title: "Bump the version", text: "Raise the version in package.json.\n" },
    { title: "Write the changelog", text: "Add the release's entry to CHANGELOG.md.\nKeep the newest release first.\n" },
  ],
};

export function addReviewer(db: DatabaseSync): CustomType {
  return addCustomType(db, "reviewer", REVIEWER);
}

export function addReleaser(db: DatabaseSync): CustomType {
  return addCustomType(db, "releaser", RELEASER);
}

/** A sample as the store would give it, without a store: for the instruction text alone. */
export function asStored(name: string, input: CustomTypeInput): CustomType {
  return {
    name,
    icon: input.icon ?? "\u{1F9E9}",
    summary: input.summary,
    handsBack: input.handsBack as CustomType["handsBack"],
    docTitle: input.docTitle ?? null,
    opening: input.opening ?? "",
    phases: input.phases,
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
  };
}
