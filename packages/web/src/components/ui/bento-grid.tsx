import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { ComponentPropsWithoutRef, CSSProperties, ElementType, ReactNode } from "react";
import { cn } from "@/lib/cn";

const FIRA = "var(--font-fira-code), ui-monospace, monospace";

export type BentoCardProps = Omit<ComponentPropsWithoutRef<typeof Link>, "href"> & {
  accent?: string;
  name: string;
  background?: ReactNode;
  cta: string;
  description: string;
  href: string;
  Icon: ElementType;
  indexLabel: string;
  statusLabel: string;
  live: boolean;
};

export function BentoCard({
  name,
  className,
  background,
  cta,
  description,
  href,
  Icon,
  indexLabel,
  statusLabel,
  live,
  accent,
  ...props
}: BentoCardProps) {
  const { style: linkStyle, ...linkProps } = props;
  const accentStyle =
    accent != null
      ? ({ ...linkStyle, ["--protocol-accent" as string]: accent } as CSSProperties)
      : linkStyle;

  return (
    <Link
      href={href}
      style={accentStyle}
      className={cn(
        "group relative flex h-full min-h-54 min-w-0 flex-col overflow-hidden rounded-2xl border border-fd-border",
        "transition-[border-color,box-shadow,background-color] duration-200 ease-out",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background)",
        accent
          ? "hover:border-[color-mix(in_oklch,var(--protocol-accent)_48%,var(--color-fd-border))] hover:shadow-[0_0_0_1px_color-mix(in_oklch,var(--protocol-accent)_35%,transparent)]"
          : "hover:border-(--miravo-muted-foreground)/45 hover:shadow-[0_0_0_1px_color-mix(in_oklab,var(--miravo-foreground)_8%,transparent)]",
        live
          ? "bg-[color-mix(in_oklch,var(--miravo-card)_88%,var(--miravo-background))]"
          : "bg-(--miravo-background)/9",
        className,
      )}
      {...linkProps}
    >
      {background ? (
        <div className="pointer-events-none absolute inset-0 z-1 overflow-hidden" aria-hidden>
          {background}
        </div>
      ) : null}

      <div
        className={cn(
          "pointer-events-none absolute inset-0 z-0 opacity-0 transition-opacity duration-200 group-hover:opacity-100",
          accent
            ? "bg-[color-mix(in_oklch,var(--protocol-accent)_9%,transparent)]"
            : "bg-[color-mix(in_oklch,var(--miravo-foreground)_4%,transparent)]",
        )}
        aria-hidden
      />

      <div className="relative z-10 flex h-full flex-1 flex-col gap-4 p-5 md:gap-5 md:p-6">
        <div className="flex items-start justify-between gap-3">
          <span
            className="font-semibold text-[0.65rem] text-(--miravo-muted-foreground) uppercase tracking-[0.24em]"
            style={{ fontFamily: FIRA }}
          >
            {indexLabel}
          </span>
          <Icon
            aria-hidden
            className={cn(
              "size-9 shrink-0 opacity-90 transition-colors duration-200",
              accent
                ? "text-(--miravo-muted-foreground) group-hover:opacity-100 group-hover:text-(--protocol-accent)"
                : "text-(--miravo-muted-foreground) group-hover:text-(--miravo-foreground)",
            )}
            strokeWidth={1.25}
          />
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <h3
            className="text-balance font-(--miravo-weight-display) text-[clamp(1.2rem,2.1vw,1.45rem)] leading-[1.08] tracking-[-0.02em] text-(--miravo-foreground)"
            style={{ fontWeight: 500 }}
          >
            {name}
          </h3>
          <p className="max-w-[50ch] text-[0.88rem] leading-relaxed text-(--miravo-muted-foreground) md:text-[0.9rem]">
            {description}
          </p>
        </div>

        <div className="mt-auto flex flex-col gap-3 border-fd-border/50 border-t pt-4">
          <span
            className="font-semibold text-[0.6rem] text-(--miravo-muted-foreground) uppercase tracking-[0.22em]"
            style={{ fontFamily: FIRA }}
          >
            {statusLabel}
          </span>
          <span
            className={cn(
              "inline-flex items-center gap-1.5 font-medium text-sm",
              accent
                ? "text-(--miravo-foreground) group-hover:text-(--protocol-accent)"
                : "text-(--miravo-foreground)",
            )}
          >
            {cta}
            <ArrowRight
              aria-hidden
              className="size-4 transition-transform duration-200 ease-out group-hover:translate-x-0.5 motion-reduce:transition-none"
            />
          </span>
        </div>
      </div>
    </Link>
  );
}
