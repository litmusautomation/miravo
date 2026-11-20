"use client";

import { ArrowUpRight, Plus } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Carousel,
  type CarouselApi,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@/components/ui/carousel";
import { homeCopy } from "@/lib/home";
import {
  ASSET_MODEL_DOMAIN_ACCENTS as MODEL_ACCENTS,
  type AssetModelKey as ModelKey,
} from "@/lib/landing-palette";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/navigation";

type ModelCard = (typeof homeCopy)["en"]["templateLibrary"]["models"]["cards"][number];

const MODEL_SLUGS: ModelKey[] = [
  "ac-induction-motor",
  "centrifugal-pump",
  "air-compressor",
  "cnc-spindle",
  "hydraulic-press",
  "belt-conveyor",
  "industrial-chiller",
  "storage-tank",
  "diesel-generator",
  "hot-water-boiler",
  "hvac-rtu",
  "heat-substation",
  "cleanroom-zone",
  "cooling-tower",
  "cold-room",
  "dry-room",
  "industrial-robot",
  "variable-frequency-drive",
  "flow-control-valve",
];

const SHOWCASE_MODEL_SLUGS = MODEL_SLUGS.slice(0, 7);

function getCtaHref(locale: Locale, href?: string) {
  if (!href) return undefined;
  return href.startsWith("/") ? withLocale(locale, href) : href;
}

const FIRA = "var(--font-fira-code), ui-monospace, monospace";

const CARD_THUMB_SIZES = "(min-width: 1024px) 24vw, (min-width: 768px) 50vw, 100vw";

