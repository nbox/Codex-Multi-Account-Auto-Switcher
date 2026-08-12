#!/usr/bin/env node

import path from "node:path";

import { installWorkspace, runPinnedPnpm } from "./workspace-toolchain.mjs";

const workspaceRoot = path.resolve(import.meta.dirname, "..");
installWorkspace({ cwd: workspaceRoot });
runPinnedPnpm(["-r", "--if-present", "build"], { cwd: workspaceRoot });
