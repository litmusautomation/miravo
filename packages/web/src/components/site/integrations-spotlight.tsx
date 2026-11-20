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
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/navigation";

const FIRA = "var(--font-fira-code), ui-monospace, monospace";

function UpcomingIntegrationCard({
  description,
  idx,
  plannedLabel,
  title,
}: {
  description: string;
  idx: string;
  plannedLabel: string;
  title: string;
}) {
  return (
    <div className="relative flex h-full min-h-[156px] w-full min-w-0 flex-col gap-3 overflow-hidden rounded-[18px] border border-fd-border bg-(--miravo-card) p-5 transition-[box-shadow,border-color] duration-(--miravo-duration-base) ease-(--miravo-ease) hover:border-[color-mix(in_oklab,var(--miravo-foreground)_10%,var(--color-fd-border))] hover:shadow-[0_6px_18px_-20px_color-mix(in_oklab,var(--miravo-foreground)_10%,transparent)] lg:min-h-0 motion-reduce:transition-none motion-reduce:hover:shadow-none">
      <div className="flex items-center justify-between gap-3">
        <span
          className="font-semibold text-[0.7rem] uppercase tracking-[0.2em] text-(--miravo-muted-foreground)"
          style={{ fontFamily: FIRA }}
        >
          {idx}
        </span>
        <span
          className="inline-flex items-center rounded-full px-2 py-0.5 text-[0.6rem] font-semibold uppercase tracking-[0.2em] text-(--miravo-muted-foreground)"
          style={{
            fontFamily: FIRA,
            border:
              "1px dashed color-mix(in oklch, var(--miravo-muted-foreground) 55%, transparent)",
          }}
        >
          {plannedLabel}
        </span>
      </div>
      <div className="mt-auto flex flex-col gap-1.5">
        <span
          className="font-(--miravo-weight-display) text-[clamp(1.05rem,1.35vw,1.32rem)] leading-[1.1] text-(--miravo-foreground)"
          style={{ fontWeight: 500 }}
        >
          {title}
        </span>
        <p className="wrap-break-word text-[0.875rem] leading-[1.5] text-(--miravo-muted-foreground)">
          {description}
        </p>
      </div>
    </div>
  );
}

