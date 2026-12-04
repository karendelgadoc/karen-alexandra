import { NextRequest, NextResponse } from "next/server";
import { ADMIN_COOKIE, verifyAdminSession } from "@/lib/admin-session";

// Admin pages and APIs need a valid signed session (admin-session.ts), not
// just a cookie with that name. API routes check it again in requireAdmin().
export async function middleware(request: NextRequest) {
  const email = await verifyAdminSession(request.cookies.get(ADMIN_COOKIE)?.value);
  if (!email) {
    if (request.nextUrl.pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("from", request.nextUrl.pathname);
    const res = NextResponse.redirect(loginUrl);
    if (request.cookies.has(ADMIN_COOKIE)) res.cookies.delete(ADMIN_COOKIE);
    return res;
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*", "/api/admin/:path*"],
};
