/**
 * The routes a generated App Router site actually serves, read from the files
 * it is made of.
 *
 * Derived rather than stored: it needs no migration, and it works for every
 * project already built - a fragment saved months ago lists its pages the
 * same way a fresh one does.
 *
 * The verification step in src/agent/run-website-task.ts computes something
 * similar by shelling out to `find` inside the sandbox. That one checks routes
 * during a build and this one labels them in the preview afterwards, so they
 * stay separate; this version additionally understands route groups, which a
 * build check does not need to.
 */

const PAGE_FILE = /(?:^|\/)app\/(.*\/)?page\.tsx$/;

/** A path segment that exists for organisation and never appears in the URL. */
const ROUTE_GROUP = /^\(.+\)$/;

/** A segment the URL cannot be guessed for - [id], [...slug], [[...slug]]. */
const DYNAMIC = /^\[.*\]$/;

export interface SiteRoute {
  /** The URL path, always starting with "/". */
  path: string;
  /** A short human label for a menu - "Home", "About", "Blog / Latest". */
  label: string;
}

function labelFor(routePath: string): string {
  if (routePath === "/") return "Home";
  return routePath
    .slice(1)
    .split("/")
    .map((segment) =>
      segment
        .replace(/[-_]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase()),
    )
    .join(" / ");
}

/**
 * Every static route in a set of generated files, "/" first and the rest
 * alphabetical.
 *
 * Dynamic routes are left out on purpose: /blog/[slug] is not a URL, and
 * offering it in a menu would open a 404 that looks like a broken build.
 */
export function routesFromFiles(files: Record<string, string>): SiteRoute[] {
  const paths = new Set<string>();

  for (const rawFile of Object.keys(files)) {
    const file = rawFile.replace(/\\/g, "/").replace(/^\/?home\/user\//, "");
    const match = PAGE_FILE.exec(file);
    if (!match) continue;

    const segments = (match[1] ?? "")
      .split("/")
      .filter(Boolean)
      // Route groups organise the filesystem and are absent from the URL, so
      // app/(marketing)/about/page.tsx is served at /about.
      .filter((segment) => !ROUTE_GROUP.test(segment));

    if (segments.some((segment) => DYNAMIC.test(segment))) continue;

    paths.add(segments.length ? `/${segments.join("/")}` : "/");
  }

  const sorted = [...paths].sort((a, b) => {
    if (a === "/") return -1;
    if (b === "/") return 1;
    return a.localeCompare(b);
  });

  return sorted.map((path) => ({ path, label: labelFor(path) }));
}
