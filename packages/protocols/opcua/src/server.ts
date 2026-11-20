import "./hostname-compat.ts";
import { getNodeErrorCode, MIRAVO_VERSION, ProtocolAdapterError, toError } from "@miravo/shared";
import type { AddressSpace } from "node-opcua-address-space";
import { exploreCertificate } from "node-opcua-crypto";
import type { OPCUAServer } from "node-opcua-server";
import { resolveBundledStandardNodesetPath } from "./standard-nodeset.ts";

/**
 * Stable application URI. node-opcua also uses it as the server namespace URI (namespace index 1),
 * so every `ns=1;s=...` node id is published under this URI regardless of host, MAC address or factory.
 */
const MIRAVO_OPCUA_APPLICATION_URI = "urn:miravo:server";

const SHUTDOWN_TIMEOUT_MS = 5_000;

const FORCED_SHUTDOWN_GRACE_MS = 500;

/** Max simultaneous sessions. Default is 10 — unclean disconnects linger 30 s and exhaust the pool. */
const MAX_SESSIONS = 500;

/** HEL/ACK timeout (ms). Default 10 s too short for slow or embedded industrial clients. */
const HELLO_TIMEOUT_MS = 20_000;

const SECURE_TOKEN_LIFETIME_MS = 60 * 60 * 1_000;

const LOOPBACK_IPV4 = "127.0.0.1";
const LOOPBACK_HOSTNAME = "localhost";

interface EmbeddedOPCUAServerConfig {
  readonly port: number;
  readonly host: string;
  readonly security: string;
  readonly buildInfo?: { readonly productName?: string };
  readonly factoryName: string;
}

/**
 * Embedded OPC UA server lifecycle wrapper used by the OPC UA adapter.
 * Encapsulates `node-opcua-server`'s `OPCUAServer` boot/shutdown and
 * exposes the address space and endpoint URL after initialization.
 */
class EmbeddedOPCUAServer {
  #server: OPCUAServer | null = null;
  #startingServer: OPCUAServer | null = null;
  #addressSpace: AddressSpace | null = null;
  #port = 0;
  #endpointUrl: string | undefined = undefined;

  /** True when the OPC UA server has been started and not yet stopped. */
  get isRunning(): boolean {
    return this.#server !== null;
  }

  /** Configured port. When started with 0 this returns the OS-assigned port. */
  get port(): number {
    return this.#port;
  }

  /** Active client sessions (0 when not running). */
  get sessionCount(): number {
    return this.#server?.engine.currentSessionCount ?? 0;
  }

  /** Active subscriptions across all sessions (0 when not running). */
  get subscriptionCount(): number {
    return this.#server?.engine.currentSubscriptionCount ?? 0;
  }

  /** The OPC UA endpoint URL exposed after start, e.g. `opc.tcp://hostname:port/miravo`. */
  get endpointUrl(): string | undefined {
    return this.#endpointUrl;
  }

  /** The initialized address space, or null before initialization. */
  get addressSpace(): AddressSpace | null {
    return this.#addressSpace;
  }

  /**
   * Starts the embedded OPC UA server on the requested port.
   * Initializes the address space and begins listening for client connections.
   */
  async start(config: EmbeddedOPCUAServerConfig): Promise<void> {
    // Load the SDK after hostname-compat has run, including the SDK's CJS imports.
    const { OPCUAServer } = await import("node-opcua-server");
    if (this.#server || this.#startingServer) {
      throw new ProtocolAdapterError(
        "opcua",
        "Embedded OPC UA server is already running.",
        "Call `stop()` before starting the embedded OPC UA server again.",
      );
    }

    const { port, host, factoryName, buildInfo } = config;

    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new ProtocolAdapterError(
        "opcua",
        `Invalid OPC UA port "${port}" for embedded server.`,
        "Set `protocols.opcua.port` to an integer between 0 and 65535.",
      );
    }

    const productName = buildInfo?.productName ?? "Miravo";

    const advertisedHostname = this.#resolveAdvertisedHostname(host);
    const alternateHostnames = this.#resolveAlternateHostnames(host, advertisedHostname);
    const bundledStandardNodeset = resolveBundledStandardNodesetPath(process.execPath);

