declare module "nodes7" {
  import type { Socket } from "node:net";

  /** Narrow surface used by the classic S7 probe (nodes7 0.3.18 ships no types). */
  export default class Nodes7 {
    constructor(options: { silent: boolean });
    isoclient?: Socket;
    dropConnectionTimer?: ReturnType<typeof setTimeout>;
    resetNow(): void;
    connectionCleanup(): void;
    initiateConnection(
      options: { host: string; port: number; rack: number; slot: number; timeout: number },
      callback: (error?: Error | string) => void,
    ): void;
    addItems(items: string[]): void;
    readAllItems(callback: (anyBadQuality: boolean, values: Record<string, unknown>) => void): void;
    findItem(address: string): { quality: unknown } | undefined;
    dropConnection(callback: () => void): void;
  }
}
