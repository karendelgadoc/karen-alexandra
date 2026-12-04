import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Supabase replaces InsForge as the backend (Postgres, auth, storage).
//   NEXT_PUBLIC_SUPABASE_URL      — project URL, e.g. https://abcd1234.supabase.co
//   NEXT_PUBLIC_SUPABASE_ANON_KEY — public "anon" / publishable key (browser auth only)
//   SUPABASE_SERVICE_ROLE_KEY     — secret "service_role" key (server only, bypasses RLS)
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

export { IMAGE_BUCKET, storageUrl } from "./storage-url";

let serverClient: SupabaseClient | null = null;

// Server-only client — never import this in client components.
// Uses the service-role key, so it bypasses row-level security; every table
// has RLS on with no public policies, so the anon key alone can read nothing.
export function getServerClient(): SupabaseClient {
  if (!serverClient) {
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) {
      throw new Error("Supabase is not configured: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    }
    serverClient = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return serverClient;
}

// Browser client — only for admin sign-in (Google / email link, PKCE flow).
// detectSessionInUrl is off: /auth/callback exchanges the code itself.
export function getBrowserClient(): SupabaseClient {
  return createClient(url, anonKey, {
    auth: { flowType: "pkce", detectSessionInUrl: false, persistSession: true },
  });
}
