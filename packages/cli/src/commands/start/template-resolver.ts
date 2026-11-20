import { basename } from "node:path";
import type { Option as ClackOption } from "@clack/prompts";
import { isCancel, select } from "@clack/prompts";
import type { ContentCatalog } from "@miravo/core";
import type { DiscoveredTemplate } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import {
  groupTemplatesByCategory,
  isStressBenchmarkTemplate,
  sortTemplatesByCategoryAndName,
} from "../../lib/template-category.ts";
import {
  type CatalogTemplateWithSource,
  discoverPreferredLocalTemplates,
  listCatalogTemplates,
  resolveTemplateIdentifier,
} from "../../lib/template-locator.ts";
import { configLog } from "../../logger.ts";

// ---------------------------------------------------------------------------
// Step 1: Template resolution
// ---------------------------------------------------------------------------

export const EMPTY_TEMPLATE_KEYWORD = "none";
const EMPTY_TEMPLATE_PICKER_VALUE = "__miravo_start_empty__";
const DEFAULT_BUILTIN_TEMPLATE_FILENAME = "smart-factory.miravo.yaml";

interface ResolveTemplatePathOptions {
  readonly interactive?: boolean;
}

function isEmptyTemplateSelection(value: string | undefined): boolean {
  if (!value) return false;
  return (
    value === EMPTY_TEMPLATE_PICKER_VALUE || value.trim().toLowerCase() === EMPTY_TEMPLATE_KEYWORD
  );
}

export async function resolveTemplatePath(
  templateOption: string | undefined,
  catalog: ContentCatalog,
  options: ResolveTemplatePathOptions = {},
): Promise<string | undefined> {
  if (templateOption) {
    if (isEmptyTemplateSelection(templateOption)) {
      configLog.debug("Starting with no boot template.");
      return undefined;
    }
    return resolveTemplateIdentifier(templateOption, catalog);
  }

  const discovered = await discoverPreferredLocalTemplates(catalog);
  const cwdMatches = discovered.filter((t) => t.source.kind === "cwd");
  if (cwdMatches.length === 1) {
    const first = cwdMatches[0];
    if (first !== undefined) {
      configLog.debug(`Found CWD template: ${first.name} (${first.path})`);
      return first.path;
    }
  }
  const autoDiscovered = discovered.filter((t) => !isStressBenchmarkTemplate(t.id));
  if (autoDiscovered.length === 1) {
    const first = autoDiscovered[0];
    if (first !== undefined) {
      configLog.debug(`Found template: ${first.name} (${first.path})`);
      return first.path;
    }
  }
  if (autoDiscovered.length > 1) {
    const names = autoDiscovered.map((t) => t.name).join(", ");
    throw new MiravoError(
      `Found ${autoDiscovered.length} templates: ${names}.`,
      "Use '--template <name|path>' to specify which template to use.",
    );
  }

  const allTemplates = await listCatalogTemplates(catalog).catch(
    () => [] as CatalogTemplateWithSource[],
  );
  const builtinTemplates = allTemplates.filter(
    (t) => t.source.kind === "builtin" && !isStressBenchmarkTemplate(t.id),
  );
  if (builtinTemplates.length > 0) {
    if (options.interactive !== false && process.stdout.isTTY && process.stdin.isTTY) {
      return pickBuiltinTemplate(builtinTemplates);
    }
    const selected = selectDefaultBuiltinTemplate(builtinTemplates);
    if (selected !== undefined) {
      configLog.debug(`No template specified. Using built-in "${selected.name}".`);
      configLog.debug(
        "Run 'miravo templates list' to see all options, or use --template <name|path>.",
      );
      return selected.path;
    }
  }

  throw new MiravoError(
    "No template found in current directory and no built-in templates are available.",
    "Run 'miravo init' to create a template bundle, pass --template <id|path>, or start empty with 'miravo start --template none'.",
  );
}

async function pickBuiltinTemplate(
  templates: readonly CatalogTemplateWithSource[],
): Promise<string | undefined> {
  configLog.info("No template found in current directory.\n");

  const choice = await select({
    message: "Choose a built-in template to get started:",
    options: buildBuiltinTemplateChoices(templates),
    maxItems: 9,
  });

  if (isCancel(choice)) {
    process.exit(0);
  }

  configLog.info("Tip: use --template <id> to skip this prompt next time.");

  if (choice === EMPTY_TEMPLATE_PICKER_VALUE) {
    configLog.debug("Starting with no boot template.");
    return undefined;
  }

  return choice as string;
}

export function buildBuiltinTemplateChoices(
  templates: readonly DiscoveredTemplate[],
): Array<ClackOption<string>> {
  const sortedTemplates = sortTemplatesByCategoryAndName(templates);
  const preferredTemplate = selectDefaultBuiltinTemplate(sortedTemplates);
  const choices: ClackOption<string>[] = [];

  if (preferredTemplate !== undefined) {
    choices.push({
      value: preferredTemplate.path,
      label: `${preferredTemplate.name} (default)`,
      hint: buildTemplateChoiceHint(preferredTemplate),
    });
  }

  const remainingTemplates = sortedTemplates.filter(
    (template) => template.path !== preferredTemplate?.path,
  );
  const groupedTemplates = groupTemplatesByCategory(remainingTemplates);

  for (const group of groupedTemplates) {
    choices.push({
      value: `__header__${group.category}`,
      label: group.category,
      hint: `${group.templates.length} templates`,
      disabled: true,
    });

    for (const [index, template] of group.templates.entries()) {
      const isLast = index === group.templates.length - 1;
      const branch = isLast ? "\u2514\u2500" : "\u251C\u2500";
      const label = `  ${branch} ${template.name}`;
      choices.push({
        value: template.path,
        label,
        hint: buildTemplateChoiceHint(template),
      });
    }
  }

  if (choices.length > 0) {
    choices.push({
      value: "__header__empty-runtime",
      label: "Empty runtime",
      hint: "advanced",
      disabled: true,
    });
  }
  choices.push({
    value: EMPTY_TEMPLATE_PICKER_VALUE,
    label: "None",
    hint: "Start empty runtime with zero assets.",
  });

  return choices;
}

function buildTemplateChoiceHint(template: DiscoveredTemplate): string {
  const hintPrefix = template.description ?? template.id;
  return `${hintPrefix} \u00B7 ${template.uniqueModelCount} models \u00B7 ${template.totalAssetCount} assets`;
}

function selectDefaultBuiltinTemplate<T extends Pick<DiscoveredTemplate, "path">>(
  templates: readonly T[],
): T | undefined {
  return (
    templates.find((template) => basename(template.path) === DEFAULT_BUILTIN_TEMPLATE_FILENAME) ??
    templates[0]
  );
}
