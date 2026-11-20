export function artifactRange(bytes: Buffer, offset: number, length: number): Buffer {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset > bytes.length - length
  ) {
    throw new Error("Truncated or invalid native artifact.");
  }
  return bytes.subarray(offset, offset + length);
}

export function elfRequirements(bytes: Buffer): { dependencies: string[]; versions: string[] } {
  const header = artifactRange(bytes, 0, 64);
  const tableOffset = Number(header.readBigUInt64LE(32));
  const entrySize = header.readUInt16LE(54);
  const count = header.readUInt16LE(56);
  if (entrySize < 56) throw new Error("Invalid ELF program headers.");
  artifactRange(bytes, tableOffset, entrySize * count);
  const loads: Array<{ offset: number; address: number; size: number }> = [];
  let dynamic: Buffer | undefined;
  for (let index = 0; index < count; index++) {
    const entry = artifactRange(bytes, tableOffset + index * entrySize, 56);
    const type = entry.readUInt32LE(0);
    if (type !== 1 && type !== 2) continue;
    const offset = Number(entry.readBigUInt64LE(8));
    const size = Number(entry.readBigUInt64LE(32));
    artifactRange(bytes, offset, size);
    if (type === 2) dynamic = artifactRange(bytes, offset, size);
    else loads.push({ offset, address: Number(entry.readBigUInt64LE(16)), size });
  }
  if (!dynamic) throw new Error("Missing ELF dynamic section.");
  const needed: number[] = [];
  let stringAddress: number | undefined;
  let stringSize: number | undefined;
  let versionAddress: number | undefined;
  let versionCount = 0;
  for (let offset = 0; offset + 16 <= dynamic.length; offset += 16) {
    const tag = dynamic.readBigUInt64LE(offset);
    if (tag === 0n) break;
    if (tag === 1n) needed.push(Number(dynamic.readBigUInt64LE(offset + 8)));
    if (tag === 5n) stringAddress = Number(dynamic.readBigUInt64LE(offset + 8));
    if (tag === 0x6ffffffen) versionAddress = Number(dynamic.readBigUInt64LE(offset + 8));
    if (tag === 0x6fffffffn) versionCount = Number(dynamic.readBigUInt64LE(offset + 8));
    if (tag === 10n) stringSize = Number(dynamic.readBigUInt64LE(offset + 8));
  }
  if (stringAddress === undefined || stringSize === undefined)
    throw new Error("Missing ELF dependency string table.");
  const atAddress = (address: number, size: number): Buffer => {
    const load = loads.find(
      (entry) => address >= entry.address && address - entry.address <= entry.size - size,
    );
    if (!load) throw new Error("Invalid ELF dynamic data address.");
    return artifactRange(bytes, load.offset + address - load.address, size);
  };
  const strings = atAddress(stringAddress, stringSize);
  const stringAt = (offset: number): string => {
    artifactRange(strings, offset, 1);
    const end = strings.indexOf(0, offset);
    if (end === -1) throw new Error("Invalid ELF dynamic string.");
    return strings.toString("utf8", offset, end);
  };
  const versions: string[] = [];
  if ((versionAddress === undefined) !== (versionCount === 0) || versionCount > bytes.length / 16)
    throw new Error("Invalid ELF version requirements.");
  let address = versionAddress ?? 0;
  for (let index = 0; index < versionCount; index++) {
    const entry = atAddress(address, 16);
    const count = entry.readUInt16LE(2);
    const auxiliary = entry.readUInt32LE(8);
    if (entry.readUInt16LE(0) !== 1 || count === 0 || auxiliary < 16)
      throw new Error("Invalid ELF version requirement entry.");
    if (versions.length + count > bytes.length / 16)
      throw new Error("Too many ELF version requirements.");
    let auxAddress = address + auxiliary;
    for (let item = 0; item < count; item++) {
      const aux = atAddress(auxAddress, 16);
      versions.push(stringAt(aux.readUInt32LE(8)));
      const next = aux.readUInt32LE(12);
      if ((item + 1 < count && next < 16) || (item + 1 === count && next !== 0))
        throw new Error("Invalid ELF version auxiliary chain.");
      auxAddress += next;
    }
    const next = entry.readUInt32LE(12);
    if ((index + 1 < versionCount && next < 16) || (index + 1 === versionCount && next !== 0))
      throw new Error("Invalid ELF version requirement chain.");
    address += next;
  }
  return { dependencies: needed.map(stringAt), versions };
}
