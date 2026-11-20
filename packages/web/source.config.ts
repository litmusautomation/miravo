import { applyMdxPreset, type DocsCollection, defineConfig, defineDocs } from "fumadocs-mdx/config";
import lastModified from "fumadocs-mdx/plugins/last-modified";

export const docs: DocsCollection = defineDocs({
  dir: "src/content/docs",
  docs: {
    postprocess: {
      includeProcessedMarkdown: true,
      extractLinkReferences: true,
    },
    async mdxOptions(environment) {
      const { remarkSteps } = await import("fumadocs-core/mdx-plugins/remark-steps");
      return applyMdxPreset({
        remarkCodeTabOptions: { parseMdx: true },
        remarkNpmOptions: {
          persist: { id: "package-manager" },
        },
        remarkPlugins: [remarkSteps],
      })(environment);
    },
  },
});

export default defineConfig({
  plugins: [lastModified()],
});
