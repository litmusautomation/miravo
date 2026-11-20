import { docs } from "collections/server";
import { loader } from "fumadocs-core/source";
import type { DocsCollectionEntry } from "fumadocs-mdx/runtime/server";
import { icons } from "lucide-react";
import { createElement } from "react";
import { i18n } from "@/lib/i18n";

type DocFrontmatter = {
  description?: string;
  full?: boolean;
  icon?: string;
  title: string;
};

type MetaFrontmatter = {
  collapsible?: boolean;
  defaultOpen?: boolean;
  description?: string;
  icon?: string;
  pages?: string[];
  root?: boolean;
  title?: string;
};

const typedDocs = docs as DocsCollectionEntry<"docs", DocFrontmatter, MetaFrontmatter>;

export const source = loader({
  baseUrl: "/docs",
  i18n,
  icon(icon) {
    if (!icon) return;
    if (icon.startsWith("/")) {
      return createElement("img", {
        alt: "",
        className: "size-4 object-contain",
        height: 16,
        src: icon,
        width: 16,
      });
    }
    if (icon in icons) {
      return createElement(icons[icon as keyof typeof icons]);
    }
  },
  source: typedDocs.toFumadocsSource(),
});

export function getPageImage(page: (typeof source)["$inferPage"]) {
  const locale = page.locale ?? "en";
  const segments = [...page.slugs, "image.png"];
  return {
    segments,
    url: locale === "en" ? `/og/docs/${segments.join("/")}` : `/fr/og/docs/${segments.join("/")}`,
  };
}
