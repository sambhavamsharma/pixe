/**
 * The environment a process Pixe starts on someone else's behalf gets.
 *
 * Sandbox commands, preview dev servers, a repository's own test scripts, the
 * verification build and the export check all used to be spawned with
 * `process.env` - Pixe's own environment, including its DATABASE_URL and
 * every API key and token in it. Two consequences, both found the hard way:
 *
 *   - A generated app's `prisma db push` reads DATABASE_URL from the process
 *     environment before its own .env, so it ran against Pixe's database and
 *     dropped Pixe's tables to make room for the app's.
 *   - Any script in a generated app or a cloned repository could read Pixe's
 *     provider keys, GitHub token and Vercel token, and send them anywhere.
 *
 * So children get Pixe's environment minus anything that is Pixe's own
 * configuration or a credential. They keep what tools need to run at all
 * (PATH, the Windows system variables, npm's cache settings).
 */

const STRIP = [
  /^DATABASE_URL$/i,
  /^NODE_ENV$/,
  /^NEXT_PUBLIC_/,
  /^NEXT_RUNTIME$/,
  /^__NEXT/,
  /^NEXT_PRIVATE_/,
  /*
   * `next dev --turbopack` (how Pixe runs) sets TURBOPACK=1 for its own
   * process, and every preview inherited it - so a generated site's plain
   * `next dev` came up under Turbopack too. Turbopack does not follow the
   * workspace's node_modules junction to the template and panics with "Next.js
   * package not found" before serving anything; the same workspace under
   * webpack is ready in seconds. The preview, the verification build and the
   * export all use webpack, as the person downloading the site would.
   */
  /^TURBOPACK/,
  /^(MODEL|REASONING|CODING|UTILITY|VISION)_/,
  /^(OPENROUTER|OPENAI|ANTHROPIC|OLLAMA|FOUNDRY|E2B|INNGEST|CLERK|VERCEL|GITHUB|TWENTYFIRST|UNSPLASH)_/,
  /^(AGENT|ENABLE|SANDBOX|PROVIDER|VISUAL|REPAIR|MAX|PIXE|FREE|PRO)_/,
  /^SESSION_SECRET$/,
  // Anything that looks like a credential, whatever it is called.
  /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)S?$/i,
  /^(KEY|TOKEN|SECRET|PASSWORD)_/i,
];

/** Names that look like credentials but are needed by tools and hold none. */
const KEEP = new Set(["PATH", "Path", "PATHEXT", "COMSPEC", "ComSpec", "SystemRoot", "SYSTEMROOT", "windir"]);

/**
 * Whether a child process failed to start at all, rather than ran and failed.
 *
 * Windows reports STATUS_DLL_INIT_FAILED (0xC0000142) when it cannot create a
 * process - typically when the desktop heap is exhausted after many console
 * processes. Seen during a long verification run: every bash spawn failed
 * this way for minutes. Nothing ran, so nothing was produced, and retrying is
 * safe; treating it as the command's verdict is not.
 */
export const STATUS_DLL_INIT_FAILED = 0xc0000142;

export function failedToStart(exitCode: number | null | undefined, stdout: string, stderr: string): boolean {
  if (exitCode === null || exitCode === undefined) return false;
  const code = exitCode < 0 ? exitCode + 0x1_0000_0000 : exitCode;
  return code === STATUS_DLL_INIT_FAILED && !stdout.trim() && !stderr.trim();
}

/** Attempts and the pause before each retry, for a process that failed to start. */
export const SPAWN_RETRY_DELAYS_MS = [1_000, 3_000, 8_000];

export function childEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  // A plain record: NODE_ENV is deliberately absent, which ProcessEnv's typing forbids.
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (!KEEP.has(key) && STRIP.some((re) => re.test(key))) continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
  return out as NodeJS.ProcessEnv;
}
