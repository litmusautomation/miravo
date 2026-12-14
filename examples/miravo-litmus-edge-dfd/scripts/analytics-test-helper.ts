import { Script } from "node:vm";

export const { analytics2 } = await Bun.file(
  `${import.meta.dir}/../le-setup/le-template.json`,
).json();
export const start = Date.UTC(2026, 11, 13, 22);
export type Fields = Record<string, unknown>;

export function processor(name: string) {
  const p = analytics2.Processors.find((item: { Name: string }) => item.Name === name);
  const script = new Script(p.Config.settings.script, { filename: name });
  const state = new Map<string, string>();
  return (ms: number, asset: string, measurements: Fields, extra: Fields = {}, receipt = ms) => {
    const result: Fields = {};
    const key = asset || "detector";
    script.runInNewContext(
      {
        result,
        Date: { now: () => start + receipt },
        values: { [key]: { metadata: { asset }, measurements, timestamp: start + ms, ...extra } },
        inputProcessors: () => [key],
        variableGet: (k: string) => state.get(k),
        variableSet: (k: string, v: string) => state.set(k, v),
      },
      { timeout: 100 },
    );
    return result;
  };
}
