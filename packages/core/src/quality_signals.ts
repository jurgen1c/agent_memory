import { parseClaimSections } from "./claim_sections";
import { hasClaimEvidence, readClaimProvenance } from "./claim_provenance";
import { loadMemory, type MemoryClaim } from "./memory";
import { isRetiredClaimStatus } from "./validator";

export const CLAIM_QUALITY_SIGNAL_CODES = [
  "GENERIC_SUMMARY",
  "ID_ONLY_TAGS",
  "VERIFICATION_METADATA_MISSING",
  "SOURCE_CHANGED_SINCE_VERIFICATION",
  "RATIONALE_MISSING",
  "RATIONALE_BOILERPLATE",
  "CLAIM_TOO_LONG",
  "SINGLE_SOURCE_FACT",
  "PROCEDURE_AS_CLAIM",
  "DECISION_PROVENANCE_MISSING"
] as const;

export type ClaimQualitySignalCode = (typeof CLAIM_QUALITY_SIGNAL_CODES)[number];

export interface ClaimQualitySignal {
  code: ClaimQualitySignalCode;
  claimId: string;
  path: string;
  field: string;
  text: string | string[] | null;
  severity: "advisory";
}

/** A claim statement longer than this is rarely one atomic truth. */
export const CLAIM_WORD_LIMIT = 120;
/** Identical rationale text shared by this many claims is treated as boilerplate. */
export const BOILERPLATE_RATIONALE_MIN_CLAIMS = 3;

const RATIONALE_HEADING = /^(why it matters|why|rationale|why it was deprecated)$/i;
const RATIONALE_TYPES = new Set(["fact", "rule", "constraint", "workflow", "decision", "deprecation"]);
const TEST_PATH = /(^|\/)(spec|specs|test|tests|__tests__)\/|[._-](spec|test)\.[a-z0-9]+$/i;

/** Source-backed heuristics, never semantic validation or lifecycle changes. */
export function claimQualitySignals(claim: MemoryClaim): ClaimQualitySignal[] {
  const signal = (code: ClaimQualitySignalCode, field: string, text: ClaimQualitySignal["text"]): ClaimQualitySignal =>
    ({ code, claimId: claim.id, path: claim.sourcePath, field, text, severity: "advisory" });
  const signals: ClaimQualitySignal[] = [];

  if (claim.claim.includes("preserves the documented data contract")) signals.push(signal("GENERIC_SUMMARY", "claim", claim.claim));
  if (claim.tags.length === 1 && claim.tags[0] === claim.id) signals.push(signal("ID_ONLY_TAGS", "tags", claim.tags));
  if (claim.raw.last_verified_commit == null) signals.push(signal("VERIFICATION_METADATA_MISSING", "last_verified_commit", null));

  if (RATIONALE_TYPES.has(claim.type) && claimRationale(claim) === null) {
    signals.push(signal("RATIONALE_MISSING", "body", null));
  }

  const words = countWords(claim.claim);
  if (words > CLAIM_WORD_LIMIT) signals.push(signal("CLAIM_TOO_LONG", "claim", `${words} words`));

  const codeSources = claim.sourceFiles.filter((file) => !TEST_PATH.test(file.replaceAll("\\", "/")));
  if (claim.type === "fact" && codeSources.length === 1 && claim.relatedFiles.length === 0 && !hasClaimEvidence(claim.raw)) {
    signals.push(signal("SINGLE_SOURCE_FACT", "source_files", codeSources));
  }

  if (claim.type === "recipe") signals.push(signal("PROCEDURE_AS_CLAIM", "type", claim.type));

  if (claim.type === "decision") {
    const provenance = readClaimProvenance(claim.raw);
    const missing = [
      ...(provenance.decidedOn ? [] : ["decided_on"]),
      ...(provenance.evidence.length > 0 || claim.sourceFiles.length > 0 ? [] : ["evidence"])
    ];
    if (missing.length > 0) signals.push(signal("DECISION_PROVENANCE_MISSING", missing.join(","), missing));
  }

  return signals;
}

/**
 * Per-claim signals plus signals that need the whole repository, such as rationale
 * text copied across several claims. The result lines up with the input by index,
 * so claims that share an ID (an invalid repository) keep their own signals.
 *
 * Deprecated and rejected claims are already retired: they get no pruning advice and
 * do not count toward shared-rationale groups, but other signals still apply.
 */
export function repositoryQualitySignals(claims: MemoryClaim[]): ClaimQualitySignal[][] {
  const result = claims.map((claim) => {
    const signals = claimQualitySignals(claim);
    return isRetiredClaimStatus(claim.status) ? signals.filter((signal) => !PRUNING_SIGNAL_CODES.includes(signal.code)) : signals;
  });
  const byRationale = new Map<string, number[]>();

  claims.forEach((claim, index) => {
    const rationale = isRetiredClaimStatus(claim.status) ? null : claimRationale(claim);

    if (rationale !== null) {
      const key = rationale.toLowerCase().replace(/\s+/g, " ");
      byRationale.set(key, [...(byRationale.get(key) ?? []), index]);
    }
  });

  for (const group of byRationale.values()) {
    if (group.length < BOILERPLATE_RATIONALE_MIN_CLAIMS) continue;

    for (const index of group) {
      const claim = claims[index];
      result[index].push({
        code: "RATIONALE_BOILERPLATE",
        claimId: claim.id,
        path: claim.sourcePath,
        field: "body",
        text: `${claimRationale(claim)} (shared by ${group.length} claims)`,
        severity: "advisory"
      });
    }
  }

  return result;
}

