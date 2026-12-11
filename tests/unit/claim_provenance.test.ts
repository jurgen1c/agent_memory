import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  claimProvenanceIssues,
  formatClaimProvenance,
  hasClaimEvidence,
  readClaimProvenance
} from "../../packages/core/src/claim_provenance";

describe("claim provenance", () => {
  test("reads decision fields and well-formed evidence", () => {
    const raw = {
      decided_by: " product ",
      decided_on: "2026-11-04",
      revisit_when: "monthly close",
      evidence: [{ type: "ticket", ref: "BILL-412", note: "sign-off" }, { type: "pr", ref: "#7" }, { type: "slack", ref: "x" }]
    };

    expect(readClaimProvenance(raw)).toEqual({
      decidedBy: "product",
      decidedOn: "2026-11-04",
      revisitWhen: "monthly close",
      evidence: [{ type: "ticket", ref: "BILL-412", note: "sign-off" }, { type: "pr", ref: "#7" }]
    });
    expect(hasClaimEvidence(raw)).toBe(true);
    expect(hasClaimEvidence({ evidence: [] })).toBe(false);
    expect(hasClaimEvidence({})).toBe(false);
  });

  test("treats null fields from draft templates as absent", () => {
    const raw = { decided_by: null, decided_on: null, revisit_when: null, evidence: [] };

    expect(claimProvenanceIssues(raw)).toEqual([]);
    expect(readClaimProvenance(raw)).toEqual({ evidence: [] });
  });

  test("reports malformed fields with the field name", () => {
    const issues = claimProvenanceIssues({
      decided_by: "",
      decided_on: "2026-02-30",
      revisit_when: 3,
      evidence: [{ type: "ticket", ref: "" }, "BILL-1", { type: "pr", ref: "#1", note: 5 }]
    });

    expect(issues.map((issue) => issue.field)).toEqual(["decided_by", "revisit_when", "decided_on", "evidence[0]", "evidence[1]", "evidence[2]"]);
    expect(claimProvenanceIssues({ evidence: "BILL-1" }).map((issue) => issue.field)).toEqual(["evidence"]);
    expect(claimProvenanceIssues({ decided_on: "04/11/2026" })[0].message).toContain("YYYY-MM-DD");
  });

  test("formats provenance as readable lines", () => {
    expect(
      formatClaimProvenance({
        decidedBy: "product",
        decidedOn: "2026-11-04",
        revisitWhen: "monthly close",
        evidence: [{ type: "ticket", ref: "BILL-412", note: "sign-off" }]
      })
    ).toEqual(["Decided: 2026-11-04 by product", "Revisit when: monthly close", "Evidence: ticket BILL-412 (sign-off)"]);
    expect(formatClaimProvenance({ evidence: [] })).toEqual([]);
  });

  test("the published claim schema allows the null provenance values the decision template writes", () => {
    const schema = JSON.parse(fs.readFileSync(path.resolve("packages/schemas/claim.schema.json"), "utf8"));
    const nulls = { decided_by: null, decided_on: null, revisit_when: null, evidence: null };

    expect(claimProvenanceIssues(nulls)).toEqual([]);
    for (const field of Object.keys(nulls)) {
      expect(schema.properties[field].type).toContain("null");
    }
    expect(schema.properties.evidence.items.properties.note.type).toContain("null");
  });
});
