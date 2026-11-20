import type { Compose } from "@/floor/runtime";
import { createChillerDriver } from "@/floor/runtime/drivers/chiller";
import { createCompressorDriver } from "@/floor/runtime/drivers/compressor";
import { createFanDriver } from "@/floor/runtime/drivers/fan";
import { createGauges } from "@/floor/runtime/drivers/gauges";
import { createGensetDriver } from "@/floor/runtime/drivers/genset";
import { createGlints } from "@/floor/runtime/drivers/glints";
import { createLamps } from "@/floor/runtime/drivers/lamps";
import { createPumpDriver } from "@/floor/runtime/drivers/pump";
import { createTankDriver } from "@/floor/runtime/drivers/tank";
import { createShaker } from "@/floor/runtime/fx-kit";
import { clamp01 } from "@/floor/runtime/math";
import { assetStatus, lampOf } from "@/floor/runtime/status";
import type { BackupIds } from "./assets";

const glintSpeed = (pu: number): number => (pu > 0.002 ? 6 + 26 * clamp01(pu * 2) : 0);

const composeBackup: Compose<BackupIds> = (scene) => {
  const { svg, feed, ids } = scene;
  const shake = createShaker(svg);
  const gens = createGensetDriver(scene, shake);
  const tanks = createTankDriver(scene);
  const chillers = createChillerDriver(scene, shake);
  const pumps = createPumpDriver(scene, shake);
  const compressors = createCompressorDriver(scene, shake);
  const fans = createFanDriver(scene, shake);
  const drivers = [gens, tanks, chillers, pumps, compressors, fans];
  const lamps = createLamps(scene, (id) => lampOf(feed, id, "availability"));
  const gauges = createGauges(scene, {
    needle: (name) => compressors.needle(name) ?? chillers.needle(name) ?? 0,
    bar: (id) => drivers.reduce<number | undefined>((v, d) => v ?? d.bar(id), undefined) ?? 0,
    alertsHigh: () => true,
    ready: () => true,
  });
  const refill = (): number => {
    const max = feed.param(ids.day, "max_inflow_lps", 0);
    return max > 0 ? clamp01(feed.num(ids.day, "inflow_rate") / max) : 0;
  };
  const fuelOf = (...sets: string[]): number =>
    clamp01(sets.reduce((sum, id) => sum + gens.fuelPu(id), 0));
  const plant = (): number => pumps.flowPu(ids.pumpA) + pumps.flowPu(ids.pumpB);
  const through = (chiller: string): number => {
    const open = [ids.chillerA, ids.chillerB].filter((c) => feed.num(c, "coolant_flow_rate") > 0);
    return open.includes(chiller) ? plant() / open.length : 0;
  };
  const speedOf = ({ id }: { readonly id: string }): number => {
    switch (id) {
      case "xfer:a":
      case "xfer:b":
        return glintSpeed(refill());
      case "fuel:all":
        return glintSpeed(fuelOf(ids.genA, ids.genB, ids.genC));
      case "fuel:bc":
        return glintSpeed(fuelOf(ids.genB, ids.genC));
      case "fuel:c":
        return glintSpeed(fuelOf(ids.genC));
      case "fuel:a":
        return glintSpeed(fuelOf(ids.genA));
      case "fuel:b":
        return glintSpeed(fuelOf(ids.genB));
      case "air:main":
      case "air:ab":
      case "air:c":
      case "air:a":
      case "air:b":
        return glintSpeed(compressors.deliveredPu(ids.compressor));
      case "suction":
      case "chws":
      case "header":
        return glintSpeed(plant());
      case "suction:duty":
      case "discharge:duty":
        return glintSpeed(pumps.flowPu(ids.pumpA));
      case "suction:standby":
      case "discharge:standby":
      case "header:standby":
        return glintSpeed(pumps.flowPu(ids.pumpB));
      case "in:a":
      case "out:a":
        return glintSpeed(through(ids.chillerA));
      case "in:b":
      case "out:b":
      case "header:b":
      case "chws:b":
        return glintSpeed(through(ids.chillerB));
      default:
        return 0;
    }
  };
  const glints = createGlints(scene, speedOf);

  return {
    data(lampTest) {
      lamps.draw(lampTest);
    },
    draw({ sdt, t, introDone }) {
      glints.draw(sdt);
      gauges.draw(sdt, t);
      for (const d of drivers) d.draw(sdt, t, introDone);
    },
    resync() {},
    status: (id) => assetStatus(feed, id, "availability"),
  };
};

export { composeBackup };
