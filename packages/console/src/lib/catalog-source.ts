const SOURCE_LABELS: Record<string, string> = {
  builtin: "Built-in",
  personal: "Personal",
  community: "Community",
};

const BUILTIN_SOURCE_BADGE_CLASS = "border-border/60 bg-muted/40 text-muted-foreground";

const SOURCE_BADGE_CLASSES: Record<string, string> = {
  builtin: BUILTIN_SOURCE_BADGE_CLASS,
  personal: "border-primary/40 bg-primary/10 text-primary",
  community: "border-accent/40 bg-accent/10 text-accent",
};

function normalizeSource(source: string): string {
  return source === "cwd" || source === "namespace" ? "personal" : source;
}

function getSourceLabel(source: string): string {
  return SOURCE_LABELS[normalizeSource(source)] ?? source;
}

function getSourceBadgeClass(source: string): string {
  return SOURCE_BADGE_CLASSES[normalizeSource(source)] ?? BUILTIN_SOURCE_BADGE_CLASS;
}

export { getSourceBadgeClass, getSourceLabel, normalizeSource };
