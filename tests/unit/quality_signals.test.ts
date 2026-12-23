import { describe, expect, test } from "bun:test";
import type { MemoryClaim } from "../../packages/core/src/memory";
import {
  buildQualityReport,
  claimQualitySignals,
  claimRationale,
  CLAIM_WORD_LIMIT,
  repositoryQualitySignals
} from "../../packages/core/src/quality_signals";

const codes = (claim: MemoryClaim) => claimQualitySignals(claim).map((signal) => signal.code);

describe("claim quality signals", () => {
  test("a well-formed claim has no pruning signals", () => {
    expect(codes(claim())).toEqual([]);
  });

  test("flags missing, empty, and TODO rationale for rationale-bearing types", () => {
    expect(codes(claim({ body: "## Claim\n\nText.\n" }))).toContain("RATIONALE_MISSING");
    expect(codes(claim({ body: "## Why It Matters\n\n" }))).toContain("RATIONALE_MISSING");
    expect(codes(claim({ body: "## Why It Matters\n\nTODO: Explain why this memory matters.\n" }))).toContain("RATIONALE_MISSING");
    expect(codes(claim({ type: "risk", body: "## Risk\n\nText.\n" }))).not.toContain("RATIONALE_MISSING");
    expect(codes(claim({ type: "decision", body: "## Rationale\n\nFinance needs weekly batches.\n", sourceFiles: ["src/a.ts", "src/b.ts"] }))).not.toContain("RATIONALE_MISSING");
  });

  test("Setext rationale headings contribute no text to missing or boilerplate checks", () => {
    expect(claimRationale({ body: "Rationale\n=========\n" })).toBeNull();
    expect(claimRationale({ body: "Rationale\n---------\n\nTODO: explain.\n\n## Evidence\nA ticket." })).toBeNull();
    const headings = ["## Rationale", "Rationale\n=====", "Why It Matters\n-----"];
    const claims = headings.map((heading, index) => claim({ id: `auth.reason_${index}`, body: `${heading}\n\nKeeps tenants apart.\n` }));
    for (const signals of repositoryQualitySignals(claims)) {
      expect(signals.map((signal) => signal.code)).toContain("RATIONALE_BOILERPLATE");
    }
  });

  test("flags claim statements over the word limit", () => {
    const long = Array.from({ length: CLAIM_WORD_LIMIT + 1 }, () => "word").join(" ");
    expect(codes(claim({ claim: long }))).toContain("CLAIM_TOO_LONG");
    expect(codes(claim({ claim: long.split(" ").slice(1).join(" ") }))).not.toContain("CLAIM_TOO_LONG");
  });

  test("flags facts backed by a single non-test file", () => {
    expect(codes(claim({ sourceFiles: ["src\\auth.ts", "tests\\auth.ts"] }))).toContain("SINGLE_SOURCE_FACT");
    expect(codes(claim({ sourceFiles: ["app/models/user.rb", "spec/models/user_spec.rb"] }))).toContain("SINGLE_SOURCE_FACT");
    expect(codes(claim({ sourceFiles: ["src/auth.js", "src/auth.test.js"] }))).toContain("SINGLE_SOURCE_FACT");
    expect(codes(claim({ sourceFiles: ["src/auth.js"], relatedFiles: ["src/tenant.js"] }))).not.toContain("SINGLE_SOURCE_FACT");
    expect(codes(claim({ type: "constraint", sourceFiles: ["src/auth.js"] }))).not.toContain("SINGLE_SOURCE_FACT");
    expect(codes(claim({ sourceFiles: ["src/auth.js"], raw: { evidence: [{ type: "ticket", ref: "A-1" }] } }))).not.toContain("SINGLE_SOURCE_FACT");
  });

  test("flags procedures stored as claims", () => {
    expect(codes(claim({ type: "recipe" }))).toContain("PROCEDURE_AS_CLAIM");
  });

  test("flags decisions without a date or any evidence", () => {
    const decision = (raw: Record<string, unknown>, sourceFiles: string[] = []) =>
      claimQualitySignals(claim({ type: "decision", body: "## Rationale\n\nBecause.\n", sourceFiles, raw })).find(
        (signal) => signal.code === "DECISION_PROVENANCE_MISSING"
      );

    expect(decision({})?.text).toEqual(["decided_on", "evidence"]);
    expect(decision({}, ["src/a.ts", "src/b.ts"])?.text).toEqual(["decided_on"]);
    expect(decision({ decided_on: "2026-11-04", evidence: [{ type: "pr", ref: "#12" }] })).toBeUndefined();
  });

  test("flags rationale text shared by three or more claims as boilerplate", () => {
    const shared = "## Why It Matters\n\nThis claim is durable agent-memory; verify it.\n";
    const claims = ["a", "b", "c"].map((id) => claim({ id: `auth.${id}`, body: shared }));
    const unique = claim({ id: "auth.d", body: "## Why It Matters\n\nA specific reason.\n" });
    const signals = repositoryQualitySignals([...claims, unique]);

    for (const index of [0, 1, 2]) {
      expect(signals[index].map((signal) => signal.code)).toContain("RATIONALE_BOILERPLATE");
    }
    expect(signals[3].map((signal) => signal.code)).not.toContain("RATIONALE_BOILERPLATE");
    expect(repositoryQualitySignals(claims.slice(0, 2))[0].map((signal) => signal.code)).not.toContain("RATIONALE_BOILERPLATE");
  });

  test("reads rationale from any rationale heading", () => {
    expect(claimRationale({ body: "## Rationale\n\nBecause finance said so.\n" })).toBe("Because finance said so.");
    expect(claimRationale({ body: "## Why It Was Deprecated\n\nReplaced.\n" })).toBe("Replaced.");
    expect(claimRationale({ body: "## Evidence\n\n- a\n" })).toBeNull();
  });
});

