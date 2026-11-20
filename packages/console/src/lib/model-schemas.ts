import type { ModelSchema } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";

function useModelSchemas(names: readonly string[]) {
  return useQuery({
    queryKey: queryKeys.catalog.modelSchemasBatch(names.join(",")),
    queryFn: () =>
      Promise.all(
        names.map((name) =>
          fetchJSON<ModelSchema>(`/catalog/models/${name}`, AdminRoutes.catalogModelDetail),
        ),
      ),
    enabled: names.length > 0,
  });
}

export { useModelSchemas };
