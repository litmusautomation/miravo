import { readdir } from "node:fs/promises";
import { type Candidate, check, jsonOnly, object, type RunResult } from "./support.ts";

export async function opcuaProbe(
  candidate: Candidate,
  home: string,
  args: string[],
): Promise<RunResult> {
  try {
    return await candidate.run(home, args, 12000);
  } finally {
    const leaked = (await readdir(home, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("probe-opcua-"))
      .map((entry) => entry.name);
    check(
      leaked.length === 0,
      `OPC UA probe left temporary directories in MIRAVO_HOME: ${leaked.join(", ")}`,
    );
  }
}

export async function opcuaDeadline(
  candidate: Candidate,
  home: string,
  asset: string,
): Promise<void> {
  const result = await opcuaProbe(candidate, home, [
    "probe",
    "opcua",
    "--asset",
    asset,
    "--member",
    "target",
    "--samples",
    "2",
    "--interval-ms",
    "5000",
    "--timeout-ms",
    "2000",
    "--json",
  ]);
  check(result.code === 2, "Bounded OPC UA probe did not return transport/deadline exit 2");
  const report = jsonOnly(result.stdout);
  check(
    report["schemaVersion"] === 1 &&
      report["protocol"] === "opcua" &&
      object(report["outcome"])["code"] === "DEADLINE_EXCEEDED",
    "Bounded OPC UA probe did not report its deadline honestly",
  );
  check(
    Array.isArray(report["results"]) && report["results"].length === 1,
    "Bounded OPC UA probe lost its member result",
  );
  const member = object(report["results"][0]);
  check(
    member["asset"] === asset &&
      member["member"] === "target" &&
      Array.isArray(member["observations"]) &&
      member["observations"].length < 2 &&
      object(member["outcome"])["code"] === "DEADLINE_EXCEEDED",
    "Bounded OPC UA probe fabricated observations or lost the member failure",
  );
}
