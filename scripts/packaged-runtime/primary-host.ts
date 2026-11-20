import { connect, type Socket } from "node:net";
import { check, endpointPort, object, until } from "./support.ts";

function utf8(value: string): Buffer {
  const bytes = Buffer.from(value);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function packet(header: number, body: Buffer): Buffer {
  let remaining = body.length;
  const length: number[] = [];
  do {
    let byte = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining) byte |= 128;
    length.push(byte);
  } while (remaining);
  return Buffer.concat([Buffer.from([header, ...length]), body]);
}

// Only fixture control: MQTT 3.1.1 CONNECT/SUBSCRIBE and retained QoS1 STATE.
// No dependency install, rebirth command, protocol-value decoder or probe substitute.
export class PrimaryHost {
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly acknowledgements = new Set<string>();
  private readonly subscriptions = new Map<string, Set<string>>();
  private failure: Error | undefined;
  private timestamp = Date.now();
  private readonly heartbeat: ReturnType<typeof setInterval>;
  readonly publications: string[] = [];

  private constructor(
    private readonly socket: Socket,
    private readonly clientId: string,
  ) {
    socket.on("error", (error) => {
      this.failure = error;
    });
    socket.on("close", () => {
      this.failure ??= new Error("Fixture MQTT controller disconnected");
    });
    socket.on("data", (chunk) => {
      try {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.consume();
      } catch (error) {
        this.failure = error instanceof Error ? error : new Error(String(error));
        socket.destroy();
      }
    });
    this.heartbeat = setInterval(() => socket.write(Buffer.from([0xc0, 0])), 10000);
  }

  static async open(endpoint: string): Promise<PrimaryHost> {
    const socket = connect({ host: "127.0.0.1", port: endpointPort(endpoint) });
    const controller = new PrimaryHost(socket, `fixture-${crypto.randomUUID()}`);
    try {
      socket.write(
        packet(
          0x10,
          Buffer.concat([utf8("MQTT"), Buffer.from([4, 2, 0, 30]), utf8(controller.clientId)]),
        ),
      );
      await controller.ack("2:0");
      const id = controller.id();
      socket.write(
        packet(
          0x82,
          Buffer.concat([
            id.bytes,
            utf8("$SYS/+/new/subscribes"),
            Buffer.from([0]),
            utf8("spBv1.0/#"),
            Buffer.from([1]),
          ]),
        ),
      );
      await controller.ack(`9:${id.number}`);
      return controller;
    } catch (error) {
      controller.close();
      throw error;
    }
  }

  private id(): { number: number; bytes: Buffer } {
    const number = this.nextId++;
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16BE(number);
    return { number, bytes };
  }

  private async ack(key: string): Promise<void> {
    await until(
      `MQTT fixture acknowledgement ${key}`,
      async () => {
        if (this.failure) throw this.failure;
        return this.acknowledgements.has(key);
      },
      5000,
    );
  }

  private consume(): void {
    while (this.buffer.length >= 2) {
      const header = this.buffer[0] ?? 0;
      let size = 0;
      let multiplier = 1;
      let offset = 1;
      let byte: number;
      do {
        if (offset >= this.buffer.length) return;
        check(offset <= 4, "Oversized MQTT remaining-length field");
        byte = this.buffer[offset++] ?? 0;
        size += (byte & 127) * multiplier;
        multiplier *= 128;
      } while (byte & 128);
      check(size <= 1048576, "Fixture MQTT frame exceeds 1 MiB");
      if (this.buffer.length < offset + size) return;
      const body = this.buffer.subarray(offset, offset + size);
      this.buffer = this.buffer.subarray(offset + size);
      const type = header >> 4;
      if (type === 2) {
        check(body.length === 2 && body[1] === 0, "MQTT controller connection refused");
        this.acknowledgements.add("2:0");
      } else if (type === 4 || type === 9) {
        check(body.length >= 2, "Truncated MQTT acknowledgement");
        if (type === 9)
          check(
            [...body.subarray(2)].every((qos) => qos < 3),
            "MQTT controller subscription refused",
          );
        this.acknowledgements.add(`${type}:${body.readUInt16BE(0)}`);
      } else if (type === 3) {
        this.publication(header, body);
      }
    }
  }

  private publication(header: number, body: Buffer): void {
    check(body.length >= 2, "Truncated MQTT topic");
    const length = body.readUInt16BE(0);
    check(body.length >= 2 + length, "Truncated MQTT topic bytes");
    const topic = body.subarray(2, 2 + length).toString();
    let offset = 2 + length;
    const qos = (header >> 1) & 3;
    check(qos < 2, "Fixture received unsupported MQTT QoS");
    if (qos === 1) {
      check(body.length >= offset + 2, "Truncated MQTT packet identifier");
      this.socket.write(packet(0x40, body.subarray(offset, offset + 2)));
      offset += 2;
    }
    if (topic.startsWith("$SYS/") && topic.endsWith("/new/subscribes")) {
      const event = object(JSON.parse(body.subarray(offset).toString()));
      if (typeof event["clientId"] !== "string" || !Array.isArray(event["subs"])) return;
      const topics = this.subscriptions.get(event["clientId"]) ?? new Set<string>();
      for (const item of event["subs"]) {
        const sub = object(item);
        if (typeof sub["topic"] === "string" && sub["qos"] !== 128) topics.add(sub["topic"]);
      }
      this.subscriptions.set(event["clientId"], topics);
    } else if (topic.startsWith("spBv1.0/")) {
      check(this.publications.length < 10000, "Fixture publication capture exceeded its bound");
      this.publications.push(topic);
    }
  }

  subscriberIds(): Set<string> {
    return new Set(this.subscriptions.keys());
  }

  async probeSubscribed(before: Set<string>, group: string, node: string): Promise<void> {
    const prefix = `spBv1.0/${group}`;
    await until("packaged Sparkplug probe's node and device subscriptions", async () => {
      if (this.failure) throw this.failure;
      return [...this.subscriptions].some(
        ([id, topics]) =>
          id !== this.clientId &&
          !before.has(id) &&
          ["NBIRTH", "NDEATH", "NDATA", "DBIRTH", "DDEATH", "DDATA"].every((kind) =>
            topics.has(`${prefix}/${kind}/${node}${kind.startsWith("D") ? "/+" : ""}`),
          ),
      );
    });
  }

  async state(online: boolean): Promise<void> {
    const id = this.id();
    const body = Buffer.from(JSON.stringify({ online, timestamp: ++this.timestamp }));
    this.socket.write(
      packet(0x33, Buffer.concat([utf8("spBv1.0/STATE/fixture-host"), id.bytes, body])),
    );
    await this.ack(`4:${id.number}`);
  }

  close(): void {
    clearInterval(this.heartbeat);
    this.socket.end(Buffer.from([0xe0, 0]));
    this.socket.destroy();
  }
}
