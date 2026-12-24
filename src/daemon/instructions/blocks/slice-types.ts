import { HUMAN_TYPE_LINE, HUMAN_TYPES, SLICE_TYPES } from "../../../core/task-types.js";

/**
 * The types a slice or a follow-up task can have, as the blocks that list them write them:
 * the agents' slice types, then the developer's own with what it is (slice H of human-tasks#362).
 * Not a block: the text inside one.
 */
export const sliceTypeList = (): string =>
  `${SLICE_TYPES.map((t) => `\`${t.name}\``).join(", ")}; or ${HUMAN_TYPES.map((n) => `\`${n}\``).join(", ")}: ${HUMAN_TYPE_LINE}`;
