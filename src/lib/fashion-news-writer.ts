import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { getServerClient } from "@/lib/supabase";
import { FASHION_NEWS_TOPICS, TOPIC_SLUGS, isTopic } from "@/lib/fashion-news-topics";
import {
  BROWSER_HEADERS,
  findCoverage,
  isJunkImage,
  leadPhotos,
  ogImageFrom,
  prepareArticleImages,
} from "@/lib/fashion-news-images";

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
- Never first person. The article is not written as Karen and never presents her point of view: no "I", "me", "my", "I find", "in my view", "from my perspective", and no "we" or "our". State positions as observations about the subject ("The move reads as...", "The choice is revealing because...").
- Never use the em dash character (U+2014) anywhere: title, excerpt, body, block text, captions, SEO fields, FAQ. Use a comma, colon, semicolon, parentheses or a new sentence instead. Don't substitute a spaced hyphen either.
- Open with history or cultural context, never with the news announcement.
- News facts belong in paragraph two: launch date, price, designer, products, distribution.
- Elegant restraint: the response to something exciting is a cooler observation, not a warmer one.
- Concrete detail earns the adjective. "A yoga mat in blue and ivory cannage" works. "A stunning yoga mat" does not.
- Never: "game-changer", "revolutionary", "groundbreaking", "must-have", "iconic" (unless historical), "you" in body text, rhetorical questions, bullet-point body sections, summary closings.
- End on a specific image, a restatement at a higher register, or a quiet provocation. Never "in conclusion".
- American English throughout.
- All prices in euros (€); convert from GBP or USD if needed.

