export type { ModbusAdapterBus, ModbusWriteTarget } from "./adapter.ts";
export { ModbusAdapter } from "./adapter.ts";
export type {
  RegisterAllocationState,
  RegisterAsset,
  RegisterBlock,
} from "./register-allocator.ts";
export { allocateRegisterBlocks } from "./register-allocator.ts";
export type { RegisterEntry, RegisterMap } from "./register-map.ts";
export { buildRegisterMap } from "./register-map.ts";
export type { ModbusEncoding, RegisterTypeInfo } from "./type-mapper.ts";
export { dataTypeToModbus, readFromBuffer, writeToBuffer } from "./type-mapper.ts";
