import type { IntegrationCleanupInstances } from "@miravo/shared";
import { ChevronDownIcon } from "lucide-react";
import { motion } from "motion/react";
import { useId } from "react";
import { type LEScope, SCOPE_HINTS, SCOPE_LABELS } from "@/components/apply-confirm-options";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/** Scopes that must stay selected while their dependent scope is selected. */
const SCOPE_DEPS: Partial<Record<LEScope, LEScope>> = {
  assets: "models",
};

function toggleScopeSelection(prev: ReadonlySet<LEScope>, key: LEScope): Set<LEScope> {
  const next = new Set(prev);
  if (next.has(key)) {
    next.delete(key);
    for (const [dependent, requires] of Object.entries(SCOPE_DEPS)) {
      if (requires === key) next.delete(dependent as LEScope);
    }
  } else {
    next.add(key);
    const dep = SCOPE_DEPS[key];
    if (dep) next.add(dep);
  }
  return next;
}

interface RadioOption<V extends string> {
  readonly value: V;
  readonly title: string;
  readonly hint: string;
}

const COLLISION_OPTIONS: readonly RadioOption<"fail" | "skip">[] = [
  {
    value: "fail",
    title: "Fail if unmanaged exists",
    hint: "Stop if the target has unmanaged resources.",
  },
  {
    value: "skip",
    title: "Skip unmanaged resources",
    hint: "Only update resources managed by Miravo.",
  },
];

const INSTANCE_OPTIONS: readonly RadioOption<IntegrationCleanupInstances>[] = [
  {
    value: "this",
    title: "This Miravo instance",
    hint: "Only what this Miravo applied. Leaves other machines' resources on a shared target.",
  },
  {
    value: "all",
    title: "All Miravo instances",
    hint: "Also what other Miravo instances applied for it.",
  },
];

interface RadioOptionGroupProps<V extends string> {
  readonly legend: string;
  readonly name: string;
  readonly options: readonly RadioOption<V>[];
  readonly value: V;
  readonly onChange: (value: V) => void;
}

function RadioOptionGroup<V extends string>({
  legend,
  name,
  options,
  value,
  onChange,
}: RadioOptionGroupProps<V>) {
  const groupId = useId();
  return (
    <div className="mt-2.5 space-y-1.5 border-t border-border/40 pt-2">
      <p
        id={`${groupId}-legend`}
        className="text-[11px] font-medium uppercase tracking-wide text-foreground/80"
      >
        {legend}
      </p>
      <div role="radiogroup" aria-labelledby={`${groupId}-legend`} className="flex flex-col gap-1">
        {options.map((option) => (
          <Label
            key={option.value}
            htmlFor={`${name}-${option.value}`}
            className={cn(
              "flex cursor-pointer items-start gap-2 rounded-[var(--miravo-radius-tight)] border px-2.5 py-2 text-[11px] transition-colors",
              value === option.value
                ? "border-primary/45 bg-primary/8"
                : "border-border/40 bg-muted/10 hover:bg-muted/25",
            )}
          >
            <input
              id={`${name}-${option.value}`}
              type="radio"
              name={`${name}-${groupId}`}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="mt-0.5 size-3.5 shrink-0 accent-primary"
            />
            <span className="min-w-0">
              <span className="font-medium text-foreground">{option.title}</span>
              <span className="mt-px block text-[11px] leading-tight text-foreground/74">
                {option.hint}
              </span>
            </span>
          </Label>
        ))}
      </div>
    </div>
  );
}

interface ApplyConfirmAdvancedProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly isApply: boolean;
  readonly scopeOptions: readonly LEScope[];
  readonly scope: ReadonlySet<LEScope>;
  readonly onToggleScope: (key: LEScope) => void;
  readonly ifUnmanaged: "fail" | "skip";
  readonly onIfUnmanagedChange: (value: "fail" | "skip") => void;
  readonly instances: IntegrationCleanupInstances;
  readonly onInstancesChange: (value: IntegrationCleanupInstances) => void;
}

function ApplyConfirmAdvanced({
  open,
  onOpenChange,
  isApply,
  scopeOptions,
  scope,
  onToggleScope,
  ifUnmanaged,
  onIfUnmanagedChange,
  instances,
  onInstancesChange,
}: ApplyConfirmAdvancedProps) {
  return (
    <>
      <button
        type="button"
        className="group flex w-full items-center justify-between gap-2 rounded-[var(--miravo-radius-tight)] bg-muted/40 px-2.5 py-2 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground aria-expanded:bg-muted/55 aria-expanded:text-foreground"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
      >
        Advanced
        <ChevronDownIcon
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform ease-out group-hover:text-foreground/80",
            open ? "duration-500 rotate-180 text-foreground/80" : "duration-280",
          )}
          aria-hidden
        />
      </button>
      <motion.div
        initial={false}
        animate={{
          maxHeight: open ? 520 : 0,
          opacity: open ? 1 : 0,
        }}
        transition={{
          maxHeight: {
            duration: open ? 0.52 : 0.28,
            ease: open ? [0.16, 1, 0.3, 1] : [0.4, 0, 0.2, 1],
          },
          opacity: {
            duration: open ? 0.42 : 0.24,
            ease: open ? [0.16, 1, 0.3, 1] : [0.4, 0, 0.2, 1],
          },
        }}
        className={cn("overflow-hidden", !open && "pointer-events-none")}
        aria-hidden={!open}
        inert={!open}
      >
        <div className="flex flex-col gap-1 pt-px">
          {scopeOptions.map((key) => {
            const dependentScope = Object.entries(SCOPE_DEPS).find(
              ([_, req]) => req === key,
            )?.[0] as LEScope | undefined;
            const isRequired = dependentScope !== undefined && scope.has(dependentScope);
            const hint = isApply ? SCOPE_HINTS[key].apply : SCOPE_HINTS[key].cleanup;
            return (
              <Label
                key={key}
                htmlFor={`scope-${key}`}
                className={cn(
                  "flex min-h-9 cursor-pointer items-start gap-2 rounded-[var(--miravo-radius-tight)] border border-border/40 bg-muted/10 px-2.5 py-1.5 text-[11px] transition-colors",
                  isRequired ? "opacity-95" : "hover:bg-muted/25",
                )}
              >
                <span className="pt-0.5">
                  <Checkbox
                    id={`scope-${key}`}
                    checked={scope.has(key)}
                    disabled={isRequired}
                    onCheckedChange={() => onToggleScope(key)}
                  />
                </span>
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="font-medium text-foreground">{SCOPE_LABELS[key]}</span>
                  <span className="mt-0.5 block text-[11px] font-normal leading-tight text-muted-foreground">
                    {hint}
                  </span>
                </span>
                {isRequired ? (
                  <span
                    className="shrink-0 self-start rounded-[var(--miravo-radius-tight)] border border-primary/35 bg-primary/10 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-primary"
                    title="Required when Digital Twins instances are selected (models must stay in scope)."
                  >
                    Required
                  </span>
                ) : null}
              </Label>
            );
          })}
        </div>

        {isApply ? (
          <RadioOptionGroup
            legend="Collision policy"
            name="if-unmanaged"
            options={COLLISION_OPTIONS}
            value={ifUnmanaged}
            onChange={onIfUnmanagedChange}
          />
        ) : (
          <RadioOptionGroup
            legend="Remove resources of"
            name="cleanup-instances"
            options={INSTANCE_OPTIONS}
            value={instances}
            onChange={onInstancesChange}
          />
        )}
      </motion.div>
    </>
  );
}

export { ApplyConfirmAdvanced, toggleScopeSelection };