/** The text of a claim's rationale section, or null when absent, empty, or a TODO placeholder. */
export function claimRationale(claim: Pick<MemoryClaim, "body">): string | null {
  const texts = parseClaimSections(claim.body, { includeHeadings: false })
    .filter((section) => RATIONALE_HEADING.test(section.heading.trim()))
    .map((section) => section.text.trim())
    .filter((text) => text.length > 0 && !/^todo\b/i.test(text));

  return texts.length > 0 ? texts.join("\n\n") : null;
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Signals that point at memory worth rewriting or pruning, in report order. */
export const PRUNING_SIGNAL_CODES: ClaimQualitySignalCode[] = [
  "RATIONALE_BOILERPLATE",
  "RATIONALE_MISSING",
  "PROCEDURE_AS_CLAIM",
  "SINGLE_SOURCE_FACT",
  "CLAIM_TOO_LONG",
  "DECISION_PROVENANCE_MISSING",
  "GENERIC_SUMMARY",
  "ID_ONLY_TAGS"
];

export const QUALITY_SIGNAL_GUIDANCE: Record<ClaimQualitySignalCode, string> = {
  GENERIC_SUMMARY: "Generic generated summary; state the specific truth or delete the claim.",
  ID_ONLY_TAGS: "Only tag is the claim ID; add tags an agent would search for.",
  VERIFICATION_METADATA_MISSING: "No last_verified_commit; verify against code and record the tested commit.",
  SOURCE_CHANGED_SINCE_VERIFICATION: "Source changed after verification; re-verify the claim.",
  RATIONALE_MISSING: "No rationale; explain what a future agent would get wrong without this claim, or delete it.",
  RATIONALE_BOILERPLATE: "Rationale copied across claims; replace it with the specific reason, or delete the claim.",
  CLAIM_TOO_LONG: `Claim statement over ${CLAIM_WORD_LIMIT} words; split it into atomic claims or move detail to the body.`,
  SINGLE_SOURCE_FACT: "Fact backed by one code file may only restate that file; keep it only if reading the file would mislead an agent.",
  PROCEDURE_AS_CLAIM: "Procedure stored as a claim; convert it to a first-class recipe and deprecate the claim.",
  DECISION_PROVENANCE_MISSING: "Decision without date or evidence; add decided_on and a ticket, PR, conversation, or document reference."
};

export interface QualityReportClaim {
  id: string;
  path: string;
  type: string;
  status: string;
  signals: ClaimQualitySignal[];
}

export interface QualityReport {
  schemaVersion: 1;
  claimCount: number;
  activeClaimCount: number;
  claimTypes: Record<string, number>;
  recipeCount: number;
  planTemplateCount: number;
  flaggedClaimCount: number;
  signalCounts: Partial<Record<ClaimQualitySignalCode, number>>;
  claims: QualityReportClaim[];
}

export interface QualityReportInput {
  claims: MemoryClaim[];
  recipeCount: number;
  planTemplateCount: number;
}

/**
 * Ranks active (not deprecated or rejected) claims by how many pruning signals they carry so
 * reviewers can rewrite or delete the weakest memory first.
 */
export function buildQualityReport(input: QualityReportInput): QualityReport {
  const active = input.claims.filter((claim) => !isRetiredClaimStatus(claim.status));
  const signalsByIndex = repositoryQualitySignals(active);
  const signalCounts: Partial<Record<ClaimQualitySignalCode, number>> = {};
  const claimTypes: Record<string, number> = {};

  for (const claim of input.claims) {
    claimTypes[claim.type] = (claimTypes[claim.type] ?? 0) + 1;
  }

  const claims = active
    .map((claim, index): QualityReportClaim => ({
      id: claim.id,
      path: claim.sourcePath,
      type: claim.type,
      status: claim.status,
      signals: signalsByIndex[index]
        .filter((signal) => PRUNING_SIGNAL_CODES.includes(signal.code))
        .sort((left, right) => PRUNING_SIGNAL_CODES.indexOf(left.code) - PRUNING_SIGNAL_CODES.indexOf(right.code))
    }))
    .filter((claim) => claim.signals.length > 0)
    .sort((left, right) => right.signals.length - left.signals.length || left.id.localeCompare(right.id));

  for (const claim of claims) {
    for (const signal of claim.signals) {
      signalCounts[signal.code] = (signalCounts[signal.code] ?? 0) + 1;
    }
  }

  return {
    schemaVersion: 1,
    claimCount: input.claims.length,
    activeClaimCount: active.length,
    claimTypes: Object.fromEntries(Object.entries(claimTypes).sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))),
    recipeCount: input.recipeCount,
    planTemplateCount: input.planTemplateCount,
    flaggedClaimCount: claims.length,
    signalCounts: Object.fromEntries(PRUNING_SIGNAL_CODES.filter((code) => signalCounts[code]).map((code) => [code, signalCounts[code]])),
    claims
  };
}

/** Builds the quality report from canonical files; it needs no compiled cache or Git. */
export function repositoryQualityReport(cwd?: string): QualityReport {
  const memory = loadMemory(cwd);
  return buildQualityReport({ claims: memory.claims, recipeCount: memory.recipes.length, planTemplateCount: memory.plans.length });
}
