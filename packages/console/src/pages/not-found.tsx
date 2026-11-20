import { AlertTriangle, ArrowUpRight, Home } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { ConsoleFaultShell } from "@/components/auth-screen-backdrop";

export function NotFoundPage() {
  const location = useLocation();

  return (
    <ConsoleFaultShell className="min-h-full px-6 py-8 md:px-8">
      <div className="mx-auto flex min-h-[calc(100svh-9rem)] max-w-3xl items-center justify-center">
        <section className="relative w-full overflow-hidden rounded-[var(--miravo-radius-stadium-lg)] border border-primary/20 bg-transparent p-8 md:p-10">
          <div className="relative space-y-8">
            <div className="space-y-4">
              <p className="font-mono text-xs uppercase tracking-[0.4em] text-muted-foreground">
                Fault code 404
              </p>
              <div className="flex items-end gap-4">
                <span className="font-heading text-7xl font-black leading-none tracking-[-0.08em] text-transparent [-webkit-text-stroke:1px_color-mix(in_srgb,var(--primary)_55%,transparent)] md:text-9xl">
                  404
                </span>
                <div className="mb-2 h-px flex-1 bg-linear-to-r from-primary/60 to-transparent" />
              </div>
              <div className="max-w-2xl space-y-3">
                <h1 className="text-4xl font-semibold tracking-[-0.04em] text-foreground md:text-5xl">
                  Route not found in the control surface
                </h1>
                <p className="max-w-xl text-base text-muted-foreground md:text-lg">
                  This address does not map to an active console view.
                </p>
              </div>
            </div>

            <div className="rounded-[var(--miravo-radius-stadium-sm)] border border-border/80 bg-background/55 p-5 backdrop-blur-sm">
              <div className="mb-3 flex items-center gap-2 font-mono text-[0.7rem] uppercase tracking-[0.28em] text-muted-foreground">
                <AlertTriangle className="size-3.5 text-primary" />
                Requested path
              </div>
              <code className="block overflow-x-auto rounded-[var(--miravo-radius-stadium-sm)] border border-primary/15 bg-background/30 px-4 py-3 font-mono text-sm text-primary">
                {location.pathname}
              </code>
            </div>

            <div className="flex flex-wrap gap-3">
              <Link
                to="/"
                className="inline-flex items-center gap-2 rounded-[var(--miravo-radius-pill)] border border-foreground/15 bg-foreground px-4 py-2.5 font-medium text-background transition hover:bg-foreground/90"
              >
                <Home className="size-4" />
                Return to Factory
              </Link>
              <Link
                to="/catalog"
                className="group inline-flex items-center gap-3 rounded-[var(--miravo-radius-pill)] border border-foreground/8 bg-background/20 px-3 py-2.5 text-foreground shadow-[inset_0_1px_0_color-mix(in_srgb,var(--foreground)_4%,transparent)] backdrop-blur-sm transition hover:border-primary/30 hover:bg-primary/8 hover:text-primary"
              >
                <span className="inline-flex size-8 items-center justify-center rounded-[var(--miravo-radius-tight)] border border-foreground/8 bg-foreground/4 text-muted-foreground transition group-hover:border-primary/25 group-hover:bg-primary/12 group-hover:text-primary">
                  <ArrowUpRight className="size-4" />
                </span>
                <span className="font-medium tracking-[-0.01em]">Open Catalog</span>
              </Link>
            </div>
          </div>
        </section>
      </div>
    </ConsoleFaultShell>
  );
}
