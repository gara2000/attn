// The one place that reads the system's table of processes: a process's owner, start time and command line, and whether it is a zombie.
// Never `ps`: on macOS it is setuid, which the sandbox of a confined agent refuses to run (business#184).
// Linux: /proc, read here. macOS: the kernel's sysctl tables (kern.proc.pid, kern.procargs2), read by the
// system's perl, which is not setuid and is let through by the sandbox with nothing added.
// test/daemon-guard.mjs imports this file through test/daemons.ts with plain node: only syntax node can strip,
// and no import of another file of the repository.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export interface ProcessInfo {
  /** Its effective user id. */
  uid: number;
  /** When it started, ISO, to the second: with the pid, what tells it from a later process given the same pid. */
  startedAt: string;
  /** Its arguments, joined by spaces; empty when the system does not show them (another user's process). */
  command: string;
}

/** A process's owner, start time and command line; undefined when there is no such process. Throws when the table cannot be read. */
export function processInfo(pid: number): ProcessInfo | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (process.platform === "linux") return fromProc(pid);
  if (process.platform === "darwin") return fromSysctl(pid);
  throw new Error(`cannot look at running processes: not supported on ${process.platform}`);
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

// Linux: what `ps` itself reads. The start time is in clock ticks since boot (USER_HZ, 100 on every architecture).
let bootTime: number | undefined;
function fromProc(pid: number): ProcessInfo | undefined {
  let stat: string, status: string, cmdline: string;
  try {
    bootTime ??= Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))![1]);
  } catch (err) {
    throw new Error(`cannot look at running processes: ${(err as Error).message}`);
  }
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    status = readFileSync(`/proc/${pid}/status`, "utf8");
    cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ESRCH") return undefined;
    throw new Error(`cannot look at running processes: ${(err as Error).message}`);
  }
  // The fields after the command's name, which is in parentheses and may hold anything: the 22nd is the start time.
  const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
  const uid = /^Uid:\s+\d+\s+(\d+)/m.exec(status);
  if (uid === null || !Number.isFinite(ticks)) return undefined;
  return { uid: Number(uid[1]), startedAt: iso(Math.floor(bootTime + ticks / 100)), command: cmdline.split("\0").filter(Boolean).join(" ") };
}

/**
 * Whether `pid` is a zombie: ended, but not yet reaped by its parent, so that `kill(pid, 0)` still
 * reaches it. Linux only, from /proc (task 405: a daemon reparented to a PID 1 that never reaps, in a
 * container without an init); false elsewhere (macOS's launchd reaps), and when it cannot be read.
 */
export function isZombie(pid: number): boolean {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The state is the field right after the command's name, which is in parentheses and may hold anything.
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) === "Z";
  } catch {
    return false;
  }
}

// macOS: sysctl(2) is system call 202. kern.proc.pid (1, 14, 1, pid) gives a struct kinfo_proc of 648 bytes:
// its start time (a timeval) at offset 0, the pid at 40, the effective uid (kp_eproc.e_ucred.cr_uid) at 420.
// kern.procargs2 (1, 49, pid) gives argc, the executable's path, then the arguments, each ended by a NUL.
// Prints the uid, the start time in seconds and the arguments, separated by NULs; exits 3 when there is no such process.
const SYSCTL = String.raw`
my $pid = $ARGV[0];
my $buf = "\0" x 648; my $len = pack("Q", 648);
syscall(202, pack("i4", 1, 14, 1, $pid), 4, $buf, $len, 0, 0) == 0 or die "sysctl kern.proc.pid: $!\n";
exit 3 if unpack("Q", $len) < 648 || unpack("l", substr($buf, 40, 4)) != $pid;
my @out = (unpack("L", substr($buf, 420, 4)), unpack("q", substr($buf, 0, 8)));
my $size = 1 << 20; my $args = "\0" x $size; $len = pack("Q", $size);
if (syscall(202, pack("i3", 1, 49, $pid), 3, $args, $len, 0, 0) == 0) {
  my $argc = unpack("l", $args);
  my @parts = split /\0+/, substr($args, 4, unpack("Q", $len) - 4);
  push @out, grep { defined } @parts[1 .. $argc];
}
print join("\0", @out);
`;

function fromSysctl(pid: number): ProcessInfo | undefined {
  let out: string;
  try {
    out = execFileSync("/usr/bin/perl", ["-e", SYSCTL, String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 << 20 });
  } catch (err) {
    if ((err as { status?: unknown }).status === 3) return undefined;
    const stderr = String((err as { stderr?: unknown }).stderr ?? "").trim();
    throw new Error(`cannot look at running processes: ${stderr || (err as Error).message}`);
  }
  const [uid, seconds, ...args] = out.split("\0");
  if (!/^\d+$/.test(uid ?? "") || !/^\d+$/.test(seconds ?? "")) throw new Error(`cannot look at running processes: perl printed "${out.slice(0, 80)}"`);
  return { uid: Number(uid), startedAt: iso(Number(seconds)), command: args.join(" ") };
}

// How much later than a daemon's file says the daemon was there its process may seem to have
// started: the clock may have been set since (on Linux a start time is worked out from it).
const DAEMON_TOLERANCE_MS = 60_000;

/**
 * Whether the live process `pid` can be the daemon that left a file saying it was there at
 * `since` (milliseconds): it is this user's, and started no later. A pid given away after a
 * daemon died goes to a process started since. With no `since` (NaN) only the owner is
 * checked; when the table of processes cannot be read, the file is believed.
 */
export function isDaemonProcess(pid: number, since: number, look = processInfo): boolean {
  let found: ProcessInfo | undefined;
  try {
    found = look(pid);
  } catch {
    return true;
  }
  if (found === undefined || found.uid !== process.getuid?.()) return false;
  return !(Date.parse(found.startedAt) > since + DAEMON_TOLERANCE_MS);
}
