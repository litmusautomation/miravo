/**
 * Litmus Edge Digital Twins GraphQL operations.
 */

import type { LEClient, LERequestOptions } from "./le-client.ts";

// --- Types ---

export interface LEModel {
  readonly ID: string;
  readonly Name: string;
  readonly Description: string;
  readonly Version: number;
}

export interface LEInstance {
  readonly ID: string;
  readonly ModelID: string;
  readonly Name: string;
  readonly Topic: string;
  readonly Interval: number;
  readonly FlatHierarchy: boolean | null;
  readonly Version: number;
}

export interface LEDynamicAttribute {
  readonly name: string;
  readonly unit: string;
  readonly topicExpression: string | null;
  readonly dataType: string;
  readonly skipParentKey: boolean | null;
}

interface LEStaticAttribute {
  readonly ID: string;
  readonly ModelID: string | null;
  readonly InstanceID: string | null;
  readonly Key: string;
  readonly Value: string;
}

interface LEParameter {
  readonly ID: string;
  readonly OwnerID: string;
  readonly Name: string;
  readonly Value: string;
}

const LIST_MODELS = `query { ListModels { ID Name Description Version } }`;

const LIST_INSTANCES = `query ListInstances($input: ListInstancesRequest) {
  ListInstances(input: $input) { ID ModelID Name Topic Interval FlatHierarchy Version }
}`;

const LIST_STATIC_ATTRIBUTES = `query ListStaticAttributes($modelId: UUID, $instanceId: UUID) {
  ListStaticAttributes(input: { ModelID: $modelId, InstanceID: $instanceId }) {
    ID ModelID InstanceID Key Value
  }
}`;

const LIST_DYNAMIC_ATTRIBUTES = `query ListDynamicAttributes($modelId: UUID!) {
  ListDynamicAttributes(input: { ModelID: $modelId }) {
    name: Name unit: Unit topicExpression: TopicExpression dataType: AttrDataType skipParentKey: SkipParentKey
  }
}`;

const LIST_PARAMETERS = `query ListParameters($ownerId: UUID) {
  ListParameters(input: { OwnerID: $ownerId }) { ID OwnerID Name Value }
}`;

const IMPORT_MODEL = `mutation ImportModel($input: Any!) {
  ImportModel(input: $input)
}`;

const DELETE_MODEL = `mutation DeleteModel($id: UUID!) {
  DeleteModel(input: { ID: $id })
}`;

const CREATE_INSTANCE = `mutation CreateInstance($input: CreateInstanceRequest!) {
  CreateInstance(input: $input) { ID ModelID Name Topic Interval FlatHierarchy Version }
}`;

const UPDATE_INSTANCE = `mutation UpdateInstance($input: UpdateInstanceRequest!) {
  UpdateInstance(input: $input) { ID ModelID Name Topic Interval FlatHierarchy Version }
}`;

const DELETE_INSTANCE = `mutation DeleteInstance($id: UUID!) {
  DeleteInstance(input: { ID: $id })
}`;

const TRANSACTIONAL_INSTANCE_UPDATE = `mutation TransactionalInstanceUpdate($input: TransactionalInstanceUpdateRequest!) {
  TransactionalInstanceUpdate(input: $input)
}`;

const SET_INSTANCE_STATE = `mutation SetInstanceState($input: SetInstanceStateRequest!) {
  SetInstanceState(input: $input)
}`;

const CREATE_STATIC_ATTRIBUTES = `mutation CreateStaticAttributes($input: CreateStaticAttributesRequest!) {
  CreateStaticAttributes(input: $input) { ID ModelID InstanceID Key Value }
}`;

const UPDATE_STATIC_ATTRIBUTES = `mutation UpdateStaticAttributes($input: UpdateStaticAttributesRequest!) {
  UpdateStaticAttributes(input: $input) { ID ModelID InstanceID Key Value }
}`;

