"use client";

import { ArrowUpRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@/components/ui/carousel";
import { homeCopy } from "@/lib/home";
import { ENV_DOMAIN_ACCENTS } from "@/lib/landing-palette";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/navigation";

function firstClause(text: string): string {
  const trimmed = text.trim();
  const period = trimmed.indexOf(".");
  if (period === -1) return trimmed;
  return trimmed.slice(0, period).trim();
}

function getCtaHref(locale: Locale, href?: string) {
  if (!href) return undefined;
  return href.startsWith("/") ? withLocale(locale, href) : href;
}

function templateBundleSlideCtaLabel(locale: Locale, compose: boolean): string {
  if (locale === "fr") {
    if (compose) return "Composer un template";
    return "Explorer le template";
  }
  if (compose) return "Compose a template";
  return "Explore template";
}

const FIRA = "var(--font-fira-code), ui-monospace, monospace";
const SLIDE_MEDIA_ASPECT = "4 / 3";
const SLIDE_WIDTH_FACTOR = 4 / 3;

const STRIP_GUTTER_BASE = "[--strip-gutter:1.5rem]";
const STRIP_GUTTER_LG = "lg:[--strip-gutter:max(2.5rem,calc((100vw-80rem)/2+2.5rem))]";

export function TemplateAtlas({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].templateLibrary;
  const totalCount = ui.templates.length;
  const templatesHref = withLocale(locale, "/docs/templates");
  const exploreAllLabel = locale === "fr" ? "Tout explorer" : "Explore all";

  return (
    <section
      aria-label={ui.title}
      id="templates"
      className={`relative w-full overflow-hidden bg-(--miravo-background) ${STRIP_GUTTER_BASE} ${STRIP_GUTTER_LG}`}
    >
      <div className="mx-auto w-full max-w-7xl px-6 pt-12 pb-16 lg:px-10 lg:pt-24 lg:pb-24">
        <div className="border-t border-fd-border pt-5">
          <p
            className="font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
            style={{ fontFamily: FIRA }}
          >
            {ui.eyebrow}
          </p>
        </div>

        <div className="mt-12 grid w-full grid-cols-1 gap-6 lg:mt-16 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end lg:gap-8">
          <div className="flex min-w-0 max-w-240 flex-col gap-6 lg:gap-8">
            <h2 className="min-w-0 wrap-break-word text-balance font-(--miravo-weight-display) text-[clamp(2rem,4.5vw,4rem)] leading-[1.05] tracking-[-0.02em] text-(--miravo-foreground)">
              {ui.title}
            </h2>
            <p className="max-w-[65ch] text-[clamp(1rem,1.05vw,1.1rem)] leading-[1.65] text-(--miravo-muted-foreground)">
              {ui.description}
            </p>
          </div>
          <Link
            href={templatesHref}
            className="inline-flex h-11 w-fit items-center justify-center gap-2 justify-self-start lg:justify-self-end rounded-[12px] border border-fd-border px-4 text-sm font-semibold text-(--miravo-foreground) transition-colors hover:border-(--miravo-muted-foreground) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) lg:self-end"
          >
            {exploreAllLabel}
            <ArrowUpRight aria-hidden="true" className="size-4" />
          </Link>
        </div>
      </div>

      <Carousel
        opts={{ align: "start", containScroll: "keepSnaps" }}
        aria-label={ui.title}
        aria-roledescription={locale === "fr" ? "vitrine défilante" : "scrolling exhibit"}
      >
        <div
          className="flex items-center justify-between pt-4 pb-5"
          style={{ paddingInline: "var(--strip-gutter)" }}
        >
          <p
            className="text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
            style={{ fontFamily: FIRA }}
          >
            {locale === "fr" ? "Vitrine" : "Exhibit"}
          </p>
          <div className="relative flex items-center gap-2">
            <CarouselPrevious className="static size-11 translate-y-0 left-auto right-auto" />
            <CarouselNext className="static size-11 translate-y-0 left-auto right-auto" />
          </div>
        </div>

        <CarouselContent className="items-stretch" style={{ paddingInline: "var(--strip-gutter)" }}>
          {ui.templates.map((card, i) => {
            const accent = ENV_DOMAIN_ACCENTS[i] ?? ENV_DOMAIN_ACCENTS[0];
            const tagline = firstClause(card.description);
            const href = getCtaHref(locale, card.href);
            const isCompose = card.status === "custom";
            const isRoadmap = card.status === "roadmap";
            const panelWidth = `min(88vw, calc(min(58vh, 560px) * ${SLIDE_WIDTH_FACTOR}))`;

            return (
              <CarouselItem
                key={card.title}
                className="flex h-full min-h-0 basis-auto pl-8 first:pl-0 lg:pl-12 lg:first:pl-0"
              >
                <article
                  aria-label={card.title}
                  className="group relative flex h-full min-h-0 w-full flex-col gap-7"
                  style={{ width: panelWidth }}
                >
                  <div
                    className="relative w-full shrink-0 overflow-hidden rounded-[10px] bg-(--miravo-card)"
                    style={{ aspectRatio: SLIDE_MEDIA_ASPECT }}
                  >
                    {card.image ? (
                      isCompose ? (
                        <ComposeFace src={card.image} alt={card.title} accent={accent} />
                      ) : (
                        <Image
                          src={card.image}
                          alt={card.title}
                          fill
                          priority={i === 0}
                          sizes="(min-width: 1024px) 60vw, 88vw"
                          draggable={false}
                          className="pointer-events-none object-cover object-center select-none"
                        />
                      )
                    ) : null}
                  </div>

                  <div className="flex min-h-0 flex-1 flex-col gap-4">
                    <div
                      className="flex items-center gap-3 text-[0.72rem] uppercase tracking-[0.22em]"
                      style={{ fontFamily: FIRA }}
                    >
                      <span style={{ color: accent, fontWeight: 600 }}>
                        {String(i + 1).padStart(2, "0")}
                      </span>
                      <span className="text-(--miravo-muted-foreground)">
                        / {String(totalCount).padStart(2, "0")}
                      </span>
                      {isRoadmap && card.label ? (
                        <span
                          className="inline-flex items-center rounded-full px-2 py-0.5 text-[0.6rem] font-semibold tracking-[0.2em] text-(--miravo-muted-foreground)"
                          style={{
                            border:
                              "1px dashed color-mix(in oklch, var(--miravo-muted-foreground) 55%, transparent)",
                          }}
                        >
                          {card.label}
                        </span>
                      ) : null}
                    </div>

                    <h3
                      className="font-(--miravo-weight-display) text-[clamp(1.75rem,2.8vw,2.75rem)] leading-[1.04] tracking-[-0.015em] text-(--miravo-foreground)"
                      style={{ fontWeight: 500 }}
                    >
                      {card.title}
                    </h3>

                    <p
                      className="max-w-[58ch] text-[clamp(1rem,1vw,1.1rem)] leading-[1.6]"
                      style={{
                        color: "color-mix(in oklab, var(--miravo-foreground) 75%, transparent)",
                      }}
                    >
                      {isRoadmap || isCompose ? tagline : `${tagline}.`}
                    </p>

                    <div className="min-h-0 flex-1" aria-hidden="true" />

                    {href ? (
                      <Link
                        href={href}
                        className="group/cta inline-flex shrink-0 items-center gap-1.5 self-start font-semibold text-sm text-(--miravo-foreground) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background)"
                      >
                        <span
                          className="border-b pb-1 transition-colors group-hover/cta:border-(--miravo-foreground)"
                          style={{
                            borderColor: accent,
                            borderBottomWidth: "1px",
                          }}
                        >
                          {templateBundleSlideCtaLabel(locale, isCompose)}
                        </span>
                        <ArrowUpRight aria-hidden="true" className="size-4" />
                      </Link>
                    ) : null}
                  </div>
                </article>
              </CarouselItem>
            );
          })}
        </CarouselContent>
      </Carousel>
    </section>
  );
}

function ComposeFace({ src, alt, accent }: { src: string; alt: string; accent: string }) {
  const cornerColor = `color-mix(in oklab, ${accent} 70%, transparent)`;
  const cornerSize = "size-10 lg:size-14";
  const cornerThickness = "border-[1.5px]";

  return (
    <div className="relative h-full w-full">
      <Image
        src={src}
        alt={alt}
        fill
        sizes="(min-width: 1024px) 60vw, 88vw"
        draggable={false}
        className="pointer-events-none object-cover object-center select-none"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background: "linear-gradient(180deg, rgb(7 9 11 / 0.45) 0%, rgb(7 9 11 / 0.6) 100%)",
        }}
      />

      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-6 left-6 lg:top-8 lg:left-8 ${cornerSize} ${cornerThickness} border-r-0 border-b-0`}
        style={{ borderColor: cornerColor }}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-6 right-6 lg:top-8 lg:right-8 ${cornerSize} ${cornerThickness} border-l-0 border-b-0`}
        style={{ borderColor: cornerColor }}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-6 left-6 lg:bottom-8 lg:left-8 ${cornerSize} ${cornerThickness} border-r-0 border-t-0`}
        style={{ borderColor: cornerColor }}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-6 right-6 lg:bottom-8 lg:right-8 ${cornerSize} ${cornerThickness} border-l-0 border-t-0`}
        style={{ borderColor: cornerColor }}
      />
    </div>
  );
}
