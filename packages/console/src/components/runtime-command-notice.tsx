import { commandBlockedReason } from "@/lib/runtime-link";
import { useEngineStore } from "@/stores/engine-store";

function RuntimeCommandNotice() {
  const reason = useEngineStore((s) => commandBlockedReason(s.connectionState));
  if (!reason) return null;
  return (
    <p role="status" className="text-sm text-warning">
      {reason}
    </p>
  );
}

export { RuntimeCommandNotice };