/** Every GraphQL document sent to DT, for the schema contract test. */
export const DT_OPERATIONS: readonly string[] = [
  LIST_MODELS,
  LIST_INSTANCES,
  LIST_STATIC_ATTRIBUTES,
  LIST_DYNAMIC_ATTRIBUTES,
  LIST_PARAMETERS,
  IMPORT_MODEL,
  DELETE_MODEL,
  CREATE_INSTANCE,
  UPDATE_INSTANCE,
  DELETE_INSTANCE,
  TRANSACTIONAL_INSTANCE_UPDATE,
  SET_INSTANCE_STATE,
  CREATE_STATIC_ATTRIBUTES,
  UPDATE_STATIC_ATTRIBUTES,
];

interface LETransactionalInstanceUpdateInput {
  readonly instanceID: string;
  readonly updateStaticAttributes?: {
    readonly Items: readonly {
      readonly ID: string;
      readonly ModelID?: string | null;
      readonly InstanceID?: string | null;
      readonly Key: string;
      readonly Value: string;
    }[];
  };
  readonly updateDynamicAttributes?: { readonly Items: readonly unknown[] };
  readonly setParameters?: {
    readonly Items: readonly {
      readonly ID?: string;
      readonly Name: string;
      readonly Value: string;
    }[];
  };
}

// --- API ---

export class LEDigitalTwins {
  constructor(private readonly client: LEClient) {}

  private async transactionalInstanceUpdate(
    input: LETransactionalInstanceUpdateInput,
    options: LERequestOptions = {},
  ): Promise<void> {
    await this.client.gql("/digital-twins/v2", TRANSACTIONAL_INSTANCE_UPDATE, { input }, options);
  }

  async listModels(options: LERequestOptions = {}): Promise<readonly LEModel[]> {
    const data = await this.client.gql<{ ListModels: LEModel[] }>(
      "/digital-twins/v2",
      LIST_MODELS,
      undefined,
      options,
    );
    return data.ListModels;
  }

  async listInstances(
    modelId?: string,
    options: LERequestOptions = {},
  ): Promise<readonly LEInstance[]> {
    const data = await this.client.gql<{ ListInstances: LEInstance[] }>(
      "/digital-twins/v2",
      LIST_INSTANCES,
      { input: modelId ? { ModelID: modelId } : {} },
      options,
    );
    return data.ListInstances;
  }

  async listStaticAttributes(
    opts: {
      modelId?: string | undefined;
      instanceId?: string | undefined;
    },
    options: LERequestOptions = {},
  ): Promise<readonly LEStaticAttribute[]> {
    const data = await this.client.gql<{ ListStaticAttributes: LEStaticAttribute[] }>(
      "/digital-twins/v2",
      LIST_STATIC_ATTRIBUTES,
      { modelId: opts.modelId ?? null, instanceId: opts.instanceId ?? null },
      options,
    );
    return data.ListStaticAttributes;
  }

  async listDynamicAttributes(
    modelId: string,
    options: LERequestOptions = {},
  ): Promise<readonly LEDynamicAttribute[]> {
    const data = await this.client.gql<{ ListDynamicAttributes: LEDynamicAttribute[] }>(
      "/digital-twins/v2",
      LIST_DYNAMIC_ATTRIBUTES,
      { modelId },
      options,
    );
    return data.ListDynamicAttributes;
  }

  async listParameters(
    ownerId: string,
    options: LERequestOptions = {},
  ): Promise<readonly LEParameter[]> {
    const data = await this.client.gql<{ ListParameters: LEParameter[] }>(
      "/digital-twins/v2",
      LIST_PARAMETERS,
      { ownerId },
      options,
    );
    return data.ListParameters;
  }

  async importModel(modelJson: unknown, options: LERequestOptions = {}): Promise<boolean> {
    const data = await this.client.gql<{ ImportModel: boolean }>(
      "/digital-twins/v2",
      IMPORT_MODEL,
      { input: modelJson },
      options,
    );
    return data.ImportModel;
  }

  async deleteModel(id: string, options: LERequestOptions = {}): Promise<void> {
    await this.client.gql("/digital-twins/v2", DELETE_MODEL, { id }, options);
  }

