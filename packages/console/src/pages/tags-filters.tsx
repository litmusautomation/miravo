import { XIcon } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatAssetName, formatKebabCase } from "@/lib/format";

interface TagsFilterBarProps {
  readonly protocol: string;
  readonly asset: string;
  readonly model: string;
  readonly member: string;
  readonly enabledProtocols: readonly string[];
  readonly hasFilters: boolean;
  readonly memberSearchRef: React.RefObject<HTMLInputElement | null>;
  readonly onProtocolChange: (v: string) => void;
  readonly onAssetChange: (v: string) => void;
  readonly onModelChange: (v: string) => void;
  readonly onMemberChange: (v: string) => void;
  readonly onClearFilters: () => void;
  readonly onAssetSearch: (v: string) => void;
  readonly onModelSearch: (v: string) => void;
  readonly filteredAssetOptions: ReadonlyArray<readonly [string, number]>;
  readonly filteredModelOptions: ReadonlyArray<readonly [string, number]>;
}

function TagsFilterBar({
  protocol,
  asset,
  model,
  member,
  enabledProtocols,
  hasFilters,
  memberSearchRef,
  onProtocolChange,
  onAssetChange,
  onModelChange,
  onMemberChange,
  onClearFilters,
  onAssetSearch,
  onModelSearch,
  filteredAssetOptions,
  filteredModelOptions,
}: TagsFilterBarProps) {
  const protocolItems = useMemo(
    () => [
      { value: "all", label: "All protocols" },
      ...enabledProtocols.map((p) => ({ value: p, label: p.toUpperCase() })),
    ],
    [enabledProtocols],
  );

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        value={protocol || "all"}
        onValueChange={(v) => onProtocolChange(!v || v === "all" ? "" : v)}
        items={protocolItems}
      >
        <SelectTrigger className="h-8 w-[140px]" aria-label="Protocol filter">
          <SelectValue placeholder="All protocols" />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start">
          <SelectItem value="all">All protocols</SelectItem>
          {enabledProtocols.map((p) => (
            <SelectItem key={p} value={p}>
              {p.toUpperCase()}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Combobox
        value={asset ? { value: asset, label: formatAssetName(asset) } : null}
        onValueChange={(v) => onAssetChange(v?.value ?? "")}
        isItemEqualToValue={(a, b) => a?.value === b?.value}
        onInputValueChange={onAssetSearch}
      >
        <ComboboxInput placeholder="All assets" className="h-8 w-[200px]" showClear={!!asset} />
        <ComboboxContent>
          <ComboboxList>
            {filteredAssetOptions.map(([name, count]) => (
              <ComboboxItem key={name} value={{ value: name, label: formatAssetName(name) }}>
                <span
                  className="min-w-0 flex-1 truncate"
                  title={`${formatAssetName(name)} (${name})`}
                >
                  {formatAssetName(name)}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">({count})</span>
              </ComboboxItem>
            ))}
            {filteredAssetOptions.length === 0 && (
              <p className="py-2 text-center text-xs text-muted-foreground">No assets found</p>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>

      <Combobox
        value={model ? { value: model, label: formatKebabCase(model) } : null}
        onValueChange={(v) => onModelChange(v?.value ?? "")}
        isItemEqualToValue={(a, b) => a?.value === b?.value}
        onInputValueChange={onModelSearch}
      >
        <ComboboxInput placeholder="All models" className="h-8 w-[200px]" showClear={!!model} />
        <ComboboxContent>
          <ComboboxList>
            {filteredModelOptions.map(([name, count]) => (
              <ComboboxItem key={name} value={{ value: name, label: formatKebabCase(name) }}>
                <span className="min-w-0 flex-1 truncate">{formatKebabCase(name)}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">({count})</span>
              </ComboboxItem>
            ))}
            {filteredModelOptions.length === 0 && (
              <p className="py-2 text-center text-xs text-muted-foreground">No models found</p>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>

      <div className="relative">
        <Input
          ref={memberSearchRef}
          placeholder="Search member…"
          className="h-8 w-[160px] pr-7"
          value={member}
          onChange={(e) => onMemberChange(e.target.value)}
        />
        {!member && (
          <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded-[var(--miravo-radius-tight)] border border-border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
            /
          </kbd>
        )}
      </div>

      {hasFilters && (
        <Button variant="ghost" size="sm" className="h-8 gap-1 text-xs" onClick={onClearFilters}>
          <XIcon className="size-3" />
          Clear
        </Button>
      )}
    </div>
  );
}

export { TagsFilterBar };
