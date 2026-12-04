import { NextRequest, NextResponse } from "next/server";
import { getServerClient } from "@/lib/supabase";

// Allowlist of admin email addresses. Comma-separated via env var ADMIN_EMAILS.
// Falls back to Karen's known addresses so a missing env var fails closed in dev too.
const ADMIN_EMAILS = (
  process.env.ADMIN_EMAILS ??
  "karendelgadoc2@gmail.com,delgado.alexandra.karen@gmail.com"
)
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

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
      return NextResponse.json(
        { error: `Token verification failed: ${error?.message ?? "no user returned"}` },
        { status: 401 }
      );
    }
    userEmail = String(data.user.email).toLowerCase();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[set-session] verification threw", msg);
    return NextResponse.json(
      { error: `Could not verify token: ${msg}` },
      { status: 401 }
    );
  }

  // Email allowlist — even a valid Google sign-in must match an admin email
  if (!userEmail || !ADMIN_EMAILS.includes(userEmail)) {
    console.warn("[set-session] email not on allowlist", { userEmail, allowlist: ADMIN_EMAILS });
    return NextResponse.json(
      { error: `Account ${userEmail ?? "(unknown)"} is not on the admin allowlist. Allowed: ${ADMIN_EMAILS.join(", ")}` },
      { status: 403 }
    );
  }

  const response = NextResponse.json({ ok: true });

  // HttpOnly: JS cannot read (XSS-safe). Secure: HTTPS only in prod.
  // SameSite=Lax: blocks cross-site state-changing requests.
  response.cookies.set("admin_session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 7, // 7 days
    path: "/",
  });

  return response;
}

// Logout. The cookie is HttpOnly, so client JS cannot clear it itself.
export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set("admin_session", "", { httpOnly: true, path: "/", maxAge: 0 });
  return response;
}
