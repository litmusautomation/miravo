import { expect, test } from "bun:test";
import { probeSparkplug } from "./sparkplug.ts";
import { adapterFixture, selection, until, wireFixture } from "./sparkplug-fixture.ts";

const nodeBirth = (session: number) => ({
  seq: 0,
  timestamp: 1000,
  metrics: [{ name: "bdSeq", datatype: 4, longValue: session }],
});

// Owner: subscriber interpretation of real Sparkplug traffic. Adapter tests cannot
// detect fabricated probe samples, incorrect signed decoding or lost partial outcomes.
test("observed real births and changed data verify members without manufacturing constant samples", async () => {
  const f = await adapterFixture();
  try {
    const pending = probeSparkplug(
      f.context([
        selection("pressure"),
        selection("signed", "Int32"),
        selection("constant", "Boolean"),
      ]),
    );
    await f.subscribed();
    await f.online(true);
    expect(f.engine.runtime.writeMember("pump-001", "pressure", 8.5).success).toBe(true);
    expect(f.engine.runtime.writeMember("pump-001", "signed", -123).success).toBe(true);
    await f.adapter.onTick(f.engine.graph.snapshot());
    const results = await pending;
    expect(results.map((result) => result.outcome.code)).toEqual([
      "VERIFIED",
      "VERIFIED",
      "INSUFFICIENT_OBSERVATIONS",
    ]);
    expect(results[0]?.observations.map((sample) => sample.value)).toEqual([3.25, 8.5]);
    expect(results[1]?.observations.map((sample) => sample.value)).toEqual([-1, -123]);
    expect(results[2]?.observations.map((sample) => sample.value)).toEqual([true]);
    expect(results[0]?.observations.map((sample) => sample.sourceKind)).toEqual(["birth", "data"]);
    for (const result of results)
      for (const sample of result.observations) {
        expect(sample.quality).toBe(192);
        expect(sample.protocolTimestamp).toBeGreaterThan(Date.now() - 5000);
        expect(Date.parse(sample.receivedAt)).toBeGreaterThan(Date.now() - 5000);
      }
    expect(
      f.publications.filter((topic) => topic.includes("/NCMD/") || topic.includes("/DCMD/")),
    ).toEqual([]);
    expect(f.publications.filter((topic) => topic.includes("/STATE/"))).toEqual([
      "spBv1.0/STATE/fixture-host",
    ]);
  } finally {
    await f.close();
  }
});

test("late subscriber preserves BIRTH_NOT_OBSERVED despite receiving changed data", async () => {
  const f = await adapterFixture();
  try {
    await f.online(true);
    const pending = probeSparkplug(f.context([selection("pressure")], 1));
    await f.subscribed();
    expect(f.engine.runtime.writeMember("pump-001", "pressure", 19).success).toBe(true);
    await f.adapter.onTick(f.engine.graph.snapshot());
    const [result] = await pending;
    expect(result?.outcome.code).toBe("BIRTH_NOT_OBSERVED");
    expect(result?.observations).toEqual([]);
    expect(f.publications).toContain("spBv1.0/G/DDATA/N/pump-001");
    expect(f.publications.some((topic) => topic.includes("/NCMD/"))).toBe(false);
  } finally {
    await f.close();
  }
});

test("samples 1 verifies an actually observed constant birth", async () => {
  const f = await adapterFixture();
  try {
    const pending = probeSparkplug(f.context([selection("constant", "Boolean")], 1));
    await f.subscribed();
    await f.online(true);
    const [result] = await pending;
    expect(result?.outcome.code).toBe("VERIFIED");
    expect(result?.observations).toMatchObject([
      { value: true, sourceKind: "birth", quality: 192 },
    ]);
    expect(result?.observations).toHaveLength(1);
  } finally {
    await f.close();
  }
});

