#!/usr/bin/env node
// One-time migration: InsForge → Supabase.
//
//   1. Exports every row of posts, blog_posts, page_content and photos from
//      InsForge and saves the untouched data to migration-backup/insforge-export.json.
//   2. Finds every image stored in InsForge (bucket listing + every InsForge
//      storage URL mentioned anywhere in the content), downloads it and
//      uploads it to the Supabase "blog-images" bucket under the same key.
//   3. Rewrites every InsForge image URL in the content to its Supabase URL.
//   4. Upserts the rows into Supabase (safe to run more than once).
//
// Run it after supabase/schema.sql has been applied:
//
//   INSFORGE_API_KEY=ik_...                     \
//   NEXT_PUBLIC_SUPABASE_URL=https://xxxx.supabase.co \
//   SUPABASE_SERVICE_ROLE_KEY=eyJ...            \
//   node scripts/migrate-from-insforge.mjs
//
// If InsForge is already unreachable but you have the export file from an
// earlier run (or one you built by hand in the same shape), skip step 1:
//
//   node scripts/migrate-from-insforge.mjs --from-backup migration-backup/insforge-export.json
//
// (Images can only be copied while InsForge storage still answers.)

import { createClient as createInsforge } from "@insforge/sdk";
import { createClient as createSupabase } from "@supabase/supabase-js";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const INSFORGE_URL = (process.env.INSFORGE_URL ?? "https://5xkq5mmr.us-east.insforge.app").replace(/\/$/, "");
const INSFORGE_API_KEY = process.env.INSFORGE_API_KEY;
const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? "").replace(/\/$/, "");
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BACKUP_DIR = "migration-backup";

const fromBackupIdx = process.argv.indexOf("--from-backup");
const FROM_BACKUP = fromBackupIdx > -1 ? process.argv[fromBackupIdx + 1] : null;

// Target tables, their primary key, and the columns Supabase has
// (supabase/schema.sql). Any other column found in InsForge is reported and
// kept in the backup file, but not imported.
const TABLES = {
  posts: {
    pk: "id",
    columns: ["id", "slug", "title", "date", "category", "hero_image", "hero_alt", "excerpt", "sections", "published", "created_at", "updated_at"],
  },
  blog_posts: {
    pk: "id",
    columns: [
      "id", "slug", "title", "date", "category", "hero_image", "hero_alt", "excerpt", "body", "published", "featured",
      "seo_title", "seo_description", "focus_keyword", "og_image", "canonical_url", "noindex",
      "key_takeaway", "faq_items", "author_name", "author_bio", "created_at", "updated_at",
    ],
  },
  page_content: { pk: "page", columns: ["page", "content", "updated_at"] },
  photos: {
    pk: "id",
    columns: [
      "id", "storage_key", "url", "filename", "title", "alt_text", "description", "tags", "location",
      "photographer", "width", "height", "source", "created_at", "updated_at",
    ],
  },
};
// Exported for the backup only, if they exist (not used by the site).
const BACKUP_ONLY_TABLES = ["nav_items"];

// Images the code itself references (src/lib/page-content-db.ts, PhotoCarousel).
const CODE_IMAGE_KEYS = ["site/IMG_4585-edited.jpg", "site/IMG_4593.jpg", "site/IMG_6819.jpg", "site/IMG_4534.jpg"];

// Any InsForge storage URL, in either of the two shapes that appear in content.
const INSFORGE_IMG_RE =
  /https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.insforge\.(?:app|dev)\/(?:api\/storage\/buckets\/([^/\s"'<>()\\]+)\/objects|storage\/v1\/object\/public\/([^/\s"'<>()\\]+))\/([^\s"'<>()\\\]]+)/g;

