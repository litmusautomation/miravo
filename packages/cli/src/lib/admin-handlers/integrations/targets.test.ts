import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ErrorEnvelopeSchema } from "@miravo/shared/admin";
import { handleIntegrationTargetDeployments } from "./targets.ts";

const MIRAVO_ID = "b61f2973-e31d-4ee3-bdbd-eddef372177b";

function device(name: string, marker?: string) {
  return {
    ID: `id-${name}`,
    Name: name,
    DriverID: "d1",
    Properties: [],
    MetaData: marker === undefined ? [] : [{ Name: "miravo", Value: marker }],
    Description: "",
  };
}

/** A DeviceHub holding devices from a demo import, a standalone apply and another instance. */
function startFakeLe() {
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { query } = (await request.json()) as { query: string };
      if (!query.includes("ListDevices")) return Response.json({ data: {} });
      return Response.json({
        data: {
          ListDevices: [
            device("cnc_op10", `${MIRAVO_ID}:acme-detroit:cnc-op10`),
            device("chiller_001", `${MIRAVO_ID}:acme-detroit:chiller-001`),
            device("zone_001", `${MIRAVO_ID}:@standalone:zone-001`),
            device("other_pump", "0c1f8a52-6a0e-4c47-9d2b-5d6f2b1e9a10:water-treatment:pump-001"),
            device("hand_made"),
          ],
        },
      });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, stop: () => void server.stop(true) };
}

describe("integration target deployments", () => {
  let home = "";
  let previousHome: string | undefined;
  let le: ReturnType<typeof startFakeLe>;

  async function writeTarget(hostname: string) {
    await Bun.write(
      join(home, "integrations", "targets.json"),
      JSON.stringify({
        targets: [
          {
            id: "edge-1",
            integrationId: "litmus-edge",
            label: "Demo LE",
            hostname,
            apiToken: "token",
            sourceHostname: "miravo.local",
          },
        ],
      }),
    );
  }

  const request = () => ({ request: new Request("http://miravo.local/api") });

  beforeEach(async () => {
    previousHome = Bun.env["MIRAVO_HOME"];
    home = await mkdtemp(join(tmpdir(), "miravo-target-deployments-"));
    Bun.env["MIRAVO_HOME"] = home;
    await mkdir(join(home, "integrations"), { recursive: true });
    await Bun.write(join(home, "miravo-id"), `${MIRAVO_ID}\n`);
    le = startFakeLe();
  });

  afterEach(async () => {
    le.stop();
    if (previousHome === undefined) delete Bun.env["MIRAVO_HOME"];
    else Bun.env["MIRAVO_HOME"] = previousHome;
    await rm(home, { recursive: true, force: true });
  });

  test("reports this instance's templates and standalone assets from device markers alone", async () => {
    await writeTarget(le.url);

    const result = await handleIntegrationTargetDeployments(
      { params: { id: "edge-1" }, query: {}, body: undefined },
      request(),
    );

    expect(result).toEqual({
      targetId: "edge-1",
      templateIds: ["acme-detroit"],
      assetIds: ["zone-001"],
    });
  });

  test("an unreachable target answers with an actionable error", async () => {
    le.stop();
    await writeTarget(le.url);

    const result = await handleIntegrationTargetDeployments(
      { params: { id: "edge-1" }, query: {}, body: undefined },
      request(),
    );

    expect(result).toBeInstanceOf(Response);
    const envelope = ErrorEnvelopeSchema.parse(await (result as Response).json());
    expect(envelope.message).toBe('Could not read the devices on "Demo LE".');
    expect(envelope.hint).toContain(`Check that ${le.url} is reachable`);
  });
});
