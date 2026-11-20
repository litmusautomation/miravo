import { describe, expect, test } from "bun:test";
import type { ApplyConfirmResult } from "../src/components/apply-confirm-options";
import {
  buildApplyRequest,
  buildCleanupRequest,
  type IntegrationSubject,
} from "../src/lib/integration-apply-requests";

const confirmResult: ApplyConfirmResult = {
  scope: ["devices", "models", "assets"],
  ifUnmanaged: "skip",
};
const template: IntegrationSubject = { kind: "template", templateId: "smart-factory" };
const asset: IntegrationSubject = { kind: "asset", assetId: "pump-001", protocol: "modbus" };

describe("integration request builders", () => {
  test("template apply names the running template and nothing else", () => {
    expect(
      buildApplyRequest({ targetId: "target-1", subject: template, result: confirmResult }),
    ).toEqual({
      targetId: "target-1",
      templateId: "smart-factory",
      scope: ["devices", "models", "assets"],
      ifUnmanaged: "skip",
      exposedPorts: undefined,
    });
  });

  test("standalone asset apply carries the chosen protocol", () => {
    const request = buildApplyRequest({
      targetId: "target-1",
      subject: asset,
      result: confirmResult,
    });
    expect(request).toMatchObject({
      targetId: "target-1",
      assetId: "pump-001",
      protocol: "modbus",
    });
    expect("templateId" in request).toBe(false);
  });

  test("cleanup is scoped to the template or to the asset", () => {
    const forTemplate = buildCleanupRequest({
      targetId: "target-1",
      subject: template,
      result: confirmResult,
    });
    expect(forTemplate).toEqual({
      targetId: "target-1",
      templateId: "smart-factory",
      scope: ["devices", "models", "assets"],
    });

    const forAsset = buildCleanupRequest({
      targetId: "target-1",
      subject: asset,
      result: confirmResult,
    });
    expect(forAsset).toEqual({
      targetId: "target-1",
      assetId: "pump-001",
      scope: ["devices", "models", "assets"],
    });
  });
});
