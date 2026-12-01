import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

import { childEnv } from "@/lib/child-env";

/**
 * Sharing a built site's preview with someone else.
 *
 * Pixe runs on this machine, so "a link someone else can open" has only two
 * honest meanings, and this offers both:
 *
 *  - On your network. Off by default: previews listen on 127.0.0.1. With
 *    PIXE_PREVIEW_HOST=0.0.0.0 they listen on every interface, and a phone or
 *    laptop on the same Wi-Fi can open http://<this machine>:<port>. This only
 *    says which address.
 *
 *  - Anyone with the link, through a Cloudflare quick tunnel: free, no
 *    account, an https://*.trycloudflare.com address that forwards to the
 *    preview until it is stopped. Needs `cloudflared` installed; Pixe never
 *    downloads it. Started only on an explicit request, because it puts the
 *    site - and any data its backend holds - on the public internet.
 *
 * Tunnels live in this process and end with it. They are not persisted: a
 * public link that silently outlived the session that made it would be the
 * wrong default.
 */

/** IPv4 addresses on private networks, i.e. the ones a nearby device can reach. */
export function lanAddresses(interfaces = os.networkInterfaces()): string[] {
  const out: string[] = [];
  for (const list of Object.values(interfaces)) {
    for (const addr of list ?? []) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      const [a, b] = addr.address.split(".").map(Number);
      const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
      if (isPrivate) out.push(addr.address);
    }
  }
  return [...new Set(out)];
}

/** The public URL cloudflared prints once the tunnel is up, if this line has it. */
export function parseTunnelUrl(line: string): string | null {
  return /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(line)?.[0] ?? null;
}

/** The cloudflared to run: PIXE_CLOUDFLARED, else one on PATH, else none. */
export function findCloudflared(): string | null {
  const configured = process.env.PIXE_CLOUDFLARED?.trim();
  if (configured) return configured;
  const probe = spawnSync(process.platform === "win32" ? "where" : "which", ["cloudflared"], {
    encoding: "utf8",
    env: childEnv(),
  });
  if (probe.status === 0) {
    const found = probe.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (found) return found;
  }
  /*
   * Where Cloudflare's Windows installer puts it. Installing with the winget
   * command the Share menu suggests updates PATH only for new processes, so a
   * running Pixe would keep saying "not installed" until it was restarted.
   */
  if (process.platform === "win32") {
    for (const dir of [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]) {
      const candidate = dir ? `${dir}\\cloudflared\\cloudflared.exe` : "";
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

interface Tunnel {
  url: string;
  port: number;
  process: ChildProcess;
  startedAt: number;
}

const g = globalThis as unknown as { __pixeTunnels?: Map<string, Tunnel> };
g.__pixeTunnels ??= new Map();
const tunnels = g.__pixeTunnels;

export function tunnelFor(projectId: string): { url: string; startedAt: number } | null {
  const t = tunnels.get(projectId);
  if (!t || t.process.exitCode !== null || t.process.killed) {
    tunnels.delete(projectId);
    return null;
  }
  return { url: t.url, startedAt: t.startedAt };
}

const START_TIMEOUT_MS = 45_000;

/**
 * Opens a public tunnel to a preview port and resolves with its URL.
 *
 * Reuses a live tunnel for the same project and port rather than opening a
 * second address for the same site.
 */
export function startTunnel(
  projectId: string,
  port: number,
  binary = findCloudflared(),
  /** Arguments before cloudflared's own - lets a test run a stand-in through node. */
  prefix: string[] = [],
): Promise<string> {
  const existing = tunnels.get(projectId);
  if (existing && existing.port === port && tunnelFor(projectId)) return Promise.resolve(existing.url);
  if (existing) stopTunnel(projectId);

  if (!binary) {
    return Promise.reject(
      new Error("cloudflared is not installed. Install it (free, no account) to share outside your network."),
    );
  }

  return new Promise((resolve, reject) => {
    const child = spawn(binary, [...prefix, "tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], {
      // Never Pixe's own environment: no keys, no database URL (child-env.ts).
      env: childEnv(),
      windowsHide: true,
    });

    let settled = false;
    const finish = (err: Error | null, url?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        child.kill();
        reject(err);
      } else {
        tunnels.set(projectId, { url: url!, port, process: child, startedAt: Date.now() });
        resolve(url!);
      }
    };

    // cloudflared announces the address on stderr; read both to be safe.
    let tail = "";
    const onData = (chunk: Buffer) => {
      const text = chunk.toString();
      tail = (tail + text).slice(-2000);
      const url = parseTunnelUrl(text);
      if (url) finish(null, url);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (e) => finish(new Error(`Could not start cloudflared: ${e.message}`)));
    child.on("exit", (code) => {
      if (!settled) finish(new Error(`cloudflared stopped before the link was ready (exit ${code}). ${tail.slice(-300)}`));
      tunnels.delete(projectId);
    });

    const timer = setTimeout(
      () => finish(new Error("cloudflared did not produce a link within 45 seconds.")),
      START_TIMEOUT_MS,
    );
  });
}

export function stopTunnel(projectId: string): boolean {
  const t = tunnels.get(projectId);
  if (!t) return false;
  tunnels.delete(projectId);
  t.process.kill();
  return true;
}
