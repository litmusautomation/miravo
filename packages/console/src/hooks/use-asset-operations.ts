import type { AssetDetail } from "@miravo/shared";
import { useEffect, useState } from "react";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { validateMethodArg } from "@/lib/validation";

type MethodArgs = Record<string, Record<string, string>>;

function useAssetOperations(
  assetId: string | undefined,
  detail: AssetDetail | null | undefined,
  onDone: () => Promise<unknown>,
) {
  const [methodArgs, setMethodArgs] = useState<MethodArgs>({});
  const [pendingMethod, setPendingMethod] = useState<string | null>(null);
  const commandMutation = useEngineCommandMutation();
  useEffect(() => {
    if (!commandMutation.isPending) setPendingMethod(null);
  }, [commandMutation.isPending]);

  const run = (command: Parameters<typeof commandMutation.mutateAsync>[0]) => {
    void commandMutation
      .mutateAsync(command)
      .then(onDone)
      .catch(() => {});
  };

  const invoke = (methodName: string) => {
    if (!assetId) return;
    const args: Record<string, number | string | boolean> = {};
    const methodDetail = detail?.methods[methodName];
    if (methodDetail) {
      for (const arg of methodDetail.inputArguments) {
        const rawValue = methodArgs[methodName]?.[arg.name] ?? "";
        const result = validateMethodArg(arg.name, rawValue, arg.dataType);
        if (!result) return;
        args[arg.name] = result.value as number | string | boolean;
      }
    }
    setPendingMethod(methodName);
    run({ type: "invokeMethod", assetId, method: methodName, arguments: args });
  };

  const triggerFault = (fault: string) => {
    if (assetId) run({ type: "triggerFault", assetId, fault });
  };

  const clearFault = (fault: string) => {
    if (assetId) run({ type: "clearFault", assetId, fault });
  };

  return {
    methodArgs,
    setMethodArgs,
    pendingMethod,
    isPending: commandMutation.isPending,
    invoke,
    triggerFault,
    clearFault,
  };
}

export { useAssetOperations };
