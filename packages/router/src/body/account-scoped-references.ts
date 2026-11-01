const ID_KEYS = new Set([
  "file_id",
  "file_ids",
  "container_id",
  "vector_store_id",
  "vector_store_ids",
]);

/** Shared conservative classification for parsed and bounded streaming ingress. */
export function isAccountScopedReference(key: string, value: unknown): boolean {
  if (ID_KEYS.has(key)) return value !== null && value !== undefined && value !== "";
  if (key === "container") return typeof value === "string" && value !== "auto" && value !== "";
  return key === "type" && value === "item_reference";
}
