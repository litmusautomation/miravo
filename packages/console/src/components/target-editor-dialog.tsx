import { CircleHelpIcon, EyeIcon, EyeOffIcon, Loader2Icon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatIntegrationExportSelectLabel } from "@/lib/integration-export-format-labels";
import {
  AVAILABLE_INTEGRATION_TARGETS,
  COMING_SOON_INTEGRATION_TARGETS,
  CURRENT_INTEGRATION_TARGET,
  INTEGRATION_TARGETS,
  type IntegrationTargetId,
} from "@/lib/integration-targets";
import { SOURCE_HOST_MIRAVO_DESCRIPTION, SOURCE_HOST_MIRAVO_LABEL } from "@/lib/source-host-miravo";
import { cn } from "@/lib/utils";

interface TargetDialogForm {
  readonly label: string;
  readonly hostname: string;
  readonly apiToken: string;
  readonly sourceHostname: string;
}

interface TargetEditorDialogProps {
  readonly open: boolean;
  readonly editing: boolean;
  readonly integrationId: IntegrationTargetId;
  readonly form: TargetDialogForm;
  readonly showToken: boolean;
  readonly saving: boolean;
  readonly testing: boolean;
  readonly canTestConnection: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onIntegrationChange: (integrationId: IntegrationTargetId) => void;
  readonly onFormChange: (form: TargetDialogForm) => void;
  readonly onShowTokenChange: (showToken: boolean) => void;
  readonly onSave: () => void;
  readonly onTestConnection: () => void;
  readonly onCancelInFlight: () => void;
}

function integrationLabel(integrationId: string): string {
  return (
    INTEGRATION_TARGETS.find((integration) => integration.id === integrationId)?.label ??
    integrationId
  );
}

