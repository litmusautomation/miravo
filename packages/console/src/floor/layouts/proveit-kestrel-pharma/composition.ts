import type { Compose } from "@/floor/runtime";
import { createBlendingDriver } from "@/floor/runtime/drivers/blending";
import { createBoilerDriver } from "@/floor/runtime/drivers/boiler";
import { createChillerDriver } from "@/floor/runtime/drivers/chiller";
import { createCompressorDriver } from "@/floor/runtime/drivers/compressor";
import { createConvertingDriver } from "@/floor/runtime/drivers/converting";
import { createCuringDriver } from "@/floor/runtime/drivers/curing";
import { createGauges } from "@/floor/runtime/drivers/gauges";
import { createGlints } from "@/floor/runtime/drivers/glints";
import { createLamps } from "@/floor/runtime/drivers/lamps";
import { createParts } from "@/floor/runtime/drivers/parts";
import { createRtuDriver } from "@/floor/runtime/drivers/rtu";
import { createSiteDriver } from "@/floor/runtime/drivers/site";
import { createShaker } from "@/floor/runtime/fx-kit";
import { clamp01 } from "@/floor/runtime/math";
import { assetStatus, lampOf, qualityWarning } from "@/floor/runtime/status";
import type { KestrelIds } from "./assets";
import { createLotFlow } from "./lot-flow";

const glintSpeed = (pu: number): number => (pu > 0.002 ? 6 + 26 * clamp01(pu * 2) : 0);

const composeKestrel: Compose<KestrelIds> = (scene) => {
  const { svg, feed, ids } = scene;
  const shake = createShaker(svg);
  const lots = createLotFlow(scene);
  const parts = createParts(scene);
  const blending = createBlendingDriver(scene, shake);
  const converting = createConvertingDriver(scene, shake);
  const curing = createCuringDriver(scene, shake, lots.family, lots.inbound);
  const site = createSiteDriver(scene, shake);
  const compressors = createCompressorDriver(scene, shake);
  const chiller = createChillerDriver(scene, shake);
  const rtu = createRtuDriver(scene, shake);
  const boiler = createBoilerDriver(scene, shake);
  const drivers = [blending, converting, curing, site, compressors, chiller, rtu, boiler];
  const lamps = createLamps(
    scene,
    (id) => lampOf(feed, id, "availability"),
    (id) => qualityWarning(feed, id, "availability"),
  );
  const gauges = createGauges(scene, {
    needle: (name) =>
      blending.needle(name) ??
      converting.needle(name) ??
      curing.needle(name) ??
      site.needle(name) ??
      compressors.needle(name) ??
      chiller.needle(name) ??
      boiler.needle(name),
    bar: (id) =>
      id === ids.dock
        ? feed.num(ids.dock, "load_pu")
        : drivers.reduce<number | undefined>((v, d) => v ?? d.bar(id), undefined),
    alertsHigh: (id) => id !== ids.dock,
    ready: () => true,
  });
  const air = (): number => compressors.deliveredPu(ids.ac1) + compressors.deliveredPu(ids.ac2);
  const chw = (): number => clamp01(feed.num(ids.chiller, "coolant_flow_rate") / 400);
  const hw = (): number => (boiler.circulating(ids.boiler) ? boiler.firingPu(ids.boiler) : 0);
  const speedOf = ({ id }: { readonly id: string }): number => {
    const [line = ""] = id.split(":");
    switch (line) {
      case "gel":
        return id === "gel:suction"
          ? glintSpeed(parts.drivePu(ids.coater, "gel_pump_speed"))
          : lots.gelSpeed(id);
      case "air":
        return glintSpeed(
          id === "air:ac1"
            ? compressors.deliveredPu(ids.ac1)
            : id === "air:ac2"
              ? compressors.deliveredPu(ids.ac2)
              : air() / 2,
        );
      case "airuse":
        return glintSpeed(
          feed.num(ids.airSys, "machine_demand_cfm") /
            (0.2 * (feed.param(ids.airSys, "rated_flow_cfm", 250) || 250)),
        );
      case "chw":
        return glintSpeed(chw());
      case "hw":
        return glintSpeed(hw());
      case "pw":
        return glintSpeed(
          feed.num(ids.water, "loop_flow_m3h") /
            (feed.param(ids.water, "loop_design_flow_m3h", 12) || 12),
        );
      case "gas":
        return glintSpeed(clamp01(feed.num(ids.gasMeter, "flow_m3h") / 6));
      default:
        return 0;
    }
  };
  const glints = createGlints(scene, speedOf);

  return {
    data(lampTest) {
      lamps.draw(lampTest);
      lots.data();
    },
    draw({ sdt, t, introDone }) {
      lots.draw(sdt);
      parts.draw(sdt);
      glints.draw(sdt);
      gauges.draw(sdt, t);
      for (const d of drivers) d.draw(sdt, t, introDone);
    },
    resync() {
      lots.clear();
    },
    status: (id) => assetStatus(feed, id, "availability"),
  };
};

export { composeKestrel };
