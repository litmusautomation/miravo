"use client";

import { useEffect } from "react";

type WebMCPTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
};

type WebMCPNavigator = Navigator & {
  modelContext?: {
    provideContext?: (context: { tools: WebMCPTool[] }) => void | Promise<void>;
  };
};

const tools: WebMCPTool[] = [
  {
    name: "miravo_get_install_command",
    description:
      "Returns the Miravo commands that install and start the first factory on macOS, Linux and Windows, and the setup file a coding agent follows to install Miravo and its skill.",
    inputSchema: { type: "object", properties: {}, required: [] },
    execute: async () => ({
      agentSetup: "https://miravo.litmus.dev/agent-setup.md",
      command:
        "curl -fsSL https://miravo.litmus.dev/install | bash && ~/.miravo/bin/miravo start -t smart-factory",
      windowsCommand:
        'irm https://miravo.litmus.dev/install.ps1 | iex; & "$env:LOCALAPPDATA\\Programs\\miravo\\miravo.exe" start -t smart-factory',
      docs: "https://miravo.litmus.dev/docs",
    }),
  },
  {
    name: "miravo_list_templates",
    description:
      "Lists Miravo's built-in factory templates (smart factory, water treatment, commercial building, backup power, district heating, pharma cleanroom).",
    inputSchema: { type: "object", properties: {}, required: [] },
    execute: async () => ({
      templates: [
        {
          id: "smart-factory",
          name: "Smart factory",
          url: "https://miravo.litmus.dev/docs/templates/smart-factory",
        },
        {
          id: "water-treatment",
          name: "Water treatment",
          url: "https://miravo.litmus.dev/docs/templates/water-treatment",
        },
        {
          id: "commercial-building",
          name: "Commercial building",
          url: "https://miravo.litmus.dev/docs/templates/commercial-building",
        },
        {
          id: "backup-power",
          name: "Backup power",
          url: "https://miravo.litmus.dev/docs/templates/backup-power",
        },
        {
          id: "district-heating",
          name: "District heating",
          url: "https://miravo.litmus.dev/docs/templates/district-heating",
        },
        {
          id: "pharma-cleanroom",
          name: "Pharma cleanroom",
          url: "https://miravo.litmus.dev/docs/templates/pharma-cleanroom",
        },
      ],
    }),
  },
  {
    name: "miravo_get_docs_index",
    description:
      "Returns the Miravo documentation index as URLs for further reading. Use to discover available topics.",
    inputSchema: { type: "object", properties: {}, required: [] },
    execute: async () => ({
      docsIndex: "https://miravo.litmus.dev/llms.txt",
      fullDocs: "https://miravo.litmus.dev/llms-full.txt",
      apiSpec: "https://miravo.litmus.dev/openapi.json",
      skillsIndex: "https://miravo.litmus.dev/.well-known/agent-skills/index.json",
    }),
  },
];

export function WebMCPProvider() {
  useEffect(() => {
    if (typeof navigator === "undefined") return;
    const nav = navigator as WebMCPNavigator;
    const provide = nav.modelContext?.provideContext;
    if (typeof provide !== "function") return;

    try {
      void provide.call(nav.modelContext, { tools });
    } catch {
      // WebMCP runtime missing or rejected registration; static markdown/skills index remains the fallback.
    }
  }, []);

  return null;
}
