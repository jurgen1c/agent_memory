import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { dispatch } from "../../packages/cli/src/router";
import { useTemporaryDirectories } from "./temporary_directories";

const makeTempDirectory = useTemporaryDirectories();
const repoRoot = path.resolve(".");
const mockApp = path.join(repoRoot, "examples/mock-app");
const decisionPath = "docs/agent-memory/claims/billing/invoices_close_weekly.md";

const decisionClaim = (frontmatter: string) => `---
id: billing.invoices.close_weekly
type: decision
system: billing
status: current
confidence: high
severity: important

title: Invoices close weekly

claim: Invoices close every Friday so finance can reconcile before the weekly payout.

${frontmatter}

tags:
  - billing
  - decision
---

# Invoices close weekly

## Decision

Invoices close every Friday so finance can reconcile before the weekly payout.

## Rationale

Finance reconciles payouts weekly; closing invoices daily created partial batches that did not match the payout ledger.

## Alternatives Considered

- Daily close, rejected because batches did not match payouts.
`;

const provenance = `source_files: []
decided_by: product, billing lead
decided_on: 2026-11-04
evidence:
  - { type: ticket, ref: BILL-412, note: finance sign-off }
  - { type: conversation, ref: agent session 2026-11-04 }
revisit_when: finance moves to monthly close`;

