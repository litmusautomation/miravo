import type { Compose } from "@/floor/runtime";
import { createBoilerDriver } from "@/floor/runtime/drivers/boiler";
import { createChillerDriver } from "@/floor/runtime/drivers/chiller";
import { createCleanroomDriver } from "@/floor/runtime/drivers/cleanroom";
import { createGauges } from "@/floor/runtime/drivers/gauges";
import { createGlints } from "@/floor/runtime/drivers/glints";
import { createLamps } from "@/floor/runtime/drivers/lamps";
import { createPumpDriver } from "@/floor/runtime/drivers/pump";
import { createRtuDriver } from "@/floor/runtime/drivers/rtu";
import { createTankDriver } from "@/floor/runtime/drivers/tank";
import { createShaker } from "@/floor/runtime/fx-kit";
import { clamp01 } from "@/floor/runtime/math";
import type { PharmaIds } from "./assets";
import { chilledWater, pharmaStatus } from "./readings";
import { COILS } from "./routes";

const glintSpeed = (pu: number): number => (pu > 0.002 ? 6 + 26 * clamp01(pu * 2) : 0);

const composePharma: Compose<PharmaIds> = (scene) => {
  const { svg, feed, ids } = scene;
  const shake = createShaker(svg);
  const rooms = createCleanroomDriver(scene);
  const rtus = createRtuDriver(scene, shake);
  const chillers = createChillerDriver(scene, shake);
  const pumps = createPumpDriver(scene, shake);
  const tanks = createTankDriver(scene);
  const boilers = createBoilerDriver(scene, shake);
  const drivers = [rooms, rtus, chillers, pumps, tanks, boilers];
  const status = (id: string) => pharmaStatus(feed, id);
  const lamps = createLamps(scene, (id) => status(id)[1]);
  const gauges = createGauges(scene, {
    needle: (name) => rooms.needle(name) ?? chillers.needle(name) ?? boilers.needle(name),
    bar: (id) => drivers.reduce<number | undefined>((v, d) => v ?? d.bar(id), undefined),
    alertsHigh: () => true,
    ready: () => true,
  });
  const zones = new Map([
    ["gowning", ids.gowning],
    ["grade-d", ids.zoneD],
    ["grade-c", ids.zoneC],
    ["grade-b", ids.zoneB],
  ]);
  const chillerOf = new Map([
    ["a", ids.chillerA],
    ["b", ids.chillerB],
  ]);
  const { pump, plant, through } = chilledWater(feed, ids, pumps.flowPu);
  const coilsOn = (half: string): number => COILS.get(half) ?? 0;
  const hum = (...kinds: string[]): number =>
    feed.num(ids.steam, "heat_delivered_kw") > 0
      ? kinds.reduce((sum, k) => sum + rooms.humPu(zones.get(k) ?? ""), 0)
      : 0;
  const speedOf = ({ id }: { readonly id: string }): number => {
    const [line = "", part = ""] = id.split(":");
    const room = zones.get(part);
    switch (line) {
      case "suction":
      case "discharge":
        return glintSpeed(
          part === "duty" ? pump(ids.pumpA) : part === "standby" ? pump(ids.pumpB) : plant(),
        );
      case "header":
        return glintSpeed(
          part === "b" ? through(ids.chillerB) : part === "standby" ? pump(ids.pumpB) : plant(),
        );
      case "in":
      case "out":
        return glintSpeed(through(chillerOf.get(part) ?? ""));
      case "chws":
      case "chwr":
        return glintSpeed(
          room
            ? plant() / zones.size
            : part === "b"
              ? through(ids.chillerB)
              : part === "w" || part === "e"
                ? (plant() * coilsOn(id)) / zones.size
                : plant(),
        );
      case "steam":
        return glintSpeed(
          room
            ? hum(part)
            : part === "w"
              ? hum("gowning", "grade-d", "grade-c")
              : part === "e"
                ? hum("grade-b")
                : hum(...zones.keys()),
        );
      case "feed":
        return glintSpeed(hum(...zones.keys()));
      case "oa":
        if (room)
          return glintSpeed(
            feed.num(room, "makeup_flow_m3h") / Math.max(1, feed.num(room, "makeup_design_m3h")),
          );
        return glintSpeed(rtus.airPu(part === "a" ? ids.rtuA : ids.rtuB));
      case "supply":
        return glintSpeed(rooms.airPu(room ?? ""));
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
    status,
  };
};

export { composePharma };
