import { useMemo } from "react";
import { amrSvg } from "../geometry/amr";
import { Markup, useFloorKit } from "./markup";

function Amr({ id, intro }: { readonly id: string; readonly intro: number }) {
  const K = useFloorKit();
  const html = useMemo(() => amrSvg(K, id), [K, id]);
  return <Markup html={html} intro={intro} />;
}

export { Amr };