// Independent wire publisher exercises legal aliases and session boundaries that the
// current adapter never emits; no fake adapter or mocked MQTT client is involved.
test.each(["device-death", "node-death", "sequence-reset", "new-birth"] as const)(
  "%s discards aliases until matching fresh certificates, preserving partial evidence",
  async (reset) => {
    const f = await wireFixture();
    try {
      const pending = probeSparkplug(f.context([selection("pressure")], 3));
      await f.subscribed();
      await f.frame("NBIRTH", nodeBirth(1));
      await f.frame(
        "DBIRTH",
        { seq: 1, metrics: [{ name: "pressure", alias: 7, datatype: 10, doubleValue: 4 }] },
        "pump-001",
      );
      let birthSeq = 1;
      if (reset === "device-death") {
        await f.frame("DDEATH", { seq: 2 }, "pump-001");
        await f.frame("DDATA", { seq: 3, metrics: [{ alias: 7, doubleValue: 999 }] }, "pump-001");
        birthSeq = 4;
      } else {
        if (reset === "node-death")
          await f.frame("NDEATH", { metrics: [{ name: "bdSeq", longValue: 1 }] });
        if (reset === "sequence-reset")
          await f.frame("DDATA", { seq: 0, metrics: [{ alias: 7, doubleValue: 999 }] }, "pump-001");
        if (reset === "new-birth") await f.frame("NBIRTH", nodeBirth(2));
        // A DBIRTH after a lost node certificate is not a replacement NBIRTH.
        if (reset !== "new-birth")
          await f.frame(
            "DBIRTH",
            { seq: 1, metrics: [{ name: "pressure", datatype: 10, doubleValue: 998 }] },
            "pump-001",
          );
        await f.frame(
          "DDATA",
          { seq: reset === "new-birth" ? 1 : 2, metrics: [{ alias: 7, doubleValue: 997 }] },
          "pump-001",
        );
        await f.frame("NBIRTH", nodeBirth(2));
      }
      await f.frame(
        "DBIRTH",
        {
          seq: birthSeq,
          metrics: [
            { name: "pressure", alias: 8, datatype: 10, doubleValue: 5 },
            { name: "other", alias: 7, datatype: 10, doubleValue: 998 },
          ],
        },
        "pump-001",
      );
      if (reset !== "device-death")
        await f.frame("NDEATH", { metrics: [{ name: "bdSeq", longValue: 1 }] });
      await f.frame(
        "DDATA",
        {
          seq: birthSeq + 1,
          metrics: [
            { alias: 7, doubleValue: 996 },
            { alias: 8, doubleValue: 6 },
          ],
        },
        "pump-001",
      );
      const [result] = await pending;
      expect(result?.outcome.code).toBe("VERIFIED");
      expect(result?.observations.map((sample) => sample.value)).toEqual([4, 5, 6]);
      expect(result?.observations.map((sample) => sample.sourceKind)).toEqual([
        "birth",
        "birth",
        "data",
      ]);
    } finally {
      await f.close();
    }
  },
);

test("death without replacement birth retains evidence but reports missing current-session birth", async () => {
  const f = await wireFixture();
  try {
    const pending = probeSparkplug(f.context([selection("pressure")], 2));
    await f.subscribed();
    await f.frame("NBIRTH", nodeBirth(1));
    await f.frame(
      "DBIRTH",
      { seq: 1, metrics: [{ name: "pressure", datatype: 10, doubleValue: 4 }] },
      "pump-001",
    );
    await f.frame("NDEATH", { metrics: [{ name: "bdSeq", longValue: 1 }] });
    const [result] = await pending;
    expect(result?.outcome.code).toBe("BIRTH_NOT_OBSERVED");
    expect(result?.observations.map((sample) => sample.value)).toEqual([4]);
  } finally {
    await f.close();
  }
});

test.each([1, 2])(
  "retained stale birth supplies one honest observation, samples %i",
  async (samples) => {
    const f = await wireFixture();
    try {
      await f.frame("NBIRTH", nodeBirth(1), undefined, true);
      await f.frame(
        "DBIRTH",
        {
          seq: 1,
          timestamp: 1000,
          metrics: [
            { name: "signed", alias: 7, datatype: 3, intValue: 4294967295, timestamp: 900 },
          ],
        },
        "pump-001",
        true,
      );
      const [result] = await probeSparkplug(f.context([selection("signed", "Int32")], samples));
      expect(result?.outcome.code).toBe(samples === 1 ? "VERIFIED" : "INSUFFICIENT_OBSERVATIONS");
      expect(result?.observations).toMatchObject([
        { value: -1, sourceKind: "retained", protocolTimestamp: 900 },
      ]);
      expect(result?.observations).toHaveLength(1);
      expect(Date.parse(result?.observations[0]?.receivedAt ?? "")).toBeGreaterThan(1000);
    } finally {
      await f.close();
    }
  },
);

test("matching birth with absent metric is coverage failure alongside verified members", async () => {
  const f = await wireFixture();
  try {
    const pending = probeSparkplug(f.context([selection("pressure"), selection("absent")], 1));
    await f.subscribed();
    await f.frame("NBIRTH", nodeBirth(1));
    await f.frame(
      "DBIRTH",
      { seq: 1, metrics: [{ name: "pressure", datatype: 10, doubleValue: 4 }] },
      "pump-001",
    );
    const results = await pending;
    expect(results.map((result) => result.outcome.code)).toEqual(["VERIFIED", "INVALID_COVERAGE"]);
    expect(results[0]?.observations.map((sample) => sample.value)).toEqual([4]);
    expect(results[1]?.observations).toEqual([]);
  } finally {
    await f.close();
  }
});

