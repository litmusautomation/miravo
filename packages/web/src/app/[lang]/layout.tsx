import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { isLocale, locales } from "@/lib/locales";
import { LocaleShell } from "@/lib/routes/locale-shell";

export function generateStaticParams() {
  return locales
    .filter((lang) => lang !== "en")
    .map((lang) => ({
      lang,
    }));
}

export default async function LocaleLayout({
  children,
  params,
}: Readonly<{
  children: ReactNode;
  params: Promise<{ lang: string }>;
}>) {
  const { lang } = await params;

  if (!isLocale(lang)) {
    notFound();
  }

  return <LocaleShell locale={lang}>{children}</LocaleShell>;
}
