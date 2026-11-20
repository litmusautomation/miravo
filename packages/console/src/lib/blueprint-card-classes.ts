const NEUTRAL_OUTLINE_BORDER_CLASSES =
  "group relative border border-solid border-border transition-colors hover:border-muted-foreground/25";

const ASSET_HMI_FRAME_BORDER_CLASSES = "group relative border border-solid border-border";

export const BLUEPRINT_PRIMARY_CARD_SHELL = `blueprint-card ${NEUTRAL_OUTLINE_BORDER_CLASSES} overflow-hidden rounded-[var(--miravo-radius-stadium-sm)]`;

export const ASSET_HMI_HEADER_SHELL = `${ASSET_HMI_FRAME_BORDER_CLASSES} w-full min-w-0 overflow-hidden rounded-[var(--miravo-radius-stadium-sm)] bg-transparent`;

export const ASSET_HMI_CARD_SHELL = `${ASSET_HMI_FRAME_BORDER_CLASSES} w-full min-w-0 overflow-hidden rounded-[var(--miravo-radius-stadium-sm)] bg-transparent`;

export const CATALOG_TEMPLATE_CARD_SHELL =
  "blueprint-card catalog-card-frame group relative border border-solid overflow-hidden rounded-[var(--miravo-radius-stadium-sm)]";

export const MODEL_CARD_SHELL = CATALOG_TEMPLATE_CARD_SHELL;

export const BLUEPRINT_INSPECT_BUTTON_CLASS =
  "border-border bg-muted/40 text-primary shadow-none hover:border-muted-foreground/30 hover:bg-muted/60 hover:text-primary focus-visible:border-ring border-border bg-muted/30 hover:border-muted-foreground/35 hover:bg-muted/45 [&_svg]:text-primary";
