import { isDeepStrictEqual } from "node:util";
import { publisherChain, publishers } from "./history.js";
import { basicAuth, type LEClient } from "./http.js";
import type { DetroitExport, ExportedConnector } from "./identity.js";
import { FatalError } from "./retry.js";

interface Resource {
  ID: string;
  Name: string;
}
interface Device extends Resource {
  DriverID: string;
  MetaData: { Name: string; Value: string }[];
  Properties: { Name: string; Value: string }[];
}

interface Register extends Resource {
  DeviceID: string;
  TagName: string;
  ValueType: string;
  Properties: Device["Properties"];
}

interface RegisterPage {
  Registers: Register[];
  TotalCount: number;
  Last: boolean;
}

function checkSettings(
  name: string,
  properties: Device["Properties"],
  settings: Partial<Record<string, string>>,
) {
  for (const [key, value] of Object.entries(settings)) {
    const values = properties?.filter((p) => p.Name === key);
    if (
      !values?.length &&
      settings.BrokerAddress &&
      settings.BrokerAddress === settings.Address &&
      (key === "BrokerAddress" || (key === "SecurityMode" && value === settings.EnableTLS))
    )
      continue;
    if (values?.length !== 1 || values[0]?.Value !== value) mismatch(`${name} ${key}`);
  }
}

function checkRegisters(
  device: Device,
  expected: DetroitExport["devicehub"]["Devs"][number]["Registers"],
  page: RegisterPage,
) {
  if (
    !expected.length ||
    page?.Last !== true ||
    page.TotalCount !== expected.length ||
    !Array.isArray(page.Registers) ||
    page.Registers.length !== expected.length
  )
    mismatch(`${device.Name} register inventory`);
  const rows = new Map(page.Registers.map((r) => [r.ID.toLowerCase(), r]));
  for (const reg of expected) {
    const row = rows.get(reg.id);
    const route = `${device.Name}.${reg.tag_name}`;
    if (
      !row ||
      reg.deviceId !== device.ID.toLowerCase() ||
      row.DeviceID !== device.ID ||
      row.TagName !== reg.tag_name ||
      row.Name !== reg.name ||
      row.ValueType !== reg.value_type
    )
      mismatch(route);
    checkSettings(route, row.Properties, reg.settings ?? {});
    rows.delete(reg.id);
  }
}

function mismatch(name: string): never {
  throw new FatalError(
    `Edge ownership mismatch for ${name}. Use a fresh bundled project or restore its matching plant and Edge volumes.`,
  );
}

interface ConnectorState {
  InstanceID: string;
  ProviderID: string;
  Config: unknown;
  Enabled: boolean;
  Online: boolean;
  System: boolean;
}

interface SubscriptionPage {
  Subscriptions: {
    TopicID: string;
    IsLocalToRemote: boolean;
    Enabled: boolean;
    LocalName: string;
    RemoteName: string;
  }[];
  TotalCount: number;
  Last: boolean;
}

async function checkSubscription(client: LEClient, auth: string, connector: ExportedConnector) {
  const result = await client
    .gql<{ ListSubscriptionsWithPagingAndFilter: SubscriptionPage }>(
      "/cc/v2",
      `query ListSubscriptionsWithPagingAndFilter($input: ListSubscriptionsWithPagingAndFilterRequest!) {
      ListSubscriptionsWithPagingAndFilter(input: $input) {
        Subscriptions { TopicID IsLocalToRemote Enabled LocalName RemoteName }
        TotalCount Last
      }
    }`,
      { input: { InstanceID: connector.id, Limit: 2, SkipCount: 0 } },
      auth,
    )
    .catch(() => {
      throw new Error(
        "Cannot read connector subscriptions. Check Integration readiness and cc:View.",
      );
    });
  if (result.status >= 500)
    throw new Error(
      `Integration subscriptions unavailable (${result.status}). Check service readiness.`,
    );
  const page = result.data?.ListSubscriptionsWithPagingAndFilter;
  if (
    result.status !== 200 ||
    result.errors?.length ||
    page?.TotalCount !== 1 ||
    page.Last !== true ||
    !Array.isArray(page.Subscriptions) ||
    page.Subscriptions.length !== 1
  ) {
    throw new FatalError(
      "Cannot confirm exactly one connector subscription. Check cc:View and the Integration routes. Do not replay the upload.",
    );
  }
  const [live] = page.Subscriptions;
  const [expected] = connector.topics;
  if (
    connector.topics.length !== 1 ||
    !expected?.id ||
    live?.TopicID !== expected.id ||
    live.Enabled !== true ||
    live.IsLocalToRemote !== true ||
    live.LocalName !== expected.localName ||
    live.RemoteName !== expected.remoteName
  )
    mismatch("connector subscription");
}

