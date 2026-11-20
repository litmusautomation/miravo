import { expect, test } from "bun:test";
import {
  discardedNotice,
  extractPersistenceNotices,
  restoredNotice,
} from "./persistence-notice.ts";

const restored = restoredNotice({
  assetCount: 8,
  templateCount: 1,
  adapterCount: 2,
  stateFilePath: "/home/u/.miravo/state/demo.json",
});
const changed = discardedNotice({
  templateId: "plant",
  templatePath: "/work/plant.miravo.yaml",
  reason: "changed",
});
const renamed = discardedNotice({
  templateId: "entry",
  templatePath: "/work/entry.miravo.yaml",
  reason: "changed",
  loadedAs: "plant",
});
const missing = discardedNotice({
  templateId: "lab",
  templatePath: "/work/lab.miravo.yaml",
  reason: "not-found",
});

test("notices name the template and give the real reason", () => {
  expect(restored).toBe(
    "Restored saved state: 8 assets (from /home/u/.miravo/state/demo.json). Start fresh with --fresh.",
  );
  expect(changed).toBe(
    "Saved state discarded for template 'plant': template file changed since it was saved. Loaded fresh.",
  );
  expect(renamed).toBe(
    "Saved state discarded for template 'entry': template id changed to 'plant' since it was saved. Loaded fresh.",
  );
  expect(missing).toBe(
    "Saved state discarded for template 'lab': template file not found at /work/lab.miravo.yaml.",
  );
});

test("notices are recovered from a detached child's pretty and JSON logs", () => {
  const pretty = `info Engine: starting\nEngine: ${restored}\nEngine: ${changed}\nEngine: ${missing}\n`;
  const json = `${JSON.stringify({ level: "info", tag: "engine", message: restored })}\n`;

  expect(extractPersistenceNotices(pretty)).toEqual([restored, changed, missing]);
  expect(extractPersistenceNotices(json)).toEqual([restored]);
  expect(extractPersistenceNotices("Engine: factory started\n")).toEqual([]);
});
