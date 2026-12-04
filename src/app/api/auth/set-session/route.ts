import { NextRequest, NextResponse } from "next/server";
import { getServerClient } from "@/lib/supabase";
import { ADMIN_COOKIE, SESSION_MAX_AGE, adminEmails, createAdminSession } from "@/lib/admin-session";

export async function POST(request: NextRequest) {
  let token: string;
  try {
    const body = await request.json();
    token = body.token;
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  if (!token || typeof token !== "string" || token.length < 20 || token.length > 4096) {
    return NextResponse.json({ error: "Missing token" }, { status: 400 });
  }

  // ── Verify the token with Supabase Auth before trusting it ───────────────
  // The middleware only checks cookie *presence*, so this endpoint must never
  // accept an unverified string as the admin cookie.
  let userEmail: string | null = null;
  try {
    const { data, error } = await getServerClient().auth.getUser(token);
    if (error || !data?.user?.email) {
      console.error("[set-session] getUser failed", { error: error?.message, hasUser: !!data?.user });
      return NextResponse.json({ error: "Sign-in could not be verified" }, { status: 401 });
    }
    userEmail = String(data.user.email).toLowerCase();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[set-session] verification threw", msg);
    return NextResponse.json({ error: "Sign-in could not be verified" }, { status: 401 });
  }

  // Email allowlist — even a valid Google sign-in must match an admin email
  if (!userEmail || !adminEmails().includes(userEmail)) {
    console.warn("[set-session] email not on allowlist");
    return NextResponse.json(
      { error: `Account ${userEmail ?? "(unknown)"} is not an admin` },
      { status: 403 }
    );
  }

  // The cookie holds our own signed session, never the Supabase token, and is
  // checked on every admin request (admin-session.ts).
  let session: string;
  try {
    session = await createAdminSession(userEmail);
  } catch {
    console.error("[set-session] no session signing key configured");
    return NextResponse.json({ error: "Admin sign-in is not configured" }, { status: 500 });
  }

  const response = NextResponse.json({ ok: true });

  // HttpOnly: JS cannot read (XSS-safe). Secure: HTTPS only in prod.
  // SameSite=Lax: blocks cross-site state-changing requests.
  response.cookies.set(ADMIN_COOKIE, session, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: SESSION_MAX_AGE,
    path: "/",
  });

  return response;
}

// Logout. The cookie is HttpOnly, so client JS cannot clear it itself.
export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set(ADMIN_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return response;
}
