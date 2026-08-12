#!/usr/bin/env node

import path from "node:path";

import { installWorkspace } from "./workspace-toolchain.mjs";

const workspaceRoot = path.resolve(import.meta.dirname, "..");
const toolchain = installWorkspace({ cwd: workspaceRoot });
process.stdout.write(
  `Workspace is ready (Node.js ${toolchain.nodeVersion}, pnpm ${toolchain.pnpmVersion}).\n`,
);
