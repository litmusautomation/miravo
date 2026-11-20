import dns from "node:dns";
import { isIPv6 } from "node:net";

// Import before node-opcua: it starts FQDN discovery during module evaluation,
// even when the server has an explicit advertised hostname. Bun can throw for
// a scoped IPv6 address inside the async DNS callback. Deliver that error via
// the callback so node-opcua falls back to os.hostname() as on any DNS failure.
if (process.versions.bun) {
  dns.lookupService = new Proxy(dns.lookupService, {
    apply(lookupService, receiver: unknown, args: Parameters<typeof dns.lookupService>) {
      try {
        return Reflect.apply(lookupService, receiver, args);
      } catch (error) {
        const [address, port, callback] = args;
        if (
          port !== 0 ||
          typeof callback !== "function" ||
          typeof address !== "string" ||
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "ERR_INVALID_ARG_VALUE" ||
          !address.includes("%") ||
          !isIPv6(address)
        ) {
          throw error;
        }
        queueMicrotask(() => callback(error as NodeJS.ErrnoException, "", ""));
      }
    },
  });
}
