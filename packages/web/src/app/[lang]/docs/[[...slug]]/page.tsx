import type { Metadata } from "next";
import { isLocale } from "@/lib/locales";
import { DocsPageContent, generateDocsMetadata } from "@/lib/routes/docs-page";
import { source } from "@/lib/source";

type DocsPageParams = {
  lang: string;
  slug?: string[];
};

export const dynamicParams = false;

export function generateStaticParams() {
  const docsParams = source.generateParams().filter((params) => params.lang !== "en");
  const deletedParams = [{ lang: "fr", slug: ["reference", "lint-rules"] }];

  return [...docsParams, ...deletedParams];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<DocsPageParams>;
}): Promise<Metadata> {
  const { lang, slug } = await params;
  const locale = isLocale(lang) ? lang : "en";
  return generateDocsMetadata(locale, slug);
}

export default async function Page({ params }: { params: Promise<DocsPageParams> }) {
  const { lang, slug } = await params;
  const locale = isLocale(lang) ? lang : "en";
  return <DocsPageContent locale={locale} slug={slug} />;
}
