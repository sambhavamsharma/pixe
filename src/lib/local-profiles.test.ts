import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { useTempDatabase } from "@/test/helpers";

/*
 * Local profiles through the real router and the real currentUserId(): who
 * you are follows the profile cookie, and each profile sees only its own
 * projects. The cookie jar stands in for Next's request context.
 */
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
  }),
}));

process.env.NEXT_PUBLIC_PIXE_AUTH = "local";
process.env.PIXE_LOCAL_USER_ID = "user_existing_owner";

let prisma: typeof import("@/lib/db").default;
let currentUserId: typeof import("@/lib/auth").currentUserId;
let caller: () => ReturnType<ReturnType<typeof import("@/trpc/init").createCallerFactory>>;

beforeAll(async () => {
  useTempDatabase();
  prisma = (await import("@/lib/db")).default;
  ({ currentUserId } = await import("@/lib/auth"));
  const { appRouter } = await import("@/trpc/routers/_app");
  const { createCallerFactory, createTRPCContext } = await import("@/trpc/init");
  // A fresh context per call, as each request gets - so it reads the cookie now.
  caller = () => createCallerFactory(appRouter)(createTRPCContext as never) as never;
}, 180_000);

beforeEach(() => jar.clear());

const api = () => caller() as unknown as {
  profiles: {
    current: () => Promise<{ profile: { id: string; name: string } | null }>;
    list: () => Promise<{ id: string; name: string }[]>;
    choose: (i: { id: string }) => Promise<{ id: string }>;
    create: (i: { name: string; avatar?: string | null }) => Promise<{ id: string; name: string }>;
    update: (i: { name?: string; avatar?: string | null }) => Promise<{ name: string }>;
    signOut: () => Promise<unknown>;
  };
  projects: { getMany: () => Promise<{ id: string; name: string }[]> };
};

describe("local profiles", () => {
  it("with no choice made, you are the existing owner - nothing changes for one person", async () => {
    expect(await currentUserId()).toBe("user_existing_owner");
    const { profile } = await api().profiles.current();
    expect(profile?.name).toBe("You");
  });

  it("adding a profile switches to it, with an empty project list of its own", async () => {
    await prisma.project.create({ data: { name: "owner's site", userId: "user_existing_owner", mode: "website" } });

    const created = await api().profiles.create({ name: "Asha" });
    expect(jar.get("pixe_profile")).toBe(created.id);

    const uid = await currentUserId();
    expect(uid).not.toBe("user_existing_owner");
    expect(uid).toMatch(/^local-/);
    expect((await api().projects.getMany()).map((p) => p.name)).not.toContain("owner's site");
  }, 60_000);

  it("switching back shows the owner's projects again", async () => {
    const owner = (await api().profiles.list()).find((p) => p.name === "You")!;
    await api().profiles.choose({ id: owner.id });
    expect(await currentUserId()).toBe("user_existing_owner");
    expect((await api().projects.getMany()).map((p) => p.name)).toContain("owner's site");
  }, 60_000);

  it("signing out leaves no user, and protected procedures refuse", async () => {
    await api().profiles.signOut();
    expect(jar.get("pixe_profile")).toBe("signed-out");
    expect(await currentUserId()).toBeNull();
    await expect(api().projects.getMany()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    // The picker still works signed out - it is how you sign back in.
    expect((await api().profiles.list()).length).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it("a cookie naming a deleted profile is signed out, not the owner", async () => {
    jar.set("pixe_profile", "no-such-profile");
    expect(await currentUserId()).toBeNull();
  });

  it("editing changes only the profile in use", async () => {
    const asha = (await api().profiles.list()).find((p) => p.name === "Asha")!;
    await api().profiles.choose({ id: asha.id });
    await api().profiles.update({ name: "Asha K" });
    const names = (await api().profiles.list()).map((p) => p.name);
    expect(names).toContain("Asha K");
    expect(names).toContain("You");
  });

  it("deleting a profile takes its projects and settings, signs out, and leaves the owner's alone", async () => {
    const api2 = () => api() as unknown as ReturnType<typeof api> & {
      profiles: { remove: (i: { confirmName: string }) => Promise<{ projects: number }> };
    };
    const temp = await api().profiles.create({ name: "Temp" });
    const uid = (await currentUserId())!;
    await prisma.project.create({ data: { name: "temp's site", userId: uid, mode: "website" } });
    await prisma.settings.create({ data: { userId: uid } });

    await expect(api2().profiles.remove({ confirmName: "temp" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await api2().profiles.remove({ confirmName: "Temp" })).toEqual({ projects: 1 });

    expect(jar.get("pixe_profile")).toBe("signed-out");
    expect(await prisma.localProfile.findUnique({ where: { id: temp.id } })).toBeNull();
    expect(await prisma.project.count({ where: { userId: uid } })).toBe(0);
    expect(await prisma.settings.count({ where: { userId: uid } })).toBe(0);
    expect(await prisma.project.count({ where: { userId: "user_existing_owner" } })).toBe(1);
  }, 60_000);

  it("the first profile cannot be deleted", async () => {
    const owner = (await api().profiles.list()).find((p) => p.name === "You")!;
    await api().profiles.choose({ id: owner.id });
    const { canDelete } = (await api().profiles.current()) as { canDelete?: boolean };
    expect(canDelete).toBe(false);
    await expect(
      (api() as unknown as { profiles: { remove: (i: { confirmName: string }) => Promise<unknown> } }).profiles.remove({ confirmName: "You" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  }, 60_000);

  it("accepts a small inline picture and refuses anything else", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    await expect(api().profiles.update({ avatar: png })).resolves.toBeTruthy();
    // An SVG can carry script; a URL would be fetched from elsewhere.
    await expect(api().profiles.update({ avatar: "data:image/svg+xml;base64,PHN2Zz4=" })).rejects.toBeTruthy();
    await expect(api().profiles.update({ avatar: "https://example.com/me.png" })).rejects.toBeTruthy();
    await expect(api().profiles.update({ avatar: "data:image/png;base64," + "A".repeat(250_000) })).rejects.toBeTruthy();
  });
});
