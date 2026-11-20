import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { createElement } from "react";
import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/locales";

type NavLink = {
  href: string;
  label: string;
};

const GITHUB_URL = "https://github.com/litmusautomation/miravo";

const navigationLabels = {
  en: {
    builtInTemplates: "Built-in Templates",
    docs: "Docs",
    installation: "Installation",
  },
  fr: {
    builtInTemplates: "Templates intégrés",
    docs: "Docs",
    installation: "Installation",
  },
} as const satisfies Record<
  Locale,
  {
    builtInTemplates: string;
    docs: string;
    installation: string;
  }
>;

export function getSiteLinks(locale: Locale): NavLink[] {
  const copy = navigationLabels[locale];

  return [
    ...homeCopy[locale].nav.map((link) => ({
      href: withLocale(locale, link.href),
      label: link.label,
    })),
    { href: withLocale(locale, "/docs"), label: copy.docs },
  ];
}

export function getDocsLayoutOptions(locale: Locale): BaseLayoutProps {
  return {
    nav: {
      title: createElement(
        "span",
        {
          className: "inline-flex items-center gap-2 text-base font-semibold ",
        },
        createElement("img", {
          src: "/miravo-logo.webp",
          alt: "Miravo",
          className: "h-6 w-6 shrink-0 mt-0.5 object-contain",
        }),
        "Miravo",
      ),
      url: withLocale(locale),
      transparentMode: "top",
    },
    links: [
      ...getSiteLinks(locale).map((link) => ({
        active: "nested-url" as const,
        on: "nav" as const,
        text: link.label,
        url: link.href,
      })),
      {
        active: "none" as const,
        external: true,
        on: "nav" as const,
        text: "GitHub",
        url: GITHUB_URL,
      },
    ],
    githubUrl: GITHUB_URL,
    i18n: true,
    themeSwitch: {
      enabled: true,
      mode: "light-dark",
    },
  };
}

export function isSiteLinkActive(href: string, pathname: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export { withLocale };
