import Anthropic from "@anthropic-ai/sdk";
import { getServerClient, IMAGE_BUCKET } from "@/lib/supabase";

// Images for fashion-news articles.
//
// Articles must not hotlink images from other sites: the site's CSP and
// next/image only allow its own storage, and hotlinks break anyway. And a
// source page's images are often about something else (a magazine cover, a
// different brand's runway). So, for each article:
//   1. download the candidate images (source lead photos first);
//   2. show them to Claude with the article's title and excerpt, and let it
//      pick only images that clearly show the story's subject;
//   3. copy the picks into Supabase Storage and point the article at them.
// With no suitable image the article simply has none.

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const MAX_BYTES = 3_500_000; // stays under the API's 5 MB base64 image limit
const MIN_BYTES = 15_000; // smaller is an icon, avatar or thumbnail
const MAX_CANDIDATES = 10;
const MODEL = "claude-opus-5-5";

type MediaType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";
const EXT: Record<MediaType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

interface Candidate {
  url: string;
  bytes: Uint8Array;
  type: MediaType;
}

// Images that are never the story: magazine covers, logos, author headshots,
// tracking pixels, and thumbnails requested at a small width.
export function isJunkImage(url: string): boolean {
  const u = url.toLowerCase();
  if (/(^|[/_-])(cover|logo|icon|avatar|headshot|author|byline|placeholder|blank|pixel|sprite|badge)([/_.-]|$)/.test(u)) return true;
  const w = u.match(/[?&](?:w|width|resize)=(\d+)/);
  if (w && Number(w[1]) < 600) return true;
  return false;
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&#0?38;/g, "&");
}

export const BROWSER_HEADERS = {
  "User-Agent": BROWSER_UA,
  Accept: "text/html,application/xhtml+xml",
  "Accept-Language": "en",
};

const COVERAGE_TOOL: Anthropic.Beta.BetaTool = {
  name: "submit_coverage",
  description: "Submit the articles found about this story.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      urls: {
        type: "array",
        items: { type: "string" },
        description: "Up to 6 URLs of articles reporting this specific story, taken from the search results",
      },
    },
    required: ["urls"],
  },
};

/**
 * Searches the web for press coverage of a story: the editorial articles
 * whose lead photos are the best images for it (the same step the
 * fashion-news skill takes by hand). Returns article URLs, best first.
 */
export async function findCoverage(story: { title: string; excerpt: string }): Promise<string[]> {
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: "user",
      content: `Find press coverage of this luxury fashion news story, so that its photographs can illustrate an article about it.

Title: ${story.title}
Summary: ${story.excerpt}

Search the web and pick up to 6 articles from fashion, business or regional press that report this specific story. Prefer articles likely to carry press or editorial photographs of the people, products, venue or show involved (for example FashionUnited, The Impression, WWD, Vogue, Dazed, W Magazine, Hypebeast, Wallpaper, Reuters coverage, local press for a venue). Never a section, topic, tag or home page. Only use URLs that appeared in your search results. Then call submit_coverage once.`,
    },
  ];

  try {
    for (let round = 0; round < 3; round++) {
      const res = await anthropic.beta.messages.create({
        model: MODEL,
        max_tokens: 4000,
        output_config: { effort: "low" },
        tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 4 }, COVERAGE_TOOL],
        messages,
      });
      if (res.stop_reason === "refusal") return [];
      const submit = res.content.find(
        (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use" && b.name === "submit_coverage"
      );
      if (submit) {
        const urls = (submit.input as { urls?: unknown }).urls;
        return Array.isArray(urls)
          ? [...new Set(urls.filter((u): u is string => typeof u === "string" && /^https?:\/\//.test(u)))].slice(0, 6)
          : [];
      }
      messages.push({ role: "assistant", content: res.content });
      if (res.stop_reason !== "pause_turn") {
        messages.push({ role: "user", content: "Please call submit_coverage now." });
      }
    }
  } catch (err) {
    console.error("[fashion-news-images] coverage search failed:", err);
  }
  return [];
}

/** The lead photo (og:image) of each page, in order. */
export async function leadPhotos(pages: string[]): Promise<string[]> {
  const found = await Promise.all(
    pages.map(async (url) => {
      try {
        const res = await fetch(url, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(12000) });
        return res.ok ? ogImageFrom(await res.text(), url) : null;
      } catch {
        return null;
      }
    })
  );
  return [...new Set(found.filter((u): u is string => !!u))];
}

export function ogImageFrom(html: string, pageUrl: string): string | null {
  const m =
    html.match(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ??
    html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
  if (!m) return null;
  try {
    const url = new URL(decodeEntities(m[1]), pageUrl).href;
    return isJunkImage(url) ? null : url;
  } catch {
    return null;
  }
}

async function download(url: string, referer?: string): Promise<Candidate | null> {
  try {
    const res = await fetch(decodeEntities(url), {
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "image/webp,image/png,image/jpeg,image/*;q=0.8",
        ...(referer ? { Referer: referer } : {}),
      },
      signal: AbortSignal.timeout(15000),
      redirect: "follow",
    });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!(type in EXT)) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length < MIN_BYTES || bytes.length > MAX_BYTES) return null;
    return { url, bytes, type: type as MediaType };
  } catch {
    return null;
  }
}

async function store(c: Candidate, slug: string, index: number): Promise<string | null> {
  const db = getServerClient();
  const safeSlug = slug.replace(/[^a-z0-9-]/gi, "").slice(0, 80) || "article";
  const key = `fashion-news/${safeSlug}/${index}.${EXT[c.type]}`;
  const { error } = await db.storage
    .from(IMAGE_BUCKET)
    .upload(key, c.bytes, { contentType: c.type, cacheControl: "31536000", upsert: true });
  if (error) return null;
  return db.storage.from(IMAGE_BUCKET).getPublicUrl(key).data.publicUrl;
}

