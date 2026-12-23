import { afterAll } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Keep cleanup scoped to this run, including suites without per-test teardown.
const temporaryRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "agent-memory-tests-"));
afterAll(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
process.env.TMPDIR = temporaryRoot;

// Fixtures without their own Git root must never discover an enclosing checkout.
// Pass the same boundary to Git subprocesses and the bundled CLI.
process.env.GIT_CEILING_DIRECTORIES = [
  temporaryRoot,
  process.env.GIT_CEILING_DIRECTORIES
].filter(Boolean).join(path.delimiter);
