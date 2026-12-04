"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase";

export default function AuthCallbackPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    async function handleCallback() {
      const url = new URL(window.location.href);
      const code = url.searchParams.get("code");

      const oauthError = url.searchParams.get("error_description") ?? url.searchParams.get("error");
      if (oauthError) {
        setError(`Sign-in was cancelled or failed: ${oauthError}`);
        return;
      }

      if (!code) {
        setError("No authorization code received. Try signing in again.");
        return;
      }

      // Strip the one-time code from the address bar before using it.
      url.searchParams.delete("code");
      window.history.replaceState({}, "", url.toString());

      // supabase-js reads the PKCE verifier it stored in localStorage when
      // sign-in started, so the link must be opened in the same browser.
      const supabase = getBrowserClient();
      const { data, error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);

      if (exchangeError || !data?.session?.access_token) {
        setError(
          exchangeError?.message
            ? `Sign-in failed: ${exchangeError.message}. If you used an email link, open it in the same browser you requested it from.`
            : "Sign-in returned no session. The code may have expired — try again."
        );
        return;
      }

      // Store session via server route so it gets HttpOnly + Secure flags (XSS protection).
      const res = await fetch("/api/auth/set-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: data.session.access_token }),
      });
      if (!res.ok) {
        let serverMsg = `HTTP ${res.status}`;
        try {
          const body = await res.json();
          if (body?.error) serverMsg = String(body.error);
        } catch {
          // ignore — keep status-code message
        }
        if (res.status === 403) {
          setError(`Not authorized: ${serverMsg}. Your Google account email isn't on the admin allowlist.`);
        } else if (res.status === 401) {
          setError(`Token rejected by server: ${serverMsg}. The access token may have expired.`);
        } else {
          setError(`Failed to establish session (${res.status}): ${serverMsg}`);
        }
        return;
      }

      router.replace("/admin/posts");
    }

    handleCallback();
  }, [router]);

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--cream)]">
        <div className="text-center px-6">
          <p className="text-sm text-red-600 mb-4">{error}</p>
          <a href="/login" className="text-xs tracking-[0.15em] uppercase text-[var(--taupe)] hover:text-[var(--charcoal)]">
            Volver al login →
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--cream)]">
      <p className="text-sm text-[var(--muted)] tracking-wide">Iniciando sesión…</p>
    </div>
  );
}
