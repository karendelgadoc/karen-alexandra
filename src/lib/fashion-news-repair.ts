import { revalidatePath } from "next/cache";
import { getServerClient } from "@/lib/supabase";
import { ogImageFrom, prepareArticleImages } from "@/lib/fashion-news-images";

// Fixes recent fashion-news posts whose images still point at other sites
// (written before images were chosen and copied into storage). Candidates are
// the lead photos of the pitch's source articles plus the post's current
// images; only those that show the story are kept, copied into storage.

async function leadPhotos(sources: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const url of sources.slice(0, 4)) {
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) continue;
      const og = ogImageFrom(await res.text(), url);
      if (og && !out.includes(og)) out.push(og);
    } catch {
      // skip unreachable sources
    }
  }
  return out;
}

const IMAGE_SRC_RE = /\[!(?:IMG|GRID-LEFT|GRID)\b[^\]]*src="([^"]+)"/g;

export async function repairFashionNewsImages(maxPosts = 6): Promise<string[]> {
  const db = getServerClient();
  const storageHost = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  if (!storageHost) return [];
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();

  const { data: posts } = await db
    .from("blog_posts")
    .select("id, slug, title, excerpt, hero_image, body")
    .eq("category", "fashion-news")
    .gte("created_at", since);

  const foreign = (u: string) => !!u && !u.startsWith(storageHost);
  const broken = (posts ?? [])
    .map((p) => ({ ...p, bodyImages: [...(p.body as string).matchAll(IMAGE_SRC_RE)].map((m) => m[1]) }))
    .filter((p) => foreign(p.hero_image) || p.bodyImages.some(foreign))
    .slice(0, maxPosts);

  const fixed: string[] = [];
  await Promise.allSettled(
    broken.map(async (post) => {
      const { data: pitch } = await db
        .from("fashion_news_pitches")
        .select("sources")
        .eq("article_slug", post.slug)
        .maybeSingle();
      const sources = (pitch?.sources as string[] | undefined) ?? [];
      const leads = await leadPhotos(sources);

      const images = await prepareArticleImages({
        slug: post.slug,
        title: post.title,
        excerpt: post.excerpt,
        body: post.body,
        candidateUrls: [...leads, post.hero_image, ...post.bodyImages].filter(foreign),
        referer: sources[0],
      });

      const { error } = await db
        .from("blog_posts")
        .update({
          hero_image: images.hero,
          hero_alt: images.heroAlt,
          og_image: images.hero || null,
          body: images.body,
        })
        .eq("id", post.id);
      if (!error) {
        fixed.push(post.slug);
        revalidatePath(`/journal/${post.slug}`);
      }
    })
  );
  if (fixed.length) {
    revalidatePath("/");
    revalidatePath("/journal");
  }
  return fixed;
}
