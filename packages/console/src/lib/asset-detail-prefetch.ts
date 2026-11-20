import type { AssetDetail } from "@miravo/shared";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";

function prefetchAssetDetail(id: string): Promise<void> {
  return queryClient.prefetchQuery({
    queryKey: queryKeys.assets.detail(id),
    queryFn: () => fetchJSON<AssetDetail>(`/assets/${id}`, AdminRoutes.assetDetail),
    staleTime: 2_000,
  });
}

export { prefetchAssetDetail };
