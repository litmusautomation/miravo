import path from "node:path";
import type { HtmlTagDescriptor, Plugin } from "vite";

export function consoleFontPreloadHtmlPlugin(): Plugin {
  let base = "/";

  return {
    name: "vite-plugin-console-font-preload",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!ctx.bundle) return html;

        const tags: HtmlTagDescriptor[] = [];
        for (const item of Object.values(ctx.bundle)) {
          if (!isRollupAsset(item)) continue;
          const fileName = item.fileName;
          if (!fileName.endsWith(".woff2")) continue;
          if (fileName.includes("latin-ext")) continue;
          if (
            !fileName.includes("schibsted-grotesk-latin-wght-normal") &&
            !fileName.includes("fira-code-latin-wght-normal")
          ) {
            continue;
          }
          const href = joinPublicPath(base, fileName);
          tags.push({
            tag: "link",
            attrs: {
              rel: "preload",
              href,
              as: "font",
              type: "font/woff2",
              crossorigin: "anonymous",
            },
            injectTo: "head-prepend",
          });
        }

        if (tags.length === 0) return html;
        return { html, tags };
      },
    },
  };
}

interface RollupAssetOutput {
  readonly type: "asset";
  readonly fileName: string;
}

function isRollupAsset(item: unknown): item is RollupAssetOutput {
  if (typeof item !== "object" || item === null) return false;
  const o = item as Record<string, unknown>;
  return o["type"] === "asset" && typeof o["fileName"] === "string";
}

/** Resolve emitted asset path against Vite `base` (https://vite.dev/config/shared-options.html#base). */
function joinPublicPath(base: string, fileName: string): string {
  if (base === "./") {
    return fileName;
  }
  return path.posix.join(base, fileName);
}
