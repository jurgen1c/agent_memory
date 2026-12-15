/**
 * Provenance for knowledge that does not live in code: who decided, when, and
 * which ticket, PR, conversation, or document records it. Business and product
 * decisions usually have no source file that proves them, so a claim backed by
 * `evidence` may omit `source_files`.
 */
export const CLAIM_EVIDENCE_TYPES = ["ticket", "pr", "issue", "conversation", "document", "commit", "incident"] as const;

export type ClaimEvidenceType = (typeof CLAIM_EVIDENCE_TYPES)[number];

export interface ClaimEvidence {
  type: ClaimEvidenceType;
  ref: string;
  note?: string;
}

export interface ClaimProvenance {
  decidedBy?: string;
  decidedOn?: string;
  revisitWhen?: string;
  evidence: ClaimEvidence[];
}

export interface ClaimProvenanceIssue {
  field: string;
  message: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const OPTIONAL_TEXT_FIELDS = [
  ["decided_by", "decidedBy"],
  ["decided_on", "decidedOn"],
  ["revisit_when", "revisitWhen"]
] as const;

/** Provenance to show alongside a claim, or undefined when the claim records none. */
export function presentClaimProvenance(metadata: Record<string, unknown>): ClaimProvenance | undefined {
  const provenance = readClaimProvenance(metadata);
  return provenance.decidedBy || provenance.decidedOn || provenance.revisitWhen || provenance.evidence.length > 0 ? provenance : undefined;
}

/** Reads provenance leniently: malformed entries are skipped here and reported by {@link claimProvenanceIssues}. */
export function readClaimProvenance(raw: Record<string, unknown>): ClaimProvenance {
  const provenance: ClaimProvenance = { evidence: [] };

  for (const [field, key] of OPTIONAL_TEXT_FIELDS) {
    const value = raw[field];

    if (typeof value === "string" && value.trim().length > 0) {
      provenance[key] = value.trim();
    }
  }

  if (Array.isArray(raw.evidence)) {
    for (const item of raw.evidence) {
      const entry = asEvidence(item);

      if (entry) {
        provenance.evidence.push(entry);
      }
    }
  }

  return provenance;
}

export function hasClaimEvidence(raw: Record<string, unknown>): boolean {
  return readClaimProvenance(raw).evidence.length > 0;
}

export function claimProvenanceIssues(raw: Record<string, unknown>): ClaimProvenanceIssue[] {
  const issues: ClaimProvenanceIssue[] = [];

  for (const [field] of OPTIONAL_TEXT_FIELDS) {
    const value = raw[field];

    if (value !== undefined && value !== null && (typeof value !== "string" || value.trim().length === 0)) {
      issues.push({ field, message: `${field} must be a non-empty string when present.` });
    }
  }

  if (typeof raw.decided_on === "string" && raw.decided_on.trim().length > 0 && !isIsoDate(raw.decided_on.trim())) {
    issues.push({ field: "decided_on", message: "decided_on must be a calendar date in YYYY-MM-DD form." });
  }

  if (raw.evidence === undefined || raw.evidence === null) {
    return issues;
  }

  if (!Array.isArray(raw.evidence)) {
    issues.push({ field: "evidence", message: "evidence must be a list of { type, ref } entries." });
    return issues;
  }

  raw.evidence.forEach((item, index) => {
    const unknown = unknownEvidenceFields(item);
    if (unknown.length > 0) {
      issues.push({ field: `evidence[${index}]`, message: `Unknown evidence field: ${unknown.join(", ")}. Allowed fields are type, ref, and note.` });
    } else if (!asEvidence(item)) {
      issues.push({
        field: `evidence[${index}]`,
        message: `evidence entries need a type (${CLAIM_EVIDENCE_TYPES.join(", ")}), a non-empty ref, and an optional string note.`
      });
    }
  });

  return issues;
}

export function formatClaimProvenance(provenance: ClaimProvenance): string[] {
  const lines: string[] = [];
  const decided = [provenance.decidedOn, provenance.decidedBy ? `by ${provenance.decidedBy}` : undefined].filter(Boolean).join(" ");

  if (decided) {
    lines.push(`Decided: ${decided}`);
  }

  if (provenance.revisitWhen) {
    lines.push(`Revisit when: ${provenance.revisitWhen}`);
  }

  for (const entry of provenance.evidence) {
    lines.push(`Evidence: ${entry.type} ${entry.ref}${entry.note ? ` (${entry.note})` : ""}`);
  }

  return lines;
}

function unknownEvidenceFields(value: unknown): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.keys(value).filter((key) => !["type", "ref", "note"].includes(key));
}

function asEvidence(value: unknown): ClaimEvidence | null {
  if (value === null || typeof value !== "object" || Array.isArray(value) || unknownEvidenceFields(value).length > 0) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const type = record.type;
  const ref = record.ref;
  const note = record.note;

  if (typeof type !== "string" || !CLAIM_EVIDENCE_TYPES.includes(type as ClaimEvidenceType)) {
    return null;
  }

  if (typeof ref !== "string" || ref.trim().length === 0) {
    return null;
  }

  if (note !== undefined && note !== null && typeof note !== "string") {
    return null;
  }

  return { type: type as ClaimEvidenceType, ref: ref.trim(), ...(typeof note === "string" && note.trim() ? { note: note.trim() } : {}) };
}

function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
