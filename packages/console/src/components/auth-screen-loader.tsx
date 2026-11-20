import { AuthScreenBackdrop } from "@/components/auth-screen-backdrop";

export function AuthScreenLoader() {
  return (
    <div
      className="auth-screen-loader relative flex min-h-svh items-center justify-center overflow-hidden bg-background"
      role="status"
      aria-busy="true"
    >
      <AuthScreenBackdrop />

      <div className="relative z-10 flex flex-col items-center gap-5">
        <div className="auth-screen-loader__spinner" aria-hidden />
        <p className="font-[family-name:var(--font-heading)] text-[0.65rem] font-medium tracking-[0.28em] text-muted-foreground/70 uppercase">
          Miravo
        </p>
        <span className="sr-only">Loading Miravo console</span>
      </div>
    </div>
  );
}