describe("decision provenance", () => {
  test("validates an evidence-backed decision without source files or verification", async () => {
    const cwd = fixtureWith(decisionClaim(provenance));
    const result = await dispatch(["validate"], { cwd });

    expect(result.stdout).toContain("validation passed");
    expect(result.exitCode).toBe(0);
  });

  test.each(["run-tests", "[bun test, 42]", "null"])("rejects malformed optional verification %s", async (value) => {
    const cwd = fixtureWith(decisionClaim(`${provenance}\nverification: ${value}`));
    const result = await dispatch(["validate"], { cwd });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("verification.schema");
  });

  test("accepts an empty verification list for an evidence-backed decision", async () => {
    const cwd = fixtureWith(decisionClaim(`${provenance}\nverification: []`));
    expect((await dispatch(["validate"], { cwd })).exitCode).toBe(0);
  });

  test("still requires source files when a claim has no evidence", async () => {
    const cwd = fixtureWith(decisionClaim("source_files: []\nverification:\n  - bun test"));
    const result = await dispatch(["validate"], { cwd });

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("claim.source_files.required");
    expect(result.stdout).toContain("or evidence entries");
  });

  test("rejects malformed evidence and dates", async () => {
    const cwd = fixtureWith(
      decisionClaim(`source_files: [src/auth.js]
decided_on: 2026-02-30
decided_by: ""
evidence:
  - { type: slack, ref: C123 }
  - { type: ticket }
  - { type: ticket, ref: BILL-412, ntoe: sign-off }
verification:
  - bun test`)
    );
    const result = await dispatch(["validate"], { cwd });

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("claim.decided_on.invalid");
    expect(result.stdout).toContain("claim.decided_by.invalid");
    expect(result.stdout).toContain("claim.evidence.invalid");
    expect(result.stdout).toContain("evidence[0]: evidence entries need a type");
    expect(result.stdout).toContain("evidence[1]: evidence entries need a type");
    expect(result.stdout).toContain("evidence[2]: Unknown evidence field: ntoe");
  });

  test("shows provenance in show and context output", async () => {
    const cwd = fixtureWith(decisionClaim(provenance));
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    const shown = await dispatch(["show", "billing.invoices.close_weekly", "--format-version", "1"], { cwd });
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain("## Provenance");
    expect(shown.stdout).toContain("Decided: 2026-11-04 by product, billing lead");
    expect(shown.stdout).toContain("Evidence: ticket BILL-412 (finance sign-off)");
    expect(shown.stdout).toContain("Revisit when: finance moves to monthly close");

    const context = await dispatch(["context", "--task", "invoice close friday", "--format-version", "1"], { cwd });
    expect(context.exitCode).toBe(0);
    expect(context.stdout).toContain("Decided: 2026-11-04 by product, billing lead");
    expect(context.stdout).toContain("Evidence: conversation agent session 2026-11-04");

    const json = JSON.parse((await dispatch(["context", "--task", "invoice close friday", "--format-version", "1", "--json"], { cwd })).stdout);
    const decision = json.matchedClaims.find((claim: { id: string }) => claim.id === "billing.invoices.close_weekly");
    expect(decision.provenance.evidence).toEqual([
      { type: "ticket", ref: "BILL-412", note: "finance sign-off" },
      { type: "conversation", ref: "agent session 2026-11-04" }
    ]);
    const other = json.matchedClaims.find((claim: { id: string }) => claim.id !== "billing.invoices.close_weekly");
    expect(other === undefined || !("provenance" in other)).toBe(true);
  });

  test.each([["current", "requires"], ["rejected", "same_area"]])("labels a %s decision reached only through a %s edge", async (status, relation) => {
    const cwd = fixtureWith(decisionClaim(provenance).replace("status: current", `status: ${status}`));
    fs.appendFileSync(path.join(cwd, "docs/agent-memory/graph/auth-tenancy.yaml"), `
  - source: auth.student_oauth.uid_is_tenant_scoped
    target: billing.invoices.close_weekly
    relation: ${relation}
    strength: 90
`);
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    const render = async (task: string) => (await dispatch(["context", "--task", task, "--format-version", "1"], { cwd })).stdout;
    const related = (await render("oauth")).split("## Related Claims")[1];
    expect(related).toContain("Type: decision");
    expect(related).toContain(`Status: ${status}`);
    expect(related).toContain("Decided: 2026-11-04 by product, billing lead");
    expect(related).toContain("Evidence: ticket BILL-412 (finance sign-off)");
    expect(related).toContain("Revisit when: finance moves to monthly close");
    expect((await render("oauth invoice")).match(/Decided: 2026-11-04/g)).toHaveLength(1);
  });

  test("v2 context and query carry decision provenance without full metadata", async () => {
    const cwd = fixtureWith(decisionClaim(provenance));
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    for (const command of ["context", "query"]) {
      const v2 = JSON.parse((await dispatch([command, "--task", "invoice close friday", "--format-version", "2", "--budget", "full", "--json"], { cwd })).stdout);
      expect(v2.error).toBeUndefined();
      const decision = v2.claims.find((claim: { id: string }) => claim.id === "billing.invoices.close_weekly");
      expect(decision.metadata).toBeUndefined();
      expect(decision.provenance).toEqual({
        decidedBy: "product, billing lead",
        decidedOn: "2026-11-04",
        revisitWhen: "finance moves to monthly close",
        evidence: [
          { type: "ticket", ref: "BILL-412", note: "finance sign-off" },
          { type: "conversation", ref: "agent session 2026-11-04" }
        ]
      });
      const other = v2.claims.find((claim: { id: string }) => claim.id !== "billing.invoices.close_weekly");
      expect(other === undefined || !("provenance" in other)).toBe(true);
    }
  });

  test("new decision drafts carry provenance fields and still validate", async () => {
    const cwd = copyFixture(mockApp);
    const created = await dispatch(
      ["new", "claim", "--type", "decision", "--system", "billing", "--title", "Invoices close weekly", "--source-file", "src/auth.js"],
      { cwd }
    );
    expect(created.exitCode).toBe(0);

    const draft = fs.readFileSync(path.join(cwd, "docs/agent-memory/claims/billing/invoices-close-weekly.md"), "utf8");
    expect(draft).toContain("decided_by: null");
    expect(draft).toContain("decided_on: null # YYYY-MM-DD");
    expect(draft).toContain("evidence: []");
    expect(draft).toContain("TODO: Explain why this was decided");
    expect((await dispatch(["validate"], { cwd })).exitCode).toBe(0);
  });
});

