import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkRepoReference, isRetiredClaimStatus } from "../../packages/core/src/validator";

describe("checkRepoReference", () => {
  test("treats backslashes as separators, as validate does", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-memory-ref-"));
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src/auth.ts"), "");

    expect(checkRepoReference(root, "src\\auth.ts")).toBe("present");
    expect(checkRepoReference(root, "src/auth.ts")).toBe("present");
    expect(checkRepoReference(root, "src\\gone.ts")).toBe("missing");
  });

  test("reports paths that leave the repository, directly or through a symlink", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-memory-ref-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "agent-memory-outside-"));
    fs.writeFileSync(path.join(outside, "secret.ts"), "");
    fs.symlinkSync(path.join(outside, "secret.ts"), path.join(root, "linked.ts"));

    expect(checkRepoReference(root, "../secret.ts")).toBe("outside_repo");
    expect(checkRepoReference(root, "linked.ts")).toBe("outside_repo");
  });

  test("deprecated and rejected claims are retired", () => {
    expect(isRetiredClaimStatus("deprecated")).toBe(true);
    expect(isRetiredClaimStatus("rejected")).toBe(true);
    expect(isRetiredClaimStatus("stale")).toBe(false);
    expect(isRetiredClaimStatus(undefined)).toBe(false);
  });
});
