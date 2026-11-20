import { useMemo } from "react";
import { useEngineStore } from "@/stores/engine-store";
import { formatAssetName } from "./format";

function useAssetLabel(): (id: string) => { readonly label: string; readonly named: boolean } {
  const details = useEngineStore((s) => s.assetDetails);
  const names = useMemo(
    () => new Map(details.filter((d) => d.name !== d.id).map((d) => [d.id, d.name])),
    [details],
  );
  return (id) => {
    const name = names.get(id);
    return name === undefined
      ? { label: formatAssetName(id), named: false }
      : { label: name, named: true };
  };
}

export { useAssetLabel };
