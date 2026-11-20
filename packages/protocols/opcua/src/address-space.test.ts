import { describe, expect, test } from "bun:test";
import type { MemberDefinition, MemberWriteResult, MethodDefinition } from "@miravo/shared";
import { StatusCodes } from "node-opcua-status-code";
import { DataType, Variant, VariantArrayType } from "node-opcua-variant";
import { AddressSpaceManager } from "./address-space.ts";

interface MockCallRecord {
  readonly [key: string]: unknown;
}

function createMockObject() {
  return {};
}

function createMockVariable(nodeIdValue: string, namespaceIndex: number, config?: MockCallRecord) {
  const dataType = (config?.["dataType"] as number) ?? 0;
  const accessLevel = (config?.["accessLevel"] as number) ?? 1;
  return {
    setValueFromSource() {},
    storedWrites: [] as unknown[],
    writeValue(
      _context: unknown,
      dataValue: unknown,
      _indexRange: unknown,
      callback: (error: Error | null, statusCode?: unknown) => void,
    ) {
      this.storedWrites.push(dataValue);
      callback(null, StatusCodes.Good);
    },
    browseName: { name: nodeIdValue },
    nodeId: {
      namespace: namespaceIndex,
      value: nodeIdValue,
      toString() {
        return `ns=${namespaceIndex};${nodeIdValue}`;
      },
    },
    dataType: { value: dataType },
    accessLevel,
    readValue() {
      return { value: { dataType } };
    },
  };
}

function createMockNamespace(
  calls: {
    addObject: MockCallRecord[];
    addVariable: MockCallRecord[];
    deleteNode: unknown[];
    addAnalogDataItem?: MockCallRecord[];
  },
  namespaceIndex = 1,
) {
  return {
    addAnalogDataItem(config: MockCallRecord) {
      calls.addAnalogDataItem?.push(config);
      return createMockVariable(String(config["nodeId"] ?? ""), namespaceIndex, config);
    },
    addFolder() {
      return createMockObject();
    },
    addObjectType(config: MockCallRecord) {
      return { browseName: { name: String(config["browseName"] ?? "") } };
    },
    addObject(config: MockCallRecord) {
      calls.addObject.push(config);
      return createMockObject();
    },
    addVariable(config: MockCallRecord) {
      calls.addVariable.push(config);
      return createMockVariable(String(config["nodeId"] ?? ""), namespaceIndex, config);
    },
    addMethod() {
      return { bindMethod() {} };
    },
    deleteNode(node: unknown) {
      calls.deleteNode.push(node);
    },
    index: namespaceIndex,
  };
}

function defaultMemberDefs(): ReadonlyMap<string, MemberDefinition> {
  return new Map([
    [
      "rpm",
      {
        kind: "variable",
        dataType: "Double",
        access: "read",
        unit: "rpm",
        euRange: undefined,
      },
    ],
  ]);
}

function emptyMethodDefs(): ReadonlyMap<string, MethodDefinition> {
  return new Map();
}

