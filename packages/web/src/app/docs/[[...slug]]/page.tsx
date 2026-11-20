import type { Metadata } from "next";
import { DocsPageContent, generateDocsMetadata } from "@/lib/routes/docs-page";
import { source } from "@/lib/source";

type DocsPageParams = {
  slug?: string[];
};

export const dynamicParams = false;

export function generateStaticParams() {
  const docsParams = source
    .generateParams()
    .filter((params) => params.lang === "en")
    .map(({ slug }) => ({ slug }));
  const deletedParams = [{ slug: ["reference", "lint-rules"] }];

  return [...docsParams, ...deletedParams];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<DocsPageParams>;
}): Promise<Metadata> {
  const { slug } = await params;
  return generateDocsMetadata("en", slug);
}

export default async function Page({ params }: { params: Promise<DocsPageParams> }) {
  const { slug } = await params;
  return <DocsPageContent locale="en" slug={slug} />;
}