describe("quality report", () => {
  test("ranks flagged active claims, skips deprecated claims, and counts artifacts", () => {
    const report = buildQualityReport({
      claims: [
        claim({ id: "auth.good" }),
        claim({ id: "auth.one", body: "", sourceFiles: ["src/auth.js"] }),
        claim({ id: "auth.two", type: "recipe", body: "" }),
        claim({ id: "auth.old", status: "deprecated", type: "recipe" })
      ],
      recipeCount: 3,
      planTemplateCount: 0
    });

    expect(report.claimCount).toBe(4);
    expect(report.activeClaimCount).toBe(3);
    expect(report.claimTypes).toEqual({ fact: 2, recipe: 2 });
    expect(report.recipeCount).toBe(3);
    expect(report.claims.map((item) => item.id)).toEqual(["auth.one", "auth.two"]);
    expect(report.claims[0].signals.map((signal) => signal.code)).toEqual(["RATIONALE_MISSING", "SINGLE_SOURCE_FACT"]);
    expect(report.signalCounts).toEqual({ RATIONALE_MISSING: 1, PROCEDURE_AS_CLAIM: 1, SINGLE_SOURCE_FACT: 1 });
  });

  test("retired claims carry no pruning signals and do not count toward shared rationale", () => {
    const rationale = "## Why It Matters\n\nKeeps tenants apart.\n";
    const signals = repositoryQualitySignals([
      claim({ id: "a.one", body: rationale }),
      claim({ id: "a.two", body: rationale }),
      claim({ id: "a.old", status: "deprecated", type: "recipe", body: rationale, raw: { last_verified_commit: null } }),
      claim({ id: "a.rejected", status: "rejected", type: "recipe", body: "" })
    ]);

    // Pruning advice is gone, but missing verification metadata is still reported.
    expect(signals[2].map((signal) => signal.code)).toEqual(["VERIFICATION_METADATA_MISSING"]);
    expect(signals[3]).toEqual([]);
    expect(signals[0].map((signal) => signal.code)).not.toContain("RATIONALE_BOILERPLATE");
  });

  test("claims that share an ID keep their own signals", () => {
    const signals = repositoryQualitySignals([
      claim({ id: "auth.dup", sourcePath: "claims/auth/one.md", type: "recipe" }),
      claim({ id: "auth.dup", sourcePath: "claims/auth/two.md" })
    ]);

    expect(signals[0].map((signal) => signal.path)).toEqual(["claims/auth/one.md"]);
    expect(signals[1]).toEqual([]);
    expect(signals[0]).not.toBe(signals[1]);
  });
});

function claim(overrides: Partial<MemoryClaim> = {}): MemoryClaim {
  return {
    id: "auth.example",
    type: "fact",
    system: "auth",
    status: "current",
    confidence: "high",
    severity: "normal",
    title: "Example",
    claim: "Student OAuth identity resolution depends on tenant context.",
    body: "## Why It Matters\n\nProvider IDs overlap across tenants.\n",
    sourcePath: "claims/auth/example.md",
    sourceFiles: ["src/auth.js", "src/tenant.js"],
    relatedFiles: [],
    symbols: [],
    routes: [],
    tags: ["auth"],
    verification: ["bun test"],
    ...overrides,
    raw: { last_verified_commit: "a".repeat(40), ...(overrides.raw ?? {}) }
  };
}
