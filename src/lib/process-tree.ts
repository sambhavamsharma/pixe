import { spawnSync } from "node:child_process";

/**
 * Stopping a process Pixe started, and everything it started.
 *
 * Every long-running command goes through bash, and on Windows that is a
 * chain: Git's bash.exe launcher -> MSYS bash -> the npm shell script's bash
 * -> npm's node -> cmd.exe -> the real server. `taskkill /T` on the launcher
 * was the whole cleanup, and it stopped only the launcher's direct children;
 * the export check left `next start` serving after every run. So the tree is
 * listed in full first - while every link in it is still alive - and each
 * process is stopped by its own pid, together with whatever still listens on
 * the port the server was given.
 */

export interface ProcessRow {
  pid: number;
  ppid: number;
  /** Start time, ms since epoch, where the platform reports it. */
  created?: number;
}

/** PIDs listening on a TCP port, so a server can be found by the port it was given. */
export function listenersOnPort(port: number): number[] {
  const pids = new Set<number>();
  try {
    if (process.platform === "win32") {
      const out = spawnSync("netstat", ["-ano"], { encoding: "utf8", windowsHide: true }).stdout ?? "";
      for (const line of out.split("\n")) {
        if (!line.includes("LISTENING")) continue;
        if (!new RegExp(`[:.]${port}\\s`).test(line)) continue;
        const pid = Number(line.trim().split(/\s+/).pop());
        if (Number.isInteger(pid) && pid > 0) pids.add(pid);
      }
    } else {
      const out = spawnSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).stdout ?? "";
      for (const line of out.split("\n")) {
        const pid = Number(line.trim());
        if (Number.isInteger(pid) && pid > 0) pids.add(pid);
      }
    }
  } catch {
    // Nothing to enumerate with.
  }
  return [...pids];
}

const WINDOWS_TABLE =
  'Get-CimInstance Win32_Process | ForEach-Object { "{0} {1} {2}" -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }';

/** Every process on the machine with its parent; empty when that cannot be read. */
export function processTable(): ProcessRow[] {
  try {
    const out =
      process.platform === "win32"
        ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_TABLE], {
            encoding: "utf8",
            windowsHide: true,
            timeout: 30_000,
          }).stdout
        : spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 30_000 }).stdout;
    const rows: ProcessRow[] = [];
    for (const line of (out ?? "").split("\n")) {
      const [pid, ppid, created] = line.trim().split(/\s+/).map(Number);
      if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
      rows.push({ pid, ppid, created: Number.isFinite(created) ? created : undefined });
    }
    return rows;
  } catch {
    return [];
  }
}

/**
 * The descendants of root, from a process table.
 *
 * Windows reuses pids quickly, and a process keeps its parent's pid after the
 * parent has gone - so "ppid = X" alone does not make a process X's child. A
 * link is followed only when it can be shown to be real:
 *   - the parent is alive (in the table). The children of a dead pid are
 *     orphans of *some* process that had that number, which may be anyone's:
 *     an `npm run dev` whose terminal was closed matches any later process
 *     that happens to get its old parent's pid;
 *   - the child started after the parent, where the platform reports start
 *     times (Windows). A child with no start time is not followed there.
 */
export function descendantsOf(root: number, table: ProcessRow[]): number[] {
  const byPid = new Map(table.map((r) => [r.pid, r]));
  const timed = table.some((r) => r.created !== undefined);
  const found = new Set<number>();
  const queue = [root];
  while (queue.length) {
    const parent = byPid.get(queue.shift()!);
    if (!parent) continue;
    for (const row of table) {
      if (row.ppid !== parent.pid || row.pid === root || found.has(row.pid)) continue;
      if (timed && (parent.created === undefined || row.created === undefined || row.created < parent.created)) continue;
      found.add(row.pid);
      queue.push(row.pid);
    }
  }
  return [...found];
}

/**
 * Stops pid and every process under it, and anything listening on port.
 *
 * Only processes shown to be descendants are stopped (see descendantsOf). A
 * pid that has already exited is skipped, not walked: its number may belong
 * to someone else by now. Without a process table only the given pid and the
 * port's listeners are stopped. Never stops Pixe itself, whatever it is handed.
 */
export function killProcessTree(pid: number | undefined, opts: { port?: number } = {}): void {
  const roots = new Set<number>();
  if (pid) roots.add(pid);
  if (opts.port) for (const p of listenersOnPort(opts.port)) roots.add(p);
  roots.delete(process.pid);
  if (!roots.size) return;

  const table = processTable();
  const alive = new Set(table.map((r) => r.pid));
  const targets = new Set<number>();
  for (const root of roots) {
    if (table.length && !alive.has(root)) continue;
    targets.add(root);
    for (const d of descendantsOf(root, table)) targets.add(d);
  }
  targets.delete(process.pid);
  if (!targets.size) return;

  if (process.platform === "win32") {
    // No /T: taskkill's own walk follows recycled parent pids unchecked.
    const args = ["/F", ...[...targets].flatMap((p) => ["/PID", String(p)])];
    try {
      spawnSync("taskkill", args, { windowsHide: true, timeout: 30_000 });
    } catch {
      // Already gone.
    }
    return;
  }
  for (const p of targets) {
    try {
      process.kill(p, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}
