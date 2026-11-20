import type { ModelSchema } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ChevronDownIcon,
  CogIcon,
  HeartPulseIcon,
  SettingsIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ExportTab } from "@/components/export-tab";
import { QueryFetchError } from "@/components/query-fetch-error";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import {
  formatIdentifierDisplay,
  formatIntegerCount,
  formatKebabCase,
  formatSnakeCase,
} from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import { queryKeys } from "@/lib/query-keys";

const HEALTH_MEMBER_NAMES = new Set([
  "fault_active",
  "fault_count",
  "active_fault_code",
  "lifecycle_stage",
  "health_state",
  "availability_state",
]);

interface MemberRow {
  readonly name: string;
  readonly kind: string;
  readonly dataType: string;
  readonly access: string;
  readonly unit: string | null;
  readonly euRange: readonly [number, number] | null;
}

interface MemberGroup {
  readonly key: string;
  readonly label: string;
  readonly icon: React.ReactNode;
  readonly members: readonly MemberRow[];
  readonly accentClass: string;
}

function groupMembers(members: ModelSchema["members"]): readonly MemberGroup[] {
  const nameplate: MemberRow[] = [];
  const commands: MemberRow[] = [];
  const process: MemberRow[] = [];
  const health: MemberRow[] = [];

  for (const [name, m] of Object.entries(members)) {
    const row: MemberRow = {
      name,
      kind: m.kind,
      dataType: m.dataType,
      access: m.access,
      unit: m.unit,
      euRange: m.euRange,
    };
    if (HEALTH_MEMBER_NAMES.has(name)) {
      health.push(row);
    } else if (m.kind === "property") {
      nameplate.push(row);
    } else if (m.access === "readwrite") {
      commands.push(row);
    } else {
      process.push(row);
    }
  }

  const groups: MemberGroup[] = [];
  if (nameplate.length > 0)
    groups.push({
      key: "nameplate",
      label: "Nameplate",
      icon: <SettingsIcon className="size-3" />,
      members: nameplate,
      accentClass: "text-muted-foreground",
    });
  if (commands.length > 0)
    groups.push({
      key: "commands",
      label: "Commands",
      icon: <TerminalIcon className="size-3" />,
      members: commands,
      accentClass: "text-info",
    });
  if (process.length > 0)
    groups.push({
      key: "process",
      label: "Process Tags",
      icon: <ActivityIcon className="size-3" />,
      members: process,
      accentClass: "text-primary",
    });
  if (health.length > 0)
    groups.push({
      key: "health",
      label: "Health & Status",
      icon: <HeartPulseIcon className="size-3" />,
      members: health,
      accentClass: "text-success",
    });
  return groups;
}

interface ModelInspectSheetProps {
  readonly modelName: string | null;
  readonly onClose: () => void;
}

