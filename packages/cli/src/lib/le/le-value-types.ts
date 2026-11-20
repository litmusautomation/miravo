/** OPC UA: map Miravo data types to LE OPC UA Client Advanced value types. */
export const OPCUA_VALUE_TYPE: Readonly<Record<string, string>> = {
  Boolean: "bool",
  Int32: "int32",
  UInt16: "uint16",
  UInt32: "uint32",
  Float: "float32",
  Double: "float64",
  String: "string",
};

/** Modbus: map Miravo register encodings to LE Modbus TCP value types. */
export const MODBUS_VALUE_TYPE: Readonly<Record<string, string>> = {
  float32: "float32",
  int32: "int32",
  uint32: "uint32",
  uint16: "word",
  boolean: "word",
};

/** S7: map Miravo data types to LE Siemens S7 DB value types. */
export const S7_VALUE_TYPE: Readonly<Record<string, string>> = {
  Boolean: "bool",
  Int32: "dint",
  UInt16: "uint",
  UInt32: "udint",
  Float: "real",
  Double: "lreal",
  String: "string",
};
