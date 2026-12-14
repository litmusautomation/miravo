import { createConnection } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { WireRoute } from "./wire-routes.ts";

interface Sample {
  value: number;
  observedAt: string;
  quality: string;
  sourceTime?: string;
}

type Accept = (
  address: string,
  value: unknown,
  quality?: string,
  sourceTime?: Date | null,
) => boolean;

async function mqtt(route: WireRoute, signal: AbortSignal, accept: Accept) {
  const { connect } = await import("mqtt");
  signal.throwIfAborted();
  const topic = route.points[0]?.address;
  if (!topic) throw new Error("Missing pump topic");
  const client = connect({
    host: route.host,
    port: route.port,
    protocol: "mqtt",
    manualConnect: true,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: 3000,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      client.on("error", reject);
      client.once("close", () => reject(new Error("Broker disconnected")));
      client.once("connect", () =>
        client.subscribe(topic, { qos: 0 }, (error, granted) => {
          if (error || Number(granted?.[0]?.qos) !== 0)
            reject(new Error("Broker refused pump subscription"));
        }),
      );
      client.on("message", (name, bytes, packet) => {
        if (name !== topic || packet.retain || packet.dup) return;
        const text = bytes.toString("utf8").trim();
        if (text && accept(topic, Number(text))) resolve();
      });
      client.connect();
    });
  } finally {
    client.end(true);
  }
}

async function modbus(route: WireRoute, signal: AbortSignal, accept: Accept) {
  const socket = createConnection({ host: route.host, port: route.port, signal });
  const chunks = socket[Symbol.asyncIterator]();
  let transaction = 0;
  try {
    while (true) {
      for (const point of route.points) {
        signal.throwIfAborted();
        const request = Buffer.from([0, 0, 0, 0, 0, 6, 0, 3, 0, 0, 0, 2]);
        request.writeUInt16BE(++transaction);
        request.writeUInt16BE(Number(point.address), 8);
        socket.write(request);
        let frame = Buffer.alloc(0);
        while (frame.length < 13) {
          const chunk = await chunks.next();
          if (chunk.done) throw new Error("Modbus closed before the register reply");
          frame = Buffer.concat([frame, chunk.value]);
          if (frame.length >= 8 && (frame.readUInt16BE(4) !== 7 || frame[7] !== 3))
            throw new Error("Invalid holding register response");
        }
        if (
          frame.length !== 13 ||
          frame.readUInt16BE(0) !== transaction ||
          frame.readUInt16BE(2) !== 0 ||
          frame[6] !== 0 ||
          frame[8] !== 4
        )
          throw new Error("Invalid Modbus frame");
        if (accept(point.address, frame.readFloatBE(9))) return;
      }
      await sleep(1000, undefined, { signal });
    }
  } finally {
    socket.destroy();
  }
}

async function s7(route: WireRoute, signal: AbortSignal, accept: Accept) {
  const { default: Nodes7 } = await import("nodes7");
  signal.throwIfAborted();
  const client = new Nodes7({ silent: true });
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      client.initiateConnection(
        { host: route.host, port: route.port, rack: 0, slot: 1, timeout: 3000 },
        (error) => (error ? reject(error) : resolve()),
      );
    });
    client.addItems(route.points.map((p) => p.address));
    while (true) {
      signal.throwIfAborted();
      const values = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        client.readAllItems((_bad, values) => {
          signal.removeEventListener("abort", abort);
          resolve(values);
        });
      });
      for (const { address } of route.points) {
        const quality = client.findItem(address)?.quality;
        if (quality !== "OK") throw new Error(`Bad S7 quality for ${address}`);
        if (accept(address, values[address], quality)) return;
      }
      await sleep(1000, undefined, { signal });
    }
  } finally {
    client.dropConnection(() => {});
    if (client.isoclient) client.resetNow();
    client.connectionCleanup();
    clearTimeout(client.dropConnectionTimer);
  }
}

