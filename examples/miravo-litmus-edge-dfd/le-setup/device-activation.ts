import { basicAuth, type LEClient } from "./http.js";
import { FatalError, log, retry } from "./retry.js";

interface Device {
  ID: string;
  Name: string;
  DriverID: string;
}

const hub = "/devicehub/v2";

class Disconnected extends Error {}

async function running(client: LEClient, auth: string, device: Device) {
  const { status, errors, data } = await client.gql<{ DownloadDeviceLog: string | null }>(
    hub,
    `query($i:DownloadDeviceLogRequest!){ DownloadDeviceLog(input:$i) }`,
    { i: { DevID: device.ID, ShowColorFormatting: false } },
    auth,
  );
  if (status === 200) {
    if (errors?.length === 1 && /not found/i.test(errors[0].message)) return false;
    if (!errors?.length && typeof data?.DownloadDeviceLog === "string") return true;
  }
  throw new FatalError(`Cannot verify ${device.Name}. Check DeviceHub logs and read permissions.`);
}

async function connected(client: LEClient, auth: string, device: Device) {
  const list = await client.gql<{ ListRegisters: { Registers: { ID: string }[] } }>(
    hub,
    `query($i: ListRegistersRequest!) { ListRegisters(input: $i) { Registers { ID } } }`,
    { i: { DeviceID: device.ID, Limit: 3 } },
    auth,
  );
  const ids = list.data?.ListRegisters?.Registers?.map((r) => r.ID);
  if (
    list.status !== 200 ||
    list.errors?.length ||
    ids?.length !== 3 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !id)
  )
    throw new FatalError(`Cannot probe ${device.Name}. Check imported registers.`);
  const states = await client.gql<{ RegistersStates: { ID: string; State: string }[] }>(
    hub,
    `query($i: RegistersStatesRequest!) { RegistersStates(input: $i) { ID State } }`,
    { i: { DeviceID: device.ID, IDs: ids } },
    auth,
  );
  const samples = states.data?.RegistersStates;
  if (
    states.status !== 200 ||
    states.errors?.length ||
    !Array.isArray(samples) ||
    new Set(samples.map((r) => r.ID)).size !== samples.length ||
    samples.some((r) => !ids.includes(r.ID) || !["Unknown", "Failed", "OK"].includes(r.State))
  )
    throw new FatalError(`Cannot verify ${device.Name}. Check OPC UA register states.`);
  if (samples.some((r) => r.State === "OK")) return true;
  if (samples.length !== ids.length || samples.some((r) => r.State === "Unknown")) {
    throw new Error(
      `Waiting for OPC UA samples from ${device.Name}. Check register states before restarting.`,
    );
  }
  return false;
}

async function changeState(
  client: LEClient,
  auth: string,
  device: Device,
  action: "StartDevices" | "StopDevices",
) {
  const result = await client.gql(
    hub,
    `mutation($i: ${action}Request!) { ${action}(input: $i) }`,
    { i: { IDs: [device.ID] } },
    auth,
  );
  const benign =
    action === "StartDevices" ? /already started/i : /already stopped|not started|not running/i;
  if (result.status !== 200 || result.errors?.some((e) => !benign.test(e.message)))
    throw new FatalError(
      `${action} not confirmed for ${device.Name}. Check DeviceHub before rerunning setup.`,
    );
}

async function verifyRunning(client: LEClient, auth: string, device: Device, opcua: boolean) {
  if (
    !(await running(client, auth, device)) ||
    (opcua && !(await connected(client, auth, device)))
  ) {
    throw new Disconnected(`${device.Name} not ready. Check the device and plant connection.`);
  }
}

export async function ensureDevicesRunning(client: LEClient, apiToken: string, devices: Device[]) {
  const auth = basicAuth(apiToken);
  const { data, status, errors } = await client.gql<{
    ListDriverGroups: { Drivers: { ID: string; Name: string }[] | null }[];
  }>(hub, "{ ListDriverGroups(input: {}) { ID Name Drivers { ID Name } } }", undefined, auth);
  const drivers = data?.ListDriverGroups?.flatMap((g) => g.Drivers ?? []).filter(
    (d) => d.Name === "OPC UA Client Advanced",
  );
  const opcua = drivers?.[0]?.ID?.toLowerCase();
  const usesOpcua = (device: Device) => device.DriverID.toLowerCase() === opcua;
  if (
    status !== 200 ||
    errors?.length ||
    drivers?.length !== 1 ||
    !opcua ||
    !devices.some(usesOpcua)
  )
    throw new FatalError("Cannot identify OPC UA devices. Verify the bundled driver set.");
  for (let i = 0; i < devices.length; i += 5) {
    await Promise.all(
      devices.slice(i, i + 5).map(async (device) => {
        const isOpcua = usesOpcua(device);
        if (!(await running(client, auth, device)))
          await changeState(client, auth, device, "StartDevices");
        try {
          await retry(() => verifyRunning(client, auth, device, isOpcua), {
            label: "devices/start",
            maxAttempts: 5,
            initialDelayMs: 1000,
            maxDelayMs: 2500,
          });
        } catch (error) {
          if (!isOpcua || !(error instanceof Disconnected)) throw error;
          // A first-start PKI race can leave an OPC UA driver running but disconnected.
          if (await running(client, auth, device)) {
            if (await connected(client, auth, device)) return;
            await changeState(client, auth, device, "StopDevices");
            await Bun.sleep(3000);
            if (await running(client, auth, device))
              throw new FatalError(
                `Stop not confirmed for ${device.Name}. Inspect DeviceHub before retrying.`,
              );
          }
          await changeState(client, auth, device, "StartDevices");
        }
      }),
    );
  }
  await retry(
    async () => {
      await Promise.all(
        devices.map((device) => verifyRunning(client, auth, device, usesOpcua(device))),
      );
    },
    { label: "devices/verify", maxAttempts: 5, initialDelayMs: 2000, maxDelayMs: 8000 },
  );
  log("devices/verify", `Verified ${devices.length} running devices and OPC UA connectivity`);
  return devices.length;
}
