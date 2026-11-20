import { ArrowRight, ExternalLink } from "lucide-react";
import Link from "next/link";
import { SlowBackgroundVideo } from "@/components/site/slow-background-video";
import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/navigation";

function getCtaHref(locale: Locale, href: string) {
  return href.startsWith("/") ? withLocale(locale, href) : href;
}

export function HomeHero({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale];
  const secondaryExternal = !ui.hero.secondary.href.startsWith("/");

  return (
    <>
      <link
        rel="preload"
        as="image"
        href="/hero-refinery-mobile.webp"
        media="(max-width: 1023px)"
      />
      <link
        rel="preload"
        as="image"
        href="/hero-refinery-desktop.webp"
        media="(min-width: 1024px)"
      />
      <section
        aria-labelledby="hero-heading"
        className="relative isolate -mt-14 min-h-150 overflow-hidden bg-(--miravo-background) contain-[layout_paint] sm:min-h-174 lg:-mt-16 lg:min-h-192"
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute inset-0 bg-[image:url('/hero-refinery-mobile.webp')] bg-cover bg-no-repeat bg-[position:78%_center] brightness-[0.92] contrast-[1.03] saturate-[1.08] lg:bg-center lg:motion-reduce:bg-[image:url('/hero-refinery-desktop.webp')] lg:motion-safe:bg-none" />
          <SlowBackgroundVideo
            className="absolute inset-0 hidden h-full w-full object-cover object-center brightness-[0.92] contrast-[1.03] saturate-[1.08] lg:motion-safe:block"
            playbackRate={0.7}
            poster="/hero-refinery-desktop.webp"
            sources={[
              {
                media: "(min-width: 1024px) and (prefers-reduced-motion: no-preference)",
                src: "/hero-bg.av1.mp4",
                type: 'video/mp4; codecs="av01.0.05M.08"',
              },
              {
                media: "(min-width: 1024px) and (prefers-reduced-motion: no-preference)",
                src: "/hero-bg.webm",
                type: 'video/webm; codecs="vp9"',
              },
            ]}
          />

          <div
            className="absolute inset-0 mix-blend-soft-light"
            style={{ background: "oklch(0.55 0.06 240)", opacity: 0.5 }}
          />

          <div
            className="absolute inset-0 lg:hidden"
            style={{
              background:
                "radial-gradient(95% 65% at 22% 40%, color-mix(in oklab, var(--miravo-background) 65%, transparent) 0%, color-mix(in oklab, var(--miravo-background) 30%, transparent) 45%, transparent 80%), linear-gradient(180deg, color-mix(in oklab, var(--miravo-background) 30%, transparent) 0%, transparent 22%, transparent 65%, color-mix(in oklab, var(--miravo-background) 55%, transparent) 90%, var(--miravo-background) 100%)",
            }}
          />
          <div
            className="absolute inset-0 hidden lg:block"
            style={{
              background:
                "radial-gradient(70% 90% at 28% 55%, color-mix(in oklab, var(--miravo-background) 96%, transparent) 0%, color-mix(in oklab, var(--miravo-background) 75%, transparent) 30%, color-mix(in oklab, var(--miravo-background) 35%, transparent) 60%, transparent 90%)",
            }}
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, color-mix(in oklab, var(--miravo-background) 70%, transparent) 0%, transparent 22%, transparent 80%, color-mix(in oklab, var(--miravo-background) 55%, transparent) 95%, var(--miravo-background) 100%)",
            }}
          />
          <div
            className="absolute inset-0 opacity-[0.14] mix-blend-screen"
            style={{
              backgroundImage:
                "linear-gradient(to right, color-mix(in oklab, var(--miravo-foreground) 4%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in oklab, var(--miravo-foreground) 4%, transparent) 1px, transparent 1px)",
              backgroundSize: "72px 72px",
              maskImage: "radial-gradient(ellipse 90% 70% at 70% 30%, black 30%, transparent 80%)",
            }}
          />
          <div
            className="absolute inset-0 opacity-[0.10] mix-blend-soft-light"
            style={{
              backgroundImage:
                "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='220' height='220'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.6 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")",
              backgroundSize: "220px 220px",
            }}
          />
        </div>

        <div className="relative mx-auto w-full max-w-7xl px-6 pt-[max(5.5rem,calc(env(safe-area-inset-top)+5.5rem))] pb-8 sm:pt-24 sm:pb-12 lg:pt-30 lg:pb-24">
          <div className="max-w-272">
            <p className="text-balance font-semibold text-[11px] uppercase tracking-[0.14em] text-(--miravo-muted-foreground)">
              {ui.hero.eyebrow}
            </p>

            <h1
              id="hero-heading"
              className="mt-7 max-w-[12ch] text-balance font-(--miravo-weight-display) text-[clamp(2.75rem,8vw,8rem)] leading-[0.94] tracking-(--miravo-tracking-display) text-(--miravo-foreground) wrap-break-word"
            >
              {ui.hero.title} <span className="text-(--miravo-primary)">{ui.hero.accent}</span>
            </h1>

            <p className="mt-8 max-w-[58ch] text-[clamp(1rem,1.15vw,1.18rem)] leading-[1.6] text-(--miravo-muted-foreground)">
              {ui.description}
            </p>

            <div className="mt-6 flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <Link
                href={getCtaHref(locale, ui.hero.primary.href)}
                className="inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-(--miravo-radius-stadium-sm) bg-(--miravo-foreground) px-6 font-semibold text-(--miravo-background) text-sm transition-[box-shadow,filter] duration-(--miravo-duration-base) ease-(--miravo-ease) hover:shadow-[0_14px_40px_-16px_color-mix(in_oklab,var(--miravo-foreground)_45%,transparent),0_0_0_1px_color-mix(in_oklab,var(--miravo-foreground)_25%,transparent)] hover:brightness-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) sm:w-auto sm:justify-start motion-reduce:transition-none motion-reduce:hover:filter-none"
              >
                {ui.hero.primary.label}
                <ArrowRight aria-hidden="true" className="size-3.5" />
              </Link>

              <Link
                href={getCtaHref(locale, ui.hero.secondary.href)}
                rel={secondaryExternal ? "noopener noreferrer" : undefined}
                target={secondaryExternal ? "_blank" : undefined}
                className="inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-(--miravo-radius-stadium-sm) border border-fd-border bg-transparent px-5 font-semibold text-(--miravo-foreground) text-sm transition-colors duration-(--miravo-duration-base) ease-(--miravo-ease) hover:border-[color-mix(in_oklab,var(--miravo-foreground)_25%,var(--color-fd-border))] hover:bg-[color-mix(in_oklab,var(--miravo-card)_60%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) sm:w-auto sm:justify-start"
              >
                <ExternalLink aria-hidden="true" className="size-4" />
                {ui.hero.secondary.label}
                {secondaryExternal && (
                  <span className="sr-only">
                    {locale === "fr" ? " (nouvel onglet)" : " (opens in new tab)"}
                  </span>
                )}
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
