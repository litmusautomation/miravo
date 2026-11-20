import type { DocMethods } from "fumadocs-mdx/runtime/types";
import type { source } from "@/lib/source";

export async function getLLMText(page: (typeof source)["$inferPage"]): Promise<string> {
  const pageData = page.data as typeof page.data & DocMethods;
  const processed = await pageData.getText("processed").catch(() => pageData.getText("raw"));

  return `# ${page.data.title ?? "Docs"} (${page.url})

${processed}`;
}
