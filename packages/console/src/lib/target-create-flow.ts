import type { LETarget } from "@/lib/integration-api";

function upsertTargetList(
  targets: readonly LETarget[] | undefined,
  createdTarget: LETarget,
): readonly LETarget[] {
  return [createdTarget, ...(targets?.filter((target) => target.id !== createdTarget.id) ?? [])];
}

interface CreateTargetAndRefreshOptions {
  readonly create: () => Promise<LETarget>;
  readonly onCreated: (target: LETarget) => void;
  readonly refresh: () => Promise<void>;
  readonly onRefreshFailed: (error: unknown) => void;
}

async function createTargetAndRefresh(options: CreateTargetAndRefreshOptions): Promise<void> {
  const target = await options.create();
  options.onCreated(target);

  try {
    await options.refresh();
  } catch (error) {
    options.onRefreshFailed(error);
  }
}

export { createTargetAndRefresh, upsertTargetList };
