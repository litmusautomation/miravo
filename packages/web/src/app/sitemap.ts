import type { MetadataRoute } from "next";
import { locales, withLocale } from "@/lib/locales";
import { SITE_URL } from "@/lib/site-metadata";
import { source } from "@/lib/source";

export const dynamic = "force-static";

function toAbsolute(pathname: string): string {
  return new URL(pathname, SITE_URL).toString();
}

function withTrailingSlash(pathname: string): string {
  return pathname.endsWith("/") ? pathname : `${pathname}/`;
}

function languageAlternates(pathname: string) {
  return {
    en: toAbsolute(withTrailingSlash(withLocale("en", pathname))),
    fr: toAbsolute(withTrailingSlash(withLocale("fr", pathname))),
  };
}

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const entries: MetadataRoute.Sitemap = [];

  const addEntry = (locale: (typeof locales)[number], pathname: string, priority: number) => {
    entries.push({
      url: toAbsolute(withTrailingSlash(withLocale(locale, pathname))),
      lastModified: now,
      changeFrequency: "weekly",
      priority,
      alternates: { languages: languageAlternates(pathname) },
    });
  };

  for (const locale of locales) {
    addEntry(locale, "/", 1);
    addEntry(locale, "/docs", 0.9);
  }

  for (const locale of locales) {
    for (const params of source.generateParams()) {
      if (params.lang !== locale) continue;
      const slug = params.slug?.join("/");
      if (!slug) continue;
      addEntry(locale, `/docs/${slug}`, 0.7);
    }
  }

  return entries;
}
