import { basicAuth, type LEClient } from "./http.js";
import type { DetroitExport } from "./identity.js";
import { FatalError } from "./retry.js";

interface Resource {
  ID: string;
  Name: string;
}
interface Device extends Resource {
  DriverID: string;
  MetaData: { Name: string; Value: string }[];
}

function mismatch(name: string): never {
  throw new FatalError(
    `Edge ownership mismatch for ${name}. Use a fresh bundled project or restore its matching plant and Edge volumes.`,
  );
}

export async function ownedResources(
  client: LEClient,
  token: string,
  template: DetroitExport,
  phase: "before" | "after",
) {
  const auth = basicAuth(token);
  async function query<T>(path: string, query: string, variables?: Record<string, string>) {
    const result = await client.gql<T>(path, query, variables, auth);
    if (result.status !== 200 || result.errors?.length || !result.data) {
      throw new Error(
        `Cannot verify ${path} ownership (${result.status}). Check Edge service readiness and template permissions.`,
      );
    }
    return result.data;
  }
  const live = await query<{ ListDevices: Device[] | null }>(
    "/devicehub/v2",
    "{ ListDevices { ID Name DriverID MetaData { Name Value } } }",
  );
  const devices: Device[] = [];
  const twinsPath = "/digital-twins/v2";
  const twins = await query<{ ListModels: Resource[]; ListInstances: Resource[] }>(
    twinsPath,
    "{ ListModels { ID Name } ListInstances(input: {}) { ID Name } }",
  );
  function match<T extends Resource>(resources: T[], expected: { name: string; id: string }) {
    const found = resources.filter(
      (item) => item.ID === expected.id || item.Name === expected.name,
    );
    if (!found.length) {
      if (phase === "after")
        throw new Error(`Missing ${expected.name} after import. Check the Edge template report.`);
      return;
    }
    if (found.length !== 1 || found[0]?.ID !== expected.id || found[0].Name !== expected.name)
      mismatch(expected.name);
    return found[0];
  }
  for (const { Dev } of template.devicehub.Devs) {
    const device = match(live.ListDevices ?? [], Dev);
    if (!device) continue;
    const markers = device.MetaData?.filter((item) => item.Name === "miravo");
    const tags = typeof Dev.meta_tags === "string" ? JSON.parse(Dev.meta_tags) : Dev.meta_tags;
    if (markers?.length !== 1 || markers[0]?.Value !== tags.miravo) mismatch(Dev.name);
    devices.push(device);
  }
  for (const [kind, list, expected] of [
    ["ModelID", twins.ListModels, template.dtwin.models],
    ["InstanceID", twins.ListInstances, template.dtwin.instances],
  ] as const) {
    for (const twin of expected) {
      if (!match(list, twin)) continue;
      const attrs = await query<{ ListStaticAttributes: { Key: string; Value: string }[] }>(
        twinsPath,
        `query($id: UUID!) { ListStaticAttributes(input: { ${kind}: $id }) { Key Value } }`,
        { id: twin.id },
      );
      const markers = attrs.ListStaticAttributes.filter((attr) => attr.Key === "miravo");
      if (
        markers.length !== 1 ||
        markers[0]?.Value !== twin.staticAttributes.find((attr) => attr.key === "miravo")?.value
      )
        mismatch(twin.name);
    }
  }
  return devices;
}
