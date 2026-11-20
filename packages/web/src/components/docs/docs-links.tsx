import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/locales";

export function DocsLinks({
  locale,
  path,
  slug,
  title,
}: {
  locale: Locale;
  path: string;
  slug: string[] | undefined;
  title: string;
}) {
  const pathname = slug?.length ? `/docs/${slug.join("/")}` : "/docs";
  const params = new URLSearchParams({
    title: `Docs: ${title}`,
    body: `Page: https://miravo.litmus.dev${withLocale(locale, pathname)}`,
  });
  return (
    <div className="mt-10 flex flex-wrap gap-x-6 gap-y-2 border-t border-fd-border pt-4 text-sm text-fd-muted-foreground">
      <a
        className="hover:text-fd-foreground hover:underline"
        href={`https://github.com/litmusautomation/miravo/edit/main/packages/web/src/content/docs/${path}`}
      >
        {locale === "fr" ? "Modifier cette page" : "Edit this page"}
      </a>
      <a
        className="hover:text-fd-foreground hover:underline"
        href={`https://github.com/litmusautomation/miravo/issues/new?${params}`}
      >
        {locale === "fr" ? "Signaler un problème" : "Report an issue"}
      </a>
    </div>
  );
}
