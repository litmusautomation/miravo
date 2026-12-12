import type { Metadata } from "next";
import { AssetModelGallery } from "@/components/site/asset-model-gallery";
import { AuthorQuote } from "@/components/site/author-quote";
import { FaqSection } from "@/components/site/faq-section";
import { GetStartedCta } from "@/components/site/get-started-cta";
import { HomeHero } from "@/components/site/home-hero";
import { IntegrationsSpotlight } from "@/components/site/integrations-spotlight";
import { ProtocolBus } from "@/components/site/protocol-bus";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { TemplateAtlas } from "@/components/site/template-atlas";
import { UseCasesBench } from "@/components/site/use-cases-bench";
import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";
import { buildPageMetadata } from "@/lib/site-metadata";

export function generateHomeMetadata(locale: Locale): Metadata {
  const ui = homeCopy[locale];

  return buildPageMetadata({
    locale,
    pathname: "/",
    title: {
      absolute:
        locale === "fr"
          ? "Miravo | Simulateur d'usine open source"
          : "Miravo | Open-source factory simulator",
    },
    description: ui.metaDescription,
    ogImageUrl: locale === "en" ? "/og/home/image.png" : "/fr/og/home/image.png",
  });
}

export function HomePageContent({ locale }: { locale: Locale }) {
  return (
    <main className="min-h-screen bg-[color:var(--miravo-background)] text-[color:var(--miravo-foreground)]">
      <SiteHeader currentPath="/" locale={locale} />
      <HomeHero locale={locale} />
      <TemplateAtlas locale={locale} />
      <AssetModelGallery locale={locale} />
      <ProtocolBus locale={locale} />
      <IntegrationsSpotlight locale={locale} />
      <UseCasesBench locale={locale} />
      <AuthorQuote locale={locale} />
      <GetStartedCta locale={locale} />
      <FaqSection locale={locale} />
      <SiteFooter locale={locale} />
    </main>
  );
}
