const queryKeys = {
  catalog: {
    templates: () => ["catalog", "templates"] as const,
    models: () => ["catalog", "models"] as const,
    templateDetail: (id: string) => ["catalog", "template", id] as const,
    modelSchema: (name: string) => ["catalog", "model-schema", name] as const,
    modelSchemasBatch: (models: string) => ["catalog", "model-schemas-batch", models] as const,
  },
  spawnPreviewAll: ["spawn", "preview"] as const,
  spawnPreview: (model: string, count: number, target: string, scope: string) =>
    ["spawn", "preview", model, count, target, scope] as const,
  events: (type: string, assetId: string) => ["events", type, assetId] as const,
  tags: {
    manifest: (assetCount: number) => ["tags", "manifest", assetCount] as const,
  },
  integrations: {
    targets: () => ["integrations", "targets"] as const,
    operationsList: () => ["integrations", "operations", "list"] as const,
    operationsFactory: () => ["integrations", "operations", "factory"] as const,
    plan: (kind: "apply" | "cleanup", request: string) =>
      ["integrations", "plan", kind, request] as const,
    operationsForTarget: (targetId: string) =>
      ["integrations", "operations", "target", targetId] as const,
    deploymentsForTarget: (targetId: string) =>
      ["integrations", "operations", "deployments", targetId] as const,
    operations: () => ["integrations", "operations"] as const,
  },
  assets: {
    all: () => ["assets"] as const,
    detail: (id: string) => ["assets", id] as const,
  },
  floor: {
    state: () => ["floor", "state"] as const,
    detroitPresenter: () => ["detroit-presenter"] as const,
  },
} as const;

export { queryKeys };
