import type { CatalogTemplateDetail, ModelSchema } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QueryFetchError } from "@/components/query-fetch-error";
import {
  type AssetHierarchyNode,
  type MemberInfo,
  MemberList,
  TreeRow,
} from "@/components/template-hierarchy-tree";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { formatAssetName, formatSlugOrSegmentDisplay } from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import { queryKeys } from "@/lib/query-keys";

function derivePrefix(modelName: string): string {
  const parts = modelName.split(/[-_]/).filter((p) => p.length > 0);
  return parts[parts.length - 1] ?? modelName;
}

function buildAssets(
  assignments: CatalogTemplateDetail["topology"][number]["lines"][number]["assets"],
  schemas: ReadonlyMap<string, ModelSchema>,
  counters: Map<string, number>,
): AssetHierarchyNode[] {
  const assets: AssetHierarchyNode[] = [];
  for (const assignment of assignments) {
    const prefix = derivePrefix(assignment.model);
    const schema = schemas.get(assignment.model);
    const tags: MemberInfo[] = [];
    const properties: MemberInfo[] = [];
    if (schema) {
      for (const [name, m] of Object.entries(schema.members)) {
        const info: MemberInfo = {
          name,
          kind: m.kind,
          dataType: m.dataType,
          unit: m.unit,
          euRange: m.euRange,
        };
        if (m.kind === "property") properties.push(info);
        else tags.push(info);
      }
    }
    for (let i = 0; i < assignment.count; i++) {
      const counter = (counters.get(assignment.model) ?? 0) + 1;
      counters.set(assignment.model, counter);
      assets.push({
        id: `${prefix}-${String(counter).padStart(3, "0")}`,
        model: assignment.model,
        tags,
        properties,
      });
    }
  }
  return assets;
}

interface TemplateHierarchyTabProps {
  readonly detail: CatalogTemplateDetail;
}

function TemplateHierarchyTab({ detail }: TemplateHierarchyTabProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const initializedExpandDetail = useRef<string | null>(null);
  const uniqueModels = useMemo(() => [...new Set(detail.models)], [detail.models]);
  const modelsKey = uniqueModels.join(",");
  const modelsBatch = useQuery({
    queryKey: queryKeys.catalog.modelSchemasBatch(modelsKey),
    queryFn: async () => {
      return Promise.all(
        uniqueModels.map((name) =>
          fetchJSON<ModelSchema>(`/catalog/models/${name}`, AdminRoutes.catalogModelDetail),
        ),
      );
    },
  });

  const loading = modelsBatch.isPending && !modelsBatch.data;
  const schemas = useMemo(() => {
    const map = new Map<string, ModelSchema>();
    if (!modelsBatch.data) return map;
    for (const [i, schema] of modelsBatch.data.entries()) {
      map.set(uniqueModels[i], schema);
    }
    return map;
  }, [modelsBatch.data, uniqueModels]);

  const lineAssets = useMemo(() => {
    const counters = new Map<string, number>();
    const result = new Map<string, AssetHierarchyNode[]>();
    for (const area of detail.topology) {
      for (const line of area.lines) {
        result.set(`${area.name}/${line.name}`, buildAssets(line.assets, schemas, counters));
      }
    }
    return result;
  }, [detail.topology, schemas]);

  useEffect(() => {
    if (loading) return;
    const detailKey = detail.name;
    if (initializedExpandDetail.current === detailKey) return;
    const keys = new Set<string>();
    for (const area of detail.topology) {
      keys.add(`area:${area.name}`);
      for (const line of area.lines) {
        keys.add(`line:${area.name}/${line.name}`);
      }
    }
    outer: for (const area of detail.topology) {
      for (const line of area.lines) {
        const assets = lineAssets.get(`${area.name}/${line.name}`) ?? [];
        const first = assets[0];
        if (first) {
          keys.add(`inst:${area.name}/${line.name}/${first.id}`);
          break outer;
        }
      }
    }
    setExpanded(keys);
    initializedExpandDetail.current = detailKey;
  }, [loading, detail.name, detail.topology, lineAssets]);

  const toggle = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  if (loading) {
    return null;
  }

  if (modelsBatch.isError && !modelsBatch.data) {
    return (
      <QueryFetchError
        message={getErrorMessage(modelsBatch.error, "Failed to load model schemas.")}
        onRetry={() => void modelsBatch.refetch()}
        isRetrying={modelsBatch.isFetching && !modelsBatch.isPending}
      />
    );
  }

  return (
    <div className="overflow-hidden rounded-[var(--miravo-radius-stadium-sm)] border border-border/50 py-2 pl-1 pr-2 touch-manipulation sm:py-2.5 sm:pl-1.5 sm:pr-2.5">
      {detail.topology.map((area) => {
        const areaKey = `area:${area.name}`;
        const areaExpanded = expanded.has(areaKey);
        return (
          <div key={area.name}>
            <TreeRow
              depth={0}
              label={formatSlugOrSegmentDisplay(area.name)}
              labelTitle={area.name}
              tag="AREA"
              tagKind="area"
              expanded={areaExpanded}
              onToggle={() => toggle(areaKey)}
              hasChildren
            />
            {areaExpanded &&
              area.lines.map((line) => {
                const lineKey = `line:${area.name}/${line.name}`;
                const lineExpanded = expanded.has(lineKey);
                const assets = lineAssets.get(`${area.name}/${line.name}`) ?? [];
                return (
                  <div key={line.name}>
                    <TreeRow
                      depth={1}
                      label={formatSlugOrSegmentDisplay(line.name)}
                      labelTitle={line.name}
                      tag="LINE"
                      tagKind="line"
                      count={assets.length}
                      expanded={lineExpanded}
                      onToggle={() => toggle(lineKey)}
                      hasChildren
                    />
                    {lineExpanded &&
                      assets.map((inst) => {
                        const instKey = `inst:${area.name}/${line.name}/${inst.id}`;
                        const instExpanded = expanded.has(instKey);
                        return (
                          <div key={inst.id}>
                            <TreeRow
                              depth={2}
                              label={formatAssetName(inst.id)}
                              labelTitle={inst.id}
                              tag="INST"
                              tagKind="inst"
                              subtitle={formatSlugOrSegmentDisplay(inst.model)}
                              subtitleTitle={inst.model}
                              count={inst.tags.length + inst.properties.length}
                              expanded={instExpanded}
                              onToggle={() => toggle(instKey)}
                              hasChildren={inst.tags.length + inst.properties.length > 0}
                            />
                            {instExpanded && (
                              <MemberList
                                asset={inst}
                                depth={3}
                                area={area.name}
                                line={line.name}
                                detail={detail}
                              />
                            )}
                          </div>
                        );
                      })}
                  </div>
                );
              })}
          </div>
        );
      })}
    </div>
  );
}

export { TemplateHierarchyTab };
