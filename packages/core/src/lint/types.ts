import type { AssetModel, MiravoTemplate } from "@miravo/shared";

export interface ParsedTemplateBundle {
  readonly bundleId: string;
  readonly bundleRoot: string;
  readonly entry: { readonly path: string; readonly doc: MiravoTemplate };
  readonly models: ReadonlyArray<{ readonly path: string; readonly doc: AssetModel }>;
}

export interface Diagnostic {
  readonly file: string;
  readonly line?: number | undefined;
  readonly col?: number;
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly category: "correctness" | "realism";
  readonly message: string;
  readonly hint?: string;
}
