import dns from "node:dns";
import { hostname } from "node:os";

// Only replace the local-host lookup used for FQDN discovery. Let Bun's real
// lookupService handle the scoped result, and leave endpoint lookups alone.
dns.lookup = new Proxy(dns.lookup, {
  apply(lookup, receiver: unknown, args: unknown[]) {
    const [host, options, callback] = args;
    if (
      host === hostname() &&
      options &&
      typeof options === "object" &&
      "hints" in options &&
      options.hints === dns.ADDRCONFIG &&
      typeof callback === "function"
    ) {
      queueMicrotask(() => callback(null, "fe80::1%14", 6));
      return;
    }
    return Reflect.apply(lookup, receiver, args);
  },
});
