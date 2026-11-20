import type { ColumnDef } from "@tanstack/react-table";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
} from "lucide-react";
import { Link } from "react-router-dom";
import { CopyButton } from "@/components/copy-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ManifestTag } from "@/lib/le-export";

function SortIcon({ sorted }: { sorted: false | "asc" | "desc" }) {
  if (sorted === "asc") return <ArrowUpIcon className="ml-1 inline size-3" />;
  if (sorted === "desc") return <ArrowDownIcon className="ml-1 inline size-3" />;
  return <ArrowUpDownIcon className="ml-1 inline size-3 opacity-30" />;
}

function collapsePath(path: string, keepStart = 1, keepEnd = 2): string {
  const parts = path.split("/");
  if (parts.length <= keepStart + keepEnd + 1) return path;
  return [...parts.slice(0, keepStart), "...", ...parts.slice(-keepEnd)].join("/");
}

function CopyableField({
  label,
  value,
  collapsible,
}: {
  label: string;
  value: string;
  collapsible?: boolean;
}) {
  const short = collapsible ? collapsePath(value) : value;

  return (
    <div className="min-w-0">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <CopyButton
        value={value}
        label={`Copy ${label}`}
        tooltipSide="top"
        render={({ icon }) => (
          <button
            type="button"
            className="mt-0.5 flex items-start gap-1 font-mono text-xs hover:text-foreground"
          >
            {collapsible ? (
              <>
                <span className="break-all lg:hidden">{short}</span>
                <span className="hidden break-all lg:inline">{value}</span>
              </>
            ) : (
              <span className="break-all">{value}</span>
            )}
            <span className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span>
          </button>
        )}
      />
    </div>
  );
}

