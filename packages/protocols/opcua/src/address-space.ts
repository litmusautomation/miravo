import type { MemberDefinition, MethodDefinition } from "@miravo/shared";
import type {
  INamespace,
  ISessionContext,
  Namespace,
  UAObject,
  UAObjectType,
  UAVariable,
} from "node-opcua-address-space";
import type { StatusCode } from "node-opcua-status-code";
import { StatusCodes } from "node-opcua-status-code";
import { DataType, type Variant } from "node-opcua-variant";
import {
  createMemberVariable,
  guardClientWrites,
  type OPCUAMemberWriter,
} from "./address-space-members.ts";
import {
  decodeInputArguments,
  initialValue,
  type MethodCallback,
  type OPCUAMethodInvoker,
  toArgumentOptions,
  toOutputVariants,
} from "./address-space-methods.ts";
import { accessToAccessLevel, dataTypeToOPCUA } from "./type-mapper.ts";

function qualityToStatusCode(quality: "good" | "bad" | "uncertain"): StatusCode {
  switch (quality) {
    case "good":
      return StatusCodes.Good;
    case "uncertain":
      return StatusCodes.Uncertain;
    case "bad":
      return StatusCodes.Bad;
    default: {
      const _: never = quality;
      void _;
      return StatusCodes.Good;
    }
  }
}

interface AssetInfo {
  readonly instancePath: string;
  readonly folderPaths: readonly string[];
}

class AddressSpaceManager {
  readonly #namespace: Namespace;
  readonly #objectsFolder: UAObject;
  readonly #variables: Map<string, UAVariable> = new Map();
  readonly #folders: Map<string, UAObject> = new Map();
  readonly #folderRefCounts: Map<string, number> = new Map();
  readonly #assets: Map<string, UAObject> = new Map();
  readonly #assetInfo: Map<string, AssetInfo> = new Map();
  readonly #objectTypes: Map<string, UAObjectType> = new Map();
  readonly #memberVariables: Map<string, Map<string, UAVariable>> = new Map();
  readonly #memberMethods: Map<string, Map<string, ReturnType<INamespace["addMethod"]>>> =
    new Map();
  readonly #assetPaths: Map<
    string,
    { readonly browsePath: readonly string[]; readonly instancePath: string }
  > = new Map();
  readonly #methodInvoker: OPCUAMethodInvoker | undefined;
  readonly #memberWriter: OPCUAMemberWriter | undefined;

  constructor(
    namespace: Namespace,
    objectsFolder: UAObject,
    methodInvoker?: OPCUAMethodInvoker,
    memberWriter?: OPCUAMemberWriter,
  ) {
    this.#namespace = namespace;
    this.#objectsFolder = objectsFolder;
    this.#methodInvoker = methodInvoker;
    this.#memberWriter = memberWriter;
  }

  hasObjectType(typeName: string): boolean {
    return this.#objectTypes.has(typeName);
  }

  hasAsset(assetId: string): boolean {
    return this.#memberVariables.has(assetId);
  }

