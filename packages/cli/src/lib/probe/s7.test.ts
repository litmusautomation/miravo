import { expect, test } from "bun:test";
import { clientFixture, scalarValues, silentListener } from "./client-fixture.ts";
import { probeS7 } from "./s7.ts";

test("S7 probe reads all scalar types repeatedly, including Latin-1 strings", async () => {
  const f = await clientFixture("s7");
  try {
    const before = f.adapter.getMetrics().clients?.reads ?? 0;
    const results = await probeS7(f.context());
    expect(results).toHaveLength(7);
    for (const [member, value] of scalarValues) {
      const result = results.find((entry) => entry.member === member);
      expect(result?.outcome.code).toBe("VERIFIED");
      expect(result?.observations.map((sample) => sample.value)).toEqual([value, value]);
      expect(
        result?.observations.every(
          (sample) =>
            sample.sourceKind === "read" &&
            sample.quality === "OK" &&
            Number.isFinite(Date.parse(sample.receivedAt)),
        ),
      ).toBe(true);
    }
    expect((f.adapter.getMetrics().clients?.reads ?? 0) - before).toBeGreaterThanOrEqual(2);
  } finally {
    await f.close();
  }
});

test("S7 preserves good members beside bad per-item quality, malformed maps and quality-like STRING data", async () => {
  const f = await clientFixture("s7");
  try {
    const string = f.selections.find(({ tag }) => tag.member === "string");
    if (!string) throw new Error("Missing string fixture");
    expect(f.engine.runtime.writeMember(string.tag.asset, "string", "BAD 255").success).toBe(true);
    await f.adapter.onTick(f.engine.graph.snapshot());
    const missing = {
      tag: { ...string.tag, member: "absent-db" },
      address: {
        ...string.address,
        dbNumber: 999,
        address: `DB999,STRING${string.address["byteOffset"]}.254`,
      },
    };
    const malformed = [
      { byteLength: 255 },
      { address: "DB1,STRING0.20" },
      { dataType: "Float" },
      { access: "write" },
      { byteOffset: 65534 },
      { dbNumber: 0 },
    ].map((change, index) => ({
      tag: { ...string.tag, member: `malformed-${index}` },
      address: { ...string.address, ...change },
    }));
    const results = await probeS7(f.context(5000, [string, missing, ...malformed]));
    expect(results[0]?.outcome.code).toBe("VERIFIED");
    expect(results[0]?.observations.map(({ value }) => value)).toEqual(["BAD 255", "BAD 255"]);
    expect(results[1]?.outcome.code).toBe("INVALID_PROTOCOL_RESPONSE");
    expect(results[1]?.observations).toEqual([]);
    expect(results.slice(2).map(({ outcome }) => outcome.code)).toEqual(
      Array(6).fill("INVALID_COVERAGE"),
    );
  } finally {
    await f.close();
  }
});

test("S7 refuses non-loopback targets and unsupported rack/slot before connecting", async () => {
  const f = await clientFixture("s7");
  try {
    for (const change of [
      { host: "192.0.2.1", endpoint: "s7://192.0.2.1:102", port: 102 },
      { config: { rack: 0, slot: 1 } },
      { endpoint: `s7://user:secret@127.0.0.1:${f.adapter.port}` },
    ]) {
      const context = f.context();
      Object.assign(context, change);
      const results = await probeS7(context);
      expect(results).toHaveLength(7);
      expect(
        results.every(
          ({ outcome, observations }) =>
            outcome.code === "UNSUPPORTED_PROBE_TARGET" && observations.length === 0,
        ),
      ).toBe(true);
    }
  } finally {
    await f.close();
  }
});

test("S7 deadline closes the client without reconnect/reset timers keeping the CLI process alive", async () => {
  const f = await clientFixture("s7");
  const peer = await silentListener();
  const context = { ...f.context(), port: peer.port, endpoint: `s7://127.0.0.1:${peer.port}` };
  const script = `import { probeS7 } from ${JSON.stringify(new URL("./s7.ts", import.meta.url).href)};
    const context = ${JSON.stringify(context)};
    context.deadline = Date.now() + 100;
    context.signal = AbortSignal.timeout(100);
    console.log(JSON.stringify(await probeS7(context)));`;
  const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), 1500);
  try {
    expect(await child.exited).toBe(0);
    const results: { outcome: { exitCode: number } }[] = JSON.parse(
      await new Response(child.stdout).text(),
    );
    expect(results).toHaveLength(7);
    expect(results.every(({ outcome }) => outcome.exitCode === 2)).toBe(true);
  } finally {
    clearTimeout(timer);
    child.kill();
    await peer.close();
    await f.close();
  }
});

test("S7 connection refusal, silent-peer deadline and between-read deadline are bounded and preserve partial evidence", async () => {
  const f = await clientFixture("s7");
  const peer = await silentListener();
  try {
    const context = { ...f.context(250), port: peer.port, endpoint: `s7://127.0.0.1:${peer.port}` };
    const start = Date.now();
    const stalled = await probeS7(context);
    expect(Date.now() - start).toBeLessThan(900);
    expect(stalled).toHaveLength(7);
    expect(
      stalled.every(
        ({ outcome, observations }) => outcome.exitCode === 2 && observations.length === 0,
      ),
    ).toBe(true);
    await peer.close();
    const refused = await probeS7({ ...f.context(), port: peer.port, endpoint: context.endpoint });
    expect(refused).toHaveLength(7);
    expect(refused.every(({ outcome }) => outcome.code === "CONNECTION_FAILED")).toBe(true);
    const partial = await probeS7({ ...f.context(500), intervalMs: 1000 });
    expect(partial).toHaveLength(7);
    expect(
      partial.every(
        ({ outcome, observations }) =>
          outcome.code === "DEADLINE_EXCEEDED" && observations.length === 1,
      ),
    ).toBe(true);
  } finally {
    await peer.close();
    await f.close();
  }
});
