import { createServer, type Server, type Socket } from "node:net";
import { ProtocolAdapterError } from "@miravo/shared";

/** Maximum Modbus address space: 65 536 registers x 2 bytes = 128 KB. */
const HOLDING_BUFFER_SIZE = 65_536 * 2;

const SHUTDOWN_TIMEOUT_MS = 5_000;

interface ModbusServerConfig {
  readonly port: number;
  readonly host: string;
}

/** Modbus exception codes returned to clients (Modbus Application Protocol v1.1b3, section 7). */
export const MODBUS_EXCEPTION = {
  ILLEGAL_FUNCTION: 0x01,
  ILLEGAL_DATA_ADDRESS: 0x02,
  ILLEGAL_DATA_VALUE: 0x03,
  SERVER_DEVICE_FAILURE: 0x04,
} as const;

export type ModbusExceptionCode = (typeof MODBUS_EXCEPTION)[keyof typeof MODBUS_EXCEPTION];

/** Adapter-side policy the server consults for every read and write request. */
interface ModbusRequestHandler {
  /** Number of readable registers. Addresses `[0, n)` can be read; anything beyond is Illegal Data Address. */
  readableRegisters(): number;
  /**
   * Validates a holding-register write and forwards it to the engine. Returns an exception code
   * to reject the whole request, or `undefined` to accept it (the server then updates its buffer).
   */
  write(address: number, values: Buffer): ModbusExceptionCode | undefined;
}

const MBAP_HEADER_BYTES = 7;
const FC_READ_HOLDING = 0x03;
const FC_READ_INPUT = 0x04;
const FC_WRITE_SINGLE = 0x06;
const FC_WRITE_MULTIPLE = 0x10;
const MAX_READ_REGISTERS = 125;
const MAX_WRITE_REGISTERS = 123;
/** MBAP length field covers unit id + PDU; PDU max is 253 bytes. */
const MAX_MBAP_LENGTH = 254;

/**
 * Minimal Modbus TCP server (MBAP framing) over `node:net`, backed by one 128 KB holding-register buffer.
 *
 * Supported function codes: FC03 (read holding), FC04 (read input, mirrors holding), FC06 (write single),
 * FC16 (write multiple). Everything else (coils, discrete inputs, diagnostics) returns exception 01.
 * Any unit id is accepted and echoed back.
 *
 * Note: Uses `node:net` (not Bun-native) for a stable `net.Server` lifecycle across runtimes.
 */
export class EmbeddedModbusTCPServer {
  #netServer: Server | null = null;
  #buffer: Buffer | null = null;
  #boundPort = 0;
  #reads = 0;
  #writes = 0;
  readonly #connections = new Set<Socket>();

  /** The holding register buffer. Null when not running. */
  get buffer(): Buffer | null {
    return this.#buffer;
  }

  /** Whether the TCP server is listening. */
  get isRunning(): boolean {
    return this.#netServer?.listening ?? false;
  }

  /** The port the server is actually bound to (resolved from 0 = ephemeral). */
  get port(): number {
    return this.#boundPort;
  }

  /** Open client TCP connections. */
  get connectionCount(): number {
    return this.#connections.size;
  }

  /** Read requests answered successfully since start. */
  get readsServed(): number {
    return this.#reads;
  }

  /** Write requests accepted since start. */
  get writesServed(): number {
    return this.#writes;
  }

