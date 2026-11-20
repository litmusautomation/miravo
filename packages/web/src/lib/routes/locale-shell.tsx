import type { ReactNode } from "react";
import { DocumentLanguage } from "@/components/site/document-language";
import type { Locale } from "@/lib/locales";

export function LocaleShell({
  children,
  locale,
}: Readonly<{
  children: ReactNode;
  locale: Locale;
}>) {
  return (
    <div lang={locale}>
      <DocumentLanguage lang={locale} />
      {children}
    </div>
  );
}
