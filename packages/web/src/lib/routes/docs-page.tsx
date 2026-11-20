import type { DocData } from "fumadocs-mdx/runtime/types";
import { MarkdownCopyButton, ViewOptionsPopover } from "fumadocs-ui/layouts/docs/page";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/page";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { APIPage } from "@/components/docs/api-page";
import { DocsLinks } from "@/components/docs/docs-links";
import { getMDXComponents } from "@/components/mdx";
import { JsonLd } from "@/components/site/json-ld";
import { formatDocsPageTitle } from "@/lib/docs/format-page-title";
import { getDocsSection, getDocsSectionColorVar } from "@/lib/docs/sections";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/locales";
import { getAdminApiPageProps } from "@/lib/openapi";
import { buildPageMetadata, SITE_NAME, SITE_URL } from "@/lib/site-metadata";
import { getPageImage, source } from "@/lib/source";

type DocsPageSlug = string[] | undefined;

function withTrailingSlash(pathname: string): string {
  return pathname.endsWith("/") ? pathname : `${pathname}/`;
}

function getCanonicalUrl(locale: Locale, pathname: string): string {
  return new URL(withTrailingSlash(withLocale(locale, pathname)), SITE_URL).toString();
}

function formatBreadcrumbName(segment: string): string {
  return segment.replaceAll("-", " ").replace(/\b\w/g, (match) => match.toUpperCase());
}

function getBreadcrumbJsonLd({
  locale,
  pathname,
  slug,
  title,
}: {
  locale: Locale;
  pathname: string;
  slug: string[];
  title: string;
}) {
  const itemListElement = [
    {
      "@type": "ListItem",
      position: 1,
      name: "Docs",
      item: getCanonicalUrl(locale, "/docs"),
    },
  ];

  slug.forEach((segment, index) => {
    const currentSlug = slug.slice(0, index + 1);
    itemListElement.push({
      "@type": "ListItem",
      position: index + 2,
      name: index === slug.length - 1 ? title : formatBreadcrumbName(segment),
      item: getCanonicalUrl(locale, `/docs/${currentSlug.join("/")}`),
    });
  });

  if (slug.length === 0) {
    const docsBreadcrumb = itemListElement[0];
    if (docsBreadcrumb) {
      docsBreadcrumb.name = title;
      docsBreadcrumb.item = getCanonicalUrl(locale, pathname);
    }
  }

  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement,
  } as const;
}

function getTechArticleJsonLd({
  description,
  lastModified,
  locale,
  pathname,
  title,
}: {
  description: string;
  lastModified?: Date;
  locale: Locale;
  pathname: string;
  title: string;
}) {
  const canonicalUrl = getCanonicalUrl(locale, pathname);
  const modified = lastModified?.toISOString();

  return {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: title,
    description,
    ...(modified ? { datePublished: modified, dateModified: modified } : {}),
    inLanguage: locale,
    mainEntityOfPage: canonicalUrl,
    url: canonicalUrl,
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      logo: {
        "@type": "ImageObject",
        url: new URL("/miravo-logo.webp", SITE_URL).toString(),
      },
    },
  } as const;
}

export async function generateDocsMetadata(locale: Locale, slug: DocsPageSlug): Promise<Metadata> {
  const page = source.getPage(slug, locale);

  if (!page) {
    return {};
  }

  const pathname = slug?.length ? `/docs/${slug.join("/")}` : "/docs";
  const title = formatDocsPageTitle(page.data.title ?? "Docs");

  return buildPageMetadata({
    locale,
    pathname,
    title,
    description: page.data.description ?? "",
    ogImageUrl: getPageImage(page).url,
  });
}

export async function DocsPageContent({ locale, slug }: { locale: Locale; slug: DocsPageSlug }) {
  const page = source.getPage(slug, locale);

  if (!page) {
    notFound();
  }

  const title = formatDocsPageTitle(page.data.title ?? "Docs");

  if (slug?.join("/") === "openapi/admin-api") {
    const apiPageProps = await getAdminApiPageProps();

    return (
      <DocsPage full>
        <DocsTitle>{title}</DocsTitle>
        <DocsDescription>{page.data.description}</DocsDescription>
        <DocsBody>
          <APIPage {...apiPageProps} />
          <DocsLinks locale={locale} path={page.path} slug={slug} title={title} />
        </DocsBody>
      </DocsPage>
    );
  }

  const pageData = page.data as typeof page.data &
    DocData & {
      full?: boolean;
      lastModified?: string | Date;
    };
  const MDXContent = pageData.body;
  const docsPageProps =
    pageData.full === undefined
      ? { toc: pageData.toc }
      : { full: pageData.full, toc: pageData.toc };

  const sectionColor = getDocsSectionColorVar(getDocsSection(slug?.join("/")));
  const tocStyle = { "--color-fd-primary": sectionColor } as CSSProperties;
  const lastModified = pageData.lastModified ? new Date(pageData.lastModified) : undefined;
  const lastUpdateProp = lastModified ? { lastUpdate: lastModified } : {};
  const slugSegments = slug ?? [];
  const pathname = slugSegments.length ? `/docs/${slugSegments.join("/")}` : "/docs";
  const markdownPath = slug?.join("/");
  const markdownUrl = markdownPath
    ? `${withLocale(locale, "/docs")}/${markdownPath}.mdx`
    : `${withLocale(locale, "/docs")}/index.mdx`;
  const githubUrl = `https://github.com/litmusautomation/miravo/blob/main/packages/web/src/content/docs/${page.path}`;

  return (
    <DocsPage
      {...docsPageProps}
      {...lastUpdateProp}
      tableOfContent={{ style: "clerk", container: { style: tocStyle } }}
    >
      <JsonLd data={getBreadcrumbJsonLd({ locale, pathname, slug: slugSegments, title })} />
      <JsonLd
        data={getTechArticleJsonLd({
          description: page.data.description ?? "",
          locale,
          pathname,
          title,
          ...(lastModified ? { lastModified } : {}),
        })}
      />
      <DocsTitle>{title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <div className="flex flex-row flex-wrap items-center gap-2 border-b border-[color:var(--color-fd-border)] pt-2 pb-6">
          <MarkdownCopyButton markdownUrl={markdownUrl} />
          <ViewOptionsPopover githubUrl={githubUrl} markdownUrl={markdownUrl} />
        </div>
        <MDXContent components={getMDXComponents()} />
        <DocsLinks locale={locale} path={page.path} slug={slug} title={title} />
      </DocsBody>
    </DocsPage>
  );
}
