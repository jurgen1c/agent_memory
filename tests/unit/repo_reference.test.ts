import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { checkClaimReference, checkRepoReference, isRetiredClaimStatus } from "../../packages/core/src/validator";
import { useTemporaryDirectories } from "../integration/temporary_directories";

const makeTempDirectory = useTemporaryDirectories();

describe("checkRepoReference", () => {
  test("treats backslashes as separators, as validate does", () => {
    const root = makeTempDirectory("agent-memory-ref-");
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src/auth.ts"), "");

    expect(checkRepoReference(root, "src\\auth.ts")).toBe("present");
    expect(checkRepoReference(root, "src/auth.ts")).toBe("present");
    expect(checkRepoReference(root, "src\\gone.ts")).toBe("missing");
  });

  test("reports paths that leave the repository, directly or through a symlink", () => {
    const root = makeTempDirectory("agent-memory-ref-");
    const outside = makeTempDirectory("agent-memory-outside-");
    fs.writeFileSync(path.join(outside, "secret.ts"), "");
    fs.symlinkSync(path.join(outside, "secret.ts"), path.join(root, "linked.ts"));

    expect(checkRepoReference(root, "../secret.ts")).toBe("outside_repo");
    expect(checkRepoReference(root, "linked.ts")).toBe("outside_repo");
  });

  test("checks dangling links, including ancestors and chains, before allowing source drift", () => {
    const root = makeTempDirectory("agent-memory-ref-");
    const outside = makeTempDirectory("agent-memory-outside-");
    fs.symlinkSync(path.join(outside, "missing"), path.join(root, "escape"));
    fs.symlinkSync("escape", path.join(root, "chain"));
    fs.symlinkSync("missing/inside.ts", path.join(root, "inside"));
    fs.symlinkSync("loop", path.join(root, "loop"));
    expect(checkRepoReference(root, "escape")).toBe("outside_repo");
    expect(checkRepoReference(root, "chain/file.ts")).toBe("outside_repo");
    expect(checkRepoReference(root, "loop")).toBe("outside_repo");
    expect(checkRepoReference(root, "inside")).toBe("missing");
    expect(checkClaimReference(root, "inside", { allow: [], deny: ["missing/**"] })).toBe("policy_denied");
  });

  test("deprecated and rejected claims are retired", () => {
    expect(isRetiredClaimStatus("deprecated")).toBe(true);
    expect(isRetiredClaimStatus("rejected")).toBe(true);
    expect(isRetiredClaimStatus("stale")).toBe(false);
    expect(isRetiredClaimStatus(undefined)).toBe(false);
  });
});