async function checkConnectors(
  client: LEClient,
  auth: string,
  template: DetroitExport,
  before: boolean,
) {
  const limit = 100;
  const inventory = await client
    .gql<{ ListInstances: ConnectorState[] }>(
      "/cc/v2",
      `query ListInstances($input: ListInstancesRequest) {
      ListInstances(input: $input) { InstanceID ProviderID Config Enabled System Online }
    }`,
      { input: { Limit: limit, SkipCount: 0 } },
      auth,
    )
    .catch(() => {
      throw new Error(
        "Cannot read connector inventory. Check Integration service readiness and cc:View.",
      );
    });
  if (inventory.status >= 500)
    throw new Error(
      `Integration inventory unavailable (${inventory.status}). Check service readiness.`,
    );
  const list = inventory.data?.ListInstances;
  if (
    inventory.status !== 200 ||
    inventory.errors?.length ||
    !Array.isArray(list) ||
    list.length >= limit ||
    list.some((item) => typeof item?.System !== "boolean")
  ) {
    throw new FatalError(
      "Cannot verify complete connector inventory. Check cc:View and Integration before rerunning setup. Do not replay the upload.",
    );
  }
  const expected = template.cc.instances;
  if (list.some((item) => item.System && expected.some((c) => c.id === item.InstanceID)))
    mismatch("system connector collision");
  const writers = list.filter((item) => !item.System);
  if (before) {
    if (writers.length) mismatch("unrecorded connectors");
    return;
  }
  if (writers.length !== expected.length) mismatch("connector count");
  for (const connector of expected) {
    const live = writers.find((item) => item.InstanceID === connector.id);
    const provider =
      live?.ProviderID === "13e1ec1f-4774-4515-8af9-26fccd4590a8" ? "postgresql" : live?.ProviderID;
    if (!live || provider !== connector.providerId || live.Enabled !== true)
      mismatch("connector identity or activation");
    let config: unknown;
    try {
      config = typeof live.Config === "string" ? JSON.parse(live.Config) : live.Config;
    } catch {
      mismatch("connector settings");
    }
    if (!config || typeof config !== "object" || Array.isArray(config))
      mismatch("connector settings");
    const expectedConfig = JSON.parse(connector.config);
    const password = Reflect.get(config, "password");
    if (password === "***" || password === "<protected>") expectedConfig.password = password;
    if (!isDeepStrictEqual(config, expectedConfig)) mismatch("connector settings");
    if (live.Online !== true)
      throw new Error(
        "PostgreSQL connector not online. Check Integration and PostgreSQL health; do not reimport.",
      );
    await checkSubscription(client, auth, connector);
  }
}

