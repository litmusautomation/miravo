/**
 * Minimal GraphQL SDL fixtures for the Litmus Edge APIs Miravo calls.
 *
 * They describe only the operations, inputs, and return fields Miravo touches,
 * mirroring the published signatures of Litmus Edge 4.0.x and 4.3.x. The one
 * Digital Twins difference that matters: 4.3 made many input fields non-null
 * (e.g. `DeleteModelRequest.ID: UUID!`), so a nullable `$id: UUID` variable
 * used there fails validation. Update these when Miravo starts using a new
 * operation or field.
 */

const DT_COMMON = `
scalar Any
scalar Empty
scalar UUID
scalar Time

type Model { ID: UUID Name: String! Description: String! Version: Int! }
type Instance {
  ID: UUID
  ModelID: UUID!
  Name: String!
  Topic: String!
  Interval: Int!
  FlatHierarchy: Boolean
  Version: Int!
}
type StaticAttribute { ID: UUID ModelID: UUID InstanceID: UUID Key: String! Value: String! }
scalar DynamicAttributeType
type DynamicAttribute { Name: String! Unit: String! TopicExpression: String AttrDataType: DynamicAttributeType! SkipParentKey: Boolean }
input ListDynamicAttributeRequest { ModelID: UUID InstanceID: UUID }
type Parameter { ID: UUID OwnerID: UUID! Name: String! Value: String! }

input ListInstancesRequest { ModelID: UUID }
input ListStaticAttributeRequest { ModelID: UUID InstanceID: UUID }
input ListParametersRequest { OwnerID: UUID }
input CreateInstanceRequest {
  ModelID: UUID!
  Name: String!
  Topic: String!
  Interval: Int!
  FlatHierarchy: Boolean
}
input SetInstanceStateRequest { InstanceID: UUID! IsEnabled: Boolean! }
input CreateStaticAttributeRequest {
  ID: UUID
  ModelID: UUID
  InstanceID: UUID
  Key: String!
  Value: String!
}
input CreateStaticAttributesRequest { Items: [CreateStaticAttributeRequest!] }
input UpdateStaticAttributeRequest {
  ID: UUID!
  ModelID: UUID
  InstanceID: UUID
  Key: String!
  Value: String!
}
input UpdateStaticAttributesRequest { Items: [UpdateStaticAttributeRequest!] }
input UpdateDynamicAttributesRequest { Items: [Any!] }
input SetParameterRequest { ID: UUID Name: String! Value: String! }
input SetParametersRequest { Items: [SetParameterRequest!] }
input TransactionalInstanceUpdateRequest {
  updateDynamicAttributes: UpdateDynamicAttributesRequest
  updateStaticAttributes: UpdateStaticAttributesRequest
  setParameters: SetParametersRequest
  instanceID: UUID!
}

type Query {
  Healthz: Boolean!
  ListModels: [Model!]!
  ListInstances(input: ListInstancesRequest): [Instance!]!
  ListStaticAttributes(input: ListStaticAttributeRequest!): [StaticAttribute!]!
  ListDynamicAttributes(input: ListDynamicAttributeRequest!): [DynamicAttribute!]!
  ListParameters(input: ListParametersRequest): [Parameter!]!
}
`;

function dtSchema(idType: "UUID" | "UUID!"): string {
  return `${DT_COMMON}
input UpdateInstanceRequest {
  ID: ${idType}
  ModelID: UUID!
  Name: String!
  Topic: String!
  Interval: Int!
  FlatHierarchy: Boolean
}
input DeleteModelRequest { ID: ${idType} }
input DeleteInstanceRequest { ID: ${idType} }

type Mutation {
  ImportModel(input: Any!): Boolean!
  DeleteModel(input: DeleteModelRequest!): Empty
  CreateInstance(input: CreateInstanceRequest!): Instance!
  UpdateInstance(input: UpdateInstanceRequest!): Instance!
  DeleteInstance(input: DeleteInstanceRequest!): Empty
  TransactionalInstanceUpdate(input: TransactionalInstanceUpdateRequest!): Empty
  SetInstanceState(input: SetInstanceStateRequest!): Boolean!
  CreateStaticAttributes(input: CreateStaticAttributesRequest!): [StaticAttribute!]!
  UpdateStaticAttributes(input: UpdateStaticAttributesRequest!): [StaticAttribute!]!
}
`;
}

