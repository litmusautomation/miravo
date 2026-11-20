import { DocsLayout } from "fumadocs-ui/layouts/docs";
import type { ReactNode } from "react";
import { getDocsSection, getDocsSectionColorVar } from "@/lib/docs/sections";
import type { Locale } from "@/lib/locales";
import { getDocsLayoutOptions } from "@/lib/navigation";
import { source } from "@/lib/source";

export function DocsLayoutContent({
  children,
  locale,
}: Readonly<{
  children: ReactNode;
  locale: Locale;
}>) {
  return (
    <DocsLayout
      tree={source.getPageTree(locale)}
      {...getDocsLayoutOptions(locale)}
      tabs={{
        transform(option, node) {
          const meta = source.getNodeMeta(node);
          if (!meta) return option;
          const color = getDocsSectionColorVar(getDocsSection(meta.path));
          return {
            ...option,
            icon: node.icon ? (
              <div
                className="[&_img]:h-4 [&_img]:w-auto [&_img]:object-contain [&_svg]:size-full size-full text-(--tab-color)"
                style={{ "--tab-color": color } as Record<string, string>}
              >
                {node.icon}
              </div>
            ) : (
              option.icon
            ),
          };
        },
      }}
    >
      {children}
    </DocsLayout>
  );
}
