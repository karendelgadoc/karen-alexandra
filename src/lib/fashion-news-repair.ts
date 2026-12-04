import { revalidatePath } from "next/cache";
import { getServerClient } from "@/lib/supabase";
import { findCoverage, leadPhotos, prepareArticleImages } from "@/lib/fashion-news-images";

// Fixes recent fashion-news posts whose images still point at other sites
// (written before images were chosen and copied into storage). Candidates are
// the lead photos of press coverage of the story (found by web search), of
// the pitch's sources, and the post's current images; only those that show
// the story are kept, copied into storage.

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
      const coverage = (await findCoverage({ title: post.title, excerpt: post.excerpt })).filter(
        (u) => !sources.includes(u)
      );
      const leads = await leadPhotos([...coverage, ...sources.slice(0, 4)]);

      const images = await prepareArticleImages({
        slug: post.slug,
        title: post.title,
        excerpt: post.excerpt,
        body: post.body,
        candidateUrls: [...leads, post.hero_image, ...post.bodyImages].filter(foreign),
        referer: coverage[0] ?? sources[0],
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
