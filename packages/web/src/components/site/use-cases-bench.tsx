import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";

const FIRA = "var(--font-fira-code), ui-monospace, monospace";

export function UseCasesBench({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].useCases;

  return (
    <section
      aria-label={ui.title}
      id="use-cases"
      className="relative w-full bg-(--miravo-background)"
    >
      <div className="mx-auto w-full max-w-7xl px-6 pt-16 pb-8 lg:px-10 lg:pt-24 lg:pb-12">
        <div className="border-t border-fd-border pt-5">
          <p
            className="font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
            style={{ fontFamily: FIRA }}
          >
            {ui.eyebrow}
          </p>
        </div>
        <div className="mt-10 grid w-full grid-cols-1 gap-y-6 lg:mt-14 lg:grid-cols-12 lg:items-start lg:gap-x-10 lg:gap-y-0">
          <h2 className="min-w-0 wrap-break-word text-balance font-(--miravo-weight-display) text-[clamp(2rem,4.5vw,4rem)] leading-[1.05] tracking-[-0.02em] text-(--miravo-foreground) lg:col-span-7">
            {ui.title}
          </h2>
          <p className="max-w-[52ch] text-[clamp(1rem,1.05vw,1.1rem)] leading-[1.65] text-(--miravo-muted-foreground) lg:col-span-5 lg:pt-3">
            {ui.lead}
          </p>
        </div>
      </div>

      <div className="mx-auto w-full max-w-7xl px-6 pb-16 lg:px-10 lg:pb-24">
        <ol className="border-fd-border border-b">
          {ui.cards.map((card, idx) => (
            <li
              key={card.title}
              className="grid grid-cols-1 gap-y-5 border-fd-border border-t py-10 lg:grid-cols-12 lg:gap-x-10 lg:py-14"
            >
              <div className="flex min-w-0 flex-col gap-4 lg:col-span-6">
                <p
                  className="flex items-center gap-3 font-semibold text-[0.7rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
                  style={{ fontFamily: FIRA }}
                >
                  <span className="text-(--miravo-foreground)">
                    {String(idx + 1).padStart(2, "0")}
                  </span>
                  <span aria-hidden="true" className="h-px w-6 bg-fd-border" />
                  <span>{card.audience}</span>
                </p>
                <h3 className="text-balance font-(--miravo-weight-display) text-[clamp(1.6rem,2.8vw,2.4rem)] leading-[1.08] tracking-[-0.02em] text-(--miravo-foreground)">
                  {card.title}
                </h3>
              </div>
              <div className="flex min-w-0 flex-col gap-6 lg:col-span-5 lg:col-start-8 lg:pt-9">
                <p className="text-[clamp(1rem,1.05vw,1.1rem)] leading-[1.65] text-(--miravo-muted-foreground)">
                  {card.description}
                </p>
                <figure className="border-(--miravo-primary)/60 border-l pl-4">
                  <figcaption
                    className="font-semibold text-[0.62rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
                    style={{ fontFamily: FIRA }}
                  >
                    {ui.promptLabel}
                  </figcaption>
                  <blockquote className="mt-2 text-[0.98rem] leading-[1.55] text-(--miravo-foreground)">
                    {locale === "fr" ? `« ${card.prompt} »` : `“${card.prompt}”`}
                  </blockquote>
                </figure>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
