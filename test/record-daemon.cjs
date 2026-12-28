// Loaded (NODE_OPTIONS) into every node process a test starts. A `cli.js daemon` records its pid before it does
// anything else, so the test's end can stop it (setup.ts), whoever started it and however.
const { basename, join } = require("node:path");

const records = process.env.SAMEBOARD_TEST_DAEMONS;
if (records && process.argv[2] === "daemon" && basename(process.argv[1] ?? "") === "cli.js") {
  require("node:fs").writeFileSync(join(records, String(process.pid)), "");
}
