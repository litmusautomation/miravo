import { describe, expect, test } from "bun:test";
import type { DiscoveredTemplate } from "@miravo/shared";
import {
  categorizeTemplate,
  groupTemplatesByCategory,
  sortTemplatesByCategoryAndName,
} from "./template-category.ts";

function discoveredTemplate(id: string, name: string): DiscoveredTemplate {
  return {
    path: `/tmp/${id}.miravo.yaml`,
    id,
    name,
    areaCount: 1,
    assetAssignmentCount: 1,
    uniqueModelCount: 1,
    modelNames: ["model-a"],
    totalAssetCount: 1,
  };
}

describe("template category helpers", () => {
  test("categorizeTemplate maps stress templates to Stress & Benchmark", () => {
    expect(categorizeTemplate(discoveredTemplate("stress-5k", "Stress 5K"))).toBe(
      "Stress & Benchmark",
    );
    expect(categorizeTemplate(discoveredTemplate("stress-10k", "Stress 10K"))).toBe(
      "Stress & Benchmark",
    );
    expect(categorizeTemplate(discoveredTemplate("le-stress-50k", "Litmus Edge Stress 50K"))).toBe(
      "Stress & Benchmark",
    );
    expect(categorizeTemplate(discoveredTemplate("smart-factory", "Smart Factory"))).toBe(
      "Industrial Templates",
    );
  });

  test("sortTemplatesByCategoryAndName sorts by category then name", () => {
    const templates = [
      discoveredTemplate("stress-100k", "Stress 100K"),
      discoveredTemplate("water-treatment", "Water Treatment"),
      discoveredTemplate("smart-factory", "Smart Factory"),
      discoveredTemplate("stress-10k", "Stress 10K"),
      discoveredTemplate("stress-5k", "Stress 5K"),
      discoveredTemplate("stress-50k", "Stress 50K"),
    ];

    const sortedIds = sortTemplatesByCategoryAndName(templates).map((template) => template.id);
    expect(sortedIds).toEqual([
      "smart-factory",
      "water-treatment",
      "stress-100k",
      "stress-10k",
      "stress-50k",
      "stress-5k",
    ]);
  });

  test("groupTemplatesByCategory returns non-empty groups in category order", () => {
    const templates = sortTemplatesByCategoryAndName([
      discoveredTemplate("stress-50k", "Stress 50K"),
      discoveredTemplate("water-treatment", "Water Treatment"),
    ]);

    const grouped = groupTemplatesByCategory(templates);
    expect(grouped.map((group) => group.category)).toEqual([
      "Industrial Templates",
      "Stress & Benchmark",
    ]);
    expect(grouped[0]?.templates.map((template) => template.id)).toEqual(["water-treatment"]);
    expect(grouped[1]?.templates.map((template) => template.id)).toEqual(["stress-50k"]);
  });
});
