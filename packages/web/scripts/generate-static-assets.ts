import { mkdir, rm } from "node:fs/promises";
import { llms } from "fumadocs-core/source";
import { getLLMText } from "@/lib/get-llm-text";
import { SITE_DESCRIPTION } from "@/lib/site-metadata";
import { source } from "@/lib/source";
import { buildAgentSetup } from "./agent-setup";

const SITE_ORIGIN = "https://miravo.litmus.dev";

const publicDir = new URL("../public/", import.meta.url);
const openApiSpec = new URL("../../../docs/api/openapi.json", import.meta.url);

type SkillEntry = {
  name: string;
  type: "documentation";
  description: string;
  url: string;
  sha256: string;
};

const skillEntries: SkillEntry[] = [];
const frontmatterByUrl = new Map<string, { title?: string; description?: string }>();

await Promise.all([
  rm(new URL("docs/", publicDir), { force: true, recursive: true }),
  rm(new URL("en/docs/", publicDir), { force: true, recursive: true }),
  rm(new URL("fr/docs/", publicDir), { force: true, recursive: true }),
  rm(new URL(".well-known/", publicDir), { force: true, recursive: true }),
]);

for (const locale of ["en", "fr"] as const) {
  for (const page of source.getPages(locale)) {
    const text = await getLLMText(page);
    const path = getMarkdownPath(locale, page.slugs);

    await writePublicFile(path, text);

    if (page.slugs.length === 0) {
      await writePublicFile(locale === "en" ? "docs.mdx" : "fr/docs.mdx", text);
    }

    if (locale === "en") {
      const sourcePath = (page.data as { info?: { fullPath?: string } }).info?.fullPath;
      const frontmatter = sourcePath ? await readFrontmatter(sourcePath) : {};
      frontmatterByUrl.set(page.url, frontmatter);
      const title = frontmatter.title || page.slugs.join("/") || "Miravo docs";
      const description = frontmatter.description || title;
      skillEntries.push({
        name: skillNameFromSlugs(page.slugs),
        type: "documentation",
        description,
        url: `${SITE_ORIGIN}/${path}`,
        sha256: sha256(text),
      });
    }
  }
}

await writePublicFile("agent-setup.md", await buildAgentSetup());
await writePublicFile(
  "llms.txt",
  buildLlmsTxt(
    llms(source, {
      renderName: (node) => pageFrontmatter(node)?.title || nodeText(node.name),
      renderDescription: (node) => pageFrontmatter(node)?.description || nodeText(node.description),
    }).index("en"),
  ),
);
await writePublicFile(
  "llms-full.txt",
  (await Promise.all(source.getPages("en").map(getLLMText))).join("\n\n"),
);
await writePublicFile("openapi.json", await Bun.file(openApiSpec).text());
await writePublicFile("robots.txt", buildRobotsTxt());
await writePublicFile(".well-known/api-catalog", buildApiCatalog());
await writePublicFile(".well-known/agent-skills/index.json", buildAgentSkillsIndex(skillEntries));

type TreeNode = {
  type?: string;
  url?: string;
  index?: { url: string };
  name?: unknown;
  description?: unknown;
};

function pageFrontmatter(node: TreeNode) {
  const url =
    node.type === "page" ? node.url : node.type === "folder" ? node.index?.url : undefined;
  return url ? frontmatterByUrl.get(url) : undefined;
}

