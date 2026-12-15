import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { useTemporaryDirectories } from "./temporary_directories";

const makeTempDirectory = useTemporaryDirectories();

test("fixture writes stay inside temporary directories nested in a checkout", () => {
  const parent = makeTempDirectory("agent-memory-parent-");
  const scratch = path.join(parent, "scratch");
  fs.mkdirSync(scratch);
  expect(spawnSync("git", ["init", "--quiet", parent]).status).toBe(0);
  const result = spawnSync("bun", [
    "test", "tests/integration/upgrade.test.ts", "tests/integration/decision_provenance.test.ts",
    "-t", "new decision drafts|generic migration skill at its install location"
  ], { env: { ...process.env, TMPDIR: scratch }, encoding: "utf8" });
  expect(fs.readdirSync(parent).sort()).toEqual([".git", "scratch"]);
  expect(fs.readdirSync(scratch)).toEqual([]);
  expect(result.status, result.stderr).toBe(0);
});