  async createInstance(
    input: {
      ModelID: string;
      Name: string;
      Topic: string;
      Interval: number;
      FlatHierarchy?: boolean;
    },
    options: LERequestOptions = {},
  ): Promise<LEInstance> {
    const data = await this.client.gql<{ CreateInstance: LEInstance }>(
      "/digital-twins/v2",
      CREATE_INSTANCE,
      { input },
      options,
    );
    return data.CreateInstance;
  }

  async updateInstance(
    input: {
      ID: string;
      ModelID: string;
      Name: string;
      Topic: string;
      Interval: number;
      FlatHierarchy?: boolean;
    },
    options: LERequestOptions = {},
  ): Promise<LEInstance> {
    const data = await this.client.gql<{ UpdateInstance: LEInstance }>(
      "/digital-twins/v2",
      UPDATE_INSTANCE,
      { input },
      options,
    );
    return data.UpdateInstance;
  }

  async deleteInstance(id: string, options: LERequestOptions = {}): Promise<void> {
    await this.client.gql("/digital-twins/v2", DELETE_INSTANCE, { id }, options);
  }

  async setInstanceParameters(
    instanceId: string,
    params: readonly { Name: string; Value: string }[],
    options: LERequestOptions = {},
  ): Promise<void> {
    // TransactionalInstanceUpdate requires SetParameterRequest.ID to be set.
    // LE auto-creates default parameters when an instance is created, so the
    // lookup is always needed — even for brand-new instances.
    const existing = await this.listParameters(instanceId, options);
    const byName = new Map(existing.map((p) => [p.Name, p]));

    await this.transactionalInstanceUpdate(
      {
        instanceID: instanceId,
        updateStaticAttributes: { Items: [] },
        updateDynamicAttributes: { Items: [] },
        setParameters: {
          Items: params.map((p) => {
            const existingParamId = byName.get(p.Name)?.ID;
            return existingParamId
              ? { ID: existingParamId, Name: p.Name, Value: p.Value }
              : { Name: p.Name, Value: p.Value };
          }),
        },
      },
      options,
    );
  }

  async updateInstanceStaticAttributes(
    instanceId: string,
    attrs: readonly {
      ID: string;
      ModelID?: string | null;
      InstanceID?: string | null;
      Key: string;
      Value: string;
    }[],
    options: LERequestOptions = {},
  ): Promise<void> {
    if (attrs.length === 0) return;
    await this.transactionalInstanceUpdate(
      {
        instanceID: instanceId,
        updateStaticAttributes: { Items: attrs },
        updateDynamicAttributes: { Items: [] },
        setParameters: { Items: [] },
      },
      options,
    );
  }

  async setInstanceState(
    instanceId: string,
    enabled: boolean,
    options: LERequestOptions = {},
  ): Promise<void> {
    await this.client.gql(
      "/digital-twins/v2",
      SET_INSTANCE_STATE,
      {
        input: { InstanceID: instanceId, IsEnabled: enabled },
      },
      options,
    );
  }

  async createStaticAttributes(
    attrs: readonly { ModelID?: string; InstanceID?: string; Key: string; Value: string }[],
    options: LERequestOptions = {},
  ): Promise<readonly LEStaticAttribute[]> {
    if (attrs.length === 0) return [];
    const data = await this.client.gql<{ CreateStaticAttributes: LEStaticAttribute[] }>(
      "/digital-twins/v2",
      CREATE_STATIC_ATTRIBUTES,
      { input: { Items: attrs } },
      options,
    );
    return data.CreateStaticAttributes;
  }

  async updateStaticAttributes(
    attrs: readonly { ID: string; Key: string; Value: string }[],
    options: LERequestOptions = {},
  ): Promise<readonly LEStaticAttribute[]> {
    if (attrs.length === 0) return [];
    const data = await this.client.gql<{ UpdateStaticAttributes: LEStaticAttribute[] }>(
      "/digital-twins/v2",
      UPDATE_STATIC_ATTRIBUTES,
      { input: { Items: attrs } },
      options,
    );
    return data.UpdateStaticAttributes;
  }
}
