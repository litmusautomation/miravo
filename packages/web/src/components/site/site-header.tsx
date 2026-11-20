"use client";

import Image from "next/image";
import Link from "next/link";
import * as React from "react";
import { LocaleSwitcher } from "@/components/site/locale-switcher";
import { Button, buttonVariants } from "@/components/ui/button";
import { MenuToggleIcon } from "@/components/ui/menu-toggle-icon";
import { useScroll } from "@/components/ui/use-scroll";
import { cn } from "@/lib/cn";
import type { Locale } from "@/lib/locales";
import { getSiteLinks, isSiteLinkActive, withLocale } from "@/lib/navigation";

export function SiteHeader({ currentPath, locale }: { currentPath: string; locale: Locale }) {
  const [open, setOpen] = React.useState(false);
  const [menuMounted, setMenuMounted] = React.useState(false);
  const menuId = React.useId();
  const scrolled = useScroll(10);
  const navLinks = getSiteLinks(locale);
  const cta = locale === "fr" ? "Démarrage rapide" : "Quick start";
  const ctaHref = withLocale(locale, "/docs");
  const localizedCurrentPath = withLocale(locale, currentPath);
  let headerShellClass =
    "h-11 rounded-[var(--miravo-radius-stadium-sm)] border border-[color:var(--color-fd-border)] px-3 lg:h-16 lg:rounded-none lg:border-transparent lg:px-6";

  if (open) {
    headerShellClass = "h-16 bg-[color:var(--miravo-background)] px-6";
  } else if (scrolled) {
    headerShellClass =
      "h-11 rounded-[var(--miravo-radius-stadium-sm)] border border-[color:var(--color-fd-border)] bg-[color:color-mix(in_o_k_l_a_b,var(--miravo-chrome)_72%,transparent)] px-3 shadow-[0_20px_60px_rgba(0,0,0,0.32),inset_0_1px_0_var(--miravo-inset-highlight)] backdrop-blur-md backdrop-saturate-150 lg:h-14 lg:max-w-6xl lg:px-4";
  }

  React.useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";

    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  React.useEffect(() => {
    if (open) {
      setMenuMounted(true);
      return;
    }

    const timeout = window.setTimeout(() => setMenuMounted(false), 220);

    return () => window.clearTimeout(timeout);
  }, [open]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const closeMenu = () => setOpen(false);

  return (
    <header
      className={cn(
        "sticky top-0 z-50 mx-auto w-full bg-transparent lg:transition-[padding,box-shadow] lg:duration-[420ms] lg:ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
        !open && "px-3 pt-3 lg:px-0 lg:pt-0",
        scrolled && !open && "border-transparent shadow-none lg:pt-4",
      )}
    >
      <div
        className={cn(
          "mx-auto flex w-full max-w-7xl origin-top items-center justify-between gap-4 border-transparent lg:transition-[height,max-width,padding,background-color,border-color,border-radius,box-shadow,transform] lg:duration-[520ms] lg:ease-[cubic-bezier(0.16,1,0.3,1)] lg:will-change-transform motion-reduce:transition-none",
          headerShellClass,
        )}
      >
        <div className="flex items-center gap-4">
          <Link
            href={withLocale(locale)}
            onClick={closeMenu}
            className="inline-flex h-7 min-w-0 rounded-[var(--miravo-radius-tight)] px-0.5 py-0 text-sm text-[color:var(--miravo-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <div className="flex h-full min-w-0 items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center">
                <Image
                  alt="Miravo"
                  className="block size-full object-contain translate-y-[1.5px]"
                  height={28}
                  priority
                  src="/miravo-logo.webp"
                  unoptimized
                  width={28}
                />
              </span>
              <span
                aria-hidden="true"
                className="min-w-0 shrink truncate font-heading text-xl font-semibold leading-none tracking-tight"
              >
                Miravo
              </span>
            </div>
          </Link>
          <nav className="hidden items-center gap-2 text-sm lg:flex">
            {navLinks.map((link) => {
              const active = isSiteLinkActive(link.href, localizedCurrentPath);

              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={cn(
                    buttonVariants({ size: "sm", variant: "ghost" }),
                    "group relative rounded-none bg-transparent text-[color:var(--miravo-muted-foreground)] transition-colors duration-[220ms] ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-transparent hover:text-[color:var(--miravo-foreground)] focus-visible:bg-transparent",
                    active ? "text-[color:var(--miravo-foreground)]" : undefined,
                  )}
                >
                  <span className="relative">
                    {link.label}
                    <span
                      aria-hidden="true"
                      className="absolute -right-0.5 -bottom-1.5 -left-0.5 flex h-[2px] overflow-hidden rounded-full opacity-100"
                    >
                      <span
                        className={cn(
                          "h-full flex-1 origin-right scale-x-0 rounded-l-full bg-[color:var(--miravo-primary)] shadow-[0_0_18px_color-mix(in_o_k_l_a_b,var(--miravo-primary)_45%,transparent)] transition-transform duration-[360ms] ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform group-hover:scale-x-100 group-focus-visible:scale-x-100 motion-reduce:transition-none",
                          active ? "scale-x-100" : undefined,
                        )}
                      />
                      <span
                        className={cn(
                          "h-full flex-1 origin-left scale-x-0 rounded-r-full bg-[color:var(--miravo-primary)] shadow-[0_0_18px_color-mix(in_o_k_l_a_b,var(--miravo-primary)_45%,transparent)] transition-transform duration-[360ms] ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform group-hover:scale-x-100 group-focus-visible:scale-x-100 motion-reduce:transition-none",
                          active ? "scale-x-100" : undefined,
                        )}
                      />
                    </span>
                  </span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-3">
          <span className="hidden md:block">
            <Button asChild size="sm" variant="outline">
              <Link href={ctaHref}>{cta}</Link>
            </Button>
          </span>
          <LocaleSwitcher locale={locale} pathname={currentPath} />
          <Button
            aria-controls={menuId}
            aria-expanded={open}
            aria-label={open ? "Close navigation menu" : "Open navigation menu"}
            className="transition-[background-color,border-color,color,transform] duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-95 lg:hidden motion-reduce:transition-colors motion-reduce:active:transform-none"
            onClick={() => setOpen((value) => !value)}
            size="icon"
            type="button"
            variant="outline"
          >
            <MenuToggleIcon open={open} className="size-5" duration={260} />
          </Button>
        </div>
      </div>
      {menuMounted ? (
        <div
          id={menuId}
          data-state={open ? "open" : "closed"}
          className={cn(
            "absolute inset-x-0 top-full z-50 h-[calc(100dvh-4rem)] overflow-hidden border-t border-[color:var(--color-fd-border)] bg-[color:var(--miravo-background)] transition-[opacity,transform,filter] duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)] lg:hidden motion-reduce:transition-none",
            open
              ? "pointer-events-auto translate-y-0 opacity-100 blur-0"
              : "pointer-events-none -translate-y-2 opacity-0 blur-[2px]",
          )}
        >
          <nav className="flex h-full flex-col justify-between px-6 py-6">
            <div className="flex flex-col gap-2">
              {navLinks.map((link, index) => {
                const active = isSiteLinkActive(link.href, localizedCurrentPath);

                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    onClick={closeMenu}
                    className={cn(
                      buttonVariants({ size: "lg", variant: "ghost" }),
                      "origin-left justify-start rounded-[var(--miravo-radius-tight)] transition-[opacity,transform,background-color,color] duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-colors",
                      open ? "translate-x-0 opacity-100" : "-translate-x-3 opacity-0",
                      active
                        ? "bg-[color:var(--color-fd-accent)] text-[color:var(--miravo-foreground)]"
                        : undefined,
                    )}
                    style={{ transitionDelay: open ? `${50 + index * 28}ms` : "0ms" }}
                  >
                    {link.label}
                  </Link>
                );
              })}
            </div>
            <div
              className={cn(
                "flex flex-col gap-3 border-t border-[color:var(--color-fd-border)] pt-4 transition-[opacity,transform] duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
                open ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0",
              )}
              style={{ transitionDelay: open ? "180ms" : "0ms" }}
            >
              <Button asChild className="w-full" variant="outline">
                <Link href={ctaHref} onClick={closeMenu}>
                  {cta}
                </Link>
              </Button>
            </div>
          </nav>
        </div>
      ) : null}
    </header>
  );
}
