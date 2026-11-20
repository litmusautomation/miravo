import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function AuthScreenBackdrop() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      <div className="auth-screen-loader__glow auth-screen-loader__glow--amber" />
      <div className="auth-screen-loader__glow auth-screen-loader__glow--cyan" />
      <div className="auth-screen-loader__grid" />
      <div className="auth-screen-loader__vignette" />
    </div>
  );
}

export function ConsoleFaultShell({
  className,
  children,
}: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn("relative w-full overflow-hidden bg-background", className)}>
      <AuthScreenBackdrop />
      <div className="relative z-10 min-h-0">{children}</div>
    </div>
  );
}
