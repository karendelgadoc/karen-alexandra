// Kept separate from supabase.ts so client components can build image URLs
// without pulling the Supabase SDK into the public bundle.

/** Public storage bucket that holds every site and blog image. */
export const IMAGE_BUCKET = "blog-images";

/** Public URL of an object in the image bucket, e.g. storageUrl("site/IMG_4534.jpg"). */
export function storageUrl(key: string): string {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const path = key.split("/").map(encodeURIComponent).join("/");
  return `${base}/storage/v1/object/public/${IMAGE_BUCKET}/${path}`;
}
