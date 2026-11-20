import { type LucideIcon, Plus, Radio, Server, Share2 } from "lucide-react";
import { BentoCard } from "@/components/ui/bento-grid";
import { cn } from "@/lib/cn";
import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/navigation";
import { getProtocolAccent } from "@/lib/protocol-brand";

const FIRA = "var(--font-fira-code), ui-monospace, monospace";

const PROTOCOL_ICONS: Record<string, LucideIcon> = {
  mqtt: Radio,
  sparkplug: Radio,
  opcua: Share2,
  modbus: Server,
  s7: Server,
};

const PROTOCOL_DOC_PATH: Record<string, string> = {
  modbus: "/docs/protocols/modbus",
  s7: "/docs/protocols/s7",
  mqtt: "/docs/protocols/mqtt",
  sparkplug: "/docs/protocols/sparkplug",
  opcua: "/docs/protocols/opcua",
};

function protocolDocHref(locale: Locale, id: string): string {
  return withLocale(locale, PROTOCOL_DOC_PATH[id] ?? "/docs/protocols");
}

function protocolCtaLabel(locale: Locale): string {
  return locale === "fr" ? "Ouvrir la documentation" : "Read the docs";
}

function BentoGlow({ index, accent }: { accent: string; index: number }) {
  const corner = [
    "left-[-25%] top-[-35%]",
    "right-[-20%] top-[-30%]",
    "right-[-15%] bottom-[-40%]",
    "left-[-20%] bottom-[-35%]",
    "left-[-15%] top-[15%]",
    "right-[-25%] bottom-[-30%]",
  ][index % 6];
  return (
    <div
      className={cn("size-44 rounded-full blur-3xl", corner)}
      style={{
        backgroundColor: `color-mix(in oklch, ${accent} 14%, transparent)`,
      }}
    />
  );
}

export function ProtocolBus({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].protocols;
  const customHref = ui.custom.href.startsWith("/")
    ? withLocale(locale, ui.custom.href)
    : ui.custom.href;

  const ports = ui.available;

  return (
    <section
      aria-label={ui.title}
      id="protocols"
      className="relative w-full bg-(--miravo-background)"
    >
      <div className="mx-auto w-full max-w-7xl px-6 pt-16 pb-16 lg:px-10 lg:pt-24 lg:pb-24">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="size-2 rounded-full bg-(--miravo-muted-foreground)/40"
          />
          <p
            className="font-semibold text-[0.72rem] uppercase tracking-[0.22em] text-(--miravo-muted-foreground)"
            style={{ fontFamily: FIRA }}
          >
            {ui.eyebrow}
          </p>
        </div>

        <div className="mt-10 mb-10 grid w-full grid-cols-1 gap-y-6 lg:mt-14 lg:mb-14 lg:grid-cols-12 lg:items-start lg:gap-x-10 lg:gap-y-0">
          <h2 className="min-w-0 wrap-break-word text-balance font-(--miravo-weight-display) text-[clamp(2rem,4.5vw,4rem)] leading-[1.05] tracking-[-0.02em] text-(--miravo-foreground) lg:col-span-7">
            {ui.title}
          </h2>
          <p className="max-w-[52ch] text-[clamp(1rem,1.05vw,1.1rem)] leading-[1.65] text-(--miravo-muted-foreground) lg:col-span-5 lg:pt-3">
            {ui.description}
          </p>
        </div>

        <ul className="-mx-6 flex snap-x snap-mandatory scroll-px-6 gap-3 overflow-x-auto overscroll-x-contain px-6 pb-2 [scrollbar-width:none] md:mx-0 md:grid md:snap-none md:grid-cols-2 md:gap-3.5 md:overflow-visible md:px-0 md:pb-0 lg:grid-cols-3 lg:gap-4 [&::-webkit-scrollbar]:hidden">
          {ports.map((p, idx) => {
            const Icon = PROTOCOL_ICONS[p.id] ?? Radio;
            const accent = getProtocolAccent(p.id);
            return (
              <li
                key={p.id}
                className="w-[78vw] max-w-88 shrink-0 snap-start md:w-auto md:max-w-none"
              >
                <BentoCard
                  accent={accent}
                  background={<BentoGlow accent={accent} index={idx} />}
                  cta={protocolCtaLabel(locale)}
                  description={p.description}
                  href={protocolDocHref(locale, p.id)}
                  Icon={Icon}
                  indexLabel={String(idx + 1).padStart(2, "0")}
                  live
                  name={p.title}
                  statusLabel={ui.availableLabel}
                />
              </li>
            );
          })}
          <li className="w-[78vw] max-w-88 shrink-0 snap-start md:w-auto md:max-w-none">
            <BentoCard
              className="border-dashed"
              cta={protocolCtaLabel(locale)}
              description={ui.custom.description}
              href={customHref}
              Icon={Plus}
              indexLabel={String(ports.length + 1).padStart(2, "0")}
              live={false}
              name={ui.custom.title}
              statusLabel={ui.custom.label}
            />
          </li>
        </ul>
      </div>
    </section>
  );
}