test("real publisher reconnect emits a new birth, not cached constant samples", async () => {
  const f = await adapterFixture();
  try {
    const pending = probeSparkplug(f.context([selection("constant", "Boolean")], 2, 2500));
    await f.subscribed();
    await f.online(true);
    await f.online(false);
    await until(() => f.publications.includes("spBv1.0/G/NDEATH/N"));
    await f.online(true);
    const [result] = await pending;
    expect(result?.outcome.code).toBe("VERIFIED");
    expect(result?.observations.map((sample) => [sample.value, sample.sourceKind])).toEqual([
      [true, "birth"],
      [true, "birth"],
    ]);
    expect(f.publications.filter((topic) => topic === "spBv1.0/G/NBIRTH/N")).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test("node sequence includes unselected devices and natural rollover is not a session reset", async () => {
  const f = await wireFixture();
  try {
    const pending = probeSparkplug(f.context([selection("pressure")], 2, 2000));
    await f.subscribed();
    await f.frame("NBIRTH", nodeBirth(1));
    await f.frame(
      "DBIRTH",
      { seq: 1, metrics: [{ name: "pressure", alias: 7, datatype: 10, doubleValue: 4 }] },
      "pump-001",
    );
    for (let seq = 2; seq <= 255; seq++)
      await f.frame(
        "DDATA",
        { seq, metrics: [{ name: "pressure", doubleValue: 999 }] },
        "unselected-device",
      );
    await f.frame("DDATA", { seq: 0, metrics: [{ alias: 7, doubleValue: 6 }] }, "pump-001");
    const [result] = await pending;
    expect(result?.outcome.code).toBe("VERIFIED");
    expect(result?.observations.map((sample) => sample.value)).toEqual([4, 6]);
  } finally {
    await f.close();
  }
});

test("invalid metric type does not erase a different member's verified wire evidence", async () => {
  const f = await wireFixture();
  try {
    const pending = probeSparkplug(
      f.context([selection("pressure"), selection("signed", "Int32")], 1),
    );
    await f.subscribed();
    await f.frame("NBIRTH", nodeBirth(1));
    await f.frame(
      "DBIRTH",
      {
        seq: 1,
        metrics: [
          { name: "signed", datatype: 10, doubleValue: -1 },
          { name: "pressure", datatype: 10, doubleValue: 4 },
        ],
      },
      "pump-001",
    );
    const results = await pending;
    expect(results.map((result) => result.outcome.code)).toEqual([
      "VERIFIED",
      "INVALID_PROTOCOL_RESPONSE",
    ]);
    expect(results[0]?.observations.map((sample) => sample.value)).toEqual([4]);
    expect(results[1]?.observations).toEqual([]);
  } finally {
    await f.close();
  }
});

test("transport loss preserves partial evidence and the subscriber closes without reconnecting", async () => {
  const f = await wireFixture();
  try {
    const pending = probeSparkplug(f.context([selection("pressure")], 2, 2000));
    await f.subscribed();
    await f.frame("NBIRTH", nodeBirth(1));
    await f.frame(
      "DBIRTH",
      { seq: 1, metrics: [{ name: "pressure", datatype: 10, doubleValue: 4 }] },
      "pump-001",
    );
    await until(() => f.publications.includes("spBv1.0/G/DBIRTH/N/pump-001"));
    await f.broker.stop();
    const [result] = await pending;
    expect(result?.outcome.code).toBe("CONNECTION_FAILED");
    expect(result?.observations.map((sample) => sample.value)).toEqual([4]);
  } finally {
    await f.close();
  }
});

test("abort before connection and completed probes release the MQTT session", async () => {
  const f = await wireFixture();
  try {
    const controller = new AbortController();
    controller.abort();
    await expect(
      probeSparkplug({ ...f.context([selection("pressure")]), signal: controller.signal }),
    ).rejects.toMatchObject({ outcome: { code: "DEADLINE_EXCEEDED" } });
    const pending = probeSparkplug(f.context([selection("pressure")], 1));
    await f.subscribed();
    await f.frame("NBIRTH", nodeBirth(1));
    await f.frame(
      "DBIRTH",
      { seq: 1, metrics: [{ name: "pressure", datatype: 10, doubleValue: 4 }] },
      "pump-001",
    );
    expect((await pending)[0]?.outcome.code).toBe("VERIFIED");
    await until(() => f.broker.clientCount === 1 && f.broker.subscriptionCount === 1);
    expect(f.broker.clientCount).toBe(1);
  } finally {
    await f.close();
  }
});

test("malformed unselected-device payload does not poison selected device", async () => {
  const f = await wireFixture();
  try {
    const pending = probeSparkplug(f.context([selection("pressure")], 2, 2000));
    await f.subscribed();
    await f.frame("NBIRTH", nodeBirth(1));
    await f.frame(
      "DBIRTH",
      { seq: 1, metrics: [{ name: "pressure", alias: 7, datatype: 10, doubleValue: 4 }] },
      "pump-001",
    );
    await f.publisher.publishAsync(
      "spBv1.0/G/DDATA/N/unselected-device",
      Buffer.from([255, 255, 255]),
      { qos: 1 },
    );
    await f.frame("DDATA", { seq: 2, metrics: [{ alias: 7, doubleValue: 6 }] }, "pump-001");
    const [result] = await pending;
    expect(result?.outcome.code).toBe("VERIFIED");
    expect(result?.observations.map((sample) => sample.value)).toEqual([4, 6]);
  } finally {
    await f.close();
  }
});
