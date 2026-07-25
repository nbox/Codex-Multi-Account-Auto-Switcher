import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(packageRoot, "src", "locales");
const destination = path.join(packageRoot, "dist", "locales");

await mkdir(destination, { recursive: true });
await cp(source, destination, { recursive: true });
