export const locales = ["en", "fr"] as const;

export type Locale = (typeof locales)[number];

export function isLocale(value: string): value is Locale {
  return locales.includes(value as Locale);
}

export function withLocale(locale: Locale, pathname = "/"): string {
  if (locale === "en") {
    return pathname;
  }

  if (pathname === "/") {
    return "/fr";
  }

  return `/fr${pathname}`;
}
