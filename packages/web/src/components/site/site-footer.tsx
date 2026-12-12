import { ArrowUpRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { CreditLine } from "@/components/site/credit-line";
import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/navigation";

const FIRA = "var(--font-fira-code), ui-monospace, monospace";

function resolveHref(locale: Locale, href: string, external?: boolean): string {
  if (external) return href;
  return href.startsWith("/") ? withLocale(locale, href) : href;
}

export function SiteFooter({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].footer;
  const homeHref = withLocale(locale, "/");

  return (
    <footer className="relative isolate w-full overflow-hidden border-fd-border border-t bg-(--miravo-chrome)">
      <div
        aria-hidden="true"
        className="-z-0 pointer-events-none absolute inset-x-0 bottom-4 hidden select-none lg:block"
      >
        <span className="block w-full -ml-[2.5vw] font-(--miravo-weight-display) text-[27vw] text-(--miravo-ghost) leading-[0.78] tracking-[-0.06em]">
          MIRAVO
        </span>
      </div>

      <div className="relative mx-auto w-full max-w-7xl px-6 pt-20 pb-10 lg:px-10 lg:pt-28 lg:pb-12">
        <div className="grid grid-cols-1 gap-y-14 lg:grid-cols-12 lg:gap-x-16">
          <div className="lg:col-span-5">
            <Link
              className="inline-flex items-center gap-2.5 rounded-(--miravo-radius-tight) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-chrome)"
              href={homeHref}
            >
              <span className="flex size-8 items-center justify-center">
                <Image
                  alt="Miravo"
                  className="size-full object-contain"
                  height={28}
                  src="/miravo-logo.webp"
                  unoptimized
                  width={28}
                />
              </span>
              <span
                aria-hidden="true"
                className="font-(--miravo-weight-display) text-(--miravo-foreground) text-2xl tracking-tight"
              >
                Miravo
              </span>
            </Link>
            <p className="mt-6 max-w-[42ch] text-[clamp(1rem,1.05vw,1.1rem)] leading-[1.55] text-(--miravo-muted-foreground)">
              {ui.tagline}
            </p>
            <a
              aria-label="Litmus"
              className="mt-8 inline-flex items-center gap-2.5 rounded-(--miravo-radius-tight) opacity-80 transition-opacity duration-(--miravo-duration-base) hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-chrome)"
              href="https://litmus.io"
              rel="noreferrer"
              target="_blank"
            >
              <span
                aria-hidden="true"
                className="font-semibold text-[0.7rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
                style={{ fontFamily: FIRA }}
              >
                by
              </span>
              <Image
                alt="Litmus"
                className="h-10 w-auto"
                height={69}
                src="/litmus-wordmark.svg"
                unoptimized
                width={200}
              />
            </a>
          </div>

          <div className="grid grid-cols-2 gap-x-8 gap-y-12 lg:col-span-7">
            {ui.groups.map((group) => (
              <div key={group.heading}>
                <h3
                  className="font-semibold text-[0.62rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
                  style={{ fontFamily: FIRA }}
                >
                  {group.heading}
                </h3>
                <ul className="mt-6 space-y-3.5">
                  {group.links.map((link) => {
                    const href = resolveHref(locale, link.href, link.external);
                    return (
                      <li key={link.label}>
                        <Link
                          className="group/link inline-flex items-center gap-1.5 text-[0.95rem] text-(--miravo-muted-foreground) transition-colors duration-(--miravo-duration-base) ease-(--miravo-ease) hover:text-(--miravo-foreground) focus-visible:outline-none focus-visible:rounded-(--miravo-radius-tight) focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-chrome)"
                          href={href}
                          rel={link.external ? "noreferrer" : undefined}
                          target={link.external ? "_blank" : undefined}
                        >
                          {link.label}
                          {link.external && (
                            <ArrowUpRight
                              aria-hidden="true"
                              className="size-3 opacity-50 transition-opacity duration-(--miravo-duration-base) group-hover/link:opacity-100"
                            />
                          )}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-20 flex flex-col-reverse items-start gap-4 border-fd-border border-t pt-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p
              className="font-semibold text-[0.7rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
              style={{ fontFamily: FIRA }}
            >
              {ui.bottom.license}
            </p>
            <p className="text-[0.9rem] text-(--miravo-muted-foreground)">{ui.bottom.copyright}</p>
          </div>
          <CreditLine className="text-[0.9rem] text-(--miravo-muted-foreground)" locale={locale} />
        </div>
      </div>
    </footer>
  );
}