function ModelInspectSheet({ modelName, onClose }: ModelInspectSheetProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set(["nameplate", "process"]));
  const schemaQuery = useQuery({
    queryKey: queryKeys.catalog.modelSchema(modelName ?? ""),
    queryFn: () =>
      fetchJSON<ModelSchema>(`/catalog/models/${modelName}`, AdminRoutes.catalogModelDetail),
    enabled: modelName !== null,
  });
  const schema = schemaQuery.data;
  const loading = schemaQuery.isPending && !schema;
  const schemaError = schemaQuery.isError;
  const schemaErrorMessage = getErrorMessage(schemaQuery.error, "Failed to load model.");

  useEffect(() => {
    if (!modelName) {
      return;
    }
    setExpanded(new Set(["nameplate", "process"]));
  }, [modelName]);

  const groups = useMemo(() => (schema ? groupMembers(schema.members) : []), [schema]);

  const toggle = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const memberCount = schema ? Object.keys(schema.members).length : 0;
  const methodCount = schema ? Object.keys(schema.methods).length : 0;

  return (
    <Sheet
      open={modelName !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent side="right" className="flex w-full flex-col gap-4 touch-manipulation">
        {loading ? null : schemaError && !schema ? (
          <div className="flex flex-1 flex-col justify-center px-2">
            <QueryFetchError
              message={schemaErrorMessage}
              onRetry={() => void schemaQuery.refetch()}
              isRetrying={schemaQuery.isFetching}
            />
          </div>
        ) : schema ? (
          <motion.div
            key={schema.name}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18 }}
            className="flex min-h-0 flex-1 flex-col gap-4"
          >
            <SheetHeader className="gap-1 pb-0 pe-12">
              <SheetTitle className="font-heading text-base uppercase tracking-wide">
                {formatKebabCase(schema.name)}
              </SheetTitle>
              {schema.description && (
                <SheetDescription className="text-xs leading-relaxed text-foreground/88">
                  {schema.description}
                </SheetDescription>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono text-xs">
                  {memberCount} members
                </Badge>
                <Badge variant="outline" className="font-mono text-xs">
                  {methodCount} methods
                </Badge>
                <Badge variant="outline" className="font-mono text-xs">
                  {schema.faults.length} faults
                </Badge>
                {schema.lifecycle && (
                  <Badge variant="outline" className="font-mono text-xs text-primary">
                    {schema.lifecycle.stages.length}-stage lifecycle
                  </Badge>
                )}
              </div>
            </SheetHeader>

            <Tabs defaultValue="overview" className="flex min-h-0 flex-1 flex-col gap-1 pt-0">
              <TabsList
                variant="line"
                className="h-8! shrink-0 gap-0.5 border-b-border/60 px-2 py-0.5"
              >
                <TabsTrigger
                  value="overview"
                  className="min-h-10 px-2 py-1 text-xs text-foreground/82 after:bottom-[-3px] data-active:text-foreground sm:min-h-0 sm:px-2.5 sm:py-1"
                >
                  Overview
                </TabsTrigger>
                <TabsTrigger
                  value="export"
                  className="min-h-10 px-2 py-1 text-xs text-foreground/82 after:bottom-[-3px] data-active:text-foreground sm:min-h-0 sm:px-2.5 sm:py-1"
                >
                  Export
                </TabsTrigger>
              </TabsList>

              <TabsContent value="overview" keepMounted className="flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-0 flex-1 flex-col px-3 pt-0">
                  <div className="min-h-0 flex-1 overflow-y-auto pr-2">
                    <div className="flex flex-col gap-1.5 pb-1 pt-0.5">
                      {groups.map((group) => (
                        <CollapsibleSection
                          key={group.key}
                          sectionKey={group.key}
                          label={group.label}
                          count={group.members.length}
                          icon={group.icon}
                          accentClass={group.accentClass}
                          expanded={expanded.has(group.key)}
                          onToggle={toggle}
                        >
                          <div className="flex flex-col gap-1">
                            {group.members.map((m) => (
                              <MemberRowItem key={m.name} member={m} />
                            ))}
                          </div>
                        </CollapsibleSection>
                      ))}

                      {schema.faults.length > 0 && (
                        <CollapsibleSection
                          sectionKey="faults"
                          label="Faults"
                          count={schema.faults.length}
                          icon={<AlertTriangleIcon className="size-3" />}
                          accentClass="text-warning"
                          expanded={expanded.has("faults")}
                          onToggle={toggle}
                        >
                          <div className="flex flex-wrap gap-1.5">
                            {schema.faults.map((f) => (
                              <Badge
                                key={f}
                                variant="secondary"
                                className="text-[10px] text-warning"
                              >
                                {formatSnakeCase(f)}
                              </Badge>
                            ))}
                          </div>
                        </CollapsibleSection>
                      )}

                      {schema.lifecycle && (
                        <CollapsibleSection
                          sectionKey="lifecycle"
                          label="Lifecycle"
                          count={schema.lifecycle.stages.length}
                          icon={<CogIcon className="size-3" />}
                          accentClass="text-primary"
                          expanded={expanded.has("lifecycle")}
                          onToggle={toggle}
                        >
                          <LifecycleBar lifecycle={schema.lifecycle} />
                        </CollapsibleSection>
                      )}

                      {methodCount > 0 && (
                        <CollapsibleSection
                          sectionKey="methods"
                          label="Methods"
                          count={methodCount}
                          icon={<WrenchIcon className="size-3" />}
                          accentClass="text-info"
                          expanded={expanded.has("methods")}
                          onToggle={toggle}
                        >
                          <div className="flex flex-col gap-1.5">
                            {Object.entries(schema.methods).map(([name, def]) => (
                              <MethodItem key={name} name={name} method={def} />
                            ))}
                          </div>
                        </CollapsibleSection>
                      )}
                    </div>
                  </div>
                </div>
              </TabsContent>

              <TabsContent value="export" keepMounted className="flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-0 flex-1 flex-col px-3 pt-0">
                  <ExportTab
                    kind="model"
                    id={schema.name}
                    yamlPath={`/catalog/models/${schema.name}/yaml`}
                    yamlFilename={`${schema.name}.asset.yaml`}
                  />
                </div>
              </TabsContent>
            </Tabs>
          </motion.div>
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Model not found
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function CollapsibleSection({
  sectionKey,
  label,
  count,
  icon,
  accentClass,
  expanded,
  onToggle,
  children,
}: {
  readonly sectionKey: string;
  readonly label: string;
  readonly count: number;
  readonly icon: React.ReactNode;
  readonly accentClass: string;
  readonly expanded: boolean;
  readonly onToggle: (key: string) => void;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="rounded-[var(--miravo-radius-tight)] border border-border/50">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-muted/30"
        onClick={() => onToggle(sectionKey)}
      >
        <span className={accentClass}>{icon}</span>
        <span className="uppercase tracking-wider">{label}</span>
        <Badge variant="secondary" className="ml-auto text-[10px]">
          {count}
        </Badge>
        <ChevronDownIcon
          className={`size-3 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="content"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="border-t px-2.5 py-1.5">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function MemberRowItem({ member }: { readonly member: MemberRow }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5 text-xs">
      <span title={member.name} className="min-w-0 truncate font-mono text-foreground">
        {formatIdentifierDisplay(member.name)}
      </span>
      <span className="text-muted-foreground">{member.dataType}</span>
      {member.unit && (
        <Badge variant="outline" className="px-1 py-0 text-[10px]">
          {member.unit}
        </Badge>
      )}
      {member.euRange && (
        <span className="ml-auto font-mono text-xs text-muted-foreground">
          [{member.euRange[0]}–{member.euRange[1]}]
        </span>
      )}
    </div>
  );
}

const LIFECYCLE_COLORS: Record<string, string> = {
  healthy: "bg-success",
  normal: "bg-success",
  degraded: "bg-warning",
  critical: "bg-destructive",
  failed: "bg-destructive",
};

function LifecycleBar({
  lifecycle,
}: {
  readonly lifecycle: { stages: readonly string[]; totalHours: number };
}) {
  const total = lifecycle.stages.length;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
        {lifecycle.stages.map((stage, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: stages can repeat
            key={`${stage}-${i}`}
            className={`transition-[background-color] ${LIFECYCLE_COLORS[stage] ?? "bg-chart-1"} ${i === 0 ? "rounded-l-full" : ""} ${i === total - 1 ? "rounded-r-full" : ""}`}
            style={{ width: `${100 / total}%` }}
          />
        ))}
      </div>
      <div className="flex items-center gap-3">
        {lifecycle.stages.map((stage, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: stages can repeat
          <div key={`${stage}-${i}`} className="flex items-center gap-1.5 text-xs">
            <span className={`size-2 rounded-full ${LIFECYCLE_COLORS[stage] ?? "bg-chart-1"}`} />
            <span className="text-muted-foreground">{formatSnakeCase(stage)}</span>
          </div>
        ))}
      </div>
      <span className="font-mono text-xs text-muted-foreground">
        ~{formatIntegerCount(lifecycle.totalHours)} total hours
      </span>
    </div>
  );
}

function MethodItem({
  name,
  method,
}: {
  readonly name: string;
  readonly method: ModelSchema["methods"][string];
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-2">
        <span className="font-mono text-xs text-foreground">{name}</span>
        {method.inputArguments.length > 0 && (
          <span className="text-xs text-muted-foreground">
            ({method.inputArguments.map((a) => `${a.name}: ${a.dataType}`).join(", ")})
          </span>
        )}
      </div>
      {method.description && (
        <span className="text-xs text-muted-foreground">{method.description}</span>
      )}
    </div>
  );
}

export { ModelInspectSheet };