interface Choice {
  hero_index: number; // 0 = none
  hero_alt: string;
  body_images: { index: number; alt: string; caption: string }[];
}

const CHOICE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    hero_index: { type: "integer", description: "Number of the hero image, or 0 for none" },
    hero_alt: { type: "string" },
    body_images: {
      type: "array",
      description: "Up to 2 more images for the article body, in reading order",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          index: { type: "integer" },
          alt: { type: "string" },
          caption: { type: "string", description: 'Format: "Image: © [Brand or photographer], via [Publication]"' },
        },
        required: ["index", "alt", "caption"],
      },
    },
  },
  required: ["hero_index", "hero_alt", "body_images"],
};

async function chooseImages(
  article: { title: string; excerpt: string },
  candidates: Candidate[]
): Promise<Choice> {
  const none: Choice = { hero_index: 0, hero_alt: "", body_images: [] };
  if (candidates.length === 0) return none;

  const content: Anthropic.ContentBlockParam[] = [
    {
      type: "text",
      text: `Pick images for this luxury fashion news article.

Title: ${article.title}
Summary: ${article.excerpt}

Rules:
- Use an image only if it clearly shows this story's subject: the brand, its designer or executive named in the story, its collection, products, store or show. An image of a different brand, an unrelated runway, a magazine cover, a logo, a chart, a screenshot of a web page or an author photo is never acceptable.
- Prefer editorial photographs with good resolution.
- The hero is shown as a wide 16:7 strip, cropped near the top: prefer a landscape image for it. A portrait works only if the face or subject is in the upper part of the frame.
- Choosing no image is better than choosing an unrelated one.
- Each image may be used once. Captions credit the publication the image came from (its web address is given).

The candidates follow, numbered from 1.`,
    },
  ];
  candidates.forEach((c, i) => {
    content.push({ type: "text", text: `Image ${i + 1} (from ${new URL(c.url).hostname}):` });
    content.push({
      type: "image",
      source: { type: "base64", media_type: c.type, data: Buffer.from(c.bytes).toString("base64") },
    });
  });

  try {
    const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const res = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: "low", format: { type: "json_schema", schema: CHOICE_SCHEMA } },
      messages: [{ role: "user", content }],
    });
    if (res.stop_reason === "refusal") return none;
    const text = res.content.find((b) => b.type === "text");
    if (!text || text.type !== "text") return none;
    const parsed = JSON.parse(text.text) as Choice;
    const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= candidates.length;
    const used = new Set<number>();
    const hero = valid(parsed.hero_index) ? parsed.hero_index : 0;
    if (hero) used.add(hero);
    const body = (parsed.body_images ?? [])
      .filter((b) => valid(b.index) && !used.has(b.index) && used.add(b.index))
      .slice(0, 2);
    return { hero_index: hero, hero_alt: parsed.hero_alt ?? "", body_images: body };
  } catch (err) {
    console.error("[fashion-news-images] choosing images failed:", err);
    return none;
  }
}

const BLOCK_RE = /\[!(IMG|GRID-LEFT|GRID)\b[^\]]*\]/g;

function attr(block: string, name: string): string {
  return block.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
}

// Alt text and captions follow the article rules too: no em dash.
function noDash(s: string): string {
  return s.replace(/\s*—\s*/g, ", ");
}

function clean(s: string): string {
  return noDash(s).replace(/"/g, "'").replace(/[[\]]/g, "");
}

/**
 * Chooses, copies and places the images for an article. The body's existing
 * [!IMG]/[!GRID] blocks are filled in order with the chosen images; blocks
 * left over are removed (a GRID keeps its text as a paragraph).
 */
export async function prepareArticleImages(opts: {
  slug: string;
  title: string;
  excerpt: string;
  body: string;
  candidateUrls: string[];
  referer?: string;
}): Promise<{ hero: string; heroAlt: string; body: string }> {
  const urls = [...new Set(opts.candidateUrls.filter((u) => u && !isJunkImage(u)))];
  const downloaded: Candidate[] = [];
  for (const u of urls) {
    if (downloaded.length >= MAX_CANDIDATES) break;
    const c = await download(u, opts.referer);
    if (c) downloaded.push(c);
  }

  const choice = await chooseImages({ title: opts.title, excerpt: opts.excerpt }, downloaded);

  let n = 0;
  const hero = choice.hero_index ? await store(downloaded[choice.hero_index - 1], opts.slug, n++) : null;
  const bodyImages: { url: string; alt: string; caption: string }[] = [];
  for (const b of choice.body_images) {
    const url = await store(downloaded[b.index - 1], opts.slug, n++);
    if (url) bodyImages.push({ url, alt: b.alt, caption: b.caption });
  }

  let body = opts.body;
  let next = 0;
  for (const block of opts.body.match(BLOCK_RE) ?? []) {
    const img = bodyImages[next];
    const kind = block.match(/^\[!(GRID-LEFT|GRID|IMG)/)?.[1] ?? "IMG";
    let replacement: string;
    if (img) {
      next++;
      replacement =
        kind === "IMG"
          ? `[!IMG src="${img.url}" alt="${clean(img.alt)}" caption="${clean(img.caption)}"]`
          : `[!${kind} src="${img.url}" alt="${clean(img.alt)}" text="${attr(block, "text")}"]`;
    } else {
      replacement = kind === "IMG" ? "" : attr(block, "text");
    }
    body = body.replace(block, replacement);
  }
  body = body.replace(/\n{3,}/g, "\n\n").trim();

  return { hero: hero ?? "", heroAlt: hero ? noDash(choice.hero_alt) : "", body };
}
