import { ArrowUpRight, Plus } from "lucide-react";
import Link from "next/link";
import { InlineCodeText } from "@/components/site/inline-code-text";
import { cn } from "@/lib/cn";
import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/navigation";

const FIRA = "var(--font-fira-code), ui-monospace, monospace";

function readMoreLabel(locale: Locale): string {
  return locale === "fr" ? "Lire la documentation" : "Read the docs";
}

function resolveDocHref(locale: Locale, href: string | undefined): string | null {
  if (!href) return null;
  return href.startsWith("/") ? withLocale(locale, href) : href;
}

export function FaqSection({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].faq;

  return (
    <section
      aria-labelledby="faq-title"
      className="relative w-full bg-(--miravo-background)"
      id="faq"
    >
      <div className="mx-auto w-full max-w-7xl px-6 py-16 lg:px-10 lg:py-24">
        <div className="grid grid-cols-1 gap-y-12 lg:grid-cols-12 lg:gap-x-16">
          <div className="lg:col-span-4">
            <div className="lg:sticky lg:top-28">
              <p
                className="font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
                style={{ fontFamily: FIRA }}
              >
                {ui.eyebrow}
              </p>
              <h2
                className="mt-8 max-w-[18ch] text-balance font-(--miravo-weight-display) text-[clamp(2rem,4vw,3.25rem)] leading-[1.05] tracking-tight text-(--miravo-foreground)"
                id="faq-title"
              >
                {ui.title}
              </h2>
            </div>
          </div>

          <ul className="lg:col-span-8">
            {ui.items.map((item, idx) => {
              const docHref = resolveDocHref(locale, item.href);
              const isExternal = docHref !== null && !docHref.startsWith("/");
              return (
                <li
                  className={cn(
                    "border-fd-border border-t",
                    idx === ui.items.length - 1 && "border-b",
                  )}
                  key={item.question}
                >
                  <details className="miravo-faq-item group/faq" name="miravo-faq">
                    <summary className="flex cursor-pointer list-none items-start justify-between gap-6 py-7 transition-colors duration-(--miravo-duration-base) ease-(--miravo-ease) hover:text-(--miravo-foreground) lg:py-8">
                      <span className="text-balance font-(--miravo-weight-display) text-[clamp(1rem,1.35vw,1.2rem)] leading-[1.4] text-(--miravo-foreground)">
                        {item.question}
                      </span>
                      <span
                        aria-hidden="true"
                        className="relative mt-1 flex size-7 shrink-0 items-center justify-center rounded-full border border-fd-border text-(--miravo-muted-foreground) transition-[transform,border-color,color] duration-(--miravo-duration-base) ease-(--miravo-ease) group-open/faq:rotate-45 group-open/faq:border-(--miravo-foreground)/40 group-open/faq:text-(--miravo-foreground)"
                      >
                        <Plus className="size-3.5" />
                      </span>
                    </summary>
                    <div className="pb-8 lg:pb-10">
                      <p className="max-w-[68ch] text-[clamp(1rem,1.05vw,1.1rem)] leading-[1.65] text-(--miravo-muted-foreground)">
                        <InlineCodeText text={item.answer} />
                      </p>
                      {docHref && (
                        <Link
                          className="mt-5 inline-flex items-center gap-1.5 font-semibold text-(--miravo-foreground) text-sm underline decoration-(--miravo-foreground)/25 underline-offset-4 transition-[color,text-decoration-color] duration-(--miravo-duration-base) ease-(--miravo-ease) hover:decoration-(--miravo-foreground)"
                          href={docHref}
                          rel={isExternal ? "noreferrer" : undefined}
                          target={isExternal ? "_blank" : undefined}
                        >
                          {readMoreLabel(locale)}
                          <ArrowUpRight aria-hidden="true" className="size-3.5" />
                        </Link>
                      )}
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}
