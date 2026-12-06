import type { Block } from "../assemble.js";

// A lead's wait for its slices: the ask of kind `waiting`, which Switch answers itself (ADR 0010, decision 10).
export const WAIT_FOR_SLICES: Block = {
  name: "wait-for-slices",
  text: () =>
    "**Wait for the slices.** End your turn with `ask`, `kind` `waiting`, saying in a line which slices you wait for. It is not for the developer: it is in no queue and notifies nobody. Switch answers it itself when a slice's agent asks, or a slice is merged, fails, or is closed or dropped by the developer, under a first line saying the answer is automatic, with each event since your last turn, in order: the slice, what happened, and for an ask its kind and its text. Until you answer a slice's ask or pass it on, the developer is not asked. The developer can answer your `waiting` ask too: do what they say, then wait again.",
};
