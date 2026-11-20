import { Callout as FumadocsCallout } from "fumadocs-ui/components/callout";
import { Step as FumadocsStep, Steps as FumadocsSteps } from "fumadocs-ui/components/steps";
import type { ComponentProps, ReactNode } from "react";
import { Eyebrow, GhostWatermark, Section, Surface } from "@/components/ui/site-primitives";
import { cn } from "@/lib/cn";

export function Callout({ className, ...props }: ComponentProps<typeof FumadocsCallout>) {
  return (
    <FumadocsCallout
      className={cn(
        "rounded-[var(--miravo-radius-stadium-sm)] border-[color:var(--color-fd-border)] bg-[color:color-mix(in_o_k_l_a_b,var(--color-fd-card)_74%,transparent)]",
        className,
      )}
      {...props}
    />
  );
}

export function Steps({ children }: { children: ReactNode }) {
  return <FumadocsSteps>{children}</FumadocsSteps>;
}

export function Step({ children }: { children: ReactNode }) {
  return <FumadocsStep>{children}</FumadocsStep>;
}

export function Figure({
  caption,
  children,
  className,
  ...props
}: ComponentProps<"figure"> & { caption?: ReactNode }) {
  return (
    <figure
      className={cn(
        "rounded-[var(--miravo-radius-stadium-sm)] border border-[color:var(--color-fd-border)] bg-[color:color-mix(in_o_k_l_a_b,var(--color-fd-card)_76%,transparent)] p-4",
        className,
      )}
      {...props}
    >
      {children}
      {caption ? (
        <figcaption className="mt-3 text-sm leading-6 text-[color:var(--color-fd-muted-foreground)]">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  );
}

export function ProtocolBadge({ children, protocol }: { children?: ReactNode; protocol?: string }) {
  return (
    <span className="inline-flex items-center rounded-full border border-[color:var(--color-fd-border)] bg-[color:color-mix(in_o_k_l_a_b,var(--color-fd-card)_74%,transparent)] px-2.5 py-1 text-[11px] font-semibold tracking-[0.14em] text-[color:var(--color-fd-foreground)] uppercase">
      {children ?? protocol}
    </span>
  );
}

export function CodeFrame({
  children,
  className,
  title,
}: {
  children: ReactNode;
  className?: string | undefined;
  title?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-[var(--miravo-radius-stadium-sm)] border border-[color:var(--color-fd-border)] bg-[color:var(--color-fd-background)]",
        className,
      )}
    >
      {title ? (
        <div className="border-b border-[color:var(--color-fd-border)] px-4 py-2 text-xs font-semibold tracking-[0.12em] text-[color:var(--color-fd-muted-foreground)] uppercase">
          {title}
        </div>
      ) : null}
      <div className="px-4 py-4">{children}</div>
    </div>
  );
}

export function Terminal({
  children,
  className,
  title = "Terminal",
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
}) {
  return (
    <CodeFrame className={className} title={title}>
      <pre className="m-0 overflow-x-auto font-[var(--miravo-font-mono)] text-sm leading-7 text-[color:var(--color-fd-foreground)]">
        {children}
      </pre>
    </CodeFrame>
  );
}

export function CliCommand({
  children,
  title = "CLI command",
}: {
  children: ReactNode;
  title?: ReactNode;
}) {
  return <Terminal title={title}>{children}</Terminal>;
}

export { Eyebrow, GhostWatermark, Section, Surface };
