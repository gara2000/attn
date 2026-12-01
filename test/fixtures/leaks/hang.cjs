// Loaded into a daemon that must never come up: it stays before its first line.
if (process.argv[2] === "daemon") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
