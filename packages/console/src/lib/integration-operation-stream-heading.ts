import type { IntegrationStreamApi } from "@/hooks/use-integration-stream";

export function integrationOperationStreamHeading(stream: IntegrationStreamApi): {
  title: string;
  subtitle: string;
} {
  const op = stream.operation;
  const kind = op?.type === "apply" ? "apply" : "cleanup";
  switch (stream.status) {
    case "running":
      return {
        title: "Operation in progress",
        subtitle: `Streaming ${kind} steps to Litmus Edge`,
      };
    case "complete":
      if (op?.status === "cancelled") {
        return {
          title: "Operation cancelled",
          subtitle: "Stopped — resources created so far remain in Litmus Edge.",
        };
      }
      return {
        title: "Operation complete",
        subtitle:
          kind === "apply"
            ? "Apply finished — review the summary below."
            : "Cleanup finished — review the summary below.",
      };
    case "error":
      return {
        title: "Operation failed",
        subtitle: stream.error ?? op?.error ?? "The operation ended with an error.",
      };
    default:
      return {
        title: "Operation",
        subtitle: "",
      };
  }
}
