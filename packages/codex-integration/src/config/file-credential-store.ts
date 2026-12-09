import { Buffer } from "node:buffer";

const KEY = "cli_auth_credentials_store";
const ASSIGNMENT =
  /^([ \t]*cli_auth_credentials_store[ \t]*=[ \t]*)(?:"(file|auto|keyring|ephemeral)"|'(file|auto|keyring|ephemeral)')([ \t]*(?:#.*)?)$/u;

/** Edit only an unambiguous user-level assignment. Never replace an explicitly protected store. */
export function planFileCredentialStore(config: string): string | null {
  if (
    Buffer.byteLength(config) > 4 * 1024 * 1024 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]|\r(?!\n)|"""|'''/u.test(config)
  )
    return null;
  const bom = config.startsWith("\uFEFF") ? "\uFEFF" : "";
  const content = config.slice(bom.length);
  const lines = content.split(/(?<=\n)/u);
  let inRoot = true;
  let matchIndex = -1;
  let nextLine = "";
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r?\n$/u, "");
    const trimmed = line.trimStart();
    if (trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[")) inRoot = false;
    if (!trimmed.includes(KEY)) continue;
    const match = inRoot ? ASSIGNMENT.exec(line) : null;
    if (match === null || matchIndex !== -1) return null;
    const store = match[2] ?? match[3];
    if (store === "keyring" || store === "ephemeral") return null;
    matchIndex = index;
    nextLine = store === "file" ? raw : `${match[1]}"file"${match[4]}${raw.slice(line.length)}`;
  }
  if (matchIndex === -1) {
    const newline = content.includes("\r\n") ? "\r\n" : "\n";
    return `${bom}${KEY} = "file"${newline}${content}`;
  }
  lines[matchIndex] = nextLine;
  return bom + lines.join("");
}