  registerObjectType(typeName: string): UAObjectType {
    const existing = this.#objectTypes.get(typeName);
    if (existing) {
      return existing;
    }

    const typeNode = this.#namespace.addObjectType({
      browseName: typeName,
      nodeId: `s=ObjectType:${typeName}`,
    });

    this.#objectTypes.set(typeName, typeNode);
    return typeNode;
  }

  createTypedAsset(
    assetId: string,
    browsePath: readonly string[],
    assetType: string,
    memberDefs: ReadonlyMap<string, MemberDefinition>,
    methodDefs: ReadonlyMap<string, MethodDefinition>,
  ): number {
    if (this.#memberVariables.has(assetId)) {
      return 0;
    }

    const folderSegments = browsePath.slice(0, -1);
    const parentFolder = this.#getOrCreateFolderHierarchy(folderSegments);
    const assetPath = this.#getAssetPath(assetId, browsePath);

    const folderPaths: string[] = [];
    let pathAcc = "";
    for (const segment of folderSegments) {
      pathAcc = pathAcc.length > 0 ? `${pathAcc}/${segment}` : segment;
      folderPaths.push(pathAcc);
      this.#folderRefCounts.set(pathAcc, (this.#folderRefCounts.get(pathAcc) ?? 0) + 1);
    }

    const objectType = this.registerObjectType(assetType);

    const assetNode = this.#namespace.addObject({
      organizedBy: parentFolder,
      browseName: assetId,
      nodeId: `s=${assetPath}`,
      typeDefinition: objectType,
    });

    this.#assets.set(assetPath, assetNode);

    const memberMap = new Map<string, UAVariable>();
    const methodMap = new Map<string, ReturnType<INamespace["addMethod"]>>();
    let createdCount = 0;

    for (const [memberName, def] of memberDefs) {
      const nodePath = `${assetPath}/${memberName}`;
      const opcuaDataType = dataTypeToOPCUA(def.dataType);
      const isProperty = def.kind === "property";
      const accessLevel = isProperty
        ? accessToAccessLevel("read")
        : accessToAccessLevel(def.access);
      const defaultValue = initialValue(opcuaDataType);

      const variableOptions = {
        [isProperty ? "propertyOf" : "componentOf"]: assetNode,
        browseName: memberName,
        nodeId: `s=${nodePath}`,
        dataType: opcuaDataType,
        accessLevel,
        value: { dataType: opcuaDataType, value: defaultValue },
        description: `${memberName} of ${assetId}`,
      };
      const variable = createMemberVariable(this.#namespace, variableOptions, def);

      if (!isProperty && def.access !== "read") {
        guardClientWrites(variable, this.#memberWriter, assetId, memberName, opcuaDataType);
      }

      memberMap.set(memberName, variable);
      this.#variables.set(nodePath, variable);
      createdCount++;
    }

    this.#memberVariables.set(assetId, memberMap);
    for (const [methodName, definition] of methodDefs) {
      const methodInvoker = this.#methodInvoker;
      const executable = definition.runtime !== undefined && methodInvoker !== undefined;
      const methodNode = this.#namespace.addMethod(assetNode, {
        browseName: methodName,
        nodeId: `s=${assetPath}/${methodName}`,
        executable,
        userExecutable: executable,
        inputArguments: toArgumentOptions(definition.inputArguments),
        outputArguments: toArgumentOptions(definition.outputArguments),
        ...(definition.description ? { description: definition.description } : {}),
      });

      if (executable) {
        methodNode.bindMethod(
          (inputArguments: Variant[], _context: ISessionContext, callback: MethodCallback) => {
            void (async () => {
              try {
                const decodedInputs = decodeInputArguments(
                  definition.inputArguments,
                  inputArguments,
                );
                const result = await methodInvoker.invokeMethod(assetId, methodName, decodedInputs);
                try {
                  if (result.success) {
                    callback(null, {
                      outputArguments: toOutputVariants(definition.outputArguments, result.outputs),
                    });
                    return;
                  }

                  callback(null, {
                    statusCode: StatusCodes.BadInvalidArgument,
                    outputArguments: toOutputVariants(definition.outputArguments, result.outputs),
                  });
                } catch {
                  callback(null, {
                    statusCode: StatusCodes.BadInternalError,
                    outputArguments: toOutputVariants(definition.outputArguments, {}),
                  });
                }
              } catch {
                callback(null, {
                  statusCode: StatusCodes.BadInternalError,
                  outputArguments: toOutputVariants(definition.outputArguments, {}),
                });
              }
            })();
          },
        );
      }

      methodMap.set(methodName, methodNode);
      createdCount++;
    }

    this.#memberMethods.set(assetId, methodMap);
    this.#assetInfo.set(assetId, { instancePath: assetPath, folderPaths });

    return createdCount;
  }

  updateMemberValue(
    assetId: string,
    memberName: string,
    variant: Variant,
    quality?: "good" | "bad" | "uncertain",
    sourceTimestamp?: Date,
  ): boolean {
    const members = this.#memberVariables.get(assetId);
    if (!members) {
      return false;
    }
    const variable = members.get(memberName);
    if (!variable) {
      return false;
    }
    const statusCode = quality ? qualityToStatusCode(quality) : StatusCodes.Good;
    variable.setValueFromSource(variant, statusCode, sourceTimestamp);
    return true;
  }

  removeAssetById(assetId: string): boolean {
    const info = this.#assetInfo.get(assetId);
    if (!info) {
      return false;
    }

    const { instancePath: assetPath } = info;

    const memberMap = this.#memberVariables.get(assetId);
    if (memberMap) {
      for (const [memberName, variable] of memberMap) {
        try {
          this.#namespace.deleteNode(variable);
        } catch {}
        this.#variables.delete(`${assetPath}/${memberName}`);
      }
    }

    const methodMap = this.#memberMethods.get(assetId);
    if (methodMap) {
      for (const methodNode of methodMap.values()) {
        try {
          this.#namespace.deleteNode(methodNode);
        } catch {}
      }
    }

    const assetNode = this.#assets.get(assetPath);
    if (assetNode) {
      try {
        this.#namespace.deleteNode(assetNode);
      } catch {}
      this.#assets.delete(assetPath);
    }

    for (let i = info.folderPaths.length - 1; i >= 0; i--) {
      const folderPath = info.folderPaths[i];
      if (!folderPath) continue;
      const count = (this.#folderRefCounts.get(folderPath) ?? 1) - 1;
      if (count <= 0) {
        this.#folderRefCounts.delete(folderPath);
        const folder = this.#folders.get(folderPath);
        if (folder) {
          try {
            this.#namespace.deleteNode(folder);
          } catch {}
          this.#folders.delete(folderPath);
        }
      } else {
        this.#folderRefCounts.set(folderPath, count);
        break;
      }
    }

    this.#assetInfo.delete(assetId);
    this.#assetPaths.delete(assetId);
    this.#memberVariables.delete(assetId);
    this.#memberMethods.delete(assetId);
    return true;
  }

  get nodeCount(): number {
    return this.#variables.size;
  }

  getTagMap(): ReadonlyArray<{
    readonly nodeId: string;
    readonly browsePath: string;
    readonly memberName: string;
    readonly assetId: string;
    readonly dataType: string;
    readonly access: string;
  }> {
    const tags: Array<{
      readonly nodeId: string;
      readonly browsePath: string;
      readonly memberName: string;
      readonly assetId: string;
      readonly dataType: string;
      readonly access: string;
    }> = [];

    for (const [assetId, memberMap] of this.#memberVariables) {
      const pathInfo = this.#assetPaths.get(assetId);
      const assetPath = pathInfo?.instancePath ?? assetId;

      for (const [memberName, variable] of memberMap) {
        const nodePath = `${assetPath}/${memberName}`;
        const accessLevel = variable.accessLevel;
        const canRead = (accessLevel & 1) !== 0;
        const canWrite = (accessLevel & 2) !== 0;
        let access: string;
        if (canRead && canWrite) access = "readwrite";
        else if (canWrite) access = "write";
        else access = "read";

        const valueDataType = variable.readValue().value?.dataType;
        const dataTypeName =
          typeof valueDataType === "number"
            ? (DataType[valueDataType] ?? String(valueDataType))
            : "Unknown";

        tags.push({
          nodeId: variable.nodeId.toString(),
          browsePath: nodePath,
          memberName,
          assetId: assetId,
          dataType: dataTypeName,
          access,
        });
      }
    }

    return tags;
  }

  #getAssetPath(assetId: string, browsePath: readonly string[]): string {
    const cached = this.#assetPaths.get(assetId);
    if (cached && cached.browsePath === browsePath) {
      return cached.instancePath;
    }

    const assetPath = browsePath.join("/");
    this.#assetPaths.set(assetId, { browsePath, instancePath: assetPath });
    return assetPath;
  }

  #getOrCreateFolderHierarchy(segments: readonly string[]): UAObject {
    let parent: UAObject = this.#objectsFolder;
    let currentPath = "";

    for (const segment of segments) {
      currentPath = currentPath.length > 0 ? `${currentPath}/${segment}` : segment;

      const existing = this.#folders.get(currentPath);
      if (existing) {
        parent = existing;
        continue;
      }

      const folder = this.#namespace.addFolder(parent, {
        browseName: segment,
        nodeId: `s=${currentPath}`,
      });

      this.#folders.set(currentPath, folder);
      parent = folder;
    }

    return parent;
  }
}

export type { OPCUAMemberWriter } from "./address-space-members.ts";
export type { OPCUAMethodInvoker } from "./address-space-methods.ts";
export { AddressSpaceManager };
