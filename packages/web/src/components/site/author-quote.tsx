import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";

const FIRA = "var(--font-fira-code), ui-monospace, monospace";

export function AuthorQuote({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].authorQuote;

  return (
    <section
      aria-label={ui.eyebrow}
      className="relative isolate w-full overflow-hidden border-fd-border border-t bg-(--miravo-chrome)"
      id="author"
    >
      <div className="relative mx-auto w-full max-w-7xl px-6 py-20 sm:py-24 lg:px-10 lg:py-32">
        <div className="grid grid-cols-1 gap-y-8 lg:grid-cols-12 lg:gap-x-16">
          <div className="lg:col-span-3">
            <div className="flex items-center gap-3 lg:pt-3">
              <span aria-hidden="true" className="h-px w-8 bg-(--miravo-primary)" />
              <p
                className="font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
                style={{ fontFamily: FIRA }}
              >
                {ui.eyebrow}
              </p>
            </div>
            <span
              aria-hidden="true"
              className="pointer-events-none mt-6 hidden select-none font-(--miravo-weight-display) text-[11rem] text-(--miravo-foreground) leading-[0.6] opacity-[0.07] lg:block"
            >
              &ldquo;
            </span>
          </div>

          <figure className="lg:col-span-9">
            <blockquote className="max-w-[26ch] text-pretty font-(--miravo-weight-display) text-[clamp(1.6rem,3.1vw,2.7rem)] leading-[1.2] tracking-tight text-(--miravo-foreground) sm:max-w-[30ch]">
              {ui.quote}
            </blockquote>

            <figcaption className="mt-10 flex items-stretch gap-4">
              <span aria-hidden="true" className="w-px shrink-0 bg-(--miravo-primary)" />
              <span className="flex flex-col justify-center gap-1">
                <a
                  className="font-semibold text-(--miravo-foreground) text-base underline-offset-4 transition-colors duration-(--miravo-duration-base) hover:text-(--miravo-primary) hover:underline"
                  href={ui.nameHref}
                  rel="noreferrer"
                  target="_blank"
                >
                  {ui.name}
                </a>
                <span
                  className="font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
                  style={{ fontFamily: FIRA }}
                >
                  {ui.role}
                </span>
              </span>
            </figcaption>
          </figure>
        </div>
      </div>
    </section>
  );
}
