import assert from "node:assert/strict";
import { decodePayload } from "../../../protocols/sparkplug/src/payload.ts";

export async function verifyToggleCounter(): Promise<void> {
  const { createEngine } = await import("@miravo/core");
  const { EmbeddedBroker } = await import("@miravo/mqtt");
  const { connectAsync } = await import("mqtt");
  const { registerSparkplugAdapter } = await import("../commands/start/sparkplug.ts");
  const broker = new EmbeddedBroker();
  await broker.start(0, "127.0.0.1");
  const external = `mqtt://127.0.0.1:${broker.port}`;
  const observer = await connectAsync(external, { reconnectPeriod: 0 });
  const births: number[] = [];
  observer.on("message", (topic, bytes) => {
    if (topic !== "spBv1.0/Registry/NBIRTH/factory") return;
    const bdSeq = decodePayload(bytes).metrics?.find((metric) => metric.name === "bdSeq");
    if (bdSeq?.longValue !== undefined) births.push(bdSeq.longValue);
  });
  await observer.subscribeAsync("spBv1.0/Registry/#", { qos: 1 });
  const engine = createEngine({ factoryName: "toggle-counter", persistence: { enabled: false } });
  registerSparkplugAdapter(engine, {
    name: "sparkplug",
    enabled: true,
    embedded: false,
    external,
    groupId: "Registry",
    edgeNodeId: "factory",
  });
  const awaitBirth = async (count: number) => {
    const deadline = Date.now() + 3000;
    while (births.length < count && Date.now() < deadline) await Bun.sleep(5);
    assert.equal(births.length, count);
  };
  try {
    await engine.start();
    assert.equal((await engine.enableAdapter("sparkplug")).success, true);
    await awaitBirth(1);
    assert.equal((await engine.disableAdapter("sparkplug")).success, true);
    assert.equal((await engine.enableAdapter("sparkplug")).success, true);
    await awaitBirth(2);
    assert.deepEqual(births, [0, 1]);
  } finally {
    await engine.stop();
    await observer.endAsync(true);
    await broker.stop();
  }
}
