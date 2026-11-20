import { AlertTriangleIcon, CheckCircle2Icon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { RuntimeCommandNotice } from "@/components/runtime-command-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { FaultSchema, validate } from "@/lib/validation";
import { useEngineStore } from "@/stores/engine-store";

function FaultLabStation() {
  const { assets, models } = useEngineStore(
    useShallow((s) => ({ assets: s.assets, models: s.models })),
  );
  const commandMutation = useEngineCommandMutation();
  const [faultAssetId, setFaultAssetId] = useState("");
  const [faultName, setFaultName] = useState("");
  const [faultInstSearch, setFaultInstSearch] = useState("");

  const filteredAssets = useMemo(
    () =>
      faultInstSearch
        ? assets.filter((i) => i.id.toLowerCase().includes(faultInstSearch.toLowerCase()))
        : assets,
    [assets, faultInstSearch],
  );

  const availableFaults = useMemo(() => {
    const inst = assets.find((i) => i.id === faultAssetId);
    if (!inst) return [];
    const model = models.find((m) => m.name === inst.model);
    return model?.faultNames ?? [];
  }, [faultAssetId, assets, models]);

  const faultedAssets = useMemo(() => assets.filter((i) => i.activeFaults.length > 0), [assets]);
  const activeFaultCount = faultedAssets.reduce((sum, i) => sum + i.activeFaults.length, 0);

  return (
    <Card className="h-full min-w-0">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider">
          <AlertTriangleIcon
            className={`size-3.5 ${activeFaultCount > 0 ? "text-destructive" : "text-muted-foreground"}`}
          />
          Fault Lab
          <AnimatePresence>
            {activeFaultCount > 0 && (
              <motion.div
                key="fault-count"
                initial={{ scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0, opacity: 0 }}
                transition={{ type: "spring", stiffness: 500, damping: 30 }}
              >
                <Badge variant="destructive" className="text-[10px]">
                  {activeFaultCount} active
                </Badge>
              </motion.div>
            )}
          </AnimatePresence>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <RuntimeCommandNotice />
        <div className="flex min-w-0 flex-col gap-2">
          <Combobox
            value={faultAssetId || null}
            onValueChange={(v) => {
              setFaultAssetId(v ?? "");
              setFaultName("");
            }}
            onInputValueChange={setFaultInstSearch}
          >
            <ComboboxInput
              placeholder="Select asset"
              aria-label="Fault asset"
              className="h-8 min-h-11 w-full min-w-0 touch-manipulation sm:min-h-8"
              showClear={!!faultAssetId}
            />
            <ComboboxContent>
              <ComboboxList>
                {filteredAssets.map((i) => (
                  <ComboboxItem key={i.id} value={i.id}>
                    <span className="font-mono">{i.id}</span>
                    {i.activeFaults.length > 0 && (
                      <Badge variant="destructive" className="ml-auto text-[10px]">
                        {i.activeFaults.length}
                      </Badge>
                    )}
                  </ComboboxItem>
                ))}
                {filteredAssets.length === 0 && (
                  <p className="py-2 text-center text-xs text-muted-foreground">No assets found</p>
                )}
              </ComboboxList>
            </ComboboxContent>
          </Combobox>

          <Select value={faultName} onValueChange={(v) => setFaultName(v ?? "")}>
            <SelectTrigger
              className="h-8 min-h-11 w-full touch-manipulation sm:min-h-8"
              aria-label="Fault type"
            >
              <SelectValue placeholder={faultAssetId ? "Select fault" : "Pick asset first"} />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false} align="start">
              {availableFaults.map((f) => (
                <SelectItem key={f} value={f}>
                  {f}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            variant="destructive"
            size="sm"
            className="h-7 min-h-11 touch-manipulation text-xs sm:min-h-7"
            disabled={commandMutation.isDisabled || !faultAssetId || !faultName}
            onClick={() => {
              const data = validate(FaultSchema, {
                assetId: faultAssetId,
                fault: faultName,
              });
              if (data) commandMutation.mutate({ type: "triggerFault", ...data });
            }}
          >
            Trigger
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="h-7 min-h-11 touch-manipulation text-xs sm:min-h-7"
            disabled={commandMutation.isDisabled || !faultAssetId || !faultName}
            onClick={() => {
              const data = validate(FaultSchema, {
                assetId: faultAssetId,
                fault: faultName,
              });
              if (data) commandMutation.mutate({ type: "clearFault", ...data });
            }}
          >
            Clear
          </Button>
        </div>

        <Separator />
        <AnimatePresence mode="wait" initial={false}>
          {faultedAssets.length > 0 ? (
            <motion.div
              key="faulted"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="flex flex-col gap-2"
            >
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Faulted Assets
              </span>
              <AnimatePresence initial={false}>
                {faultedAssets.map((inst) => (
                  <motion.div
                    key={inst.id}
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 6, transition: { duration: 0.1 } }}
                    transition={{ type: "spring", stiffness: 400, damping: 35 }}
                  >
                    <button
                      type="button"
                      className="flex min-h-11 w-full touch-manipulation items-center justify-between rounded-[var(--miravo-radius-tight)] border border-destructive/20 bg-destructive/5 px-2.5 py-1.5 text-left transition-colors hover:bg-destructive/10 sm:min-h-0"
                      onClick={() => {
                        setFaultAssetId(inst.id);
                        setFaultName("");
                      }}
                    >
                      <span className="truncate font-mono text-xs">{inst.id}</span>
                      <span className="shrink-0 font-mono text-[10px] text-destructive">
                        {inst.activeFaults.join(", ")}
                      </span>
                    </button>
                  </motion.div>
                ))}
              </AnimatePresence>
            </motion.div>
          ) : (
            <motion.div
              key="all-clear"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="flex items-center gap-2 py-1 text-xs text-muted-foreground"
            >
              <CheckCircle2Icon className="size-3.5 text-success" />
              All clear — no active faults
            </motion.div>
          )}
        </AnimatePresence>
      </CardContent>
    </Card>
  );
}

export { FaultLabStation };
