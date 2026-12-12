import type { Block } from "../assemble.js";

// A lead's wait for its slices: the ask of kind `waiting`, which attn answers itself (ADR 0010, decision 10).
export const WAIT_FOR_SLICES: Block = {
  name: "wait-for-slices",
  text: () =>
    "**Wait for the slices.** Bring the Brief's `In flight` up to date with `doc_edit`, then end your turn with `ask`, `kind` `waiting`, saying in a line which slices you wait for. It is not for the developer: it is in no queue and notifies nobody. Attn answers it itself only when something needs you: a slice's agent asks and its ask is still with you, a slice fails and is still Failed, a slice is merged or closed as Done and that leaves a Backlog slice of yours with every dependency Done, a slice is dropped and a Backlog slice of yours depends on it, or the last of your open slices is merged, closed or dropped; it answers under a first line saying the answer is automatic, with each event since your last turn, in order, those that did not wake you included (an ask answered meanwhile, a failure retried, a merge that unblocks nothing): the slice, what happened, and for an ask its kind and its text. Until you answer a slice's ask or pass it on, the developer is not asked. The developer can answer your `waiting` ask too: do what they say, then wait again.",
};
