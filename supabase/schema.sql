-- Karen Alexandra — Supabase schema
-- Run once in Supabase → SQL Editor → New query → paste → Run.
-- Safe to re-run: every statement is idempotent.
--
-- Security model: every table has row-level security ON and NO policies, so
-- the public anon key can read nothing. The Next.js server talks to the
-- database with the service-role key (SUPABASE_SERVICE_ROLE_KEY), which
-- bypasses RLS. Admin access is enforced in the app (src/lib/admin-guard.ts).

create extension if not exists pgcrypto;

-- ── shared updated_at trigger ────────────────────────────────────────────────
create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ── case studies ─────────────────────────────────────────────────────────────
create table if not exists posts (
  id          uuid primary key default gen_random_uuid(),
  slug        text unique not null,
  title       text not null,
  date        date not null,
  category    text not null,
  hero_image  text not null default '',
  hero_alt    text not null default '',
  excerpt     text not null default '',
  sections    jsonb not null default '[]'::jsonb,
  published   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
drop trigger if exists posts_updated_at on posts;
create trigger posts_updated_at before update on posts
  for each row execute function set_updated_at();

-- ── journal posts + fashion news (category = 'fashion-news') ─────────────────
create table if not exists blog_posts (
  id               uuid primary key default gen_random_uuid(),
  slug             text unique not null,
  title            text not null,
  date             date not null,
  category         text not null
                   check (category in ('fashion','lifestyle','travel','wellness','fashion-news')),
  hero_image       text not null default '',
  hero_alt         text not null default '',
  excerpt          text not null default '',
  body             text not null default '',
  published        boolean not null default true,
  featured         boolean not null default false,
  -- SEO
  seo_title        text,
  seo_description  text,
  focus_keyword    text,
  og_image         text,
  canonical_url    text,
  noindex          boolean not null default false,
  -- GEO
  key_takeaway     text,
  faq_items        jsonb not null default '[]'::jsonb,
  author_name      text,
  author_bio       text,
  -- fashion-news topic slug (src/lib/fashion-news-topics.ts)
  topic            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists blog_posts_category_date_idx on blog_posts (category, date desc);
alter table blog_posts add column if not exists topic text;
create index if not exists blog_posts_topic_idx on blog_posts (topic);
drop trigger if exists blog_posts_updated_at on blog_posts;
create trigger blog_posts_updated_at before update on blog_posts
  for each row execute function set_updated_at();

-- ── editable page content, menus, footer, Madrid calendar cache ──────────────
create table if not exists page_content (
  page        text primary key,
  content     jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

-- ── photo library ────────────────────────────────────────────────────────────
create table if not exists photos (
  id            uuid primary key default gen_random_uuid(),
  storage_key   text,
  url           text not null,
  filename      text not null,
  title         text,
  alt_text      text,
  description   text,
  tags          text[] default '{}',
  location      text,
  photographer  text,
  width         integer,
  height        integer,
  source        text not null default 'library',
  created_at    timestamptz default now(),
  updated_at    timestamptz default now()
);
create index if not exists photos_source_idx on photos (source);
create index if not exists photos_created_at_idx on photos (created_at desc);
drop trigger if exists photos_updated_at on photos;
create trigger photos_updated_at before update on photos
  for each row execute function set_updated_at();

-- ── fashion news pitch queue (Sunday scouting → email approval → publish) ──
create table if not exists fashion_news_pitches (
  id            uuid primary key default gen_random_uuid(),
  batch_date    date not null,
  pitch_number  integer not null,
  headline      text not null,
  angle         text not null,
  why_fit       text not null,
  sources       text[] not null default '{}',
  status        text not null default 'pending'
                check (status in ('pending', 'approved', 'published')),
  notes         text,
  article_slug  text,
  created_at    timestamptz default now()
);
alter table fashion_news_pitches add column if not exists approved_at timestamptz;
alter table fashion_news_pitches add column if not exists last_error  text;

-- ── lock everything down (service role bypasses RLS) ─────────────────────────
alter table posts        enable row level security;
alter table blog_posts   enable row level security;
alter table page_content enable row level security;
alter table photos       enable row level security;
alter table fashion_news_pitches enable row level security;

-- Projects created after 30 May 2026 no longer auto-grant new tables to the
-- API roles. Grant the server's role explicitly; anon/authenticated get nothing.
grant usage on schema public to service_role;
grant select, insert, update, delete on posts, blog_posts, page_content, photos, fashion_news_pitches to service_role;

-- ── public image bucket ──────────────────────────────────────────────────────
-- Public = anyone can view images by URL. Only the server (service role) can
-- upload or delete.
insert into storage.buckets (id, name, public)
values ('blog-images', 'blog-images', true)
on conflict (id) do update set public = true;