export function AssetModelGallery({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].templateLibrary.models;
  const cards = ui.cards;

  const [activeSlug, setActiveSlug] = useState<ModelKey>("ac-induction-motor");
  const [carouselApi, setCarouselApi] = useState<CarouselApi>();
  const [viewedSlugs, setViewedSlugs] = useState<Set<ModelKey>>(
    () => new Set<ModelKey>(["ac-induction-motor"]),
  );
  const activeCard = cards[MODEL_SLUGS.indexOf(activeSlug)];
  const customCard = cards[cards.length - 1];
  const customHref = customCard ? getCtaHref(locale, customCard.href) : undefined;
  const [customActive, setCustomActive] = useState(false);
  const [customViewed, setCustomViewed] = useState(false);
  const modelsHref = withLocale(locale, "/docs/models");
  const exploreAllLabel = locale === "fr" ? "Explorer les modèles" : "Explore models";
  const moreModelsLabel = locale === "fr" ? "En découvrir plus" : "Explore more";
  const modelCtaLabel = locale === "fr" ? "Ouvrir le modèle" : "Open model";
  const activeHref = activeCard ? getCtaHref(locale, activeCard.href) : undefined;
  const modelsStripLabel = locale === "fr" ? "Modèles" : "Models";

  useEffect(() => {
    if (!carouselApi) return;
    const onSelect = () => {
      const slug = SHOWCASE_MODEL_SLUGS[carouselApi.selectedScrollSnap()];
      if (slug) setActiveSlug(slug);
    };
    onSelect();
    carouselApi.on("select", onSelect);
    return () => {
      carouselApi.off("select", onSelect);
    };
  }, [carouselApi]);

  useEffect(() => {
    if (!carouselApi) return;
    const i = SHOWCASE_MODEL_SLUGS.indexOf(activeSlug);
    if (i === -1) return;
    if (carouselApi.selectedScrollSnap() !== i) {
      carouselApi.scrollTo(i);
    }
  }, [activeSlug, carouselApi]);

  useEffect(() => {
    setViewedSlugs((prev) => {
      if (prev.has(activeSlug)) return prev;
      const next = new Set(prev);
      next.add(activeSlug);
      return next;
    });
  }, [activeSlug]);

  if (!activeCard) return null;

  const showCustom = customActive && customCard != null;
  const shownCard = showCustom ? customCard : activeCard;
  const shownHref = showCustom ? customHref : activeHref;
  const shownCtaLabel = showCustom
    ? locale === "fr"
      ? "Configurer votre agent"
      : "Set up your agent"
    : modelCtaLabel;
  const activateCustom = () => {
    setCustomActive(true);
    setCustomViewed(true);
  };
  const activateModel = (slug: ModelKey) => {
    setCustomActive(false);
    setActiveSlug(slug);
  };

  return (
    <section
      aria-label={ui.title}
      className="relative w-full bg-(--miravo-background)"
      id="asset-models"
    >
      <div className="mx-auto w-full max-w-7xl px-6 pt-16 pb-12 lg:px-10 lg:pt-24 lg:pb-16">
        <div className="maquette-reveal-text">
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
              href={modelsHref}
              className="inline-flex h-11 w-fit items-center justify-center gap-2 justify-self-start lg:justify-self-end rounded-[12px] border border-fd-border px-4 text-sm font-semibold text-(--miravo-foreground) transition-colors hover:border-(--miravo-muted-foreground) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) lg:self-end"
            >
              {exploreAllLabel}
              <ArrowUpRight aria-hidden="true" className="size-4" />
            </Link>
          </div>
        </div>
      </div>

      <div className="mx-auto w-full max-w-7xl px-6 pt-4 pb-16 lg:px-10 lg:pb-24">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.04fr)_minmax(0,1fr)] lg:items-stretch">
          <div
            className="relative min-h-[520px] overflow-hidden rounded-[28px] border border-fd-border bg-(--miravo-card)"
            style={{
              background:
                "linear-gradient(180deg, color-mix(in oklch, var(--miravo-card) 88%, var(--miravo-background)) 0%, var(--miravo-background) 100%)",
            }}
          >
            <div className="absolute inset-0">
              {SHOWCASE_MODEL_SLUGS.map((slug) => {
                if (!viewedSlugs.has(slug)) return null;
                const card = cards[MODEL_SLUGS.indexOf(slug)];
                if (!card?.image) return null;
                const isActive = !showCustom && slug === activeSlug;
                return (
                  <Image
                    key={slug}
                    src={card.image}
                    alt={card.title}
                    fill
                    sizes="(min-width: 1024px) 46vw, 100vw"
                    priority={slug === MODEL_SLUGS[0]}
                    className="object-cover object-center transition-opacity duration-500 ease-out motion-reduce:transition-none"
                    style={{ opacity: isActive ? 1 : 0 }}
                  />
                );
              })}
              {customViewed && customCard?.image ? (
                <Image
                  src={customCard.image}
                  alt={customCard.title}
                  fill
                  sizes="(min-width: 1024px) 46vw, 100vw"
                  className="object-cover object-center transition-opacity duration-500 ease-out motion-reduce:transition-none"
                  style={{ opacity: showCustom ? 1 : 0 }}
                />
              ) : null}
            </div>
            <div
              aria-hidden="true"
              className="absolute inset-0"
              style={{
                background:
                  "linear-gradient(180deg, color-mix(in oklch, var(--miravo-background) 18%, transparent) 0%, color-mix(in oklch, var(--miravo-background) 76%, transparent) 66%, var(--miravo-background) 100%)",
              }}
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 opacity-60"
              style={{
                backgroundImage:
                  "linear-gradient(to right, color-mix(in oklch, var(--miravo-foreground) 7%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in oklch, var(--miravo-foreground) 7%, transparent) 1px, transparent 1px)",
                backgroundSize: "42px 42px",
              }}
            />
            <div className="absolute inset-x-0 bottom-0 flex flex-col gap-5 p-6 md:p-8 lg:p-6">
              <div className="flex flex-col gap-3">
                <h3
                  className="max-w-[12ch] text-balance font-(--miravo-weight-display) text-[clamp(3rem,6.4vw,6.75rem)] leading-[0.9] tracking-tight text-(--miravo-foreground) transition-colors duration-300 lg:text-[clamp(2.5rem,4vw,4rem)]"
                  style={{ fontWeight: 500 }}
                >
                  {shownCard.title}
                </h3>
                <p
                  className="max-w-[min(48ch,100%)] font-mono text-[0.875rem] leading-[1.5] text-(--miravo-muted-foreground) lg:text-[0.72rem] lg:leading-[1.35]"
                  style={{ fontFamily: FIRA }}
                >
                  {shownCard.description}
                </p>
                {shownHref ? (
                  <Link
                    href={shownHref}
                    className="inline-flex w-fit items-center gap-1.5 rounded-md text-[0.875rem] font-semibold text-(--miravo-foreground) underline-offset-4 transition-colors hover:text-(--miravo-muted-foreground) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) lg:text-[0.72rem]"
                    style={{ fontFamily: FIRA }}
                  >
                    {shownCtaLabel}
                    <ArrowUpRight aria-hidden="true" className="size-3.5" />
                  </Link>
                ) : null}
              </div>
            </div>
          </div>

          <div className="min-h-0 lg:hidden">
            <Carousel
              opts={{ align: "start", containScroll: "keepSnaps" }}
              setApi={setCarouselApi}
              aria-label={ui.title}
              aria-roledescription={locale === "fr" ? "carrousel de modèles" : "model carousel"}
            >
              <div className="flex items-center justify-between pb-2">
                <p
                  className="pl-3 text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground) sm:pl-4"
                  style={{ fontFamily: FIRA }}
                >
                  {modelsStripLabel}
                </p>
                <div className="relative flex items-center gap-2">
                  <CarouselPrevious className="static size-11 translate-y-0 left-auto right-auto" />
                  <CarouselNext className="static size-11 translate-y-0 left-auto right-auto" />
                </div>
              </div>
              <CarouselContent className="items-stretch">
                {SHOWCASE_MODEL_SLUGS.map((slug, idx) => {
                  const card = cards[idx];
                  if (!card) return null;
                  const accent = MODEL_ACCENTS[slug];
                  const isActive = slug === activeSlug;
                  return (
                    <CarouselItem key={slug} className="basis-auto py-1 pl-2 first:pl-0">
                      <button
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => setActiveSlug(slug)}
                        className="inline-flex h-11 items-center gap-2.5 whitespace-nowrap rounded-full border border-fd-border bg-(--miravo-card) px-4 text-sm text-(--miravo-muted-foreground) transition-colors aria-pressed:border-(--miravo-muted-foreground) aria-pressed:text-(--miravo-foreground) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring)"
                      >
                        <span
                          aria-hidden="true"
                          className="size-2 rounded-full"
                          style={{ backgroundColor: accent }}
                        />
                        {card.title}
                      </button>
                    </CarouselItem>
                  );
                })}
                {customCard && customHref ? (
                  <CarouselItem className="basis-auto py-1 pl-2">
                    <Link
                      href={customHref}
                      className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-full border border-dashed border-fd-border px-4 text-sm text-(--miravo-muted-foreground) transition-colors hover:border-(--miravo-muted-foreground) hover:text-(--miravo-foreground) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring)"
                    >
                      <Plus aria-hidden="true" className="size-3.5" />
                      {customCard.title}
                    </Link>
                  </CarouselItem>
                ) : null}
              </CarouselContent>
            </Carousel>
          </div>

          <ul className="hidden grid-cols-1 gap-3 md:grid-cols-2 lg:grid lg:auto-rows-fr lg:gap-4">
            {SHOWCASE_MODEL_SLUGS.map((slug, idx) => {
              const card = cards[idx];
              if (!card) return null;
              const accent = MODEL_ACCENTS[slug];
              const href = getCtaHref(locale, card.href);
              return (
                <li
                  key={slug}
                  className="min-h-0"
                  onMouseEnter={() => activateModel(slug)}
                  onFocus={() => activateModel(slug)}
                >
                  <AssetModelCardLink
                    accent={accent}
                    card={card}
                    href={href}
                    idx={idx}
                    isActive={slug === activeSlug}
                    loaded={viewedSlugs.has(slug)}
                  />
                </li>
              );
            })}
            {customCard && customHref ? (
              <li className="min-h-0" onMouseEnter={activateCustom} onFocus={activateCustom}>
                <Link
                  href={customHref}
                  data-active={showCustom ? "true" : undefined}
                  className="group relative flex h-full min-h-[156px] flex-col overflow-hidden rounded-[18px] border border-dashed border-fd-border p-5 transition-colors duration-300 ease-out hover:border-(--miravo-muted-foreground) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) motion-reduce:transition-none lg:min-h-[140px] lg:p-4"
                >
                  {customCard.image ? (
                    <Image
                      src={customCard.image}
                      alt=""
                      fill
                      sizes={CARD_THUMB_SIZES}
                      className="object-cover object-center opacity-[0.18] transition-[opacity,transform] duration-500 ease-out group-hover:scale-105 group-hover:opacity-[0.28] group-data-[active=true]:opacity-[0.34] motion-reduce:transition-none"
                    />
                  ) : null}
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 bg-linear-to-b from-(--miravo-card)/70 to-(--miravo-background)/90"
                  />
                  <div className="relative z-10 flex items-start justify-between gap-4">
                    <span
                      className="font-semibold text-[10px] uppercase tracking-[0.14em] text-(--miravo-muted-foreground)"
                      style={{ fontFamily: FIRA }}
                    >
                      {String(SHOWCASE_MODEL_SLUGS.length + 1).padStart(2, "0")}
                    </span>
                    <Plus
                      aria-hidden="true"
                      className="size-4 text-(--miravo-muted-foreground) transition-colors group-hover:text-(--miravo-foreground)"
                    />
                  </div>
                  <div className="relative z-10 mt-auto flex flex-col gap-2 pt-8 lg:gap-1.5 lg:pt-4">
                    <span
                      className="font-(--miravo-weight-display) text-[clamp(1.2rem,1.45vw,1.5rem)] leading-[1.08] text-(--miravo-foreground) lg:text-[clamp(1.05rem,1.35vw,1.32rem)]"
                      style={{ fontWeight: 500 }}
                    >
                      {customCard.title}
                    </span>
                    <p className="text-[0.875rem] leading-[1.5] text-(--miravo-muted-foreground) lg:text-[0.78rem] lg:leading-[1.35]">
                      {customCard.description}
                    </p>
                  </div>
                </Link>
              </li>
            ) : null}
          </ul>
        </div>
        <Link
          href={modelsHref}
          className="mt-6 flex w-fit items-center gap-2 rounded-md text-sm font-semibold text-(--miravo-foreground) underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) lg:ml-auto"
        >
          {moreModelsLabel}
          <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
        </Link>
      </div>
    </section>
  );
}

