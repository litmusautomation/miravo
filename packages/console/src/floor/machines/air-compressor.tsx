import { compressorSvg } from "../geometry/compressor";
import { AssetMarkup, type MachineProps } from "./markup";

function AirCompressor(props: MachineProps) {
  return <AssetMarkup {...props} draw={compressorSvg} />;
}

export { AirCompressor };
