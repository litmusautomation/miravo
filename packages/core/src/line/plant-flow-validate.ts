import type {
  AssetModel,
  MemberDataType,
  MemberDefinition,
  MiravoTemplate,
  PlantStage,
  ValidationIssue,
} from "@miravo/shared";
import { MiravoError, NUMERIC_DATA_TYPES, PARAM_REFERENCE_REGEX } from "@miravo/shared";
import type { CompiledMember } from "../model-compiler.ts";
import { plantStationMemberDefs, stationMemberDefs } from "./members.ts";
import { validateFlow } from "./plant-flow-build.ts";

type Signal = MemberDefinition & Pick<CompiledMember, "defaultValue" | "generator">;

interface StationModelView {
  readonly name: string;
  readonly faults: ReadonlySet<string>;
  readonly defs: ReadonlyMap<string, Signal>;
  readonly parameters: AssetModel["parameters"];
}

function readable(signal: Signal, parameters: AssetModel["parameters"]): boolean {
  if (signal.access === "write") return false;
  if (signal.generator || signal.binding) return true;
  let value = signal.defaultValue;
  if (typeof value === "string") {
    const key = value.match(PARAM_REFERENCE_REGEX)?.[1];
    value = key ? parameters?.[key]?.default : undefined;
  }
  return signal.dataType === "Boolean" ? typeof value === "boolean" : Number.isFinite(value);
}

export function checkFeeder(
  feeder: { asset: string; member: string },
  model: StationModelView | undefined,
): void {
  const signal = model?.defs.get(feeder.member);
  if (
    !signal ||
    !readable(signal, model?.parameters) ||
    (signal.dataType !== "Boolean" && !NUMERIC_DATA_TYPES.has(signal.dataType))
  )
    throw new MiravoError(
      `Invalid feeder '${feeder.asset}.${feeder.member}'.`,
      "Bind power_available to a readable Boolean or numeric member with a default, generator or binding.",
    );
}

export function checkStageInputs(stage: PlantStage, model: StationModelView): void {
  const speed = stage.mode === "hold" ? undefined : stage.speed;
  if (speed) {
    const signal = model.defs.get(speed.member);
    if (!signal || !NUMERIC_DATA_TYPES.has(signal.dataType) || !readable(signal, model.parameters))
      throw new MiravoError(
        `Stage '${stage.id}' takes its speed from '${speed.member}', which is not a readable numeric member of '${model.name}' (${signal?.dataType ?? "missing"}).`,
        `Set speed.member to a numeric member of '${model.name}' that follows its speed command, such as its speed or rate setpoint.`,
      );
  }
  if (stage.mode === "batch" && stage.machining) {
    const member = stage.machining.wear_pct_member;
    const signal = model.defs.get(member);
    if (!signal || !NUMERIC_DATA_TYPES.has(signal.dataType) || !readable(signal, model.parameters))
      throw new MiravoError(
        `Machining stage '${stage.id}' requires a readable numeric member for wear; check '${member}' (${signal?.dataType ?? "missing"}).`,
        `Set wear_pct_member to a readable numeric member of '${model.name}' with a default, generator or binding.`,
      );
  }
  if (stage.mode !== "hold" || !stage.control) return;
  const where = `cure control of hold '${stage.id}' (model '${model.name}')`;
  for (const name of stage.control.faults)
    if (!model.faults.has(name))
      throw new MiravoError(
        `${where} watches fault '${name}', which the model does not define.`,
        `Use one of: ${[...model.faults].join(", ") || "(the model has no faults)"}.`,
      );
  const member = stage.control.member;
  if (member === undefined) return;
  const type: MemberDataType | undefined = model.defs.get(member)?.dataType;
  if (type === undefined)
    throw new MiravoError(
      `${where} watches member '${member}', which the model does not define.`,
      "Name a Boolean or numeric alarm member of the room's model.",
    );
  if (type !== "Boolean" && !NUMERIC_DATA_TYPES.has(type))
    throw new MiravoError(
      `${where} watches member '${member}', a ${type}, which cannot read as an alarm.`,
      "Name a Boolean or numeric alarm member of the room's model.",
    );
}

function viewOf(model: AssetModel): StationModelView {
  return {
    name: model.model.name,
    parameters: model.parameters,
    faults: new Set((model.faults ?? []).map((f) => f.name)),
    defs: new Map(
      Object.entries(model.members).map(([name, member]) => [
        name,
        {
          kind: member.kind,
          dataType: member.data_type,
          access: member.access,
          unit: member.unit,
          euRange: undefined,
          defaultValue: member.default,
          generator: member.kind === "variable" ? member.generator : undefined,
          binding: member.kind === "variable" ? member.binding : undefined,
        },
      ]),
    ),
  };
}

function asIssue(error: unknown): ValidationIssue {
  if (error instanceof MiravoError)
    return { severity: "error", message: error.message, fix: error.fix };
  throw error;
}

/**
 * The checks a plant flow gets at startup, run on the parsed models: routes and release order,
 * seeds that fit, cure control that names real faults and alarms, and station models that do not
 * already declare a member the engine injects.
 */
export function validateTemplateFlows(
  template: MiravoTemplate,
  models: ReadonlyMap<string, AssetModel>,
  templatePath: string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const modelOf = new Map<string, string>();
  for (const area of template.areas)
    for (const line of area.lines)
      for (const asset of line.assets) if (asset.id) modelOf.set(asset.id, asset.model);
  const check = (run: () => void): void => {
    try {
      run();
    } catch (error) {
      const issue = asIssue(error);
      issues.push({ ...issue, message: `Template "${templatePath}": ${issue.message}` });
    }
  };
  const stationModel = (id: string): StationModelView | undefined => {
    const model = models.get(modelOf.get(id) ?? "");
    return model && viewOf(model);
  };
  for (const flow of template.flows ?? []) {
    check(() => validateFlow(flow));
    const feeder = flow.power_available;
    if (feeder) check(() => checkFeeder(feeder, stationModel(feeder.asset)));
    for (const stage of flow.stages)
      for (const id of stage.stations) {
        const model = stationModel(id);
        if (!model) continue;
        check(() => checkStageInputs(stage, model));
        check(() => plantStationMemberDefs(model.defs, stage, !!flow.serials));
      }
  }
  for (const area of template.areas)
    for (const line of area.lines)
      for (const station of line.flow?.stations ?? []) {
        const model = stationModel(station.asset);
        if (model) check(() => stationMemberDefs(model.defs));
      }
  return issues;
}
