-- Topic of a fashion-news article: drives the "Read by topic" tags on
-- /fashion-news. Values are the slugs in src/lib/fashion-news-topics.ts.
alter table blog_posts add column if not exists topic text;
create index if not exists blog_posts_topic_idx on blog_posts (topic);