async function opcua(route: WireRoute, signal: AbortSignal, accept: Accept) {
  const ua = await import("node-opcua-client");
  const { OPCUACertificateManager } = await import("node-opcua-certificate-manager");
  signal.throwIfAborted();
  const manager = new OPCUACertificateManager({
    rootFolder: join(process.cwd(), "pki"),
    keySize: 2048,
    automaticallyAcceptUnknownCertificate: true,
    disableFileWatchers: true,
  });
  const certificateFile = join(manager.rootDir, "own", "certs", "wire.pem");
  const applicationUri = "urn:miravo:detroit:commission";
  const client = ua.OPCUAClient.create({
    applicationName: "DetroitCommission",
    applicationUri,
    certificateFile,
    clientCertificateManager: manager,
    endpointMustExist: false,
    securityMode: ua.MessageSecurityMode.None,
    securityPolicy: ua.SecurityPolicy.None,
    connectionStrategy: { maxRetry: 0 },
    keepSessionAlive: false,
    transportTimeout: 3000,
    defaultTransactionTimeout: 3000,
    requestedSessionTimeout: 10000,
  });
  try {
    await manager.initialize();
    await manager.createSelfSignedCertificate({
      applicationUri,
      subject: "/CN=DetroitCommission",
      dns: [hostname()],
      startDate: new Date(),
      validity: 1,
      outputFile: certificateFile,
    });
    signal.throwIfAborted();
    await client.connect(`opc.tcp://${route.host}:${route.port}`);
    const session = await client.createSession();
    try {
      while (true) {
        signal.throwIfAborted();
        const values = await session.read(
          route.points.map((p) => ({ nodeId: p.address, attributeId: ua.AttributeIds.Value })),
          0,
        );
        for (const [index, point] of route.points.entries()) {
          const data = values[index];
          if (
            !data?.statusCode.isGood() ||
            data.value.dataType !== ua.DataType.Double ||
            data.value.arrayType !== ua.VariantArrayType.Scalar
          )
            throw new Error(`Bad OPC UA data for ${point.tag}`);
          if (accept(point.address, data.value.value, "Good", data.sourceTimestamp)) return;
        }
        await sleep(1000, undefined, { signal });
      }
    } finally {
      await session.close();
    }
  } finally {
    try {
      await client.disconnect();
    } finally {
      await manager.dispose();
    }
  }
}

async function observe(route: WireRoute, signal: AbortSignal) {
  const first = new Map<string, Sample>();
  let change: { address: string; before: Sample; after: Sample } | undefined;
  const accept: Accept = (address, value, quality = "not supplied", sourceTime) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return false;
    const after = {
      value,
      quality,
      observedAt: new Date().toISOString(),
      sourceTime: sourceTime?.toISOString(),
    };
    const before = first.get(address);
    if (!before) first.set(address, after);
    else if (
      before.value !== after.value &&
      (!before.sourceTime || !after.sourceTime || after.sourceTime > before.sourceTime)
    )
      change = { address, before, after };
    return !!change;
  };
  try {
    await { mqtt, modbus, s7, opcua }[route.protocol](route, signal, accept);
    if (!change) throw new Error("No change");
    const point = route.points.find((p) => p.address === change?.address);
    if (!point) throw new Error("Unknown register");
    const { points: _, ...endpoint } = route;
    return { ...endpoint, ...point, ...change };
  } catch (err) {
    const reason = signal.aborted
      ? first.size
        ? "stale samples"
        : "no fresh samples"
      : String(err);
    throw new Error(
      `${route.protocol} ${route.host}:${route.port} ${route.points.map((p) => p.address).join(", ")}: ${reason}. Check the simulated listener and exported tag route.`,
    );
  }
}

export type WireObservation = Awaited<ReturnType<typeof observe>>;

if (import.meta.main) {
  if (!process.connected)
    throw new Error(
      "Use scripts/verify-wire.ts with an explicit DETROIT_HOST for simulated commissioning.",
    );
  const { routes, timeout } = (await Bun.stdin.json()) as { routes: WireRoute[]; timeout: number };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const tasks = routes.map((route) => observe(route, controller.signal));
  try {
    const samples = await Promise.all(tasks);
    process.send?.({ samples });
  } catch (error) {
    controller.abort();
    await Promise.allSettled(tasks);
    process.send?.({ error: String(error) });
  } finally {
    clearTimeout(timer);
    process.disconnect?.();
  }
}
