import type { AppSpec } from "@/lib/app-spec/schema";

import { entityPaths } from "./conventions";

/**
 * Local email-and-password sign-in for generated apps.
 *
 * One documented pattern, chosen because it needs no account anywhere: users
 * live in the app's own database, passwords are hashed with scrypt from
 * node:crypto, and a session is an HMAC-signed cookie keyed by SESSION_SECRET.
 * No third-party service, no subscription, and nothing of Pixe's own auth
 * (Clerk) leaks into the generated project.
 *
 * Authorization is enforced on the server in every protected handler - the
 * middleware is only a fast first gate that redirects signed-out visitors.
 */

const PASSWORD = `import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
const KEY_LENGTH = 64;

/** "scrypt$<salt>$<key>", both base64url. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH);
  return "scrypt$" + salt.toString("base64url") + "$" + key.toString("base64url");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, salt, key] = stored.split("$");
  if (algorithm !== "scrypt" || !salt || !key) return false;
  const expected = Buffer.from(key, "base64url");
  const actual = await scrypt(password, Buffer.from(salt, "base64url"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
`;

const SESSION = `import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

import { db } from "@/lib/db";

export const SESSION_COOKIE = "app_session";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

/*
 * The signing key. There is deliberately no fallback: a session signed with a
 * default key is a session anyone can forge.
 */
function secret(): string {
  const value = process.env.SESSION_SECRET;
  if (!value || value.length < 16) {
    throw new Error("SESSION_SECRET is not set or is shorter than 16 characters. See .env.example.");
  }
  return value;
}

const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url");

export function encodeSession(userId: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ uid: userId, exp: now + MAX_AGE_SECONDS * 1000 })).toString("base64url");
  return payload + "." + sign(payload);
}

/** The user id a cookie vouches for, or null when it is missing, forged or expired. */
export function decodeSession(token: string | undefined, now = Date.now()): string | null {
  if (!token) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { uid?: string; exp?: number };
    if (!data.uid || !data.exp || data.exp < now) return null;
    return data.uid;
  } catch {
    return null;
  }
}

export type SessionUser = { id: string; email: string; name: string | null; role: string };

export async function getSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  const userId = decodeSession(store.get(SESSION_COOKIE)?.value);
  if (!userId) return null;
  return db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true, role: true } });
}

export async function startSession(userId: string): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, encodeSession(userId), {
    httpOnly: true,
    sameSite: "lax",
    // Set COOKIE_SECURE=false only to try a production build over plain http on localhost.
    secure: process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}
`;

const AUTHORIZE = `/**
 * Who may see what. Pure functions, so the rules are testable on their own.
 *
 * Members see and change only the records they created. Admins - the emails
 * listed in ADMIN_EMAILS when they registered - see every record.
 */

export type Role = "member" | "admin";

export function roleForEmail(email: string, adminEmails = process.env.ADMIN_EMAILS ?? ""): Role {
  const admins = adminEmails
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return admins.includes(email.trim().toLowerCase()) ? "admin" : "member";
}

/** The query filter that limits a user to what they may access. */
export function ownerScope(user: { id: string; role: string }): { ownerId?: string } {
  return user.role === "admin" ? {} : { ownerId: user.id };
}
`;

const CREDENTIALS = `import { z } from "zod";

export const credentialsSchema = z.object({
  email: z.string({ error: "Email is required" }).trim().toLowerCase().email("Enter a valid email address").max(200),
  password: z.string({ error: "Password is required" }).min(8, "Use at least 8 characters").max(200),
});

export const registerSchema = credentialsSchema.extend({
  name: z.string().trim().max(120).optional(),
});
`;

const REGISTER_ROUTE = `import { NextResponse } from "next/server";

import { badRequest, readJson, serverError } from "@/lib/api";
import { roleForEmail } from "@/lib/auth/authorize";
import { registerSchema } from "@/lib/auth/credentials";
import { hashPassword } from "@/lib/auth/password";
import { startSession } from "@/lib/auth/session";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = registerSchema.safeParse(json.body);
  if (!parsed.success) return badRequest(parsed.error);
  const { email, password, name } = parsed.data;
  try {
    if (await db.user.findUnique({ where: { email } })) {
      return NextResponse.json({ error: "An account with that email already exists" }, { status: 409 });
    }
    const user = await db.user.create({
      data: { email, name: name || null, passwordHash: await hashPassword(password), role: roleForEmail(email) },
      select: { id: true, email: true, name: true, role: true },
    });
    await startSession(user.id);
    return NextResponse.json({ user }, { status: 201 });
  } catch (error) {
    return serverError(error);
  }
}
`;

const LOGIN_ROUTE = `import { NextResponse } from "next/server";

import { badRequest, readJson, serverError } from "@/lib/api";
import { credentialsSchema } from "@/lib/auth/credentials";
import { verifyPassword } from "@/lib/auth/password";
import { startSession } from "@/lib/auth/session";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = credentialsSchema.safeParse(json.body);
  if (!parsed.success) return badRequest(parsed.error);
  try {
    const user = await db.user.findUnique({ where: { email: parsed.data.email } });
    // One message for both cases, so the response does not reveal which emails have accounts.
    if (!user || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      return NextResponse.json({ error: "Email or password is incorrect" }, { status: 401 });
    }
    await startSession(user.id);
    return NextResponse.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  } catch (error) {
    return serverError(error);
  }
}
`;

const LOGOUT_ROUTE = `import { NextResponse } from "next/server";

import { endSession } from "@/lib/auth/session";

export async function POST() {
  await endSession();
  return new NextResponse(null, { status: 204 });
}
`;

