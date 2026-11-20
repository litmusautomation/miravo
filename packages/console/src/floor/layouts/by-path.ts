import type { Resolution, ResolveInput } from "./layout";

export type PathRole<Role extends string> = readonly [
  role: Role,
  model: string,
  area: string,
  line: string,
  nth: number,
];

export function resolveByPath<Role extends string>(
  roles: readonly PathRole<Role>[],
  { template, assets }: ResolveInput,
): Resolution<Record<Role, string>> {
  const owned = new Set(template.assetIds);
  const mine = assets.filter((a) => owned.has(a.id));
  const drawn = new Map<string, number>();
  for (const [, model, area, line] of roles) {
    const key = `${model}|${area}|${line}`;
    drawn.set(key, (drawn.get(key) ?? 0) + 1);
  }
  const ids = {} as Record<Role, string>;
  for (const [role, model, area, line, nth] of roles) {
    const matches = mine
      .filter((a) => a.model === model && a.browsePath?.[2] === area && a.browsePath?.[3] === line)
      .map((a) => a.id)
      .sort();
    const id = matches[nth];
    if (!id || matches.length !== drawn.get(`${model}|${area}|${line}`))
      return { status: "mismatch" };
    ids[role] = id;
  }
  return { status: "ready", ids };
}
