import { RootProvider } from "fumadocs-ui/provider/next";
import type { ReactNode } from "react";
import { StaticSearchDialog } from "@/components/docs/static-search-dialog";
import { i18nUI } from "@/lib/i18n";
import type { Locale } from "@/lib/locales";

export function DocsRootProvider({ children, locale }: { children: ReactNode; locale: Locale }) {
  return (
    <RootProvider
      i18n={i18nUI.provider(locale)}
      search={{ SearchDialog: StaticSearchDialog }}
      theme={{ defaultTheme: "dark", enableSystem: false }}
    >
      {children}
    </RootProvider>
  );
}
