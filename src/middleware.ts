import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import { NextResponse, type NextRequest } from "next/server";

const isPublicRoute = createRouteMatcher([
  "/",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/api(.*)"
]);

const withHeaders = (res: NextResponse) => {
  res.headers.set(
    "Permissions-Policy",
    "clipboard-write=(self)"
  );
  return res;
};

/*
 * Local single-user mode (src/lib/auth.ts): no sign-in, so the only thing
 * standing between the projects and anyone else is where the request comes
 * from. The real guard is the bind address: `npm run dev` and `npm start`
 * listen on 127.0.0.1, so nothing off this machine can connect at all. This
 * Host check is the second layer, against DNS rebinding (a web page that
 * points its own hostname at 127.0.0.1). It is not a guard on its own - a
 * client on the network can send any Host header it likes.
 */
const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function localOnly(req: NextRequest) {
  if (!LOCAL_HOSTS.test(req.headers.get("host") ?? "")) {
    return new NextResponse("Pixe is running in local mode and only answers this computer.", { status: 403 });
  }
  /*
   * Signed out of a local profile (src/lib/local-profiles.ts): every page
   * becomes the profile picker. API routes are left alone - they already
   * answer 401 with no profile - so the picker itself can talk to the server.
   */
  const path = req.nextUrl.pathname;
  if (
    req.cookies.get("pixe_profile")?.value === "signed-out" &&
    !path.startsWith("/api") &&
    !path.startsWith("/profiles")
  ) {
    const to = req.nextUrl.clone();
    to.pathname = "/profiles";
    to.search = "";
    return withHeaders(NextResponse.redirect(to));
  }
  return withHeaders(NextResponse.next());
}

const clerk = clerkMiddleware(async (auth, req) => {
  if (!isPublicRoute(req)) {
    await auth.protect();
  }
  return withHeaders(NextResponse.next());
});

export default process.env.NEXT_PUBLIC_PIXE_AUTH === "clerk" ? clerk : localOnly;

export const config = {
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/(api|trpc)(.*)',
  ],
};
