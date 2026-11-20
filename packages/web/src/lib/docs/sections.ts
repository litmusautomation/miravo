type DocsSectionKey = "start" | "core" | "console" | "cli" | "openapi";

interface DocsSectionMeta {
  description: string;
  iconKey: string;
  key: DocsSectionKey;
  title: string;
}

const docsSections: Record<DocsSectionKey, DocsSectionMeta> = {
  start: {
    description: "Install Miravo, start a factory, and connect your system in seconds.",
    iconKey: "Rocket",
    key: "start",
    title: "Get Started",
  },
  core: {
    description: "Concepts, asset models, templates, generators, lifecycle.",
    iconKey: "Boxes",
    key: "core",
    title: "Miravo Core",
  },
  console: {
    description: "Tour the Console, run tasks, and troubleshoot visually.",
    iconKey: "PanelsTopLeft",
    key: "console",
    title: "Miravo Console",
  },
  cli: {
    description: "Full CLI reference, Docker, environment variables, and automation.",
    iconKey: "Terminal",
    key: "cli",
    title: "Miravo CLI",
  },
  openapi: {
    description: "Admin API reference and generated OpenAPI pages.",
    iconKey: "Code",
    key: "openapi",
    title: "Miravo OpenAPI",
  },
};

export function getDocsSection(path: string | undefined): DocsSectionKey {
  if (!path) return "start";
  const segments = path.split("/").filter(Boolean);
  for (const seg of segments) {
    if (seg in docsSections) return seg as DocsSectionKey;
  }
  return "start";
}

export function getDocsSectionColorVar(key: DocsSectionKey): string {
  return `var(--${key}-color, var(--color-fd-foreground))`;
}
