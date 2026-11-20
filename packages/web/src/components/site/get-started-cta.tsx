import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { SlowBackgroundVideo } from "@/components/site/slow-background-video";
import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/navigation";

const FIRA = "var(--font-fira-code), ui-monospace, monospace";

function getCtaHref(locale: Locale, href: string) {
  return href.startsWith("/") ? withLocale(locale, href) : href;
}

export function GetStartedCta({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].getStarted;
  const primaryHref = getCtaHref(locale, ui.primary.href);
  const secondaryHref = getCtaHref(locale, ui.secondary.href);
  const secondaryExternal = !secondaryHref.startsWith("/");

  return (
    <section
      aria-label={ui.title}
      className="relative isolate w-full overflow-hidden bg-(--miravo-background)"
      id="get-started"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[image:url('/cta-bg-poster.webp')] bg-cover bg-[position:20%_center] brightness-[0.92] contrast-[1.03] saturate-[1.08] lg:bg-center lg:motion-safe:bg-none"
      />
      <SlowBackgroundVideo
        className="pointer-events-none absolute inset-0 hidden size-full object-cover opacity-80 lg:motion-safe:block"
        playbackRate={0.85}
        poster="/cta-bg-poster.webp"
        sources={[
          {
            media: "(min-width: 1024px) and (prefers-reduced-motion: no-preference)",
            src: "/cta-bg.av1.mp4",
            type: 'video/mp4; codecs="av01.0.05M.08"',
          },
        ]}
        tabIndex={-1}
      />

      <div
        aria-hidden="true"
        className="absolute inset-0 bg-linear-to-b from-(--miravo-background)/55 via-transparent to-(--miravo-background) lg:from-(--miravo-background) lg:via-(--miravo-background)/20 lg:to-(--miravo-background)"
      />
      <div
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-full bg-linear-to-r from-(--miravo-background) via-(--miravo-background)/75 to-(--miravo-background)/45 lg:w-[60%] lg:via-(--miravo-background)/65 lg:to-transparent"
      />

      <div className="relative mx-auto flex w-full max-w-7xl flex-col justify-center gap-7 px-6 py-16 sm:gap-9 sm:py-20 lg:min-h-[80svh] lg:gap-14 lg:px-10 lg:py-40">
        <p
          className="font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground) drop-shadow-[0_1px_8px_rgba(0,0,0,0.6)] lg:drop-shadow-none"
          style={{ fontFamily: FIRA }}
        >
          {ui.eyebrow}
        </p>

        <h2 className="max-w-[20ch] text-balance font-(--miravo-weight-display) text-[clamp(2.5rem,5.5vw,5.25rem)] leading-[1.02] tracking-tight text-(--miravo-foreground) drop-shadow-[0_2px_24px_rgba(0,0,0,0.45)] lg:drop-shadow-none">
          {ui.title}
        </h2>

        <p className="max-w-[58ch] text-[clamp(1rem,1.15vw,1.15rem)] leading-[1.65] text-(--miravo-foreground) drop-shadow-[0_1px_14px_rgba(0,0,0,0.7)] lg:text-(--miravo-foreground)/85 lg:drop-shadow-none">
          {ui.body}
        </p>

        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <Link
            className="inline-flex h-12 items-center justify-center gap-2 rounded-(--miravo-radius-stadium-sm) bg-(--miravo-foreground) px-6 font-semibold text-(--miravo-background) text-sm transition-[box-shadow,filter] duration-(--miravo-duration-base) ease-(--miravo-ease) hover:shadow-[0_14px_40px_-16px_color-mix(in_oklab,var(--miravo-foreground)_45%,transparent),0_0_0_1px_color-mix(in_oklab,var(--miravo-foreground)_25%,transparent)] hover:brightness-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) motion-reduce:transition-none motion-reduce:hover:filter-none"
            href={primaryHref}
          >
            {ui.primary.label}
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Link>
          <Link
            className="inline-flex h-12 items-center justify-center gap-2 rounded-(--miravo-radius-stadium-sm) border border-(--miravo-foreground)/15 bg-(--miravo-background)/40 px-5 font-semibold text-(--miravo-foreground) text-sm backdrop-blur-md transition-colors duration-(--miravo-duration-base) ease-(--miravo-ease) hover:border-(--miravo-foreground)/35 hover:bg-(--miravo-background)/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background)"
            href={secondaryHref}
            rel={secondaryExternal ? "noreferrer" : undefined}
            target={secondaryExternal ? "_blank" : undefined}
          >
            {ui.secondary.label}
          </Link>
        </div>
      </div>
    </section>
  );
}