describe("audit --quality", () => {
  test("ranks claims by pruning signals and summarizes artifact counts", async () => {
    const cwd = copyFixture(mockApp);
    for (const name of ["alpha", "beta", "gamma"]) {
      writeFile(cwd, `docs/agent-memory/claims/auth/${name}.md`, factClaim(`auth.${name}.describes_file`, "This claim is durable agent-memory; verify it against the listed source."));
    }
    writeFile(
      cwd,
      "docs/agent-memory/claims/auth/procedure.md",
      factClaim("auth.procedure.rotate_keys", "Rotating keys has ordering constraints.").replace("type: fact", "type: recipe")
    );

    const result = await dispatch(["audit", "--quality"], { cwd });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Agent Memory quality report");
    expect(result.stdout).toContain("Claims: 6 (6 active)");
    expect(result.stdout).toContain("Recipes: 1");
    expect(result.stdout).toContain("Plan templates: 0");
    expect(result.stdout).toContain("- RATIONALE_BOILERPLATE: 3.");
    expect(result.stdout).toContain("- PROCEDURE_AS_CLAIM: 1.");
    expect(result.stdout).toContain("- SINGLE_SOURCE_FACT:");
    // Claims with the most signals come first: boilerplate plus single-source facts.
    const firstEntry = result.stdout.split("Review first")[1].split("\n- ")[1];
    expect(firstEntry).toMatch(/^auth\.(alpha|beta|gamma)\.describes_file/);
  });

  test("returns every flagged claim as JSON and honours --limit in text", async () => {
    const cwd = copyFixture(mockApp);
    const json = JSON.parse((await dispatch(["audit", "--quality", "--json"], { cwd })).stdout);

    expect(json.schemaVersion).toBe(1);
    expect(json.claimCount).toBe(2);
    expect(json.claims.length).toBe(json.flaggedClaimCount);
    for (const claim of json.claims) {
      expect(claim.signals.every((signal: { code: string }) => signal.code !== "VERIFICATION_METADATA_MISSING")).toBe(true);
    }

    const limited = await dispatch(["audit", "--quality", "--limit=1"], { cwd });
    expect(limited.exitCode).toBe(0);
    expect(limited.stdout.match(/^- [a-z]+\.[a-z_.]+ \[/gm)?.length ?? 0).toBeLessThanOrEqual(1);
  });

  test("rejects incompatible options", async () => {
    const cwd = copyFixture(mockApp);

    expect(dispatch(["audit", "--quality", "--git-diff"], { cwd })).rejects.toThrow("cannot be combined");
    expect(dispatch(["audit", "--quality", "--changed-files", "src/auth.js"], { cwd })).rejects.toThrow("cannot be combined");
    expect(dispatch(["audit", "--git-diff", "--limit", "5"], { cwd })).rejects.toThrow("audit --limit requires --quality.");
    expect(dispatch(["audit", "--quality", "--limit", "0"], { cwd })).rejects.toThrow("--limit must be a positive integer");
  });

  test("documents the flag in audit help", async () => {
    const help = await dispatch(["audit", "--help"]);

    expect(help.stdout).toContain("agent-memory audit --quality [--limit N] [--json]");
  });
});

function factClaim(id: string, rationale: string): string {
  return `---
id: ${id}
type: fact
system: auth
status: current
confidence: high
severity: normal

title: ${id}

claim: The ${id.split(".")[1]} module reads the tenant before resolving identities.

source_files:
  - src/auth.js

tags:
  - auth

verification:
  - bun test

last_verified_commit: null
---

# ${id}

## Claim

The module reads the tenant.

## Why It Matters

${rationale}
`;
}

function fixtureWith(claim: string): string {
  const cwd = copyFixture(mockApp);
  writeFile(cwd, decisionPath, claim);
  return cwd;
}

function writeFile(cwd: string, relativePath: string, content: string): void {
  const target = path.join(cwd, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function copyFixture(source: string): string {
  const target = makeTempDirectory("agent-memory-provenance-");
  fs.cpSync(source, target, { recursive: true });
  return target;
}
