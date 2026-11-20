import type { Metadata } from "next";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/locales";

export const SITE_NAME = "Miravo";
export const SITE_URL = new URL("https://miravo.litmus.dev");
export const SITE_DESCRIPTION =
  "Open-source factory simulator. Describe a plant and your agent builds it: machines that wear and fail on demand, live over OPC UA, Modbus TCP, S7, MQTT and Sparkplug B.";
const OG_IMAGE_VERSION = "2026-04-26";

const LOCALE_CODES: Record<Locale, string> = {
  en: "en_US",
  fr: "fr_FR",
};

type BuildPageMetadataInput = {
  description: string;
  locale: Locale;
  ogImageUrl: string;
  pathname: string;
  title: NonNullable<Metadata["title"]>;
};

function getAlternates(locale: Locale, pathname: string) {
  return {
    canonical: withLocale(locale, pathname),
    languages: {
      en: withLocale("en", pathname),
      fr: withLocale("fr", pathname),
      "x-default": withLocale("en", pathname),
    },
  } satisfies NonNullable<Metadata["alternates"]>;
}

function versionOgImageUrl(url: string): string {
  const imageUrl = new URL(url, SITE_URL);
  imageUrl.searchParams.set("v", OG_IMAGE_VERSION);

  return imageUrl.toString();
}

export function buildPageMetadata({
  description,
  locale,
  ogImageUrl,
  pathname,
  title,
}: BuildPageMetadataInput): Metadata {
  const url = new URL(withLocale(locale, pathname), SITE_URL);
  const imageUrl = versionOgImageUrl(ogImageUrl);

  return {
    title,
    description,
    alternates: getAlternates(locale, pathname),
    openGraph: {
      type: "website",
      url,
      siteName: SITE_NAME,
      title,
      description,
      locale: LOCALE_CODES[locale],
      images: [{ url: imageUrl, width: 1200, height: 630, alt: "Miravo", type: "image/png" }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [imageUrl],
    },
  };
}
