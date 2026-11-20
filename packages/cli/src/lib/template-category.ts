import type { DiscoveredTemplate } from "@miravo/shared";

type TemplateCategory = "Industrial Templates" | "Stress & Benchmark";

const CATEGORY_ORDER: readonly TemplateCategory[] = ["Industrial Templates", "Stress & Benchmark"];

/** True if the template is a stress/benchmark template (excluded from built-in list in CLI, same as in standalone binaries). */
export function isStressBenchmarkTemplate(id: string): boolean {
  return id.startsWith("stress-") || id.startsWith("le-stress-");
}

export function categorizeTemplate(template: Pick<DiscoveredTemplate, "id">): TemplateCategory {
  if (isStressBenchmarkTemplate(template.id)) {
    return "Stress & Benchmark";
  }
  return "Industrial Templates";
}

function compareTemplatesByCategoryAndName(
  a: Pick<DiscoveredTemplate, "id" | "name">,
  b: Pick<DiscoveredTemplate, "id" | "name">,
): number {
  const categoryA = categorizeTemplate(a);
  const categoryB = categorizeTemplate(b);
  const categoryDiff = CATEGORY_ORDER.indexOf(categoryA) - CATEGORY_ORDER.indexOf(categoryB);
  if (categoryDiff !== 0) {
    return categoryDiff;
  }
  const nameDiff = a.name.localeCompare(b.name);
  if (nameDiff !== 0) {
    return nameDiff;
  }
  return a.id.localeCompare(b.id);
}

export function sortTemplatesByCategoryAndName<T extends Pick<DiscoveredTemplate, "id" | "name">>(
  templates: readonly T[],
): T[] {
  return [...templates].sort(compareTemplatesByCategoryAndName);
}

interface TemplateCategoryGroup<T extends Pick<DiscoveredTemplate, "id" | "name">> {
  readonly category: TemplateCategory;
  readonly templates: readonly T[];
}

export function groupTemplatesByCategory<T extends Pick<DiscoveredTemplate, "id" | "name">>(
  templates: readonly T[],
): TemplateCategoryGroup<T>[] {
  const grouped = new Map<TemplateCategory, T[]>();
  for (const category of CATEGORY_ORDER) {
    grouped.set(category, []);
  }

  for (const template of templates) {
    const category = categorizeTemplate(template);
    const categoryTemplates = grouped.get(category);
    if (categoryTemplates !== undefined) {
      categoryTemplates.push(template);
    }
  }

  const result: TemplateCategoryGroup<T>[] = [];
  for (const category of CATEGORY_ORDER) {
    const categoryTemplates = grouped.get(category);
    if (categoryTemplates && categoryTemplates.length > 0) {
      result.push({ category, templates: categoryTemplates });
    }
  }

  return result;
}
