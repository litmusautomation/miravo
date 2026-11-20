/**
 * Ownership marker for Miravo-managed LE resources.
 *
 * One key, `miravo`, holds `<miravoId>:<templateId>` on DT models and
 * `<miravoId>:<templateId>:<assetId>` on DeviceHub devices and DT instances. `uns_path` rides along
 * for area/line filters. Devices carry both as metadata items, DT models and instances as static
 * attributes. A resource without a parseable `miravo` value is not Miravo's.
 */

import { type MiravoTemplate, resolveNamespaceValues } from "@miravo/shared";
import type { LEDevice, LEItem, LEItemOutput } from "./le-devicehub.ts";

/**
 * Template marker for assets applied on their own, outside any template. Starts with `@`, which
 * `templateIdFor` never emits (ids hold only letters, digits, '-' and '_'), so no template collides.
 */
export const STANDALONE_TEMPLATE_ID = "@standalone";

export const MIRAVO_MARKER_KEY = "miravo";
export const UNS_PATH_KEY = "uns_path";

/** Who applied a resource: the Miravo instance, and the template (plus asset, below a model). */
export interface MarkerOwner {
  readonly miravoId: string;
  readonly templateId: string;
  readonly assetId?: string | undefined;
}

interface ResourceMarkers extends MarkerOwner {
  readonly unsPath: string;
}

export function encodeMarkerOwner(owner: MarkerOwner): string {
  const parts = [owner.miravoId, owner.templateId];
  if (owner.assetId !== undefined) parts.push(owner.assetId);
  return parts.join(":");
}

function decodeMarkerOwner(value: string | undefined): MarkerOwner | undefined {
  const [miravoId, templateId, assetId, ...rest] = value?.split(":") ?? [];
  if (!miravoId || !templateId || assetId === "" || rest.length > 0) return undefined;
  return { miravoId, templateId, ...(assetId !== undefined ? { assetId } : {}) };
}

function parseMarkers(values: ReadonlyMap<string, string>): ResourceMarkers | undefined {
  const owner = decodeMarkerOwner(values.get(MIRAVO_MARKER_KEY));
  if (!owner) return undefined;
  return { ...owner, unsPath: values.get(UNS_PATH_KEY) ?? "" };
}

function encodeMarkers(data: ResourceMarkers): LEItem[] {
  return [
    { Key: MIRAVO_MARKER_KEY, Value: encodeMarkerOwner(data) },
    { Key: UNS_PATH_KEY, Value: data.unsPath },
  ];
}

interface DeviceMarkerData extends ResourceMarkers {
  readonly assetId: string;
}

export function encodeDeviceMarkers(data: DeviceMarkerData): LEItem[] {
  return encodeMarkers(data);
}

export function parseDeviceMarkers(
  metadata: readonly LEItemOutput[],
): DeviceMarkerData | undefined {
  const markers = parseMarkers(new Map(metadata.map((m) => [m.Name, m.Value])));
  if (markers?.assetId === undefined) return undefined;
  return { ...markers, assetId: markers.assetId };
}

/** Templates and standalone assets whose devices on one target carry this instance's marker. */
export function deployedOnTarget(
  devices: readonly LEDevice[],
  miravoId: string,
): { readonly templateIds: string[]; readonly assetIds: string[] } {
  const templateIds = new Set<string>();
  const assetIds = new Set<string>();
  for (const device of devices) {
    const markers = parseDeviceMarkers(device.MetaData);
    if (markers?.miravoId !== miravoId) continue;
    if (markers.templateId === STANDALONE_TEMPLATE_ID) assetIds.add(markers.assetId);
    else templateIds.add(markers.templateId);
  }
  return { templateIds: [...templateIds].sort(), assetIds: [...assetIds].sort() };
}

// --- DT static attribute markers ---

export function encodeDTInstanceMarkers(data: DeviceMarkerData): LEItem[] {
  return encodeMarkers(data);
}

// Env-slot KVs for the live-apply path. Returns [] when the template has no
// namespace — model never emits env placeholders in that case, so there's
// nothing to override.
export function encodeDTInstanceEnvSlots(
  template: MiravoTemplate | undefined,
  scope: { readonly areaName: string; readonly lineName: string; readonly assetId: string },
): { Key: string; Value: string }[] {
  if (!template?.namespace) return [];
  if (!scope.areaName || !scope.lineName || !scope.assetId) return [];
  return resolveNamespaceValues(template, scope).map((v) => ({ Key: v.key, Value: v.value }));
}

/** Markers of a DT model (no asset) or instance; an instance still holds its model's until apply writes its own. */
export function parseDTMarkers(
  attrs: readonly { Key: string; Value: string }[],
): ResourceMarkers | undefined {
  return parseMarkers(new Map(attrs.map((a) => [a.Key, a.Value])));
}
