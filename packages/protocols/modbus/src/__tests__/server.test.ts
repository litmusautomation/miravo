import { describe, expect, test } from "bun:test";
import { createConnection } from "node:net";
import { EmbeddedModbusTCPServer } from "../server.ts";

describe("EmbeddedModbusTCPServer listen errors", () => {
  test("privileged port (EACCES/EPERM) includes actionable fix for non-root Unix", async () => {
    if (process.platform === "win32") {
      return;
    }
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      return;
    }

    const server = new EmbeddedModbusTCPServer();
    const noop = { readableRegisters: () => 0, write: () => undefined };

    try {
      await server.start({ port: 80, host: "127.0.0.1" }, noop);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      const e = error as Error & { fix?: string };
      expect(e.message).toMatch(/privileged port|EACCES|EPERM/i);
      expect(e.fix).toContain("--modbus-port");
      expect(e.fix).toContain("1024");
      return;
    }

    throw new Error("expected bind to privileged port 80 to fail as non-root");
  });
});

describe("EmbeddedModbusTCPServer handler failures", () => {
  test("a throwing write handler returns exception 04 and keeps serving", async () => {
    const server = new EmbeddedModbusTCPServer();
    await server.start(
      { port: 0, host: "127.0.0.1" },
      {
        readableRegisters: () => 10,
        write: () => {
          throw new Error("engine unavailable");
        },
      },
    );
    try {
      const request = (fc: number, data: number[]): Promise<Buffer> =>
        new Promise((resolve, reject) => {
          const socket = createConnection({ port: server.port, host: "127.0.0.1" });
          socket.setTimeout(2000, () => {
            socket.destroy();
            reject(new Error("no response"));
          });
          socket.on("error", reject);
          socket.on("connect", () => {
            const pdu = Buffer.from([fc, ...data]);
            const header = Buffer.alloc(7);
            header.writeUInt16BE(1, 0);
            header.writeUInt16BE(pdu.length + 1, 4);
            header.writeUInt8(1, 6);
            socket.write(Buffer.concat([header, pdu]));
          });
          socket.on("data", (chunk) => {
            socket.destroy();
            resolve(chunk);
          });
        });

      const write = await request(0x06, [0x00, 0x01, 0x00, 0x2a]);
      expect([write.readUInt8(7), write.readUInt8(8)]).toEqual([0x86, 0x04]);
      const read = await request(0x03, [0x00, 0x00, 0x00, 0x01]);
      expect(read.readUInt8(7)).toBe(0x03);
    } finally {
      await server.stop();
    }
  });
});
