import { notFound } from "next/navigation";
import { ImageResponse } from "next/og";
import { formatDocsPageTitle } from "@/lib/docs/format-page-title";
import { isLocale } from "@/lib/locales";
import { getPageImage, source } from "@/lib/source";
import { fonts, generate, logoSrc } from "./generate";

export const dynamic = "force-static";
export const revalidate = false;

type RouteParams = { lang: string; slug: string[] };

export async function GET(_req: Request, { params }: { params: Promise<RouteParams> }) {
  const { lang, slug } = await params;
  const locale = isLocale(lang) ? lang : "en";
  const page = source.getPage(slug.slice(0, -1), locale);
  if (!page) notFound();

  const section = page.slugs[0] ?? "start";
  const [src, resolvedFonts] = await Promise.all([logoSrc, fonts]);

  // biome-ignore lint/performance/noImgElement: next/og ImageResponse renders plain JSX, not next/image
  const icon = <img src={src} width={48} height={48} alt="" style={{ marginTop: 6 }} />;

  return new ImageResponse(
    generate({
      title: formatDocsPageTitle(page.data.title ?? ""),
      ...(page.data.description && { description: page.data.description }),
      section,
      icon,
    }),
    { width: 1200, height: 630, fonts: resolvedFonts },
  );
}

export function generateStaticParams() {
  return source.getPages("fr").map((page) => ({
    lang: "fr",
    slug: getPageImage(page).segments,
  }));
}
