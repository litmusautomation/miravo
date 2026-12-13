import type { Compose } from "@/floor/runtime";
import { createBoilerDriver } from "@/floor/runtime/drivers/boiler";
import { createChillerDriver } from "@/floor/runtime/drivers/chiller";
import { createFanDriver } from "@/floor/runtime/drivers/fan";
import { createGauges } from "@/floor/runtime/drivers/gauges";
import { createGensetDriver } from "@/floor/runtime/drivers/genset";
import { createGlints } from "@/floor/runtime/drivers/glints";
import { createLamps } from "@/floor/runtime/drivers/lamps";
import { createPumpDriver } from "@/floor/runtime/drivers/pump";
import { createRtuDriver } from "@/floor/runtime/drivers/rtu";
import { createSiteDriver } from "@/floor/runtime/drivers/site";
import { createZoneDriver } from "@/floor/runtime/drivers/zone";
import { createShaker } from "@/floor/runtime/fx-kit";
import { clamp01 } from "@/floor/runtime/math";
import { assetStatus, lampOf } from "@/floor/runtime/status";
import type { BuildingIds } from "./assets";
import { heatingFlow } from "./readings";

const glintSpeed = (pu: number): number => (pu > 0.002 ? 6 + 26 * clamp01(pu * 2) : 0);

const composeBuilding: Compose<BuildingIds> = (scene) => {
  const { svg, feed, ids } = scene;
  const shake = createShaker(svg);
  const rtus = createRtuDriver(scene, shake);
  const chillers = createChillerDriver(scene, shake);
  const pumps = createPumpDriver(scene, shake);
  const boilers = createBoilerDriver(scene, shake);
  const fans = createFanDriver(scene, shake);
  const gens = createGensetDriver(scene, shake);
  const fanPu = (id: string): number =>
    clamp01(feed.num(id, "speed_feedback") / feed.param(id, "rated_rpm", 1450));
  const airOf = (id: string): number =>
    id === ids.fanA ? (fanPu(ids.fanA) + fanPu(ids.fanB)) / 2 : rtus.airPu(id);
  const zones = createZoneDriver(scene, [ids.rtu1, ids.rtu2, ids.rtu3], airOf);
  const site = createSiteDriver(scene, shake);
  const drivers = [rtus, chillers, pumps, boilers, fans, gens, zones, site];
  const lamps = createLamps(scene, (id) => lampOf(feed, id, "availability"));
  const gauges = createGauges(scene, {
    needle: (name) => chillers.needle(name) ?? boilers.needle(name) ?? site.needle(name),
    bar: (id) =>
      id === ids.bms
        ? feed.num(id, "occupancy_pu")
        : drivers.reduce<number | undefined>((v, d) => v ?? d.bar(id), undefined),
    alertsHigh: () => true,
    ready: () => true,
  });
  const storeys = [ids.rtu1, ids.rtu2, ids.rtu3];
  const cold = (): number => pumps.flowPu(ids.chwPump);
  const hot = heatingFlow(feed, storeys, ids.hwPump, pumps.flowPu);
  const feeder = (): number => {
    const rated = feed.param(ids.genset, "rated_power_kva", 500) * 0.8;
    return rated > 0 ? clamp01(feed.num(ids.genset, "load_actual") / rated) : 0;
  };
  const speedOf = ({ id }: { readonly id: string }): number => {
    const unit = /^(?:sup|ret)(\d)-/.exec(id);
    if (unit) return glintSpeed(rtus.airPu(storeys[Number(unit[1])] ?? ""));
    if (id.startsWith("hw-")) return glintSpeed(hot(id));
    switch (id) {
      case "ahu-a":
        return glintSpeed(fanPu(ids.fanA));
      case "ahu-b":
        return glintSpeed(fanPu(ids.fanB));
      case "ahu-in":
        return glintSpeed(airOf(ids.fanA));
      case "chw-dis":
      case "chw-sup":
      case "chw-ret":
        return glintSpeed(cold());
      case "chw-sup-b":
      case "chw-ret-b":
        return glintSpeed(cold() / 2);
      case "gas-in":
      case "gas-out": {
        const output = feed.param(ids.boiler, "rated_output_kw");
        const heat =
          feed.param(ids.boiler, "fuel_heating_value_kwh_m3") *
          feed.param(ids.boiler, "efficiency");
        return output > 0 ? glintSpeed((feed.num(ids.gas, "flow_m3h") * heat) / output) : 0;
      }
      case "gen-cable":
        return glintSpeed(feeder());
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

export { composeBuilding };
