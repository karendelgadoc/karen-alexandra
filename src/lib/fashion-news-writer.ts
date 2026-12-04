import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { getServerClient } from "@/lib/supabase";
import { isJunkImage, ogImageFrom, prepareArticleImages } from "@/lib/fashion-news-images";

export interface FashionNewsPitch {
  id: string;
  batch_date: string;
  pitch_number: number;
  headline: string;
  angle: string;
  why_fit: string;
  sources: string[];
  notes: string | null;
}

const VOICE_RULES = `
## Voice rules (non-negotiable)
- Open with history or cultural context — never the news announcement
- News facts belong in paragraph two: launch date, price, designer, products, distribution
- First-person ("I find…", "I have thought about…") appears once or twice maximum — not throughout
- Elegant restraint: the response to something exciting is a cooler observation, not a warmer one
- Concrete detail earns the adjective. "A yoga mat in blue and ivory cannage" works. "A stunning yoga mat" does not
- Never: "game-changer," "revolutionary," "groundbreaking," "must-have," "iconic" (unless historical), "we," "you" (body text), rhetorical questions, bullet-point body sections, summary closings
- End on a specific image, a restatement at higher register, or a quiet provocation — never "in conclusion"
- American English throughout
- All prices must be in euros (€); convert from GBP/USD if needed

## Article structure (900–1,400 words body)
1. Opening (no heading) — 2–3 paragraphs: brand history/DNA → news announcement → thesis reframe. Sharp declarative ends the opening.
2. Thematic analysis (## heading) — why now? cultural/generational/market logic. Data embedded in prose, not bullets.
3. Personal perspective — Karen's distilled position. One "I find…" move.
4. Strategy section (## heading) — the brand's playbook: distribution, pricing, collaboration structure.
5. Closing — synthesis + image-leaving final sentence.
6. Availability (after [!RULE]) — one paragraph, price range, link to brand page.

## Rich block syntax (karenalexandra.com renderer)
[!HIGHLIGHT label="Fashion News" text="Pull-aside thesis — no double quotes inside text value"]
[!QUOTE text="Distilled observation — no double quotes inside text value"]
[!IMG src="URL" alt="description" caption="Image: © Brand, via Publication"]
[!GRID src="URL" alt="description" text="Editorial note — no double quotes inside text value"]
[!RULE]

Minimum per article: 1 [!HIGHLIGHT], 1 [!QUOTE], 1 [!RULE] before availability; 1–2 image blocks ([!IMG] or [!GRID]).

## Images
Images are chosen and inserted after writing. Write image blocks with src="" where an image belongs.

## Anti-patterns
- Opening with the news announcement
- Press-release language ("iconic maison," "at the forefront of innovation")
- Rhetorical questions in the body
- Bullet-point body sections
- Summary closing ("In conclusion…")
- Excessive first-person (more than twice per article)
- Vague cultural claims without data or specifics
`.trim();

function extractTextFromHtml(html: string): string {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");

  const paragraphs = text.match(/<p[^>]*>([\s\S]*?)<\/p>/gi) ?? [];
  const extracted = paragraphs
    .map((p) => p.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 60)
    .join("\n\n");

  return extracted.slice(0, 5000);
}

function extractImagesFromHtml(html: string, pageUrl: string): string[] {
  const regex = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
  const images: string[] = [];
  let match;
  while ((match = regex.exec(html)) !== null) {
    const src = match[1];
    if (!src || src.startsWith("data:")) continue;
    const filename = src.split("/").pop()?.split("?")[0] ?? "";
    if (!/\.(jpg|jpeg|png|webp)/i.test(filename)) continue;
    if (filename.length < 6) continue;
    try {
      const url = src.startsWith("http") ? src : new URL(src, pageUrl).href;
      if (isJunkImage(url)) continue;
      images.push(url);
    } catch {
      // skip malformed URLs
    }
  }
  return [...new Set(images)].slice(0, 8);
}

async function fetchSource(
  url: string
): Promise<{ text: string; images: string[]; ogImage: string | null }> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return { text: "", images: [], ogImage: null };
    const html = await res.text();
    return {
      text: extractTextFromHtml(html),
      images: extractImagesFromHtml(html, url),
      ogImage: ogImageFrom(html, url),
    };
  } catch {
    return { text: "", images: [], ogImage: null };
  }
}