export async function ownedResources(
  client: LEClient,
  token: string,
  template: DetroitExport,
  phase: "before" | "after",
) {
  const auth = basicAuth(token);
  await checkConnectors(client, auth, template, phase === "before");
  async function query<T>(path: string, query: string, variables?: Record<string, unknown>) {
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
    "{ ListDevices { ID Name DriverID MetaData { Name Value } Properties { Name Value } } }",
  );
  const devices: Device[] = [];
  const twinsPath = "/digital-twins/v2";
  const twins = await query<{
    ListModels: Resource[];
    ListInstances: (Resource & { ModelID: string; Topic: string })[];
  }>(twinsPath, "{ ListModels { ID Name } ListInstances(input: {}) { ID Name ModelID Topic } }");
  if (
    (live.ListDevices !== null && !Array.isArray(live.ListDevices)) ||
    !Array.isArray(twins.ListInstances) ||
    !Array.isArray(twins.ListModels)
  )
    mismatch("inventory");
  if (phase === "before") {
    if (live.ListDevices?.length || twins.ListModels.length || twins.ListInstances.length)
      mismatch("unrecorded resources");
    const { GetGroups } = await query<{ GetGroups: string[] }>("/analytics/v3", "{ GetGroups }");
    const expected = analyticsGroups(template);
    if (!Array.isArray(GetGroups) || GetGroups.some((group) => expected.has(group)))
      mismatch("unrecorded analytics groups");
    return devices;
  }
  function match<T extends Resource>(resources: T[], expected: { name: string; id: string }) {
    const found = resources.filter(
      (item) => item.ID.toLowerCase() === expected.id || item.Name === expected.name,
    );
    if (!found.length)
      throw new Error(
        `Missing ${expected.name} after import. Check the Edge template report; restore matching volumes or use a fresh bundled project.`,
      );
    if (
      found.length !== 1 ||
      found[0]?.ID.toLowerCase() !== expected.id ||
      found[0].Name !== expected.name
    )
      mismatch(expected.name);
    return found[0];
  }
  for (const { Dev, Registers } of template.devicehub.Devs) {
    const device = match(live.ListDevices ?? [], Dev);
    const { driverId, settings } = Dev;
    if (!driverId || device.DriverID.toLowerCase() !== driverId) mismatch(Dev.name);
    checkSettings(Dev.name, device.Properties, settings);
    const markers = device.MetaData?.filter((item) => item.Name === "miravo");
    const tags = typeof Dev.meta_tags === "string" ? JSON.parse(Dev.meta_tags) : Dev.meta_tags;
    if (markers?.length !== 1 || markers[0]?.Value !== tags.miravo) mismatch(Dev.name);
    const { ListRegisters } = await query<{ ListRegisters: RegisterPage }>(
      "/devicehub/v2",
      `query($i: ListRegistersRequest!) { ListRegisters(input: $i) {
        Registers { ID DeviceID Name TagName ValueType Properties { Name Value } }
        TotalCount Last
      } }`,
      { i: { DeviceID: device.ID, Limit: Registers.length + 1 } },
    );
    checkRegisters(device, Registers, ListRegisters);
    devices.push(device);
  }
  for (const [kind, list, expected] of [
    ["ModelID", twins.ListModels, template.dtwin.models],
    ["InstanceID", twins.ListInstances, template.dtwin.instances],
  ] as const) {
    for (const twin of expected) {
      const found = match(list, twin);
      if (kind === "InstanceID") {
        const instance = twin as typeof twin & { modelId: string; topic: string };
        if (
          !("ModelID" in found) ||
          typeof found.ModelID !== "string" ||
          found.ModelID.toLowerCase() !== instance.modelId ||
          !("Topic" in found) ||
          found.Topic !== instance.topic
        )
          mismatch(twin.name);
      }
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
  if (devices.length !== 11 || new Set(devices.map((d) => d.ID)).size !== 11)
    mismatch("device set");
  return devices;
}

interface WorkspaceInventory {
  GetWorkspace: Resource | null;
  GetWorkspaceProcessors: {
    ID: string;
    Function: string;
    Active: boolean;
    EventInputs: string[];
    Parameters: { Key: string; Value: string }[];
  }[];
}

export async function verifyPublishers(client: LEClient, auth: string, workspaces: Resource[]) {
  for (const { ID, Name } of workspaces) {
    const { status, errors, data } = await client.gql<WorkspaceInventory>(
      "/analytics/v3",
      `query($workspaceID: String!) {
      GetWorkspace(input: $workspaceID) { ID Name }
      GetWorkspaceProcessors(workspaceID: $workspaceID) {
        ID Function Active EventInputs Parameters { Key Value }
      }
    }`,
      { workspaceID: ID },
      auth,
    );
    if (status !== 200 || errors?.length)
      throw new Error(
        `Cannot read Analytics publishers in ${Name} (${status}). Check Analytics readiness and permissions.`,
      );
    const processors = data?.GetWorkspaceProcessors;
    const expected = publishers.filter((p) => p.group === Name);
    if (
      data?.GetWorkspace?.ID !== ID ||
      data.GetWorkspace.Name !== Name ||
      !Array.isArray(processors) ||
      processors.filter((p) => p.Function === "DataHub Publish").length !== expected.length
    )
      mismatch(`Analytics publisher inventory in ${Name}`);
    for (const publisher of expected) {
      for (const node of publisherChain(publisher)) {
        const matches = processors.filter((p) => p.ID === node.key);
        const processor = matches[0];
        if (matches.length !== 1 || processor?.Function !== node.fn || processor.Active !== true)
          mismatch(`Analytics publisher binding for ${publisher.topic}`);
        if (!("from" in node)) continue;
        if (
          !isDeepStrictEqual(processor.EventInputs, [node.from]) ||
          !Array.isArray(processor.Parameters)
        )
          mismatch(`Analytics publisher input for ${publisher.topic}`);
        for (const [key, value] of Object.entries(node.settings)) {
          const rows = processor.Parameters.filter((p) => p.Key === key);
          if (rows.length !== 1 || rows[0]?.Value !== String(value))
            mismatch(`Analytics publisher parameters for ${publisher.topic}`);
        }
      }
    }
  }
}

export function analyticsGroups({ analytics2 }: DetroitExport) {
  const groups = new Set(analytics2.Positions.map((p) => p.GroupName));
  const workspaces = new Set(analytics2.Workspaces.map((w) => w.Name));
  if (
    groups.size !== 6 ||
    analytics2.Workspaces.length !== 6 ||
    workspaces.size !== 6 ||
    [...groups].some((name) => !name || !workspaces.has(name))
  )
    mismatch("analytics workspaces");
  return groups;
}