/** Digital Twins before the non-null input change (LE 4.0.x). */
export const DT_SCHEMA_4_0 = dtSchema("UUID");

/** Digital Twins with non-null request IDs (LE 4.3.x). */
export const DT_SCHEMA_4_3 = dtSchema("UUID!");

/** DeviceHub signatures Miravo uses. Identical across LE 4.0.x and 4.3.x. */
export const DH_SCHEMA = `
scalar UUID
scalar Empty

type Item { Name: String! Value: String! }
type InputProperty { Name: String! }
type Driver { ID: UUID! Name: String! DeviceProperties: [InputProperty!]! }
type DriverGroup { ID: UUID! Name: String! Drivers: [Driver!] }
type Device {
  ID: UUID!
  Name: String!
  DriverID: UUID!
  Properties: [Item!]!
  MetaData: [Item!]!
  Description: String!
}
type Register {
  ID: UUID!
  DeviceID: UUID!
  Name: String!
  TagName: String!
  ValueType: String!
  Properties: [Item!]!
  MetaData: [Item!]!
  Description: String!
}
type ListRegistersResponse { Registers: [Register!] }

input InputItem { Key: String! Value: String! }
input ListDriverGroupRequest { IDs: [UUID!] }
input ListDevicesRequest { IDs: [UUID!] }
input ListRegistersRequest { DeviceID: UUID! Limit: Int }
input CreateDeviceRequest {
  DriverID: UUID!
  Name: String!
  Properties: [InputItem!]!
  Description: String!
  MetaData: [InputItem!]
  AliasTopics: Boolean!
}
input UpdateDeviceRequest {
  ID: UUID
  Name: String!
  Properties: [InputItem!]!
  Description: String!
  MetaData: [InputItem!]
  AliasTopics: Boolean!
}
input CreateRegisterRequest {
  Name: String!
  DeviceID: UUID!
  TagName: String!
  ValueType: String!
  Properties: [InputItem!]!
  MetaData: [InputItem!]
  Description: String!
  PublishCoV: Boolean
}
input CreateRegistersRequest { Registers: [CreateRegisterRequest!]! }
input DeleteDevicesRequest { IDs: [UUID!]! }
input StartDevicesRequest { IDs: [UUID!]! }
input StopDevicesRequest { IDs: [UUID!]! }
input DeleteRegistersRequest { IDs: [UUID!]! }
input DeleteDeviceRegistersRequest { DevID: UUID! }
input DownloadDeviceLogRequest { DevID: UUID! ShowColorFormatting: Boolean }

type Query {
  ListDriverGroups(input: ListDriverGroupRequest!): [DriverGroup!]!
  ListDevices(input: ListDevicesRequest): [Device]
  ListRegisters(input: ListRegistersRequest!): ListRegistersResponse
  DownloadDeviceLog(input: DownloadDeviceLogRequest): String!
}

type Mutation {
  CreateDevice(input: CreateDeviceRequest!): Device!
  UpdateDevice(input: UpdateDeviceRequest!): Device!
  DeleteDevices(input: DeleteDevicesRequest!): Empty
  CreateRegisters(input: CreateRegistersRequest!): [Register!]!
  DeleteRegisters(input: DeleteRegistersRequest!): Empty
  DeleteDeviceRegisters(input: DeleteDeviceRegistersRequest!): Empty
  StartDevices(input: StartDevicesRequest!): Empty
  StopDevices(input: StopDevicesRequest!): Empty
}
`;
