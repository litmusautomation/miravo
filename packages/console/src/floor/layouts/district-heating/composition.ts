import type { Compose } from "@/floor/runtime";
import { createBoilerDriver } from "@/floor/runtime/drivers/boiler";
import { createGauges } from "@/floor/runtime/drivers/gauges";
import { createGlints } from "@/floor/runtime/drivers/glints";
import { createLamps } from "@/floor/runtime/drivers/lamps";
import { createPumpDriver } from "@/floor/runtime/drivers/pump";
import { createSubstationDriver } from "@/floor/runtime/drivers/substation";
import { createTankDriver } from "@/floor/runtime/drivers/tank";
import { createShaker } from "@/floor/runtime/fx-kit";
import { clamp01 } from "@/floor/runtime/math";
import { assetStatus, lampOf, qualityWarning } from "@/floor/runtime/status";
import type { HeatingIds } from "./assets";

const glintSpeed = (pu: number): number => (pu > 0.002 ? 6 + 26 * clamp01(pu * 2) : 0);

const composeHeating: Compose<HeatingIds> = (scene) => {
  const { svg, feed, ids } = scene;
  const shake = createShaker(svg);
  const pumps = createPumpDriver(scene, shake);
  const boilers = createBoilerDriver(scene, shake);
  const tanks = createTankDriver(scene);
  const subs = createSubstationDriver(scene);
  const drivers = [pumps, boilers, tanks, subs];
  const lamps = createLamps(
    scene,
    (id) => lampOf(feed, id, "availability"),
    (id) => qualityWarning(feed, id, "availability"),
  );
  const gauges = createGauges(scene, {
    needle: (name) => boilers.needle(name),
    bar: (id) => drivers.reduce<number | undefined>((v, d) => v ?? d.bar(id), undefined),
    alertsHigh: () => true,
    ready: () => true,
  });
  const plant = (): number => pumps.flowPu(ids.primaryA) + pumps.flowPu(ids.primaryB);
  const network = (): number => pumps.flowPu(ids.networkA) + pumps.flowPu(ids.networkB);
  const boilerIds = [ids.boilerA, ids.boilerB, ids.boilerC];
  const through = (boiler: string): number => {
    const open = boilerIds.filter((b) => boilers.circulating(b)).length;
    return boilers.circulating(boiler) ? plant() / open : 0;
  };
  const sites = new Map([
    ["hospital", ids.hospital],
    ["university", ids.university],
    ["residential", ids.residential],
    ["office", ids.office],
  ]);
  const speedOf = ({ id }: { readonly id: string }): number => {
    switch (id) {
      case "sup-1":
        return glintSpeed(through(ids.boilerA));
      case "sup-2":
      case "ret-2":
        return glintSpeed(through(ids.boilerB));
      case "sup-3":
      case "ret-3":
        return glintSpeed(through(ids.boilerC));
      case "sup-23":
        return glintSpeed(through(ids.boilerB) + through(ids.boilerC));
      case "to-acc":
        return glintSpeed(plant());
      case "ret-a":
      case "suction-pa":
        return glintSpeed(pumps.flowPu(ids.primaryA));
      case "ret-collect":
        return glintSpeed(plant());
      case "ret-12":
        return glintSpeed(through(ids.boilerA) + through(ids.boilerB));
      case "ret-1":
        return glintSpeed(through(ids.boilerA));
      case "ret-b":
      case "suction-b":
        return glintSpeed(pumps.flowPu(ids.primaryB));
      case "suction-a":
      case "sup-a":
        return glintSpeed(pumps.flowPu(ids.networkA));
      case "sup-b":
      case "suction-nb":
        return glintSpeed(pumps.flowPu(ids.networkB));
      case "acc-out":
      case "trunk-sup":
      case "trunk-ret":
        return glintSpeed(network());
      default: {
        const sub = sites.get(id.slice(0, id.lastIndexOf("-")));
        return sub ? glintSpeed(subs.flowPu(sub)) : 0;
      }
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

export { composeHeating };