  /** Start the Modbus TCP server. Resolves once listening. */
  async start(config: ModbusServerConfig, handler: ModbusRequestHandler): Promise<void> {
    if (this.#netServer) {
      throw new ProtocolAdapterError(
        "modbus",
        "Server is already running.",
        "Call stop() before starting again.",
      );
    }

    const buffer = Buffer.alloc(HOLDING_BUFFER_SIZE);
    this.#reads = 0;
    this.#writes = 0;
    const netServer = createServer();

    netServer.on("connection", (socket: Socket) => {
      this.#connections.add(socket);
      let pending = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        for (;;) {
          if (pending.length < MBAP_HEADER_BYTES) return;
          const protocolId = pending.readUInt16BE(2);
          const length = pending.readUInt16BE(4);
          if (protocolId !== 0 || length < 2 || length > MAX_MBAP_LENGTH) {
            socket.destroy(); // Not Modbus TCP framing; no way to resynchronise.
            return;
          }
          const frameBytes = 6 + length;
          if (pending.length < frameBytes) return;
          const frame = pending.subarray(0, frameBytes);
          pending = pending.subarray(frameBytes);
          let reply: Buffer;
          try {
            reply = handleFrame(frame, buffer, handler);
          } catch {
            // A handler failure must not escape the socket listener and crash the process.
            reply = exception(
              frame,
              frame.readUInt8(MBAP_HEADER_BYTES),
              MODBUS_EXCEPTION.SERVER_DEVICE_FAILURE,
            );
          }
          this.#countServed(frame.readUInt8(MBAP_HEADER_BYTES), reply);
          socket.write(reply);
        }
      });
      socket.on("error", () => {
        socket.destroy();
      });
      socket.once("close", () => {
        this.#connections.delete(socket);
      });
    });

    try {
      await new Promise<void>((resolve, reject) => {
        netServer.once("error", (err: NodeJS.ErrnoException) => {
          if (err.code === "EADDRINUSE") {
            reject(
              new ProtocolAdapterError(
                "modbus",
                `Failed to bind to port ${config.port}: EADDRINUSE.`,
                `Change the Modbus port with --modbus-port or stop the process using port ${config.port}.`,
              ),
            );
          } else if (
            (err.code === "EACCES" || err.code === "EPERM") &&
            config.port > 0 &&
            config.port < 1024
          ) {
            reject(
              new ProtocolAdapterError(
                "modbus",
                `Failed to bind to port ${config.port}: ${err.code} (privileged port).`,
                "On Unix, ports below 1024 need elevated privileges. Use --modbus-port or MIRAVO_MODBUS_PORT with a port ≥ 1024, set protocols.modbus.port in your .miravo.yaml, or allow binding low ports (e.g. Docker: --cap-add=NET_BIND_SERVICE).",
              ),
            );
          } else {
            reject(
              new ProtocolAdapterError(
                "modbus",
                `Failed to start Modbus TCP server: ${err.message}`,
                "Check network configuration and retry.",
              ),
            );
          }
        });
        netServer.listen(config.port, config.host, () => {
          resolve();
        });
      });
    } catch (error) {
      netServer.removeAllListeners();
      netServer.close();
      throw error;
    }

    const addr = netServer.address();
    this.#boundPort = typeof addr === "object" && addr !== null ? addr.port : config.port;
    this.#buffer = buffer;
    this.#netServer = netServer;
  }

  /** Counts a request once its reply is built; exception replies (function code | 0x80) are not served. */
  #countServed(functionCode: number, reply: Buffer): void {
    if (reply.readUInt8(MBAP_HEADER_BYTES) !== functionCode) return;
    if (functionCode === FC_READ_HOLDING || functionCode === FC_READ_INPUT) this.#reads++;
    else this.#writes++;
  }

  /** Stop the server. Idempotent — safe to call multiple times. */
  async stop(): Promise<void> {
    const server = this.#netServer;

    this.#netServer = null;
    this.#buffer = null;
    this.#boundPort = 0;

    if (!server) return;

    for (const socket of this.#connections) {
      socket.destroy();
    }
    this.#connections.clear();

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        resolve();
      }, SHUTDOWN_TIMEOUT_MS);

      server.close(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
}

function response(frame: Buffer, pdu: Buffer): Buffer {
  const out = Buffer.alloc(MBAP_HEADER_BYTES + pdu.length);
  frame.copy(out, 0, 0, 4); // transaction id + protocol id
  out.writeUInt16BE(pdu.length + 1, 4);
  out.writeUInt8(frame.readUInt8(6), 6); // echo unit id
  pdu.copy(out, MBAP_HEADER_BYTES);
  return out;
}

function exception(frame: Buffer, functionCode: number, code: ModbusExceptionCode): Buffer {
  return response(frame, Buffer.from([functionCode | 0x80, code]));
}

function handleFrame(frame: Buffer, buffer: Buffer, handler: ModbusRequestHandler): Buffer {
  const pdu = frame.subarray(MBAP_HEADER_BYTES);
  const fc = pdu.readUInt8(0);

  switch (fc) {
    case FC_READ_HOLDING:
    case FC_READ_INPUT: {
      if (pdu.length !== 5) return exception(frame, fc, MODBUS_EXCEPTION.ILLEGAL_DATA_VALUE);
      const address = pdu.readUInt16BE(1);
      const quantity = pdu.readUInt16BE(3);
      if (quantity < 1 || quantity > MAX_READ_REGISTERS) {
        return exception(frame, fc, MODBUS_EXCEPTION.ILLEGAL_DATA_VALUE);
      }
      if (address + quantity > handler.readableRegisters()) {
        return exception(frame, fc, MODBUS_EXCEPTION.ILLEGAL_DATA_ADDRESS);
      }
      const data = buffer.subarray(address * 2, (address + quantity) * 2);
      return response(frame, Buffer.concat([Buffer.from([fc, data.length]), data]));
    }
    case FC_WRITE_SINGLE: {
      if (pdu.length !== 5) return exception(frame, fc, MODBUS_EXCEPTION.ILLEGAL_DATA_VALUE);
      const address = pdu.readUInt16BE(1);
      const values = pdu.subarray(3, 5);
      const rejected = handler.write(address, values);
      if (rejected !== undefined) return exception(frame, fc, rejected);
      values.copy(buffer, address * 2);
      return response(frame, pdu);
    }
    case FC_WRITE_MULTIPLE: {
      if (pdu.length < 6) return exception(frame, fc, MODBUS_EXCEPTION.ILLEGAL_DATA_VALUE);
      const address = pdu.readUInt16BE(1);
      const quantity = pdu.readUInt16BE(3);
      const byteCount = pdu.readUInt8(5);
      if (
        quantity < 1 ||
        quantity > MAX_WRITE_REGISTERS ||
        byteCount !== quantity * 2 ||
        pdu.length !== 6 + byteCount
      ) {
        return exception(frame, fc, MODBUS_EXCEPTION.ILLEGAL_DATA_VALUE);
      }
      const values = pdu.subarray(6);
      const rejected = handler.write(address, values);
      if (rejected !== undefined) return exception(frame, fc, rejected);
      values.copy(buffer, address * 2);
      return response(frame, pdu.subarray(0, 5));
    }
    default:
      return exception(frame, fc, MODBUS_EXCEPTION.ILLEGAL_FUNCTION);
  }
}
