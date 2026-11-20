import { isLocale } from "@/lib/locales";
import { renderHomeOgImage } from "@/lib/routes/home-og";

export const dynamic = "force-static";
export const revalidate = false;

type RouteParams = { lang: string };

export async function GET(_req: Request, { params }: { params: Promise<RouteParams> }) {
  const { lang } = await params;
  return renderHomeOgImage(isLocale(lang) ? lang : "en");
}

export function generateStaticParams() {
  return [{ lang: "fr" }];
}
