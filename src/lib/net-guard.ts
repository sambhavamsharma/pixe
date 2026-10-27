import dns from "node:dns/promises";
import net from "node:net";

/**
 * Shared SSRF guard for every route that fetches a URL supplied by the
 * caller - the web page connector and the model-provider "test connection"
 * probe both hand a server-side `fetch` a URL nobody but the caller chose.
 * Without this, either one is a way to make the server reach 127.0.0.1, the
 * Docker gateway, or a cloud metadata endpoint on the caller's behalf.
 */

/** Anything that is not a public address. */
export function isPrivateAddress(ip: string): boolean {
  const version = net.isIP(ip);

  if (version === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local, incl. cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // carrier NAT
    if (a >= 224) return true; // multicast and reserved
    return false;
  }

  if (version === 6) {
    const v = ip.toLowerCase();
    if (v === "::" || v === "::1") return true;
    if (v.startsWith("fe80")) return true; // link-local
    if (/^f[cd]/.test(v)) return true; // unique local
    // ::ffff:127.0.0.1 and friends
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return false;
  }

  return true;
}

/** Rejects anything that is not a public http(s) URL. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("That does not look like a URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http:// and https:// links can be fetched.");
  }

  // Every address the host resolves to must be public, not just the first.
  const addresses = await dns.lookup(url.hostname, { all: true }).catch(() => {
    throw new Error(`Could not resolve ${url.hostname}.`);
  });

  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error("That address is not reachable from here.");
  }

  return url;
}
