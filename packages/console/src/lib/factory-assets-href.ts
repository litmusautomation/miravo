interface FactoryAssetsFilter {
  readonly model?: string | undefined;
  readonly template?: string | undefined;
  readonly status?: "healthy" | "faulted" | "quarantined" | undefined;
  readonly standalone?: boolean | undefined;
}

function factoryAssetsHref(filter: FactoryAssetsFilter = {}): string {
  const params = new URLSearchParams({ tab: "assets" });
  if (filter.template) params.set("template", filter.template);
  if (filter.standalone) params.set("standalone", "1");
  if (filter.model) params.set("model", filter.model);
  if (filter.status) params.set("status", filter.status);
  return `/?${params.toString()}`;
}

export { factoryAssetsHref };
