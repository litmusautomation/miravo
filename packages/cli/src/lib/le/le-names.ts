export function toLeAliasName(assetId: string): string {
  return assetId.replace(/-/g, "_");
}
