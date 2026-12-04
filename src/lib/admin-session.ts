// Signed admin session cookie.
//
// The admin_session cookie holds `<payload>.<signature>`, where the payload is
// base64url JSON { email, exp } and the signature is HMAC-SHA256 over it. Only
// /api/auth/set-session issues one, after verifying the Supabase sign-in and the
// email allowlist. Every admin page and API checks the signature, the expiry and
// that the email is still on the allowlist, so a made-up cookie gets nothing.
//
// Uses Web Crypto, so it runs in middleware as well as in route handlers.
//
// The signing key is ADMIN_SESSION_SECRET when set; otherwise it is derived
// from SUPABASE_SERVICE_ROLE_KEY (never used as-is). With neither, nothing
// verifies and admin stays closed. Changing the key signs everyone out.

export const ADMIN_COOKIE = "admin_session";
export const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 days, in seconds

const enc = new TextEncoder();

export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? "karendelgadoc2@gmail.com,delgado.alexandra.karen@gmail.com")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function b64url(bytes: Uint8Array<ArrayBuffer>): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmac(keyBytes: Uint8Array<ArrayBuffer>, data: string): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

async function signingKey(): Promise<Uint8Array<ArrayBuffer> | null> {
  const own = process.env.ADMIN_SESSION_SECRET;
  if (own && own.length >= 32) return enc.encode(own);
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base) return null;
  // Derive a separate key so the service-role key itself never signs anything.
  return hmac(enc.encode(base), "karenalexandra.com admin_session v1");
}

function equal(a: Uint8Array<ArrayBuffer>, b: Uint8Array<ArrayBuffer>): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function createAdminSession(email: string): Promise<string> {
  const key = await signingKey();
  if (!key) throw new Error("No session signing key configured");
  const payload = b64url(
    enc.encode(JSON.stringify({ email: email.toLowerCase(), exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE }))
  );
  return `${payload}.${b64url(await hmac(key, payload))}`;
}

/** Returns the admin email if the cookie value is a valid, unexpired session. */
export async function verifyAdminSession(value: string | undefined | null): Promise<string | null> {
  if (!value || value.length > 1024) return null;
  const [payload, sig, extra] = value.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  try {
    const key = await signingKey();
    if (!key) return null;
    if (!equal(fromB64url(sig), await hmac(key, payload))) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as { email?: unknown; exp?: unknown };
    if (typeof data.email !== "string" || typeof data.exp !== "number") return null;
    if (data.exp < Math.floor(Date.now() / 1000)) return null;
    if (!adminEmails().includes(data.email)) return null;
    return data.email;
  } catch {
    return null;
  }
}
