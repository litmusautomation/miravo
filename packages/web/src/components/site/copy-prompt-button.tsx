"use client";

import { useEffect, useState } from "react";
import { ClaudeIcon, CopilotIcon, OpenAiIcon } from "@/components/site/agent-icons";
import { homeCopy } from "@/lib/home";
import type { Locale } from "@/lib/locales";

export function CopyPromptButton({ locale }: { locale: Locale }) {
  const ui = homeCopy[locale].agentPrompt;
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;

    const timeout = window.setTimeout(() => setCopied(false), 2000);

    return () => window.clearTimeout(timeout);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ui.prompt);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      aria-label={copied ? ui.copiedLabel : ui.label}
      aria-live="polite"
      className="inline-flex h-12 w-full shrink-0 items-center justify-center gap-2.5 rounded-(--miravo-radius-stadium-sm) bg-(--miravo-foreground) pr-6 pl-5 font-semibold text-(--miravo-background) text-sm transition-[box-shadow,filter] duration-(--miravo-duration-base) ease-(--miravo-ease) hover:shadow-[0_14px_40px_-16px_color-mix(in_oklab,var(--miravo-foreground)_45%,transparent),0_0_0_1px_color-mix(in_oklab,var(--miravo-foreground)_25%,transparent)] hover:brightness-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--miravo-ring) focus-visible:ring-offset-2 focus-visible:ring-offset-(--miravo-background) sm:w-auto motion-reduce:transition-none motion-reduce:hover:filter-none"
      onClick={copy}
      type="button"
    >
      <span aria-hidden="true" className="inline-flex shrink-0 items-center gap-[5px]">
        <ClaudeIcon className="size-3.5" />
        <OpenAiIcon className="size-3.5" />
        <CopilotIcon className="size-3.5" />
      </span>
      <span className="grid place-items-center">
        <span aria-hidden="true" className="invisible col-start-1 row-start-1">
          {ui.label}
        </span>
        <span className="col-start-1 row-start-1">{copied ? ui.copiedLabel : ui.label}</span>
      </span>
    </button>
  );
}