## Article structure (900 to 1,400 words of body)
1. Opening (no heading), 2 or 3 paragraphs: brand history and DNA, then the news, then the thesis reframe. A sharp declarative sentence ends the opening.
2. Thematic analysis (## heading): why now? The cultural, generational or market logic, with data embedded in prose, not bullets.
3. Interpretation: the article's distilled position, stated as an observation about the subject, never in first person.
4. Strategy section (## heading): the brand's playbook, such as distribution, pricing and collaboration structure.
5. Closing: synthesis and a final sentence that leaves an image.
6. Availability (after [!RULE]): one paragraph with the price range and a link to the brand page.

## Rich block syntax (karenalexandra.com renderer)
[!HIGHLIGHT label="Fashion News" text="Pull-aside thesis. No double quotes inside the text value."]
[!QUOTE text="Distilled observation. No double quotes inside the text value."]
[!IMG src="" alt="description" caption="Image: © Brand, via Publication"]
[!GRID src="" alt="description" text="Editorial note. No double quotes inside the text value."]
[!RULE]

Minimum per article: 1 [!HIGHLIGHT], 1 [!QUOTE], 1 [!RULE] before availability, and 1 or 2 image blocks ([!IMG] or [!GRID]).

## Images
Images are chosen and inserted after writing. Write image blocks with src="" where an image belongs.

## Anti-patterns
- Opening with the news announcement
- Press-release language ("iconic maison", "at the forefront of innovation")
- Rhetorical questions in the body
- Bullet-point body sections
- Summary closing ("In conclusion...")
- Any first person, or writing as if Karen were speaking
- Any em dash
- Vague cultural claims without data or specifics
`.trim();

// Checks the rules a model most often slips on. Returns the problems found.
const FIRST_PERSON_RE = /(^|[^\w'])(I|I'm|I've|I'd|I'll|me|my|mine|myself|we|our|ours|us)(?![\w'])/;
function ruleViolations(article: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const texts: [string, string][] = [];
  for (const [k, v] of Object.entries(article)) {
    if (typeof v === "string") texts.push([k, v]);
  }
  const faq = Array.isArray(article.faq_items) ? (article.faq_items as { question?: string; answer?: string }[]) : [];
  faq.forEach((f, i) => texts.push([`faq_items[${i}].answer`, String(f.answer ?? "")]));
  for (const [field, text] of texts) {
    if (text.includes("\u2014")) problems.push(`${field} contains an em dash (U+2014).`);
    // FAQ questions are written in the reader's voice ("Where can I buy..."), so they are not checked.
    const prose = text.replace(/\[!(IMG|GRID-LEFT|GRID)[^\]]*\]/g, "").replace(/https?:\/\/\S+/g, "");
    const m = prose.match(FIRST_PERSON_RE);
    if (m && !["slug", "hero_image", "focus_keyword", "topic"].includes(field)) {
      problems.push(`${field} uses first person ("${m[2]}").`);
    }
  }
  return problems;
}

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
    const res = await fetch(url, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(12000) });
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
  const request = {
    model: "claude-sonnet-4-6",
    max_tokens: 8096,
    system: `You are writing luxury fashion news articles for karenalexandra.com. The site's editorial voice is observational, literary and quietly opinionated, never excited, and never in the first person.\n\n${VOICE_RULES}`,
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
            topic: {
              type: "string",
              enum: TOPIC_SLUGS,
              description: `The one topic the story belongs to, for the topic tags on the fashion news page: ${FASHION_NEWS_TOPICS.map((t) => `${t.slug} (${t.hint})`).join("; ")}`,
            },
          },
          required: [
            "slug", "title", "excerpt", "body", "hero_image", "hero_alt",
            "seo_title", "seo_description", "focus_keyword", "key_takeaway", "faq_items", "topic",
          ],
        },
      },
    ],
    tool_choice: { type: "any" as const },
  };
  const messages: Anthropic.MessageParam[] = [
      {
        role: "user",
        content: `Write a fashion news article for karenalexandra.com based on this brief:

**Working headline:** ${pitch.headline}
**Editorial angle:** ${pitch.angle}
**Why it fits the site:** ${pitch.why_fit}
${pitch.notes ? `**Karen's notes for this batch (these override the voice rules wherever they conflict, except that first person and em dashes are never allowed; a note naming another article number does not apply to this one):** ${pitch.notes}\n**This is article ${pitch.pitch_number}.**` : ""}

**Source articles:**
${sourceTexts.length > 0 ? sourceTexts.join("\n\n") : "Source text unavailable: use your knowledge of this story based on the pitch details and headline."}

**Images:** don't choose images. Put 1–2 image blocks where images belong in the body, with src="" (they are chosen and filled in afterwards; blocks left without a suitable image are removed). Set hero_image and hero_alt to empty strings.

Call publish_fashion_news_article with the completed article and all required fields.`,
      },
  ];

  // 3. Get the article; send it back for correction while it breaks the
  //    rules a model most often slips on (first person, em dashes).
  type Article = {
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
    topic: string;
  };
  let article: Article | null = null;
  let problems: string[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await anthropic.messages.create({ ...request, messages });
    const toolUse = response.content.find((b) => b.type === "tool_use");
    if (!toolUse || toolUse.type !== "tool_use") {
      throw new Error("Claude did not call publish_fashion_news_article tool");
    }
    article = toolUse.input as Article;
    problems = ruleViolations(article as unknown as Record<string, unknown>);
    if (problems.length === 0) break;
    messages.push({ role: "assistant", content: response.content });
    messages.push({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: toolUse.id,
          is_error: true,
          content: `Not published. Fix these and call publish_fashion_news_article again with the full corrected article:\n- ${problems.join("\n- ")}\nRemember: never first person, never the em dash character.`,
        },
      ],
    });
  }
  if (!article) throw new Error("No article was written");
  // Em dashes are safe to fix mechanically; first person is not.
  const noDash = (t: string) => t.replace(/\s*\u2014\s*/g, ", ");
  for (const k of Object.keys(article) as (keyof Article)[]) {
    const v = article[k];
    if (typeof v === "string") (article[k] as string) = noDash(v);
  }
  article.faq_items = (article.faq_items ?? []).map((f) => ({ question: noDash(f.question), answer: noDash(f.answer) }));
  problems = ruleViolations(article as unknown as Record<string, unknown>);
  if (problems.length > 0) {
    throw new Error(`Article still breaks the voice rules: ${problems.join(" ")}`);
  }

  // 4. Images, the way the fashion-news skill finds them: search for press
  //    coverage of the story and take each article's lead photo, then the
  //    sources' own photos. Claude keeps only images that show the story;
  //    they are copied into the site's own storage (no hotlinking) and fill
  //    the article's image blocks.
  const coverage = (await findCoverage({ title: article.title, excerpt: article.excerpt })).filter(
    (u) => !pitch.sources.includes(u)
  );
  const coverageLeads = await leadPhotos(coverage);
  const images = await prepareArticleImages({
    slug: article.slug,
    title: article.title,
    excerpt: article.excerpt,
    body: article.body,
    candidateUrls: [...coverageLeads, ...uniqueLead, ...uniqueImages],
    referer: coverage[0] ?? pitch.sources[0],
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
        topic: isTopic(article.topic) ? article.topic : null,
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
