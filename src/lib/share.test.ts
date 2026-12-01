import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { lanAddresses, parseTunnelUrl, startTunnel, stopTunnel, tunnelFor } from "./share";

describe("lanAddresses", () => {
  it("offers only private IPv4 addresses a nearby device can reach", () => {
    const ifaces = {
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      wifi: [
        { address: "192.168.1.3", family: "IPv4", internal: false },
        { address: "fe80::1", family: "IPv6", internal: false },
      ],
      vpn: [{ address: "10.8.0.2", family: "IPv4", internal: false }],
      public: [{ address: "203.0.113.7", family: "IPv4", internal: false }],
    } as unknown as NodeJS.Dict<os.NetworkInterfaceInfo[]>;
    expect(lanAddresses(ifaces)).toEqual(["192.168.1.3", "10.8.0.2"]);
  });
});

describe("parseTunnelUrl", () => {
  it("finds the link in cloudflared's banner", () => {
    const line = "2026-11-21T10:00:00Z INF |  https://quiet-river-1234.trycloudflare.com                    |";
    expect(parseTunnelUrl(line)).toBe("https://quiet-river-1234.trycloudflare.com");
  });
  it("ignores everything else", () => {
    expect(parseTunnelUrl("INF Starting tunnel tunnelID=abc")).toBeNull();
    expect(parseTunnelUrl("https://example.com")).toBeNull();
  });
});

/*
 * The whole tunnel lifecycle, with a stand-in for cloudflared that prints its
 * banner the way the real one does and then stays up.
 */
describe("startTunnel", () => {
  const fake = path.join(os.tmpdir(), `pixe-fake-cloudflared-${process.pid}.js`);
  // One statement per line, joined with the OS line ending - no escape
  // sequences to survive a round trip.
  fs.writeFileSync(
    fake,
    [
      'const port = process.argv[process.argv.indexOf("--url") + 1].split(":").pop();',
      'console.error("INF Requesting new quick Tunnel on trycloudflare.com...");',
      'setTimeout(() => console.error("INF |  https://fake-" + port + ".trycloudflare.com  |"), 50);',
      "setInterval(() => {}, 1000);",
    ].join(os.EOL),
  );
  afterEach(() => {
    stopTunnel("p1");
    stopTunnel("p2");
  });

  it("opens a link, reports it, reuses it, and stops it", async () => {
    const url = await startTunnel("p1", 3117, process.execPath, [fake]);
    expect(url).toBe("https://fake-3117.trycloudflare.com");
    expect(tunnelFor("p1")?.url).toBe(url);

    // Asked again for the same site: the same link, not a second address.
    expect(await startTunnel("p1", 3117, process.execPath, [fake])).toBe(url);

    expect(stopTunnel("p1")).toBe(true);
    expect(tunnelFor("p1")).toBeNull();
  });

  it("explains a missing cloudflared instead of failing silently", async () => {
    await expect(startTunnel("p2", 3117, null)).rejects.toThrow(/not installed/);
  });

  it("reports a tunnel that dies before giving a link", async () => {
    const dying = path.join(os.tmpdir(), `pixe-dying-cloudflared-${process.pid}.js`);
    fs.writeFileSync(dying, 'console.error("ERR failed to connect"); process.exit(1);');
    await expect(startTunnel("p2", 3117, process.execPath, [dying])).rejects.toThrow(/stopped before the link was ready/);
    expect(tunnelFor("p2")).toBeNull();
  });
});
