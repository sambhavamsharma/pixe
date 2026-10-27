import { describe, expect, it } from "vitest";

import { routesFromFiles } from "./routes";

const filesOf = (...paths: string[]) =>
  Object.fromEntries(paths.map((p) => [p, "export default function Page() {}"]));

describe("routesFromFiles", () => {
  it("maps page files to the URLs they are served at", () => {
    const routes = routesFromFiles(
      filesOf("app/page.tsx", "app/about/page.tsx", "app/pricing/page.tsx"),
    );
    expect(routes.map((r) => r.path)).toEqual(["/", "/about", "/pricing"]);
  });

  it("always lists home first, then the rest alphabetically", () => {
    const routes = routesFromFiles(
      filesOf("app/zebra/page.tsx", "app/about/page.tsx", "app/page.tsx"),
    );
    expect(routes.map((r) => r.path)).toEqual(["/", "/about", "/zebra"]);
  });

  /*
   * A route group is a directory whose name is parenthesised. It exists to
   * organise files and share a layout; it never appears in the URL, so
   * app/(marketing)/about/page.tsx is served at /about, not /(marketing)/about.
   */
  it("drops route groups from the path", () => {
    const routes = routesFromFiles(
      filesOf("app/(marketing)/about/page.tsx", "app/(shop)/page.tsx"),
    );
    expect(routes.map((r) => r.path)).toEqual(["/", "/about"]);
  });

  /*
   * Offering /blog/[slug] in a menu opens a 404 that reads as a broken build,
   * so a route we cannot construct a real URL for is left out entirely.
   */
  it("leaves out dynamic routes in all their spellings", () => {
    const routes = routesFromFiles(
      filesOf(
        "app/page.tsx",
        "app/blog/[slug]/page.tsx",
        "app/docs/[...path]/page.tsx",
        "app/shop/[[...filter]]/page.tsx",
      ),
    );
    expect(routes.map((r) => r.path)).toEqual(["/"]);
  });

  it("ignores files that are not pages", () => {
    const routes = routesFromFiles(
      filesOf("app/layout.tsx", "app/globals.css", "app/components/Hero.tsx"),
    );
    expect(routes).toEqual([]);
  });

  it("handles sandbox-absolute paths and backslashes", () => {
    const routes = routesFromFiles(
      filesOf("/home/user/app/page.tsx", "app\\contact\\page.tsx"),
    );
    expect(routes.map((r) => r.path)).toEqual(["/", "/contact"]);
  });

  it("does not list the same route twice when two files resolve to it", () => {
    const routes = routesFromFiles(
      filesOf("app/page.tsx", "/home/user/app/page.tsx"),
    );
    expect(routes).toHaveLength(1);
  });

  it("labels routes readably", () => {
    const routes = routesFromFiles(
      filesOf("app/page.tsx", "app/our-team/page.tsx", "app/blog/latest/page.tsx"),
    );
    expect(routes.map((r) => r.label)).toEqual(["Home", "Blog / Latest", "Our Team"]);
  });
});
