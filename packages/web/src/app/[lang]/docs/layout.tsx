import type { ReactNode } from "react";
import { DocsRootProvider } from "@/components/docs/root-provider";
import { isLocale } from "@/lib/locales";
import { DocsLayoutContent } from "@/lib/routes/docs-layout";

export default async function Layout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const locale = isLocale(lang) ? lang : "en";

  return (
    <DocsRootProvider locale={locale}>
      <DocsLayoutContent locale={locale}>{children}</DocsLayoutContent>
    </DocsRootProvider>
  );
}
