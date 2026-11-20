import { Check, ChevronDown, Languages } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import type { Locale } from "@/lib/locales";
import { withLocale } from "@/lib/navigation";

const localeOptions = [
  { locale: "en", label: "English", shortLabel: "EN" },
  { locale: "fr", label: "Français", shortLabel: "FR" },
] as const satisfies Array<{ label: string; locale: Locale; shortLabel: string }>;

export function LocaleSwitcher({
  className,
  locale,
  pathname,
}: {
  className?: string;
  locale: Locale;
  pathname: string;
}) {
  const currentLocale =
    localeOptions.find((option) => option.locale === locale) ?? localeOptions[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={
            locale === "fr"
              ? `Changer de langue ${currentLocale.shortLabel}`
              : `Change language ${currentLocale.shortLabel}`
          }
          className={cn(
            "group gap-1.5 rounded-[var(--miravo-radius-tight)] px-2.5 font-[var(--miravo-font-mono)] tracking-[0.12em] uppercase",
            className,
          )}
          size="sm"
          title={locale === "fr" ? "Changer de langue" : "Change language"}
          variant="outline"
        >
          <Languages
            aria-hidden="true"
            className="size-3.5 text-[color:var(--miravo-muted-foreground)]"
          />
          {currentLocale.shortLabel}
          <ChevronDown
            aria-hidden="true"
            className="size-3 text-[color:var(--miravo-muted-foreground)] transition-transform duration-[var(--miravo-duration-fast)] group-data-[state=open]:rotate-180"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={locale === "fr" ? "Choisir la langue" : "Choose language"}>
        {localeOptions.map((option) => {
          const active = option.locale === locale;

          return (
            <DropdownMenuItem asChild key={option.locale}>
              <Link
                aria-current={active ? "true" : undefined}
                href={withLocale(option.locale, pathname)}
                className={cn(
                  "cursor-pointer",
                  active
                    ? "bg-[color:color-mix(in_o_k_l_a_b,var(--miravo-primary)_12%,var(--miravo-card))] text-[color:var(--miravo-foreground)]"
                    : "text-[color:var(--miravo-muted-foreground)]",
                )}
              >
                <span className="flex items-center gap-2">
                  <span className="inline-flex h-5 min-w-7 items-center justify-center rounded-[var(--miravo-radius-tight)] border border-[color:var(--color-fd-border)] px-1.5 font-[var(--miravo-font-mono)] text-[10px] tracking-[0.12em] uppercase">
                    {option.shortLabel}
                  </span>
                  <span className="font-semibold">{option.label}</span>
                </span>
                <span className="flex size-4 items-center justify-center">
                  {active ? (
                    <Check
                      aria-hidden="true"
                      className="size-3.5 text-[color:var(--miravo-primary)]"
                    />
                  ) : null}
                </span>
              </Link>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
