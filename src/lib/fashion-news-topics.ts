// Topics for fashion-news articles: the "Read by topic" tags on /fashion-news.
// Stored in blog_posts.topic as the slug. Safe to import from client code.

export const FASHION_NEWS_TOPICS = [
  { slug: "runway", label: "Runway", hint: "shows, collections, presentations" },
  { slug: "couture", label: "Couture", hint: "haute couture and couture week" },
  { slug: "designers", label: "Designers", hint: "creative director appointments, exits, profiles" },
  { slug: "industry", label: "Industry", hint: "business, executives, groups, earnings, pricing, retail" },
  { slug: "launches", label: "Launches", hint: "new products, lines, drops, stores" },
  { slug: "collaborations", label: "Collaborations", hint: "partnerships between a house and another brand, artist or institution" },
  { slug: "beauty-wellness", label: "Beauty & Wellness", hint: "beauty, fragrance, wellness" },
  { slug: "culture", label: "Culture", hint: "exhibitions, film, art, the culture around fashion" },
] as const;

export type FashionNewsTopic = (typeof FASHION_NEWS_TOPICS)[number]["slug"];

export const TOPIC_SLUGS = FASHION_NEWS_TOPICS.map((t) => t.slug) as FashionNewsTopic[];

export function topicLabel(slug: string | null | undefined): string {
  return FASHION_NEWS_TOPICS.find((t) => t.slug === slug)?.label ?? "Fashion News";
}

export function isTopic(slug: string | null | undefined): slug is FashionNewsTopic {
  return !!slug && (TOPIC_SLUGS as string[]).includes(slug);
}