function FieldBlock({
  id,
  label,
  hint,
  className,
  labelAdornment,
  children,
}: {
  readonly id?: string;
  readonly label: string;
  readonly hint?: string;
  readonly className?: string;
  readonly labelAdornment?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="space-y-1">
        <span className="inline-flex max-w-full items-center gap-1">
          <Label htmlFor={id} className="text-[11px] font-medium text-foreground">
            {label}
          </Label>
          {labelAdornment}
        </span>
        {hint ? <p className="text-[11px] leading-relaxed text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

function TargetEditorDialog({
  open,
  editing,
  integrationId,
  form,
  showToken,
  saving,
  testing,
  canTestConnection,
  onOpenChange,
  onIntegrationChange,
  onFormChange,
  onShowTokenChange,
  onSave,
  onTestConnection,
  onCancelInFlight,
}: TargetEditorDialogProps) {
  const isCurrentIntegration = integrationId === CURRENT_INTEGRATION_TARGET.id;
  const title = editing ? "Edit Target" : "Add Target";
  const description = editing
    ? "Update the deployment connection."
    : "Add the target used for integration deploys.";
  const tokenTooltip = editing
    ? "Leave empty to keep the current token."
    : "Required for the first save and connection test.";

  const handleClose = () => {
    onCancelInFlight();
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancelInFlight();
        onOpenChange(next);
      }}
    >
      <DialogContent
        showCloseButton
        className="flex max-h-[min(84vh,38rem)] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[38rem]"
      >
        <DialogHeader className="shrink-0 border-b border-border/60 px-4 pb-3.5 pt-4 pr-12 sm:px-5 sm:pr-14">
          <DialogTitle className="text-base tracking-tight">{title}</DialogTitle>
          <DialogDescription className="max-w-xl text-sm leading-relaxed">
            {description}
          </DialogDescription>
        </DialogHeader>

        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5"
          style={{ scrollbarGutter: "stable" }}
        >
          <div className="flex flex-col gap-4">
            {editing ? (
              <FieldBlock label="Integration">
                <div className="flex h-9 items-center rounded-[var(--miravo-radius-stadium-sm)] border border-input bg-input/30 px-3 text-sm text-foreground">
                  {integrationLabel(integrationId)}
                </div>
              </FieldBlock>
            ) : (
              <FieldBlock label="Integration">
                <Select
                  value={integrationId}
                  onValueChange={(value) => onIntegrationChange(value as IntegrationTargetId)}
                >
                  <SelectTrigger
                    className="h-9 w-full text-sm data-placeholder:text-muted-foreground/55"
                    aria-label="Integration type"
                  >
                    <SelectValue placeholder="Select integration">
                      {(value) => formatIntegrationExportSelectLabel(value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectLabel>Available</SelectLabel>
                      {AVAILABLE_INTEGRATION_TARGETS.map((integration) => (
                        <SelectItem key={integration.id} value={integration.id}>
                          {integration.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                    <SelectSeparator />
                    <SelectGroup>
                      <SelectLabel>Coming soon</SelectLabel>
                      {COMING_SOON_INTEGRATION_TARGETS.map((integration) => (
                        <SelectItem key={integration.id} value={integration.id}>
                          {integration.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </FieldBlock>
            )}

            {isCurrentIntegration ? (
              <>
                <FieldBlock id="env-label" label="Label">
                  <Input
                    id="env-label"
                    placeholder="Production"
                    value={form.label}
                    onChange={(event) =>
                      onFormChange({ ...form, label: event.currentTarget.value })
                    }
                    autoComplete="off"
                    className="h-9 placeholder:text-muted-foreground/55"
                  />
                </FieldBlock>

                <FieldBlock id="env-hostname" label="Hostname">
                  <Input
                    id="env-hostname"
                    placeholder="192.168.1.100"
                    value={form.hostname}
                    onChange={(event) =>
                      onFormChange({ ...form, hostname: event.currentTarget.value })
                    }
                    autoCapitalize="none"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-9 font-mono text-[13px] placeholder:text-muted-foreground/55"
                  />
                </FieldBlock>

                <FieldBlock
                  id="env-source"
                  label={SOURCE_HOST_MIRAVO_LABEL}
                  labelAdornment={
                    <Tooltip>
                      <TooltipTrigger
                        type="button"
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded-[var(--miravo-radius-tight)] text-muted-foreground hover:bg-muted hover:text-foreground"
                        aria-label={`About ${SOURCE_HOST_MIRAVO_LABEL}`}
                      >
                        <CircleHelpIcon className="size-3" aria-hidden />
                      </TooltipTrigger>
                      <TooltipContent side="top" align="start" className="max-w-xs text-left">
                        {SOURCE_HOST_MIRAVO_DESCRIPTION}
                      </TooltipContent>
                    </Tooltip>
                  }
                >
                  <Input
                    id="env-source"
                    placeholder="host.docker.internal"
                    value={form.sourceHostname}
                    onChange={(event) =>
                      onFormChange({ ...form, sourceHostname: event.currentTarget.value })
                    }
                    autoCapitalize="none"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-9 font-mono text-[13px] placeholder:text-muted-foreground/55"
                  />
                </FieldBlock>

                <FieldBlock
                  id="env-token"
                  label="API token"
                  labelAdornment={
                    <Tooltip>
                      <TooltipTrigger
                        type="button"
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded-[var(--miravo-radius-tight)] text-muted-foreground hover:bg-muted hover:text-foreground"
                        aria-label="About API token"
                      >
                        <CircleHelpIcon className="size-3" aria-hidden />
                      </TooltipTrigger>
                      <TooltipContent side="top" align="start" className="max-w-xs text-left">
                        {tokenTooltip}
                      </TooltipContent>
                    </Tooltip>
                  }
                >
                  <div className="relative">
                    <Input
                      id="env-token"
                      type={showToken ? "text" : "password"}
                      placeholder={editing ? "••••••••" : "Enter API token"}
                      value={form.apiToken}
                      onChange={(event) =>
                        onFormChange({ ...form, apiToken: event.currentTarget.value })
                      }
                      autoCapitalize="none"
                      autoComplete="off"
                      spellCheck={false}
                      className="h-9 pr-11 font-mono text-[13px] placeholder:text-muted-foreground/55"
                    />
                    <button
                      type="button"
                      onClick={() => onShowTokenChange(!showToken)}
                      aria-label={showToken ? "Hide token" : "Show token"}
                      aria-pressed={showToken}
                      className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-[var(--miravo-radius-stadium-sm)] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      {showToken ? (
                        <EyeOffIcon className="size-3.5" aria-hidden />
                      ) : (
                        <EyeIcon className="size-3.5" aria-hidden />
                      )}
                    </button>
                  </div>
                </FieldBlock>
              </>
            ) : (
              <div className="rounded-[var(--miravo-radius-stadium-sm)] border border-dashed border-border/70 px-4 py-3 text-sm text-muted-foreground">
                {integrationLabel(integrationId)} setup is not available yet. Switch back to Litmus
                Edge to finish target setup now.
              </div>
            )}
          </div>
        </div>

        <span className="sr-only" role="status" aria-live="polite">
          {testing && isCurrentIntegration ? "Checking connection to Litmus Edge…" : ""}
        </span>

        <DialogFooter className="mx-0 mb-0 shrink-0 flex-col gap-2 border-t border-border/60 bg-background px-4 py-3 sm:flex-row sm:justify-end sm:px-5">
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="w-full justify-center sm:mr-auto sm:w-auto"
            disabled={saving || testing || !canTestConnection}
            aria-busy={testing}
            onClick={onTestConnection}
          >
            {testing ? (
              <>
                <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
                Testing connection
              </>
            ) : (
              "Test connection"
            )}
          </Button>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <Button
              variant="outline"
              size="lg"
              className="w-full sm:w-auto"
              onClick={handleClose}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              size="lg"
              className="w-full sm:w-auto"
              onClick={onSave}
              disabled={saving || !isCurrentIntegration}
            >
              {saving ? "Saving..." : editing ? "Save Target" : "Add Target"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { TargetEditorDialog };
