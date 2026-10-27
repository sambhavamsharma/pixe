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
 * from. `next dev` listens on every network interface - it prints a Network
 * address - and without this, anyone on the same Wi-Fi could open the projects,
 * the settings and the stored keys' effects. Only this machine is answered.
 */
const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function localOnly(req: NextRequest) {
  if (!LOCAL_HOSTS.test(req.headers.get("host") ?? "")) {
    return new NextResponse("Pixe is running in local mode and only answers this computer.", { status: 403 });
  }
  return withHeaders(NextResponse.next());
}

const clerk = clerkMiddleware(async (auth, req) => {
  if (!isPublicRoute(req)) {
    await auth.protect();
  }
  return withHeaders(NextResponse.next());
});

export default process.env.NEXT_PUBLIC_PIXE_AUTH === "local" ? localOnly : clerk;

export const config = {
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/(api|trpc)(.*)',
  ],
};