type AssetModelCardProps = {
  accent: string;
  card: ModelCard;
  idx: number;
  isActive: boolean;
  loaded: boolean;
};

function AssetModelCardLink({ href, ...rest }: AssetModelCardProps & { href: string | undefined }) {
  const card = <AssetModelCard {...rest} />;
  if (!href) return card;
  return (
    <Link
      href={href}
      className="block h-full min-h-0 w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background)"
    >
      {card}
    </Link>
  );
}

function AssetModelCard({ accent, card, idx, isActive, loaded }: AssetModelCardProps) {
  return (
    <div
      className="group relative flex h-full min-h-[156px] overflow-hidden rounded-[18px] border border-fd-border bg-(--miravo-card) p-5 transition-shadow duration-300 ease-out motion-reduce:transition-none lg:min-h-[140px] lg:p-4"
      data-active={isActive ? "true" : undefined}
      style={{
        boxShadow: isActive
          ? `0 0 34px -18px color-mix(in oklch, ${accent} 45%, transparent)`
          : undefined,
      }}
    >
      {card.image && loaded ? (
        <Image
          src={card.image}
          alt=""
          fill
          sizes={CARD_THUMB_SIZES}
          className="object-cover object-center opacity-[0.18] transition-[opacity,transform] duration-500 ease-out group-hover:scale-105 group-hover:opacity-[0.28] group-data-[active=true]:opacity-[0.34] motion-reduce:transition-none"
        />
      ) : null}
      <div
        aria-hidden="true"
        className="absolute inset-0"
        style={{
          background: `linear-gradient(180deg, color-mix(in oklch, var(--miravo-card) 72%, transparent) 0%, color-mix(in oklch, var(--miravo-background) 92%, ${accent}) 100%)`,
        }}
      />
      <div className="relative z-10 flex min-h-0 flex-1 flex-col">
        <div className="flex items-start justify-between gap-4">
          <span
            className="font-semibold text-[10px] uppercase tracking-[0.14em] text-(--miravo-muted-foreground)"
            style={{ fontFamily: FIRA }}
          >
            {String(idx + 1).padStart(2, "0")}
          </span>
          <span
            aria-hidden="true"
            className="size-2 rounded-full"
            style={{
              backgroundColor: accent,
              boxShadow: `0 0 0 4px color-mix(in oklch, ${accent} 18%, transparent)`,
            }}
          />
        </div>
        <div className="mt-auto flex flex-col gap-2 pt-8 lg:gap-1.5 lg:pt-4">
          <span
            className="font-(--miravo-weight-display) text-[clamp(1.2rem,1.45vw,1.5rem)] leading-[1.08] text-(--miravo-foreground) lg:text-[clamp(1.05rem,1.35vw,1.32rem)]"
            style={{ fontWeight: 500 }}
          >
            {card.title}
          </span>
          <p
            className="font-mono text-[0.875rem] leading-[1.5] text-(--miravo-muted-foreground) lg:text-[0.72rem] lg:leading-[1.35]"
            style={{ fontFamily: FIRA }}
          >
            {card.description}
          </p>
        </div>
      </div>
    </div>
  );
}