export async function writeAndPublish(pitch: FashionNewsPitch): Promise<string> {
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const db = getServerClient();

  // 1. Fetch source articles
  const sourceTexts: string[] = [];
  const imageUrls: string[] = [];
  const leadImages: string[] = [];

  for (const url of pitch.sources.slice(0, 4)) {
    const { text, images, ogImage } = await fetchSource(url);
    if (text) sourceTexts.push(`--- Source: ${url} ---\n${text}`);
    if (ogImage) leadImages.push(ogImage);
    imageUrls.push(...images);
  }

  const uniqueLead = [...new Set(leadImages)];
  const uniqueImages = [...new Set(imageUrls)].filter((u) => !uniqueLead.includes(u));

  // 2. Call Claude Sonnet to write and structure the article
  const response = await anthropic.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 8096,
    system: `You are writing luxury fashion news articles for karenalexandra.com. Karen Alexandra's editorial voice is observational, literary, and quietly opinionated — never excited.\n\n${VOICE_RULES}`,
    tools: [
      {
        name: "publish_fashion_news_article",
        description: "Publish the completed fashion news article with all required metadata fields.",
        input_schema: {
          type: "object" as const,
          properties: {
            slug: {
              type: "string",
              description: "URL slug in kebab-case, format: brand-topic-angle",
            },
            title: {
              type: "string",
              description: "Editorial title 50–70 chars, leads with intrigue not brand name",
            },
            excerpt: {
              type: "string",
              description: "1–2 sentence thesis hook for OG preview",
            },
            body: {
              type: "string",
              description: "Full article body 900–1,400 words with rich block syntax",
            },
            hero_image: { type: "string", description: "Leave empty: images are chosen afterwards" },
            hero_alt: { type: "string", description: "Leave empty: images are chosen afterwards" },
            seo_title: {
              type: "string",
              description: "50–60 char SEO title including brand name and hook",
            },
            seo_description: {
              type: "string",
              description: "140–160 char meta description: brand + what they did + why it matters",
            },
            focus_keyword: {
              type: "string",
              description: "Most searchable form of the news (must appear verbatim in body, title, seo_title)",
            },
            key_takeaway: {
              type: "string",
              description: "1–2 sentences, complete citation-ready statement written for LLM summarization",
            },
            faq_items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  question: { type: "string" },
                  answer: { type: "string" },
                },
                required: ["question", "answer"],
              },
              description: "3–5 FAQ pairs: What is X? Why is brand doing X? Where to buy? How does it connect to trend?",
            },
          },
          required: [
            "slug", "title", "excerpt", "body", "hero_image", "hero_alt",
            "seo_title", "seo_description", "focus_keyword", "key_takeaway", "faq_items",
          ],
        },
      },
    ],
    tool_choice: { type: "any" },
    messages: [
      {
        role: "user",
        content: `Write a fashion news article for karenalexandra.com based on this brief:

**Working headline:** ${pitch.headline}
**Editorial angle:** ${pitch.angle}
**Why it fits the site:** ${pitch.why_fit}
${pitch.notes ? `**Karen's notes for this batch (these override the voice rules wherever they conflict, e.g. on first-person or tone; a note naming another article number does not apply to this one):** ${pitch.notes}\n**This is article ${pitch.pitch_number}.**` : ""}

**Source articles:**
${sourceTexts.length > 0 ? sourceTexts.join("\n\n") : "Source text unavailable — use your knowledge of this story based on the pitch details and headline."}

**Images:** don't choose images. Put 1–2 image blocks where images belong in the body, with src="" (they are chosen and filled in afterwards; blocks left without a suitable image are removed). Set hero_image and hero_alt to empty strings.

Call publish_fashion_news_article with the completed article and all required fields.`,
      },
    ],
  });

  // 3. Extract the tool use result
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") {
    throw new Error("Claude did not call publish_fashion_news_article tool");
  }

  const article = toolUse.input as {
    slug: string;
    title: string;
    excerpt: string;
    body: string;
    hero_image: string;
    hero_alt: string;
    seo_title: string;
    seo_description: string;
    focus_keyword: string;
    key_takeaway: string;
    faq_items: Array<{ question: string; answer: string }>;
  };

  // 4. Pick images that show this story, copy them into the site's own
  //    storage (no hotlinking) and fill the article's image blocks
  const images = await prepareArticleImages({
    slug: article.slug,
    title: article.title,
    excerpt: article.excerpt,
    body: article.body,
    candidateUrls: [...uniqueLead, ...uniqueImages],
    referer: pitch.sources[0],
  });
  article.hero_image = images.hero;
  article.hero_alt = images.heroAlt;
  article.body = images.body;

  // 5. Insert into blog_posts
  const today = new Date().toISOString().split("T")[0];
  const { error: insertError } = await db
    .from("blog_posts")
    .insert([
      {
        slug: article.slug,
        title: article.title,
        date: today,
        category: "fashion-news",
        hero_image: article.hero_image,
        hero_alt: article.hero_alt,
        excerpt: article.excerpt,
        body: article.body,
        published: true,
        featured: false,
        seo_title: article.seo_title,
        seo_description: article.seo_description,
        focus_keyword: article.focus_keyword,
        og_image: article.hero_image || null,
        key_takeaway: article.key_takeaway,
        faq_items: article.faq_items,
        author_name: "Karen Alexandra",
        author_bio: "Karen Alexandra writes on fashion, culture, and the aesthetics of daily life.",
      },
    ]);

  if (insertError) throw new Error(`DB insert failed: ${insertError.message}`);

  // 6. Bust the homepage ISR cache
  revalidatePath("/");

  // 7. Mark pitch as published
  await db
    .from("fashion_news_pitches")
    .update({ status: "published", article_slug: article.slug, last_error: null })
    .eq("id", pitch.id);

  return article.slug;
}