function die(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

function supabasePublicUrl(bucket, key) {
  return `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

// ── 1. export ────────────────────────────────────────────────────────────────
async function exportFromInsforge(insforge) {
  const data = {};
  for (const table of [...Object.keys(TABLES), ...BACKUP_ONLY_TABLES]) {
    const rows = [];
    const page = 500;
    for (let from = 0; ; from += page) {
      const { data: batch, error } = await insforge.database.from(table).select("*").range(from, from + page - 1);
      if (error) {
        if (BACKUP_ONLY_TABLES.includes(table)) { console.log(`  · ${table}: not present (skipped)`); break; }
        die(`Could not read table "${table}" from InsForge: ${error.message ?? JSON.stringify(error)}`);
      }
      rows.push(...(batch ?? []));
      if (!batch || batch.length < page) break;
    }
    if (rows.length || !BACKUP_ONLY_TABLES.includes(table)) {
      data[table] = rows;
      console.log(`  · ${table}: ${rows.length} rows`);
    }
  }
  return data;
}

async function listInsforgeObjects(insforge, bucket) {
  const keys = [];
  try {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await insforge.storage.from(bucket).list({ limit: 1000, offset });
      if (error) throw error;
      const items = Array.isArray(data) ? data : data?.data ?? data?.objects ?? [];
      for (const it of items) {
        const key = typeof it === "string" ? it : it.key ?? it.name ?? it.path;
        if (key) keys.push(key);
      }
      if (items.length < 1000) break;
    }
  } catch (e) {
    console.warn(`  ! could not list bucket "${bucket}" (${e?.message ?? e}); relying on URLs found in content`);
  }
  return keys;
}

// ── 2. images ────────────────────────────────────────────────────────────────
async function copyImage(supabase, bucket, key) {
  const urls = [
    `${INSFORGE_URL}/api/storage/buckets/${bucket}/objects/${encodeURIComponent(key)}`,
    `${INSFORGE_URL}/api/storage/buckets/${bucket}/objects/${key.split("/").map(encodeURIComponent).join("/")}`,
  ];
  let res = null;
  for (const url of urls) {
    for (const headers of [{}, INSFORGE_API_KEY ? { Authorization: `Bearer ${INSFORGE_API_KEY}` } : null]) {
      if (!headers) continue;
      try {
        const r = await fetch(url, { headers, redirect: "follow" });
        if (r.ok) { res = r; break; }
      } catch { /* try next */ }
    }
    if (res) break;
  }
  if (!res) return false;
  const body = Buffer.from(await res.arrayBuffer());
  const contentType = res.headers.get("content-type") ?? "application/octet-stream";
  const { error } = await supabase.storage.from(bucket).upload(key, body, { contentType, upsert: true, cacheControl: "31536000" });
  if (error) {
    console.warn(`  ! upload failed for ${bucket}/${key}: ${error.message}`);
    return false;
  }
  return true;
}

// ── main ─────────────────────────────────────────────────────────────────────
async function main() {
  if (!SUPABASE_URL || !SUPABASE_KEY) die("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  if (!FROM_BACKUP && !INSFORGE_API_KEY) die("Set INSFORGE_API_KEY (or pass --from-backup <file>).");

  const supabase = createSupabase(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } });
  const insforge = INSFORGE_API_KEY ? createInsforge({ baseUrl: INSFORGE_URL, anonKey: INSFORGE_API_KEY, isServerMode: true }) : null;

  await mkdir(BACKUP_DIR, { recursive: true });

  let data;
  if (FROM_BACKUP) {
    console.log(`1/4 Reading backup ${FROM_BACKUP}`);
    data = JSON.parse(await readFile(FROM_BACKUP, "utf8"));
  } else {
    console.log(`1/4 Exporting from ${INSFORGE_URL}`);
    data = await exportFromInsforge(insforge);
    await writeFile(`${BACKUP_DIR}/insforge-export.json`, JSON.stringify(data, null, 2));
    console.log(`  ✓ untouched copy saved to ${BACKUP_DIR}/insforge-export.json`);
  }

  // Collect every image key.
  console.log("2/4 Copying images to Supabase Storage");
  const wanted = new Map(); // "bucket\0key" → { bucket, key }
  const add = (bucket, key) => { if (bucket && key) wanted.set(`${bucket}\0${key}`, { bucket, key }); };
  const text = JSON.stringify(data);
  for (const m of text.matchAll(INSFORGE_IMG_RE)) add(m[1] ?? m[2], safeDecode(m[3]));
  for (const p of data.photos ?? []) if (p.storage_key) add("blog-images", p.storage_key);
  for (const k of CODE_IMAGE_KEYS) add("blog-images", k);
  if (insforge) for (const k of await listInsforgeObjects(insforge, "blog-images")) add("blog-images", k);

  for (const bucket of new Set([...wanted.values()].map((w) => w.bucket))) {
    const { error } = await supabase.storage.createBucket(bucket, { public: true });
    if (error && !/already exists/i.test(error.message)) console.warn(`  ! bucket ${bucket}: ${error.message}`);
  }

  const failed = [];
  let done = 0;
  const queue = [...wanted.values()];
  async function worker() {
    while (queue.length) {
      const { bucket, key } = queue.shift();
      if (await copyImage(supabase, bucket, key)) done++;
      else failed.push(`${bucket}/${key}`);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  console.log(`  ✓ ${done} of ${wanted.size} images copied`);
  if (failed.length) {
    await writeFile(`${BACKUP_DIR}/images-not-copied.txt`, failed.join("\n") + "\n");
    console.warn(`  ! ${failed.length} could not be downloaded — listed in ${BACKUP_DIR}/images-not-copied.txt`);
  }

  // Rewrite URLs.
  console.log("3/4 Rewriting image URLs");
  let rewrites = 0;
  const rewritten = JSON.parse(
    text.replace(INSFORGE_IMG_RE, (_m, b1, b2, rawKey) => {
      rewrites++;
      return supabasePublicUrl(b1 ?? b2, safeDecode(rawKey));
    })
  );
  console.log(`  ✓ ${rewrites} URLs rewritten`);
  await writeFile(`${BACKUP_DIR}/supabase-import.json`, JSON.stringify(rewritten, null, 2));

  // Import.
  console.log("4/4 Importing into Supabase");
  for (const [table, { pk, columns }] of Object.entries(TABLES)) {
    const rows = rewritten[table] ?? [];
    const extra = new Set();
    const clean = rows.map((row) => {
      const out = {};
      for (const [k, v] of Object.entries(row)) {
        if (columns.includes(k)) out[k] = v;
        else extra.add(k);
      }
      return out;
    });
    if (extra.size) console.warn(`  ! ${table}: columns not in the new schema, left in the backup only: ${[...extra].join(", ")}`);
    for (let i = 0; i < clean.length; i += 200) {
      const { error } = await supabase.from(table).upsert(clean.slice(i, i + 200), { onConflict: pk });
      if (error) die(`Import into "${table}" failed: ${error.message}`);
    }
    console.log(`  · ${table}: ${clean.length} rows`);
  }

  console.log("\n✓ Migration complete.");
}

main().catch((e) => die(e?.stack ?? String(e)));
