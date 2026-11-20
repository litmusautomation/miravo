import type { ComponentProps } from "react";
import { cn } from "@/lib/cn";

export function Eyebrow({ children, className, ...props }: ComponentProps<"p">) {
  return (
    <p
      className={cn(
        "text-xs font-semibold tracking-[var(--miravo-tracking-eyebrow)] text-[color:var(--miravo-primary)] uppercase",
        className,
      )}
      {...props}
    >
      {children}
    </p>
  );
}

type SectionProps = ComponentProps<"section"> & {
  width?: "content" | "wide";
};

export function Section({ children, className, width = "content", ...props }: SectionProps) {
  return (
    <section
      className={cn("mx-auto w-full px-6", width === "wide" ? "max-w-7xl" : "max-w-6xl", className)}
      {...props}
    >
      {children}
    </section>
  );
}

type SurfaceProps = ComponentProps<"div"> & {
  padding?: "md" | "lg";
  tone?: "default" | "elevated" | "subtle";
};

export function Surface({
  children,
  className,
  padding = "md",
  tone = "default",
  ...props
}: SurfaceProps) {
  const toneClass =
    tone === "elevated"
      ? "bg-[color:color-mix(in_o_k_l_a_b,var(--miravo-card)_92%,transparent)] shadow-[0_18px_50px_rgba(0,0,0,0.24)]"
      : tone === "subtle"
        ? "bg-[color:color-mix(in_o_k_l_a_b,var(--miravo-card)_72%,transparent)]"
        : "bg-[color:var(--miravo-card)]";

  return (
    <div
      className={cn(
        "rounded-[var(--miravo-radius-stadium-sm)] border border-[color:var(--color-fd-border)]",
        padding === "lg" ? "p-8 md:p-10" : "p-6",
        toneClass,
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function GhostWatermark({ className, text }: { className?: string; text: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute right-6 top-6 hidden font-[var(--miravo-font-heading)] text-6xl font-[650] leading-none tracking-[var(--miravo-tracking-heading)] text-[color:var(--miravo-ghost)] opacity-80 md:block md:text-8xl",
        className,
      )}
    >
      {text}
    </span>
  );
}
