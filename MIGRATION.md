# Moving karenalexandra.com off InsForge

InsForge was doing four jobs: **hosting** the site, the **database** (journal posts,
case studies, page text, menus, photo library), **admin login**, and **image storage**.
The code now uses free services instead:

| Job | Before | Now (free) |
|-----|--------|------------|
| Database, login, images | InsForge | **Supabase** free plan |
| Hosting + custom domain | InsForge (on Vercel) | **Vercel** Hobby plan, on your own account |

Do the steps in order. Steps 1–2 are the urgent ones: they rescue your content
while InsForge still answers.

---

## 1. Create the Supabase project (10 min)

1. Sign up at <https://supabase.com> (GitHub login is easiest) → **New project**.
   Name it `karen-alexandra`, pick a region near your readers (e.g. *West EU*),
   set a database password and save it in your password manager.
2. Open **SQL Editor → New query**, paste the whole of
   [`supabase/schema.sql`](supabase/schema.sql), click **Run**. It should say
   *Success. No rows returned*.
3. Open **Project Settings → API Keys** and keep this tab open. You need:
   - **Project URL**: `https://xxxx.supabase.co` (also under *Data API*)
   - **anon / publishable** key (public)
   - **service_role / secret** key (**never share this one**)

## 2. Copy your content and images from InsForge (5 min)

You need the InsForge **API key** (`INSFORGE_API_KEY`). It is in the InsForge
dashboard (project → *Settings / API keys*), or in the `.env.local` file in the
project folder on your Mac.

**Easiest way, with no software to install** (merge the pull request with these
changes into `main` first, because GitHub only shows manual workflows from `main`):

1. On GitHub open the repository → **Settings → Secrets and variables → Actions →
   New repository secret** and add these three:
   - `INSFORGE_API_KEY`: the InsForge key
   - `NEXT_PUBLIC_SUPABASE_URL`: the Supabase Project URL
   - `SUPABASE_SERVICE_ROLE_KEY`: the Supabase service_role / secret key
2. Go to **Actions → "Migrate data from InsForge (one-time)" → Run workflow**.
3. When it finishes, open the run. It lists how many posts, pages and images were
   copied. If any image couldn't be downloaded, it says how many.

(Alternative on your Mac: in the project folder run
`INSFORGE_API_KEY=… NEXT_PUBLIC_SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/migrate-from-insforge.mjs`.
It also saves a full backup in `migration-backup/`.)

Check it worked: in Supabase → **Table Editor**, `blog_posts` and `posts` should
have rows, and **Storage → blog-images** should have `site/` and `library/` folders.

> **If InsForge no longer answers at all:** the site still works. Every page has
> built-in default text, so the home, portfolio and contact pages look normal.
> But the journal, fashion news and case studies stay empty until the data is
> restored. Ask InsForge support for a database export of project
> `920e1f0c-6261-4331-8e7b-aadabd6287ab` (they normally give notice and an export
> window when a plan shuts down). Older posts also exist in
> `karenalexandra.WordPress.2026-05-15.xml`.

## 3. Set up admin login in Supabase (3 min)

**Authentication → URL Configuration**
- **Site URL:** `https://karenalexandra.com`
- **Redirect URLs:** add `https://karenalexandra.com/auth/callback`,
  `https://*.vercel.app/auth/callback` and `http://localhost:3000/auth/callback`

That is enough for the **"Enviarme un enlace de acceso"** (email link) login. It
works straight away for the email address that owns the Supabase account. Open the
link in the same browser you requested it from.

*Optional:* to keep the **"Continuar con Google"** button working, follow
[Supabase's Google guide](https://supabase.com/docs/guides/auth/social-login/auth-google)
(it takes about 10 minutes in Google Cloud Console), then enable Google under
**Authentication → Providers**.

Only `karendelgadoc2@gmail.com` and `delgado.alexandra.karen@gmail.com` can get
into `/admin`. Change this with the `ADMIN_EMAILS` variable below.

## 4. Put the site on Vercel (10 min)

1. Sign up at <https://vercel.com> with GitHub (choose the free **Hobby** plan) →
   **Add New… → Project → Import** `karen-alexandra`. Vercel detects Next.js, so
   leave the build settings as they are.
2. Before clicking **Deploy**, open **Environment Variables** and add:

   | Variable | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | Supabase Project URL |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon / publishable key |
   | `SUPABASE_SERVICE_ROLE_KEY` | Supabase service_role / secret key |
   | `RESEND_API_KEY` | same as before (contact form emails) |
   | `CRON_SECRET` | any long random text (protects the daily Madrid-events job) |
   | `YOUTUBE_API_KEY` | same as before (On Film page) |
   | `ANTHROPIC_API_KEY` | same as before (Madrid events extraction) |
   | `ADMIN_SECRET` | same as before, if you had one |
   | `ADMIN_EMAILS` | optional: comma-separated admin emails |
   | `CLOUDFLARE_WORKER_SECRET` | same as the email worker's `WORKER_SECRET` (fashion-news approvals) |

   "Same as before" values are in your old InsForge settings or in `.env.local`
   on your Mac. (You can add or change them later under **Settings →
   Environment Variables**, then **Deployments → ⋯ → Redeploy**.)
3. **Deploy.** Open the `https://<something>.vercel.app` address it gives you and
   check the home page, a journal post and `/login`.

From now on, every change merged into `main` publishes automatically. Edits made
in `/admin` show up on the site within a minute, with no redeploy.

## 5. Point karenalexandra.com at Vercel (5 min, then up to a few hours)

Vercel project → **Settings → Domains → Add** → `karenalexandra.com` (accept
adding `www` too). Vercel shows the DNS records to set. Make those changes
wherever you bought the domain (GoDaddy, Namecheap, Squarespace Domains, …),
replacing the old records that pointed to InsForge. Vercel issues the HTTPS
certificate by itself once DNS updates.

If Vercel says the domain is already in use by another account (InsForge's),
follow its prompt to verify ownership with a TXT record. That moves the domain to
your project.

## 6. Tidy up

- Delete the `INSFORGE_API_KEY` secret from GitHub.
- Free-plan limits to know about:
  - **Supabase** pauses a project after about a week with no database activity.
    The daily Madrid-events job (in `vercel.json`) queries the database every
    day, so it stays active. If it ever does get paused, you get an email, and
    one click in the dashboard restores it. Limits: 500 MB database, 1 GB images.
  - **Vercel Hobby** is officially for personal, non-commercial sites. If Vercel
    ever asks you to upgrade, the options are Pro (about $20/month) or moving to
    another host; the code works on any of them.