    const server = new OPCUAServer({
      port,
      host,
      ...(advertisedHostname ? { hostname: advertisedHostname } : {}),
      ...(alternateHostnames.length > 0 ? { alternateHostname: alternateHostnames } : {}),
      ...(bundledStandardNodeset ? { nodeset_filename: bundledStandardNodeset } : {}),

      buildInfo: {
        productName,
        productUri: "https://github.com/litmusautomation/miravo",
        manufacturerName: "Miravo",
        softwareVersion: MIRAVO_VERSION,
        buildDate: new Date(),
      },
      serverInfo: {
        applicationUri: MIRAVO_OPCUA_APPLICATION_URI,
        applicationName: { text: `${productName} — ${factoryName}` },
      },
      allowAnonymous: true,
      // node-opcua default is 10 — keep 100 to support realistic concurrent client counts
      maxConnectionsPerEndpoint: 100,
      timeout: HELLO_TIMEOUT_MS,
      defaultSecureTokenLifetime: SECURE_TOKEN_LIFETIME_MS,
      serverCapabilities: {
        maxSessions: MAX_SESSIONS,
        maxBrowseContinuationPoints: 10,
        maxHistoryContinuationPoints: 10,
        operationLimits: {
          maxNodesPerRead: 10_000,
          maxNodesPerWrite: 10_000,
          maxNodesPerBrowse: 5_000,
          maxNodesPerMethodCall: 100,
          maxNodesPerRegisterNodes: 10_000,
          maxNodesPerNodeManagement: 10_000,
          maxMonitoredItemsPerCall: 10_000,
        },
      },
    });
    this.#startingServer = server;

