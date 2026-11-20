import { randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

const MAX_BYTES = 65_536;
const libraryName = "miravo-s7.node";
interface NativeModule {
  create(): object;
  start(handle: object, host: string, port: number): number;
  take(handle: object, output: Buffer): boolean;
  finish(handle: object, status: number, response: Buffer): void;
  clients(handle: object): number;
  destroy(handle: object): void;
}

interface NativeCallbacks {
  read(db: number, start: number, size: number): Uint8Array | undefined;
  write(db: number, start: number, data: Uint8Array, bitOffset?: number): boolean;
}

function loadLibrary() {
  const candidates = Bun.env["MIRAVO_S7_LIBRARY"]
    ? [resolve(Bun.env["MIRAVO_S7_LIBRARY"])]
    : [
        resolve(dirname(process.execPath), "native", libraryName),
        resolve(import.meta.dir, "../native/lib", libraryName),
      ];
  const libraryPath = candidates.find((candidate) => existsSync(candidate));
  if (!libraryPath)
    throw new Error(
      `S7 native library is missing. Run "bun run scripts/build-s7-native.ts" for source development, or reinstall the complete Miravo platform package (including native/). Searched: ${candidates.join(", ")}`,
    );
  try {
    const module = { exports: {} as NativeModule };
    process.dlopen(module, libraryPath);
    for (const name of ["create", "start", "take", "finish", "clients", "destroy"] as const) {
      if (typeof module.exports[name] !== "function")
        throw new Error(
          `S7 Node-API module is missing ${name}. Use a supported Bun runtime and matching native module.`,
        );
    }
    return module.exports;
  } catch (cause) {
    throw new Error(
      `Cannot load S7 native library ${libraryPath}. Install the matching Miravo platform package or rebuild with "bun run scripts/build-s7-native.ts".`,
      { cause },
    );
  }
}

let library: ReturnType<typeof loadLibrary> | undefined;

function openLibrary() {
  // Snap7 workers are detached. Keep native code mapped until process exit so
  // the last worker can finish unwinding after its server has been destroyed.
  library ??= loadLibrary();
  return library;
}

export class NativeS7Server {
  port = 0;
  private library: ReturnType<typeof openLibrary> | undefined;
  private handle: object | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private processing = false;
  private stopPending = false;

  start(
    options: { host: string; port: number; deadlineMs?: number },
    callbacks: NativeCallbacks,
  ): void {
    if (this.handle)
      throw new Error("S7 server is already running. Stop it before starting again.");
    const deadline = options.deadlineMs ?? performance.now() + 5_000;
    if (options.port === 0 && !Number.isFinite(deadline))
      throw new Error(
        "Invalid S7 allocation deadline. Supply a finite performance.now() deadline.",
      );
    const attempted = new Set<number>();
    let firstError: Error | undefined;
    const deadlineError = () => {
      this.stop();
      return new Error(
        `S7 automatic port allocation deadline reached after ${attempted.size} attempts. ${firstError?.message ?? "Increase the startup deadline and retry."}`,
      );
    };
    if (options.port === 0 && performance.now() >= deadline) throw deadlineError();
    this.library = openLibrary();
    const native = this.library;
    let handle: object;
    while (true) {
      let port = options.port;
      if (port === 0) {
        do {
          if (performance.now() >= deadline) throw deadlineError();
          port = randomInt(49152, 65536);
        } while (attempted.has(port));
        if (performance.now() >= deadline) throw deadlineError();
      }
      attempted.add(port);
      handle = native.create();
      this.handle = handle;
      if (!handle) {
        this.stop();
        throw new Error("Cannot allocate S7 server. Free memory and retry.");
      }
      let result: number;
      try {
        result = native.start(handle, options.host, port);
      } catch (error) {
        this.stop();
        throw error;
      }
      if (result === 0) {
        if (options.port === 0 && performance.now() >= deadline) {
          this.stop();
          throw deadlineError();
        }
        this.port = port;
        break;
      }
      this.stop();
      firstError ??= new Error(
        `S7 server cannot listen on ${options.host}:${port} (native error ${result}). Check the bind address, permissions and whether the port is occupied.`,
      );
      if (options.port !== 0) throw firstError;
      if (performance.now() >= deadline) throw deadlineError();
      if (attempted.size >= 32)
        throw new Error(
          `S7 automatic port allocation exhausted after ${attempted.size} attempts. ${firstError.message}`,
        );
      this.library = native;
    }
    const request = Buffer.alloc(20 + MAX_BYTES);
    const response = Buffer.alloc(MAX_BYTES);
    this.timer = setInterval(() => {
      for (let count = 0; count < 64 && native.take(handle, request); count++) {
        this.processing = true;
        let accepted = false;
        try {
          const operation = request.readInt32LE(0);
          const db = request.readInt32LE(4);
          const start = request.readInt32LE(8);
          const size = request.readInt32LE(12);
          const bit = request.readInt32LE(16) === 1;
          if (operation === 0) {
            const value = callbacks.read(db, bit ? Math.floor(start / 8) : start, size);
            if (value?.length === size) {
              response.set(value);
              accepted = true;
            }
          } else {
            accepted = callbacks.write(
              db,
              bit ? Math.floor(start / 8) : start,
              request.subarray(20, 20 + size),
              bit ? start % 8 : undefined,
            );
          }
        } catch {
        } finally {
          native.finish(handle, accepted ? 0 : 1, response);
          this.processing = false;
        }
        if (this.stopPending) {
          this.stop();
          return;
        }
      }
    }, 1);
  }

  getClientCount(): number {
    return this.handle && this.library ? this.library.clients(this.handle) : 0;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.processing) {
      this.stopPending = true;
      return;
    }
    this.stopPending = false;
    if (this.handle && this.library) this.library.destroy(this.handle);
    this.handle = null;
    this.port = 0;
    this.library = undefined;
  }
}