function nodeText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function buildLlmsTxt(docsIndex: string): string {
  const header = [
    "# Miravo",
    "",
    `> ${SITE_DESCRIPTION}`,
    "",
    `To set Miravo up for a user, fetch ${SITE_ORIGIN}/agent-setup.md and follow it. It installs the CLI and the agent skill, then asks the user what to build first.`,
    "",
    "## Set up",
    "",
    `- [Agent setup](${SITE_ORIGIN}/agent-setup.md): numbered install and first-run steps for coding agents`,
    "- [Miravo skill](https://github.com/litmusautomation/miravo/tree/main/skills/miravo): the Agent Skills folder that `miravo skill install` writes to `~/.agents/skills/miravo`",
    `- [Agents](${SITE_ORIGIN}/docs/agents): what the skill does and how to install it by hand`,
    `- [Quick Start](${SITE_ORIGIN}/docs): install Miravo yourself and start a template`,
    "",
    "## Docs",
    "",
    "",
  ];
  const docs = docsIndex
    .replace(/^#[^\n]*\n+(>[^\n]*\n+)?/, "")
    .replaceAll("](/", `](${SITE_ORIGIN}/`);
  return `${header.join("\n")}${docs}`;
}

function buildRobotsTxt(): string {
  const aiBots = [
    "GPTBot",
    "ChatGPT-User",
    "OAI-SearchBot",
    "ClaudeBot",
    "Claude-Web",
    "anthropic-ai",
    "PerplexityBot",
    "Perplexity-User",
    "Google-Extended",
    "CCBot",
    "Bytespider",
    "Applebot-Extended",
    "cohere-ai",
    "DuckAssistBot",
    "MistralAI-User",
  ];
  const lines: string[] = [];
  lines.push("User-Agent: *");
  lines.push("Allow: /");
  lines.push("Disallow: /api/");
  lines.push("");
  for (const bot of aiBots) {
    lines.push(`User-Agent: ${bot}`);
    lines.push("Allow: /");
    lines.push("Disallow: /api/");
    lines.push("Content-Signal: search=yes, ai-train=yes, ai-input=yes");
    lines.push("");
  }
  lines.push(`Host: ${SITE_ORIGIN}/`);
  lines.push(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`);
  lines.push("");
  return lines.join("\n");
}

function buildApiCatalog(): string {
  const catalog = {
    linkset: [
      {
        anchor: `${SITE_ORIGIN}/openapi.json`,
        "service-desc": [{ href: `${SITE_ORIGIN}/openapi.json`, type: "application/json" }],
        "service-doc": [{ href: `${SITE_ORIGIN}/docs/openapi/`, type: "text/html" }],
        describedby: [{ href: `${SITE_ORIGIN}/llms-full.txt`, type: "text/markdown" }],
      },
    ],
  };
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

function buildAgentSkillsIndex(skills: SkillEntry[]): string {
  const sorted = [...skills].sort((a, b) => a.name.localeCompare(b.name));
  const index = {
    $schema: "https://agentskills.io/schema/v0.2.0/index.json",
    name: "miravo-docs",
    description:
      "Miravo documentation skills index. Each skill points to a markdown documentation page.",
    version: "0.2.0",
    skills: sorted,
  };
  return `${JSON.stringify(index, null, 2)}\n`;
}

function skillNameFromSlugs(slugs: string[]): string {
  if (slugs.length === 0) return "miravo-docs-index";
  return `miravo-${slugs.join("-")}`;
}

function sha256(input: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(input);
  return hasher.digest("hex");
}

async function readFrontmatter(
  relativePath: string,
): Promise<{ title?: string; description?: string }> {
  const fileUrl = new URL(`../${relativePath}`, import.meta.url);
  const text = await Bun.file(fileUrl)
    .text()
    .catch(() => "");
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  const block = match?.[1];
  if (!block) return {};
  const out: { title?: string; description?: string } = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^(title|description):\s*(.*)$/);
    if (!m?.[2]) continue;
    out[m[1] as "title" | "description"] = m[2].replace(/^["']|["']$/g, "").trim();
  }
  return out;
}

function getMarkdownPath(locale: "en" | "fr", slugs: string[]): string {
  const base = locale === "en" ? "docs" : "fr/docs";
  const path = slugs.length > 0 ? slugs.join("/") : "index";

  return `${base}/${path}.mdx`;
}

async function writePublicFile(path: string, content: string): Promise<void> {
  const target = new URL(path, publicDir);

  await mkdir(new URL("./", target), { recursive: true });
  await Bun.write(target, content);
}
