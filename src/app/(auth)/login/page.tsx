"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";

export default function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const e = new URLSearchParams(window.location.search).get("error");
    if (e) setError(decodeURIComponent(e));
  }, []);

  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);

  async function handleGoogleSignIn() {
    setError(null);
    setBusy(true);
    try {
      const supabase = getBrowserClient();
      // PKCE: supabase-js keeps the code verifier in localStorage and
      // redirects the browser to Google itself.
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: `${window.location.origin}/auth/callback` },
      });
      if (oauthError) {
        setError(`Could not start Google sign-in: ${oauthError.message}. Check that the Google provider is enabled in Supabase → Authentication → Providers.`);
        setBusy(false);
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(`Unexpected error starting sign-in: ${msg}`);
      setBusy(false);
    }
  }

  async function handleEmailLink(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const supabase = getBrowserClient();
      const { error: otpError } = await supabase.auth.signInWithOtp({
        email: email.trim(),
        options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
      });
      if (otpError) {
        setError(`Could not send the sign-in link: ${otpError.message}`);
      } else {
        setSent(true);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--cream)]">
      <div className="w-full max-w-sm px-8 py-10 text-center">
        <p className="text-xs tracking-[0.3em] uppercase text-[var(--taupe)] mb-2">
          Karen Alexandra
        </p>
        <h1 className="text-2xl font-light text-[var(--charcoal)] mb-10">
          Admin
        </h1>

        {error && (
          <div className="mb-6 p-3 border border-red-200 bg-red-50 text-left">
            <p className="text-xs uppercase tracking-[0.15em] text-red-700 mb-1">Login error</p>
            <p className="text-xs text-red-900 leading-relaxed break-words">{error}</p>
          </div>
        )}

        <button
          onClick={handleGoogleSignIn}
          disabled={busy}
          className="w-full flex items-center justify-center gap-3 border border-stone-300 rounded px-4 py-3 text-sm text-[var(--charcoal)] bg-white hover:bg-stone-50 transition-colors disabled:opacity-50"
        >
          <svg width="18" height="18" viewBox="0 0 18 18" xmlns="http://www.w3.org/2000/svg">
            <path d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615z" fill="#4285F4"/>
            <path d="M9 18c2.43 0 4.467-.806 5.956-2.184l-2.908-2.258c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" fill="#34A853"/>
            <path d="M3.964 10.707A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.707V4.961H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.039l3.007-2.332z" fill="#FBBC05"/>
            <path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.961L3.964 6.293C4.672 4.166 6.656 3.58 9 3.58z" fill="#EA4335"/>
          </svg>
          {busy ? "Conectando…" : "Continuar con Google"}
        </button>

        <div className="my-6 flex items-center gap-3 text-[10px] uppercase tracking-[0.2em] text-[var(--taupe)]">
          <span className="h-px flex-1 bg-stone-200" />o<span className="h-px flex-1 bg-stone-200" />
        </div>

        {sent ? (
          <p className="text-xs text-[var(--charcoal)] leading-relaxed">
            Te hemos enviado un enlace a <strong>{email}</strong>. Ábrelo en este mismo navegador.
          </p>
        ) : (
          <form onSubmit={handleEmailLink} className="space-y-3">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="tu@email.com"
              className="w-full border border-stone-300 rounded px-4 py-3 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-stone-300"
            />
            <button
              type="submit"
              disabled={busy || !email}
              className="w-full border border-stone-300 rounded px-4 py-3 text-sm text-[var(--charcoal)] bg-white hover:bg-stone-50 transition-colors disabled:opacity-50"
            >
              Enviarme un enlace de acceso
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
