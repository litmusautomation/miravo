import { useMemo } from "react";
import { cncSvg, pendantSvg } from "../geometry/cnc";
import { AssetMarkup, type MachineProps, Markup, useFloorKit } from "./markup";

function CncSpindle(props: MachineProps) {
  return <AssetMarkup {...props} draw={cncSvg} />;
}

function CncPendant({ id, intro }: { readonly id: string; readonly intro: number }) {
  const K = useFloorKit();
  const html = useMemo(() => pendantSvg(K, id), [K, id]);
  return <Markup html={html} asset={id} intro={intro} />;
}

export { CncPendant, CncSpindle };
