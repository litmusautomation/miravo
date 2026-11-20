"use client";

import { useDocsSearch } from "fumadocs-core/search/client";
import {
  SearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
  type SharedProps,
} from "fumadocs-ui/components/dialog/search";
import { useI18n } from "fumadocs-ui/contexts/i18n";
import { type AnyZBSearch, create } from "zbsearch";
import type { Locale } from "@/lib/locales";

const searchLanguages = {
  en: "english",
  fr: "french",
} as const satisfies Record<Locale, string>;

export function StaticSearchDialog(props: SharedProps) {
  const { locale } = useI18n();
  const { search, setSearch, query } = useDocsSearch({
    from: "/api/search",
    initDB,
    ...(locale ? { locale } : {}),
    type: "static",
  });

  return (
    <SearchDialog isLoading={query.isLoading} onSearchChange={setSearch} search={search} {...props}>
      <SearchDialogOverlay />
      <SearchDialogContent>
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList items={query.data !== "empty" ? query.data : null} />
      </SearchDialogContent>
    </SearchDialog>
  );
}

function initDB(locale?: string): AnyZBSearch {
  const language =
    locale && locale in searchLanguages ? searchLanguages[locale as Locale] : "english";

  return create({
    language,
    schema: { _: "string" },
  });
}
