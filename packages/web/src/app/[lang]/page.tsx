import type { Metadata } from "next";
import { isLocale } from "@/lib/locales";
import { generateHomeMetadata, HomePageContent } from "@/lib/routes/home-page";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const { lang } = await params;
  const locale = isLocale(lang) ? lang : "en";
  return generateHomeMetadata(locale);
}

export default async function HomePage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  const locale = isLocale(lang) ? lang : "en";

  return <HomePageContent locale={locale} />;
}