function ExpandedRowDetail({
  tag,
  enabledProtocols,
}: {
  tag: ManifestTag;
  enabledProtocols: readonly string[];
}) {
  const unsPath = `${tag.browsePath}/${tag.member}`;
  const sparkplug = tag.protocols["sparkplug"];
  const s7 = tag.protocols["s7"];
  const opcua = tag.protocols["opcua"] as Record<string, unknown> | undefined;
  const modbus = tag.protocols["modbus"] as Record<string, unknown> | undefined;

  const access = tag.access === "readwrite" ? "rw" : tag.access;

  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="flex flex-wrap gap-x-10 gap-y-2.5">
        <CopyableField label="Topic / UNS" value={unsPath} collapsible />

        {enabledProtocols.includes("opcua") && typeof opcua?.["nodeId"] === "string" && (
          <CopyableField label="OPC UA NodeId" value={opcua["nodeId"] as string} collapsible />
        )}

        {enabledProtocols.includes("sparkplug") && typeof sparkplug?.["topic"] === "string" && (
          <>
            <CopyableField label="Sparkplug topic" value={sparkplug["topic"]} collapsible />
            <CopyableField
              label="Sparkplug metric"
              value={String(sparkplug["metric"] ?? tag.member)}
              collapsible
            />
          </>
        )}

        {enabledProtocols.includes("s7") && typeof s7?.["address"] === "string" && (
          <CopyableField label="S7 address" value={s7["address"]} collapsible />
        )}

        {enabledProtocols.includes("modbus") && modbus?.["address"] != null && (
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Modbus</p>
            <p className="mt-0.5 font-mono">
              addr={String(modbus["address"])} regs={String(modbus["count"])}{" "}
              {String(modbus["registerType"])}
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
        <Tooltip>
          <TooltipTrigger className="font-mono" render={<span />}>
            {tag.dataType}
          </TooltipTrigger>
          <TooltipContent side="top">Data type</TooltipContent>
        </Tooltip>
        {tag.unit && (
          <Tooltip>
            <TooltipTrigger className="font-mono" render={<span />}>
              {tag.unit}
            </TooltipTrigger>
            <TooltipContent side="top">Unit</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger className="font-mono" render={<span />}>
            {access}
          </TooltipTrigger>
          <TooltipContent side="top">Access: r / w / rw</TooltipContent>
        </Tooltip>
        {tag.euRange && (
          <Tooltip>
            <TooltipTrigger className="font-mono" render={<span />}>
              [{tag.euRange[0]}, {tag.euRange[1]}]
            </TooltipTrigger>
            <TooltipContent side="top">EU range (min, max)</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                to={`/asset/${tag.asset}`}
                className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                aria-label="Open asset"
              />
            }
          >
            View asset
            <ExternalLinkIcon className="size-3" />
          </TooltipTrigger>
          <TooltipContent side="top">Open asset</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

const COLUMNS: ColumnDef<ManifestTag>[] = [
  {
    id: "expand",
    meta: { cellClass: "!pl-2 !pr-0 w-0" },
    header: () => <span className="sr-only">Expand row</span>,
    enableSorting: false,
    cell: ({ row }) => (
      <button
        type="button"
        className="inline-flex size-5 items-center justify-center rounded-[var(--miravo-radius-tight)] text-muted-foreground hover:text-foreground"
        aria-label={row.getIsExpanded() ? "Collapse row" : "Expand row"}
        aria-expanded={row.getIsExpanded()}
        onClick={(e) => {
          e.stopPropagation();
          row.toggleExpanded();
        }}
      >
        <ChevronDownIcon
          className={`size-3.5 transition-transform ${row.getIsExpanded() ? "rotate-0" : "-rotate-90"}`}
        />
      </button>
    ),
  },
  {
    accessorKey: "asset",
    header: ({ column }) => (
      <button
        type="button"
        className="inline-flex items-center"
        onClick={column.getToggleSortingHandler()}
      >
        Asset
        <SortIcon sorted={column.getIsSorted()} />
      </button>
    ),
    cell: ({ getValue }) => (
      <span className="block max-w-[18rem] truncate font-mono text-xs" title={getValue<string>()}>
        {getValue<string>()}
      </span>
    ),
  },
  {
    accessorKey: "member",
    header: ({ column }) => (
      <button
        type="button"
        className="inline-flex items-center"
        onClick={column.getToggleSortingHandler()}
      >
        Member
        <SortIcon sorted={column.getIsSorted()} />
      </button>
    ),
    cell: ({ getValue }) => (
      <span className="block max-w-[20rem] truncate font-mono text-xs" title={getValue<string>()}>
        {getValue<string>()}
      </span>
    ),
  },
  {
    accessorKey: "model",
    header: ({ column }) => (
      <button
        type="button"
        className="inline-flex items-center"
        onClick={column.getToggleSortingHandler()}
      >
        Model
        <SortIcon sorted={column.getIsSorted()} />
      </button>
    ),
    cell: ({ getValue }) => (
      <span className="block max-w-[18rem] truncate text-xs" title={getValue<string>()}>
        {getValue<string>()}
      </span>
    ),
  },
  {
    accessorKey: "dataType",
    meta: { hideClass: "hidden lg:table-cell" },
    header: ({ column }) => (
      <button
        type="button"
        className="inline-flex items-center"
        onClick={column.getToggleSortingHandler()}
      >
        Type
        <SortIcon sorted={column.getIsSorted()} />
      </button>
    ),
    cell: ({ getValue }) => <span className="font-mono text-xs">{getValue<string>()}</span>,
  },
  {
    accessorKey: "unit",
    meta: { hideClass: "hidden lg:table-cell" },
    header: "Unit",
    enableSorting: false,
    cell: ({ getValue }) => {
      const v = getValue<string | undefined>();
      return <span className="text-xs text-muted-foreground">{v ?? "—"}</span>;
    },
  },
  {
    accessorKey: "access",
    meta: { hideClass: "hidden lg:table-cell" },
    header: "Access",
    enableSorting: false,
    cell: ({ getValue }) => {
      const v = getValue<string>();
      return <span className="font-mono text-xs">{v === "readwrite" ? "rw" : v}</span>;
    },
  },
];

function downloadCsv(csv: string, filename: string) {
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export { COLUMNS, downloadCsv, ExpandedRowDetail };