    try {
      // Snapshot signal listeners before init — node-opcua-pki's CertificateManager
      // installs process.once("SIGINT/SIGTERM", () => process.exit()) handlers that
      // bypass our shutdown controller. We strip them after initialization.
      // Bun's removeListener corrupts signal dispatch, so we must removeAll + re-add.
      const sigintBefore = process.rawListeners("SIGINT").slice();
      const sigtermBefore = process.rawListeners("SIGTERM").slice();

      try {
        await server.initialize();
      } finally {
        // Always restore signal handlers, even when initialize fails.
        // node-opcua-pki can install process-exiting handlers during init.
        EmbeddedOPCUAServer.#restoreSignalHandlers("SIGINT", sigintBefore);
        EmbeddedOPCUAServer.#restoreSignalHandlers("SIGTERM", sigtermBefore);
      }

      this.#throwIfStartCancelled(server);
      await ensureCertificateMatchesIdentity(server);

      const addressSpace = server.engine.addressSpace;
      if (!addressSpace) {
        throw new ProtocolAdapterError(
          "opcua",
          "OPC UA server initialized but address space is unavailable.",
          "This is a server bug. Please report it.",
        );
      }

      await server.start();
      this.#throwIfStartCancelled(server);

      const endpoint = server.endpoints[0]?.endpointDescriptions()[0];
      const endpointUrl = (endpoint as { endpointUrl?: string } | undefined)?.endpointUrl;

      const boundPort = endpointUrl ? this.#extractPort(endpointUrl, port) : port;

      this.#server = server;
      this.#startingServer = null;
      this.#addressSpace = addressSpace;
      this.#port = boundPort;
      this.#endpointUrl = endpointUrl;
    } catch (error) {
      await this.#cleanupFailedStart(server);
      throw this.#toStartError(error, port);
    }
  }

  /**
   * Stops the OPC UA server. Safe to call multiple times (idempotent).
   * Nulls refs before async teardown for concurrent safety.
   */
  async stop(): Promise<void> {
    const server = this.#server ?? this.#startingServer;

    this.#server = null;
    this.#startingServer = null;
    this.#addressSpace = null;
    this.#port = 0;
    this.#endpointUrl = undefined;

    if (server) {
      await this.#shutdownServer(server);
    }
  }

  async #shutdownServer(server: OPCUAServer): Promise<void> {
    const shutdown = server.shutdown(0).then(
      () => null,
      (error) => toError(error),
    );

    const completed = await this.#waitForCompletion(shutdown, SHUTDOWN_TIMEOUT_MS);
    if (!completed) {
      await this.#forceCloseServer(server);
      const recovered = await this.#waitForCompletion(shutdown, FORCED_SHUTDOWN_GRACE_MS);
      if (!recovered) {
        throw new ProtocolAdapterError(
          "opcua",
          "Embedded OPC UA server shutdown timed out before all sessions and channels closed.",
          "Disconnect active OPC UA clients and retry shutdown. If it persists, restart the Miravo process.",
        );
      }
    }

    const shutdownError = await shutdown;
    if (shutdownError) {
      throw new ProtocolAdapterError(
        "opcua",
        `Embedded OPC UA server shutdown failed: ${shutdownError.message}`,
        "Disconnect active OPC UA clients and retry shutdown. If it persists, restart the Miravo process.",
      );
    }
  }

  #waitForCompletion(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (completed: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(completed);
      };

      const timer = setTimeout(() => settle(false), timeoutMs);
      promise.then(
        () => settle(true),
        () => settle(true),
      );
    });
  }

  async #forceCloseServer(server: OPCUAServer): Promise<void> {
    for (const endpoint of server.endpoints) {
      try {
        endpoint.abruptlyInterruptChannels();
      } catch {}

      await new Promise<void>((resolve) => {
        try {
          endpoint.killClientSockets(() => resolve());
        } catch {
          resolve();
        }
      });
    }

    await new Promise<void>((resolve) => {
      try {
        server.shutdownChannels(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  async #cleanupFailedStart(server: OPCUAServer): Promise<void> {
    this.#server = null;
    this.#startingServer = null;
    this.#addressSpace = null;
    this.#port = 0;
    this.#endpointUrl = undefined;

    await Promise.allSettled([this.#shutdownServer(server)]);
  }

  #throwIfStartCancelled(server: OPCUAServer): void {
    if (this.#startingServer === server) {
      return;
    }
    throw new ProtocolAdapterError(
      "opcua",
      "Embedded OPC UA server startup was cancelled.",
      "Retry the factory start after shutdown completes.",
    );
  }

  #extractPort(endpointUrl: string, fallback: number): number {
    try {
      // opc.tcp:// is not a valid URL scheme for the URL constructor,
      // so replace it with http:// for parsing purposes.
      const url = new URL(endpointUrl.replace(/^opc\.tcp:\/\//, "http://"));
      const parsed = Number.parseInt(url.port, 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  #resolveAdvertisedHostname(host: string): string | undefined {
    const normalized = host.trim().toLowerCase();
    if (
      normalized.length === 0 ||
      normalized === "0.0.0.0" ||
      normalized === "::" ||
      normalized === "::0"
    ) {
      return undefined;
    }
    return host;
  }

  #resolveAlternateHostnames(host: string, advertisedHostname: string | undefined): string[] {
    const candidates = new Set<string>();
    const normalized = host.trim().toLowerCase();

    if (normalized === LOOPBACK_IPV4) {
      candidates.add(LOOPBACK_HOSTNAME);
    } else if (normalized === LOOPBACK_HOSTNAME) {
      candidates.add(LOOPBACK_IPV4);
    }

    if (advertisedHostname) {
      candidates.delete(advertisedHostname);
    }

    return [...candidates];
  }

  /**
   * Restore signal handlers to a previously-snapshotted state.
   * Removes ALL current handlers then re-adds the originals.
   * This is necessary because Bun's `removeListener` for signals corrupts
   * dispatch of remaining listeners, so we must use `removeAllListeners` + re-add.
   */
  // biome-ignore lint/complexity/noBannedTypes: rawListeners() returns Function[] — opaque refs we restore as-is
  static #restoreSignalHandlers(signal: "SIGINT" | "SIGTERM", snapshot: readonly Function[]): void {
    process.removeAllListeners(signal);
    for (const listener of snapshot) {
      process.on(signal, listener as (...args: unknown[]) => void);
    }
  }

  #toStartError(error: unknown, port: number): ProtocolAdapterError {
    if (error instanceof ProtocolAdapterError) {
      return error;
    }

    const code = getNodeErrorCode(error);
    if (code === "EADDRINUSE") {
      return new ProtocolAdapterError(
        "opcua",
        `Embedded OPC UA server failed to start because port ${port} is already in use.`,
        `Stop the process using port ${port} or set \`protocols.opcua.port\` to a free port.`,
      );
    }

    const startError = toError(error);
    return new ProtocolAdapterError(
      "opcua",
      `Embedded OPC UA server failed to start: ${startError.message}`,
      "Verify OPC UA port/network settings and retry.",
    );
  }
}

/**
 * node-opcua reuses a self-signed certificate from a shared per-user PKI folder. One generated for another
 * applicationUri or hostname set triggers W06/W26 warnings and fails strict clients, so regenerate it
 * (self-signed only) when its SAN no longer matches this server. Best-effort: failures keep the old cert.
 */
async function ensureCertificateMatchesIdentity(server: OPCUAServer): Promise<void> {
  try {
    const san = exploreCertificate(server.getCertificate()).tbsCertificate.extensions
      ?.subjectAltName;
    const uriMatches = san?.["uniformResourceIdentifier"]?.includes(MIRAVO_OPCUA_APPLICATION_URI);
    if (!uriMatches || server.checkCertificateSAN().length > 0) {
      await server.regenerateSelfSignedCertificate();
    }
  } catch {}
}

export type { EmbeddedOPCUAServerConfig };
export { EmbeddedOPCUAServer };