const ME_ROUTE = `import { NextResponse } from "next/server";

import { getSessionUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ user: await getSessionUser() });
}
`;

function middleware(spec: AppSpec): string {
  const prefixes = [
    ...spec.entities.flatMap((e) => [entityPaths(e).list, entityPaths(e).api]),
    ...(spec.integrations.length ? ["/api/integrations"] : []),
  ];
  return `import { NextResponse, type NextRequest } from "next/server";

/*
 * The first gate: signed-out requests to private pages are sent to sign in,
 * and to the private API get a 401. It only checks that a session cookie is
 * present - every API handler then verifies the signature and scopes its query
 * to the user, so a forged cookie gets past this and no further.
 */
const PROTECTED = ${JSON.stringify(prefixes)};

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isProtected = PROTECTED.some((prefix) => pathname === prefix || pathname.startsWith(prefix + "/"));
  if (!isProtected || request.cookies.get("app_session")) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "?next=" + encodeURIComponent(pathname);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
`;
}

function authPage(kind: "login" | "register"): string {
  const isLogin = kind === "login";
  return `"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function ${isLogin ? "Login" : "Register"}Form() {
  const router = useRouter();
  const next = useSearchParams().get("next") || "/";
  const [values, setValues] = useState({ ${isLogin ? "" : 'name: "", '}email: "", password: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setErrors({});
    setMessage(null);
    const response = await fetch("/api/auth/${kind}", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    }).catch(() => null);
    setBusy(false);
    if (!response) return setMessage("Could not reach the server.");
    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      // Only ever a path on this site, never a full URL someone put in the link.
      router.push(next.startsWith("/") && !next.startsWith("//") ? next : "/");
      router.refresh();
      return;
    }
    if (data.fieldErrors) setErrors(data.fieldErrors);
    setMessage(data.error ?? "Something went wrong.");
  }

  const field = (name: "name" | "email" | "password", label: string, type: string, autoComplete: string) => (
    <div className="space-y-2">
      <Label htmlFor={"auth-" + name}>{label}</Label>
      <Input
        id={"auth-" + name}
        name={name}
        type={type}
        autoComplete={autoComplete}
        required={name !== "name"}
        value={(values as Record<string, string>)[name]}
        onChange={(event) => setValues((v) => ({ ...v, [name]: event.target.value }))}
        aria-invalid={errors[name] ? true : undefined}
      />
      {errors[name] && (
        <p role="alert" className="text-sm text-destructive">
          {errors[name]}
        </p>
      )}
    </div>
  );

  return (
    <form onSubmit={onSubmit} aria-label="${isLogin ? "Sign in" : "Create account"}" className="mt-8 space-y-5">
      {message && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {message}
        </p>
      )}
      ${isLogin ? "" : '{field("name", "Name", "text", "name")}\n      '}{field("email", "Email", "email", "email")}
      {field("password", "Password", "password", "${isLogin ? "current-password" : "new-password"}")}
      <Button type="submit" disabled={busy} className="w-full">
        ${isLogin ? "Sign in" : "Create account"}
      </Button>
      <p className="text-center text-sm text-muted-foreground">
        ${isLogin ? 'No account yet? <Link href="/register" className="underline underline-offset-4">Create one</Link>' : 'Already have an account? <Link href="/login" className="underline underline-offset-4">Sign in</Link>'}
      </p>
    </form>
  );
}

export default function ${isLogin ? "Login" : "Register"}Page() {
  return (
    <main className="mx-auto w-full max-w-sm px-4 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">${isLogin ? "Sign in" : "Create an account"}</h1>
      <Suspense>
        <${isLogin ? "Login" : "Register"}Form />
      </Suspense>
    </main>
  );
}
`;
}

const ACCOUNT_MENU = `"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export function AccountMenu() {
  const router = useRouter();
  const [user, setUser] = useState<{ email: string } | null | undefined>(undefined);

  useEffect(() => {
    fetch("/api/auth/me", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => setUser(d.user ?? null))
      .catch(() => setUser(null));
  }, []);

  if (user === undefined) return null;
  if (!user) {
    return (
      <Link href="/login" className="hover:text-foreground">
        Sign in
      </Link>
    );
  }
  return (
    <span className="flex items-center gap-3">
      <span className="hidden sm:inline">{user.email}</span>
      <button
        type="button"
        className="hover:text-foreground"
        onClick={async () => {
          await fetch("/api/auth/logout", { method: "POST" });
          setUser(null);
          router.push("/");
          router.refresh();
        }}
      >
        Sign out
      </button>
    </span>
  );
}
`;

export function authFiles(spec: AppSpec, opts: { includePages: boolean }): Record<string, string> {
  return {
    "lib/auth/password.ts": PASSWORD,
    "lib/auth/session.ts": SESSION,
    "lib/auth/authorize.ts": AUTHORIZE,
    "lib/auth/credentials.ts": CREDENTIALS,
    "app/api/auth/register/route.ts": REGISTER_ROUTE,
    "app/api/auth/login/route.ts": LOGIN_ROUTE,
    "app/api/auth/logout/route.ts": LOGOUT_ROUTE,
    "app/api/auth/me/route.ts": ME_ROUTE,
    "middleware.ts": middleware(spec),
    ...(opts.includePages
      ? {
          "app/login/page.tsx": authPage("login"),
          "app/register/page.tsx": authPage("register"),
          "app/account-menu.tsx": ACCOUNT_MENU,
        }
      : {}),
  };
}