describe("AddressSpaceManager", () => {
  test("recreated asset uses the new browsePath after removal", () => {
    const calls = {
      addObject: [] as MockCallRecord[],
      addVariable: [] as MockCallRecord[],
      deleteNode: [] as unknown[],
    };
    const namespace = createMockNamespace(calls);
    const manager = new AddressSpaceManager(namespace as never, createMockObject() as never);

    manager.createTypedAsset(
      "pump-001",
      ["site-a", "pump-001"],
      "pump",
      defaultMemberDefs(),
      emptyMethodDefs(),
    );
    expect(calls.addObject[0]?.["nodeId"]).toBe("s=site-a/pump-001");
    expect(calls.addVariable[0]?.["nodeId"]).toBe("s=site-a/pump-001/rpm");

    expect(manager.removeAssetById("pump-001")).toBe(true);

    manager.createTypedAsset(
      "pump-001",
      ["site-b", "line-2", "pump-001"],
      "pump",
      defaultMemberDefs(),
      emptyMethodDefs(),
    );

    expect(calls.addObject[1]?.["nodeId"]).toBe("s=site-b/line-2/pump-001");
    expect(
      calls.addVariable.filter((c) => c["nodeId"] === "s=site-b/line-2/pump-001/rpm"),
    ).toHaveLength(1);
  });

  test("getTagMap returns all member variables with correct metadata", () => {
    const calls = {
      addObject: [] as MockCallRecord[],
      addVariable: [] as MockCallRecord[],
      deleteNode: [] as unknown[],
    };
    const namespace = createMockNamespace(calls);
    const manager = new AddressSpaceManager(namespace as never, createMockObject() as never);

    const memberDefs: ReadonlyMap<string, MemberDefinition> = new Map([
      [
        "rpm",
        {
          kind: "variable",
          dataType: "Double",
          access: "read",
          unit: "rpm",
          euRange: undefined,
        },
      ],
      [
        "temperature",
        {
          kind: "variable",
          dataType: "Float",
          access: "readwrite",
          unit: "degC",
          euRange: [0, 200] as const,
        },
      ],
    ]);

    manager.createTypedAsset(
      "pump-001",
      ["site-a", "line-1", "pump-001"],
      "pump",
      memberDefs,
      emptyMethodDefs(),
    );

    const tags = manager.getTagMap();
    expect(tags).toHaveLength(2);

    const rpmTag = tags.find((s) => s.memberName === "rpm");
    expect(rpmTag).toBeDefined();
    expect(rpmTag?.nodeId).toBe("ns=1;s=site-a/line-1/pump-001/rpm");
    expect(rpmTag?.browsePath).toBe("site-a/line-1/pump-001/rpm");
    expect(rpmTag?.assetId).toBe("pump-001");
    expect(rpmTag?.access).toBe("read");

    const tempTag = tags.find((s) => s.memberName === "temperature");
    expect(tempTag).toBeDefined();
    expect(tempTag?.nodeId).toBe("ns=1;s=site-a/line-1/pump-001/temperature");
    expect(tempTag?.access).toBe("readwrite");
  });

  test("getTagMap returns actual variable NodeIds", () => {
    const calls = {
      addObject: [] as MockCallRecord[],
      addVariable: [] as MockCallRecord[],
      deleteNode: [] as unknown[],
    };
    const namespace = createMockNamespace(calls, 3);
    const manager = new AddressSpaceManager(namespace as never, createMockObject() as never);

    manager.createTypedAsset(
      "pump-001",
      ["site-a", "line-1", "pump-001"],
      "pump",
      defaultMemberDefs(),
      emptyMethodDefs(),
    );

    expect(manager.getTagMap()[0]?.nodeId).toBe("ns=3;s=site-a/line-1/pump-001/rpm");
  });

  test("getTagMap returns empty array when no assets exist", () => {
    const calls = {
      addObject: [] as MockCallRecord[],
      addVariable: [] as MockCallRecord[],
      deleteNode: [] as unknown[],
    };
    const namespace = createMockNamespace(calls);
    const manager = new AddressSpaceManager(namespace as never, createMockObject() as never);

    const tags = manager.getTagMap();
    expect(tags).toHaveLength(0);
  });

  describe("EngineeringUnits / EURange", () => {
    function setup(memberDefs: ReadonlyMap<string, MemberDefinition>) {
      const calls = {
        addObject: [] as MockCallRecord[],
        addVariable: [] as MockCallRecord[],
        deleteNode: [] as unknown[],
        addAnalogDataItem: [] as MockCallRecord[],
      };
      const manager = new AddressSpaceManager(
        createMockNamespace(calls) as never,
        createMockObject() as never,
      );
      manager.createTypedAsset(
        "pump-001",
        ["site", "pump-001"],
        "pump",
        memberDefs,
        emptyMethodDefs(),
      );
      return calls;
    }

    function euProperties(calls: { addVariable: MockCallRecord[] }) {
      return calls.addVariable.filter(
        (c) => (c["browseName"] as { name?: string } | undefined)?.name === "EngineeringUnits",
      );
    }

    test("numeric member with eu_range becomes an AnalogItem with EURange and EngineeringUnits", () => {
      const calls = setup(
        new Map([
          [
            "temperature",
            {
              kind: "variable",
              dataType: "Float",
              access: "read",
              unit: "degC",
              euRange: [0, 200],
            },
          ],
        ]),
      );

      expect(calls.addAnalogDataItem).toHaveLength(1);
      const analog = calls.addAnalogDataItem[0];
      expect(analog?.["browseName"]).toBe("temperature");
      expect(analog?.["nodeId"]).toBe("s=site/pump-001/temperature");
      expect(analog?.["engineeringUnitsRange"]).toEqual({ low: 0, high: 200 });
      const units = analog?.["engineeringUnits"] as { displayName: { text: string } };
      expect(units.displayName.text).toBe("degC");
    });

    test("eu_range without unit omits EngineeringUnits", () => {
      const calls = setup(
        new Map([
          [
            "level",
            {
              kind: "variable",
              dataType: "Double",
              access: "read",
              unit: undefined,
              euRange: [0, 5],
            },
          ],
        ]),
      );

      expect(calls.addAnalogDataItem[0]?.["engineeringUnitsRange"]).toEqual({ low: 0, high: 5 });
      expect(calls.addAnalogDataItem[0]?.["engineeringUnits"]).toBeUndefined();
    });

    test("unit without eu_range stays a plain variable with an EngineeringUnits property", () => {
      const calls = setup(defaultMemberDefs());

      expect(calls.addAnalogDataItem).toHaveLength(0);
      const props = euProperties(calls);
      expect(props).toHaveLength(1);
      const variant = props[0]?.["value"] as Variant | undefined;
      const value = variant?.value as { displayName: { text: string } } | undefined;
      expect(value?.displayName.text).toBe("rpm");
    });

    test("unknown unit falls back to a displayName-only EUInformation", () => {
      const calls = setup(
        new Map([
          [
            "flux",
            {
              kind: "variable",
              dataType: "Double",
              access: "read",
              unit: "zorp",
              euRange: undefined,
            },
          ],
        ]),
      );

      const variant = euProperties(calls)[0]?.["value"] as Variant | undefined;
      const value = variant?.value as { unitId: number; displayName: { text: string } } | undefined;
      expect(value?.displayName.text).toBe("zorp");
      expect(value?.unitId).toBe(0);
    });

    test("Boolean and String members never get units or ranges", () => {
      const calls = setup(
        new Map([
          [
            "running",
            { kind: "variable", dataType: "Boolean", access: "read", unit: "x", euRange: [0, 1] },
          ],
          [
            "label",
            { kind: "property", dataType: "String", access: "read", unit: "y", euRange: undefined },
          ],
        ]),
      );

      expect(calls.addAnalogDataItem).toHaveLength(0);
      expect(euProperties(calls)).toHaveLength(0);
    });
  });

  describe("client writes", () => {
    type WriteFn = (
      context: unknown,
      dataValue: { value: Variant },
      indexRange: unknown,
      callback: (error: Error | null, statusCode?: unknown) => void,
    ) => void;

    function setup(writer: (member: string, value: unknown) => MemberWriteResult) {
      const writes: Array<{ assetId: string; member: string; value: unknown }> = [];
      const calls = {
        addObject: [] as MockCallRecord[],
        addVariable: [] as MockCallRecord[],
        deleteNode: [] as unknown[],
      };
      const variables = new Map<string, ReturnType<typeof createMockVariable>>();
      const namespace = createMockNamespace(calls);
      const addVariable = namespace.addVariable.bind(namespace);
      namespace.addVariable = (config: MockCallRecord) => {
        const variable = addVariable(config);
        variables.set(String(config["browseName"]), variable);
        return variable;
      };
      const manager = new AddressSpaceManager(
        namespace as never,
        createMockObject() as never,
        undefined,
        {
          writeMember(assetId, member, value) {
            writes.push({ assetId, member, value });
            return writer(member, value);
          },
        },
      );
      manager.createTypedAsset(
        "pump-001",
        ["site", "pump-001"],
        "pump",
        new Map<string, MemberDefinition>([
          [
            "setpoint",
            {
              kind: "variable",
              dataType: "Double",
              access: "readwrite",
              unit: undefined,
              euRange: undefined,
            },
          ],
          [
            "pressure",
            {
              kind: "variable",
              dataType: "Double",
              access: "read",
              unit: undefined,
              euRange: undefined,
            },
          ],
        ]),
        emptyMethodDefs(),
      );

      const write = (member: string, variant: Variant): Promise<unknown> =>
        new Promise((resolve) => {
          const variable = variables.get(member);
          if (!variable) throw new Error(`Missing writable variable ${member}`);
          (variable.writeValue as unknown as WriteFn).call(
            variable,
            {},
            { value: variant },
            null,
            (_error, statusCode) => resolve(statusCode),
          );
        });
      return { writes, variables, write };
    }

    const double = (value: number) => new Variant({ dataType: DataType.Double, value });

    test("accepted write reaches the engine and is then stored by node-opcua", async () => {
      const { writes, variables, write } = setup(() => ({ success: true }));

      expect(await write("setpoint", double(7.5))).toBe(StatusCodes.Good);
      expect(writes).toEqual([{ assetId: "pump-001", member: "setpoint", value: 7.5 }]);
      expect(variables.get("setpoint")?.storedWrites).toHaveLength(1);
    });

    test.each([
      ["type-mismatch", StatusCodes.BadTypeMismatch],
      ["out-of-range", StatusCodes.BadOutOfRange],
      ["not-writable", StatusCodes.BadNotWritable],
    ] as const)(
      "engine rejection '%s' maps to its OPC UA status and stores nothing",
      async (reason, status) => {
        const { variables, write } = setup(() => ({
          success: false,
          reason,
          message: "rejected",
          fix: "fix it",
        }));

        expect(await write("setpoint", double(1e9))).toBe(status);
        expect(variables.get("setpoint")?.storedWrites).toHaveLength(0);
      },
    );

    test("wrong variant data type is BadTypeMismatch without touching the engine", async () => {
      const { writes, write } = setup(() => ({ success: true }));

      const status = await write(
        "setpoint",
        new Variant({ dataType: DataType.String, value: "x" }),
      );
      const arrayStatus = await write(
        "setpoint",
        new Variant({
          dataType: DataType.Double,
          arrayType: VariantArrayType.Array,
          value: [1, 2],
        }),
      );

      expect(status).toBe(StatusCodes.BadTypeMismatch);
      expect(arrayStatus).toBe(StatusCodes.BadTypeMismatch);
      expect(writes).toHaveLength(0);
    });

    test("read-only members keep node-opcua's own BadNotWritable handling", async () => {
      const { writes, write } = setup(() => ({ success: true }));

      await write("pressure", double(1));
      expect(writes).toHaveLength(0);
    });
  });
});