export function IntegrationsSpotlight({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].integrations;
  const heroAlt =
    locale === "fr"
      ? "Maquette de la cellule d'assemblage de la démo AcmePrecision Detroit, avec accent cyan signalant l'intégration Litmus Edge."
      : "Maquette of the AcmePrecision Detroit Demo assembly cell, with a cyan accent marking the Litmus Edge integration.";
  const logoAlt = locale === "fr" ? "Logo Litmus Edge" : "Litmus Edge logo";
  const plannedLabel = locale === "fr" ? "Bientôt disponible" : "Coming soon";
  const upcomingCarouselLabel =
    locale === "fr" ? "Intégrations à venir" : "Coming soon integrations";
  const upcomingCarouselRole =
    locale === "fr" ? "carrousel d'intégrations à venir" : "coming soon integrations carousel";

  const primaryRaw = ui.featured.primaryCta.href;
  const primaryHref = primaryRaw.startsWith("/") ? withLocale(locale, primaryRaw) : primaryRaw;
  const secondaryHref = ui.featured.secondaryCta.href;
  const secondaryExternal = !secondaryHref.startsWith("/");

  return (
    <section
      aria-label={ui.title}
      id="integrations"
      className="relative w-full bg-(--miravo-background)"
    >
      <div className="mx-auto w-full max-w-7xl px-6 pt-16 pb-12 lg:px-10 lg:pt-24 lg:pb-16">
        <div className="grid w-full grid-cols-1 gap-y-8 lg:grid-cols-12 lg:gap-x-12 lg:gap-y-0">
          <p
            className="self-start font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground) lg:col-span-3 lg:pt-3"
            style={{ fontFamily: FIRA }}
          >
            {ui.eyebrow}
          </p>
          <div className="flex min-w-0 flex-col gap-6 lg:col-span-9 lg:gap-7">
            <h2 className="min-w-0 wrap-break-word text-balance font-(--miravo-weight-display) text-[clamp(2rem,4.5vw,4rem)] leading-[1.05] tracking-[-0.02em] text-(--miravo-foreground)">
              {ui.title}
            </h2>
            <p className="max-w-[58ch] text-[clamp(1rem,1.05vw,1.1rem)] leading-[1.65] text-(--miravo-muted-foreground)">
              {ui.description}
            </p>
          </div>
        </div>
      </div>

      <div className="mx-auto w-full max-w-7xl px-6 pb-12 lg:px-10 lg:pb-16">
        <article className="grid grid-cols-1 overflow-hidden rounded-[28px] border border-fd-border bg-(--miravo-card) lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:items-stretch">
          <div className="relative min-h-[360px] overflow-hidden border-b border-fd-border bg-(--miravo-card) sm:min-h-[440px] lg:min-h-0 lg:border-r lg:border-b-0">
            <Image
              src="/maquette/dfd-litmus-edge-hero.webp"
              alt={heroAlt}
              fill
              sizes="(min-width: 1024px) 55vw, 100vw"
              priority
              className="object-cover object-center"
            />

            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  "linear-gradient(180deg, transparent 45%, color-mix(in oklab, #07090b 35%, transparent) 70%, color-mix(in oklab, #07090b 70%, transparent) 100%)",
              }}
            />

            <div className="absolute inset-x-0 bottom-0 flex items-end p-6 sm:p-8 lg:p-9">
              {/* biome-ignore lint/performance/noImgElement: SVG logo, next/image adds no value */}
              <img
                src="/litmus-edge-logo.svg"
                alt={logoAlt}
                width={200}
                height={69}
                className="h-14 w-auto sm:h-16 lg:h-20"
              />
            </div>
          </div>

          <div className="flex flex-col gap-6 p-7 sm:p-9 lg:gap-8 lg:p-10">
            <p
              className="font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
              style={{ fontFamily: FIRA }}
            >
              {ui.featured.eyebrow}
            </p>

            <h3
              className="text-balance font-(--miravo-weight-display) text-[clamp(1.625rem,2.8vw,2.5rem)] leading-[1.05] tracking-[-0.02em] text-(--miravo-foreground)"
              style={{ fontWeight: 500 }}
            >
              {ui.featured.headline}
            </h3>

            <p className="max-w-[58ch] text-[clamp(1rem,1.05vw,1.1rem)] leading-[1.65] text-(--miravo-muted-foreground)">
              {ui.featured.body}
            </p>

            <ol className="grid grid-cols-1 gap-x-6 gap-y-4 border-fd-border border-t pt-6 sm:grid-cols-2">
              {ui.featured.steps.map((step, idx) => (
                <li key={step.label} className="flex min-w-0 flex-col gap-1.5">
                  <span
                    className="font-semibold text-[0.68rem] uppercase tracking-[0.2em] text-(--miravo-muted-foreground)"
                    style={{ fontFamily: FIRA }}
                  >
                    <span className="text-(--miravo-foreground)">
                      {String(idx + 1).padStart(2, "0")}
                    </span>{" "}
                    {step.label}
                  </span>
                  <span className="text-[0.92rem] leading-[1.5] text-(--miravo-foreground)/85">
                    {step.detail}
                  </span>
                </li>
              ))}
            </ol>

            <div className="mt-auto flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <Link
                href={primaryHref}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-(--miravo-radius-stadium-sm) bg-(--miravo-foreground) px-6 font-semibold text-(--miravo-background) text-sm transition-[box-shadow,filter] duration-(--miravo-duration-base) ease-(--miravo-ease) hover:shadow-[0_14px_40px_-16px_color-mix(in_oklab,var(--miravo-foreground)_45%,transparent),0_0_0_1px_color-mix(in_oklab,var(--miravo-foreground)_25%,transparent)] hover:brightness-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) motion-reduce:transition-none motion-reduce:hover:filter-none"
              >
                {ui.featured.primaryCta.label}
                <ArrowUpRight aria-hidden="true" className="size-3.5" />
              </Link>

              <Link
                href={secondaryHref}
                rel={secondaryExternal ? "noopener noreferrer" : undefined}
                target={secondaryExternal ? "_blank" : undefined}
                className="inline-flex h-12 items-center justify-center gap-2 px-1 font-semibold text-sm text-(--miravo-foreground) underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) sm:px-2"
              >
                {ui.featured.secondaryCta.label}
                <ArrowUpRight aria-hidden="true" className="size-4" />
                {secondaryExternal ? (
                  <span className="sr-only">
                    {locale === "fr" ? " (nouvel onglet)" : " (opens in new tab)"}
                  </span>
                ) : null}
              </Link>
            </div>
          </div>
        </article>
      </div>

      <div className="mx-auto w-full max-w-7xl px-6 pb-16 lg:px-10 lg:pb-24">
        <div className="border-t border-fd-border pt-3 lg:pt-5">
          <p
            className="hidden font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground) lg:block"
            style={{ fontFamily: FIRA }}
          >
            {plannedLabel}
          </p>
        </div>

        <div className="mt-6 max-lg:mt-4 lg:mt-8 min-w-0 overflow-x-clip">
          <div className="md:hidden min-w-0">
            <Carousel
              opts={{ align: "start", containScroll: "keepSnaps" }}
              aria-label={upcomingCarouselLabel}
              aria-roledescription={upcomingCarouselRole}
            >
              <div className="flex items-center justify-between pb-2">
                <p
                  className="pl-3 text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground) sm:pl-4"
                  style={{ fontFamily: FIRA }}
                >
                  {plannedLabel}
                </p>
                <div className="relative flex items-center gap-2">
                  <CarouselPrevious className="static size-11 translate-y-0 left-auto right-auto" />
                  <CarouselNext className="static size-11 translate-y-0 left-auto right-auto" />
                </div>
              </div>
              <CarouselContent className="items-stretch pb-2 pt-1">
                {ui.upcoming.map((item, i) => {
                  const idx = `02.${i + 2}`;
                  return (
                    <CarouselItem
                      key={item.title}
                      className="flex min-h-0 basis-[min(100%,20rem)] py-2 pr-1 pl-3 first:pl-0 sm:basis-[min(100%,22rem)] sm:py-3 sm:pl-4"
                    >
                      <UpcomingIntegrationCard
                        description={item.description}
                        idx={idx}
                        plannedLabel={plannedLabel}
                        title={item.title}
                      />
                    </CarouselItem>
                  );
                })}
              </CarouselContent>
            </Carousel>
          </div>

          <ul className="mt-0 hidden list-none gap-3 p-0 md:grid md:grid-cols-2 lg:grid-cols-3 lg:gap-4">
            {ui.upcoming.map((item, i) => {
              const idx = `02.${i + 2}`;
              return (
                <li key={item.title}>
                  <UpcomingIntegrationCard
                    description={item.description}
                    idx={idx}
                    plannedLabel={plannedLabel}
                    title={item.title}
                  />
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}
