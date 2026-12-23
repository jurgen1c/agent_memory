import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { dispatch, runCli } from "../../packages/cli/src/router";
import { auditMemory } from "../../packages/core/src/audit";
import { mockApp, copyFixture, writeClaim, appendGraphEdge, initGitHistory, commitAll, git, gitOutput } from "./audit_helpers";

describe("audit command", () => {
  test("checks git diff files", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    writeClaim(cwd, "claims/billing/payment_provider.md", {
      id: "billing.payment.provider",
      system: "billing",
      status: "current",
      sourceFiles: ["src/payment.js"],
      relatedFiles: [],
      symbols: ["resolvePaymentProvider"],
      routes: ["/payments"],
      tags: ["billing", "payments"]
    });

    const result = await dispatch(["audit", "--git-diff", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.changedFiles).toContain("docs/agent-memory/claims/billing/payment_provider.md");
  });

  test("checks committed git diff files against an explicit base ref", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const base = gitOutput(cwd, ["rev-parse", "HEAD"]);
    writeClaim(cwd, "claims/auth/student_oauth_base_overlap.md", {
      id: "auth.student_oauth.base_overlap",
      status: "current",
      sourceFiles: ["src/new-auth.js"],
      relatedFiles: [],
      symbols: ["resolveStudentOAuthIdentity"],
      tags: ["new-auth"]
    });
    commitAll(cwd, "Add overlapping memory");

    const result = await dispatch(["audit", "--git-diff", "--base", base], { cwd });

    expect(result.exitCode).toBe(6);
    expect(result.stdout).toContain("claim.overlap_without_review");
  });

  test("uses HEAD~1 for committed fallback even when untracked files exist", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    writeClaim(cwd, "claims/school/fallback_first.md", {
      id: "school.fallback.first",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/school.rb", "app/services/school_service.rb"],
      relatedFiles: [],
      symbols: ["FallbackFirst"],
      tags: ["fallback-first"]
    });
    writeClaim(cwd, "claims/school/fallback_second.md", {
      id: "school.fallback.second",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/school.rb", "app/services/school_service.rb"],
      relatedFiles: [],
      symbols: ["FallbackSecond"],
      tags: ["fallback-second"]
    });
    commitAll(cwd, "Add committed overlap");
    fs.writeFileSync(path.join(cwd, "untracked-note.txt"), "Keep this untracked.\n");

    const result = await dispatch(["audit", "--git-diff", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout) as { changedFiles: string[]; findings: Array<{ code: string; severity: string }> };

    expect(result.exitCode).toBe(6);
    expect(parsed.changedFiles).toContain("untracked-note.txt");
    expect(parsed.findings.some((finding) => finding.code === "claim.overlap_without_review" && finding.severity === "error")).toBe(true);
  });

  test("does not report an unchanged strong overlap finding from the base revision", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const firstPath = writeClaim(cwd, "claims/school/base_first.md", {
      id: "school.base.first",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/school.rb", "app/services/school_service.rb"],
      relatedFiles: [],
      symbols: ["BaseFirst"],
      tags: ["base-first"]
    });
    writeClaim(cwd, "claims/school/base_second.md", {
      id: "school.base.second",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/school.rb", "app/services/school_service.rb"],
      relatedFiles: [],
      symbols: ["BaseSecond"],
      tags: ["base-second"]
    });
    commitAll(cwd, "Add existing strong overlap");
    const base = gitOutput(cwd, ["rev-parse", "HEAD"]);
    fs.appendFileSync(path.join(cwd, firstPath), "\nReviewed without changing the claim.\n");

    const result = await dispatch(["audit", "--git-diff", "--base", base, "--json"], { cwd });
    const parsed = JSON.parse(result.stdout) as { findings: Array<{ code: string }> };

    expect(result.exitCode).toBe(0);
    expect(parsed.findings.some((finding) => finding.code === "claim.overlap_without_review")).toBe(false);
  });

  test("reports overlap severity that increases from the base revision", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const firstPath = writeClaim(cwd, "claims/school/escalation_first.md", {
      id: "school.escalation.first",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/first.rb"],
      relatedFiles: [],
      symbols: ["FirstSymbol"],
      tags: ["learning"]
    });
    writeClaim(cwd, "claims/school/escalation_second.md", {
      id: "school.escalation.second",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/second.rb"],
      relatedFiles: [],
      symbols: ["SharedSymbol"],
      tags: ["learning"]
    });
    commitAll(cwd, "Add informational overlap");
    const base = gitOutput(cwd, ["rev-parse", "HEAD"]);
    const absoluteFirstPath = path.join(cwd, firstPath);
    fs.writeFileSync(absoluteFirstPath, fs.readFileSync(absoluteFirstPath, "utf8").replace("FirstSymbol", "SharedSymbol"));

    const result = await dispatch(["audit", "--git-diff", "--base", base, "--json"], { cwd });
    const parsed = JSON.parse(result.stdout) as { findings: Array<{ code: string; severity: string }> };

    expect(result.exitCode).toBe(6);
    expect(parsed.findings.some((finding) => finding.code === "claim.overlap_without_review" && finding.severity === "error")).toBe(true);
  });

  test("compares only current overlap pairs against a broad-tag baseline", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    let changedClaimPath = "";

    for (let index = 0; index < 500; index += 1) {
      const claimPath = writeClaim(cwd, `claims/baseline_perf/topic_${index}.md`, {
        id: `baseline_perf.topic_${index}`,
        system: "baseline_perf",
        status: "current",
        sourceFiles: [`src/baseline-perf-${index}.js`],
        relatedFiles: [],
        symbols: [`BaselinePerf${index}`],
        tags: ["learning"]
      });

      if (index === 0) {
        changedClaimPath = claimPath;
      }
    }

    commitAll(cwd, "Add broad-tag baseline");
    const base = gitOutput(cwd, ["rev-parse", "HEAD"]);
    fs.appendFileSync(path.join(cwd, changedClaimPath), "\nReviewed without changing overlap metadata.\n");
    const startedAt = performance.now();
    const result = await dispatch(["audit", "--git-diff", "--base", base, "--json"], { cwd });
    const elapsedMs = performance.now() - startedAt;
    const parsed = JSON.parse(result.stdout) as { findings: Array<{ code: string }> };

    expect(result.exitCode).toBe(0);
    expect(parsed.findings.some((finding) => finding.code === "claim.overlap_without_review")).toBe(false);
    expect(elapsedMs).toBeLessThan(5_000);
  });

  test("warns and retains current findings when baseline memory cannot be parsed", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const relativePath = "docs/agent-memory/claims/repairs/malformed_base.md";
    const absolutePath = path.join(cwd, relativePath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, "---\nid: repairs.malformed_base\n");
    commitAll(cwd, "Add malformed base memory");
    const base = gitOutput(cwd, ["rev-parse", "HEAD"]);
    writeClaim(cwd, "claims/repairs/malformed_base.md", {
      id: "repairs.malformed_base",
      system: "repairs",
      status: "current",
      sourceFiles: ["src/repairs.js"],
      relatedFiles: [],
      symbols: ["resolveStudentOAuthIdentity"],
      tags: ["repairs"]
    });

    const result = await dispatch(["audit", "--git-diff", "--base", base, "--json"], { cwd });
    const parsed = JSON.parse(result.stdout) as { ok: boolean; findings: Array<{ code: string }>; warnings: string[] };

    expect(result.exitCode).toBe(6);
    expect(parsed.ok).toBe(false);
    expect(parsed.findings.some((finding) => finding.code === "claim.overlap_without_review")).toBe(true);
    expect(parsed.warnings.some((warning) => warning.includes("Could not load Git baseline memory"))).toBe(true);
    expect(parsed.warnings.some((warning) => warning.includes("current-tree overlap findings were retained"))).toBe(true);
  });

  test("reports a strong pair when its base review relationship is removed", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    writeClaim(cwd, "claims/school/relation_first.md", {
      id: "school.relation.first",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/school.rb", "app/services/school_service.rb"],
      relatedFiles: [],
      symbols: ["RelationFirst"],
      tags: ["relation-first"]
    });
    writeClaim(cwd, "claims/school/relation_second.md", {
      id: "school.relation.second",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/school.rb", "app/services/school_service.rb"],
      relatedFiles: [],
      symbols: ["RelationSecond"],
      tags: ["relation-second"]
    });
    const graphRelativePath = "docs/agent-memory/graph/auth-tenancy.yaml";
    const graphAbsolutePath = path.join(cwd, graphRelativePath);
    const graphWithoutReviewEdge = fs.readFileSync(graphAbsolutePath, "utf8");
    appendGraphEdge(cwd, {
      source: "school.relation.first",
      target: "school.relation.second",
      relation: "same_area"
    });
    commitAll(cwd, "Add reviewed overlap");
    const base = gitOutput(cwd, ["rev-parse", "HEAD"]);
    fs.writeFileSync(graphAbsolutePath, graphWithoutReviewEdge);

    const result = await dispatch(["audit", "--git-diff", "--base", base], { cwd });

    expect(result.exitCode).toBe(6);
    expect(result.stdout).toContain("school.relation.first");
    expect(result.stdout).toContain("school.relation.second");
  });

  test("strict mode does not suppress overlap findings present at the base revision", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const firstPath = writeClaim(cwd, "claims/school/strict_base_first.md", {
      id: "school.strict_base.first",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/school.rb"],
      relatedFiles: [],
      symbols: ["StrictBaseFirst"],
      tags: ["learning"]
    });
    writeClaim(cwd, "claims/school/strict_base_second.md", {
      id: "school.strict_base.second",
      system: "school",
      status: "current",
      sourceFiles: ["app/models/other.rb"],
      relatedFiles: [],
      symbols: ["StrictBaseSecond"],
      tags: ["learning"]
    });
    commitAll(cwd, "Add legacy overlap");
    const base = gitOutput(cwd, ["rev-parse", "HEAD"]);
    fs.appendFileSync(path.join(cwd, firstPath), "\nReviewed under strict mode.\n");

    const result = await dispatch(["audit", "--git-diff", "--base", base, "--strict"], { cwd });

    expect(result.exitCode).toBe(6);
    expect(result.stdout).toContain("claim.overlap_without_review");
  });

  test("rejects an explicit base ref that cannot be resolved", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    for (const extraArgs of [[], ["--strict"]]) {
      let stderr = "";
      const exitCode = await runCli(
        ["audit", "--git-diff", "--base", "missing-audit-base", ...extraArgs],
        {
          stdout: { write: () => true },
          stderr: {
            write: (chunk: string) => {
              stderr += chunk;
              return true;
            }
          }
        },
        { cwd }
      );

      expect(exitCode).toBe(1);
      expect(stderr).toContain("Could not read Git diff for base ref missing-audit-base");
    }
  });

  test("warns when claim sources changed after last_verified_commit", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const verifiedCommit = gitOutput(cwd, ["rev-parse", "HEAD"]);
    const claimPath = path.join(
      cwd,
      "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md"
    );
    fs.writeFileSync(
      claimPath,
      fs.readFileSync(claimPath, "utf8").replace("last_verified_commit: null", `last_verified_commit: ${verifiedCommit}`)
    );
    commitAll(cwd, "Record claim verification");
    fs.appendFileSync(path.join(cwd, "src/auth.js"), "\n// changed after verification\n");

    const result = await dispatch(["audit", "--changed-files", "src/auth.js", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout) as {
      findings: Array<{ code: string; claimIds: string[]; shared_values: { source_files?: string[] } }>;
    };
    const finding = parsed.findings.find((item) => item.code === "claim.verification_outdated");

    expect(result.exitCode).toBe(0);
    expect(finding?.claimIds).toEqual(["auth.student_oauth.uid_is_tenant_scoped"]);
    expect(finding?.shared_values.source_files).toEqual(["src/auth.js"]);
  });

  test("warns when the target of a symlinked claim source changes", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const claimPath = path.join(cwd, "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md");
    fs.symlinkSync("auth.js", path.join(cwd, "src/auth-link.js"), "file");
    fs.writeFileSync(claimPath, fs.readFileSync(claimPath, "utf8").replace("src/auth.js", "src/auth-link.js"));
    commitAll(cwd, "Record symlinked claim source");
    const verifiedCommit = gitOutput(cwd, ["rev-parse", "HEAD"]);
    fs.writeFileSync(
      claimPath,
      fs.readFileSync(claimPath, "utf8").replace("last_verified_commit: null", `last_verified_commit: ${verifiedCommit}`)
    );
    commitAll(cwd, "Record claim verification");
    fs.appendFileSync(path.join(cwd, "src/auth.js"), "\n// target changed after verification\n");

    const result = await dispatch(["audit", "--changed-files", "src/auth.js", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout) as {
      findings: Array<{ code: string; shared_values: { source_files?: string[] } }>;
    };
    const finding = parsed.findings.find((item) => item.code === "claim.verification_outdated");

    expect(result.exitCode).toBe(0);
    expect(finding?.shared_values.source_files).toEqual(["src/auth.js"]);
  });

  test("warns when a claim source is renamed after last_verified_commit", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const verifiedCommit = gitOutput(cwd, ["rev-parse", "HEAD"]);
    const claimPath = path.join(cwd, "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md");
    fs.writeFileSync(
      claimPath,
      fs.readFileSync(claimPath, "utf8").replace("last_verified_commit: null", `last_verified_commit: ${verifiedCommit}`)
    );
    commitAll(cwd, "Record claim verification");
    fs.renameSync(path.join(cwd, "src/auth.js"), path.join(cwd, "src/auth-renamed.js"));
    commitAll(cwd, "Rename verified source");

    const result = await dispatch(["audit", "--changed-files", "src/auth-renamed.js", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout) as {
      findings: Array<{ code: string; shared_values: { source_files?: string[] } }>;
    };
    const finding = parsed.findings.find((item) => item.code === "claim.verification_outdated");

    expect(finding?.shared_values.source_files).toEqual(["src/auth.js"]);
  });

  test("warns when a claim source has an uncommitted rename", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const verifiedCommit = gitOutput(cwd, ["rev-parse", "HEAD"]);
    const claimPath = path.join(cwd, "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md");
    fs.writeFileSync(
      claimPath,
      fs.readFileSync(claimPath, "utf8").replace("last_verified_commit: null", `last_verified_commit: ${verifiedCommit}`)
    );
    commitAll(cwd, "Record claim verification");
    fs.renameSync(path.join(cwd, "src/auth.js"), path.join(cwd, "src/auth-renamed.js"));

    const result = await dispatch(["audit", "--changed-files", "src/auth-renamed.js", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout) as {
      findings: Array<{ code: string; shared_values: { source_files?: string[] } }>;
    };
    const finding = parsed.findings.find((item) => item.code === "claim.verification_outdated");

    expect(finding?.shared_values.source_files).toEqual(["src/auth.js"]);
  });

  test("normalizes claim source dot segments before verification matching", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const verifiedCommit = gitOutput(cwd, ["rev-parse", "HEAD"]);
    const claimPath = path.join(cwd, "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md");
    fs.writeFileSync(
      claimPath,
      fs
        .readFileSync(claimPath, "utf8")
        .replace("  - src/auth.js", "  - src/../src/auth.js")
        .replace("last_verified_commit: null", `last_verified_commit: ${verifiedCommit}`)
    );
    commitAll(cwd, "Record normalized claim verification");
    fs.appendFileSync(path.join(cwd, "src/auth.js"), "\n// changed after normalized verification\n");

    const result = await dispatch(["audit", "--changed-files", "src/auth.js", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout) as { findings: Array<{ code: string }> };

    expect(parsed.findings.some((finding) => finding.code === "claim.verification_outdated")).toBe(true);
  });

  test("rejects malformed last_verified_commit values", async () => {
    const malformedValues = ["''", "123", "[]", "{}"];

    for (const malformedValue of malformedValues) {
      const cwd = copyFixture(mockApp);
      const relativeClaimPath = "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md";
      const claimPath = path.join(cwd, relativeClaimPath);
      fs.writeFileSync(
        claimPath,
        fs.readFileSync(claimPath, "utf8").replace("last_verified_commit: null", `last_verified_commit: ${malformedValue}`)
      );

      const result = await dispatch(["audit", "--changed-files", relativeClaimPath], { cwd });

      expect(result.exitCode).toBe(6);
      expect(result.stdout).toContain("claim.last_verified_commit_invalid");
      expect(result.stdout).toContain("malformed last_verified_commit");
    }
  });

  test("rejects invalid last_verified_commit values on inactive claims", async () => {
    for (const status of ["stale", "deprecated", "rejected"]) {
      const cwd = copyFixture(mockApp);
      const relativeClaimPath = "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md";
      const claimPath = path.join(cwd, relativeClaimPath);
      fs.writeFileSync(
        claimPath,
        fs
          .readFileSync(claimPath, "utf8")
          .replace("status: current", `status: ${status}`)
          .replace("last_verified_commit: null", "last_verified_commit: HEAD")
      );

      const result = await dispatch(["audit", "--changed-files", relativeClaimPath, "--json"], { cwd });
      const parsed = JSON.parse(result.stdout) as {
        findings: Array<{ code: string; claimIds: string[] }>;
      };
      const finding = parsed.findings.find((item) => item.code === "claim.last_verified_commit_invalid");

      expect(result.exitCode).toBe(6);
      expect(finding?.claimIds).toEqual(["auth.student_oauth.uid_is_tenant_scoped"]);
    }
  });

  test("rejects abbreviated commit IDs in SHA-256 repositories", async () => {
    const cwd = copyFixture(mockApp);
    git(cwd, ["init", "--object-format=sha256"]);
    commitAll(cwd, "Initial SHA-256 commit");
    const abbreviatedCommit = gitOutput(cwd, ["rev-parse", "HEAD"]).slice(0, 40);
    const relativeClaimPath = "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md";
    const claimPath = path.join(cwd, relativeClaimPath);
    fs.writeFileSync(
      claimPath,
      fs.readFileSync(claimPath, "utf8").replace("last_verified_commit: null", `last_verified_commit: ${abbreviatedCommit}`)
    );

    const result = await dispatch(["audit", "--changed-files", relativeClaimPath], { cwd });

    expect(result.exitCode).toBe(6);
    expect(result.stdout).toContain("claim.last_verified_commit_invalid");
    expect(result.stdout).toContain("repository's full immutable Git commit object ID");
  });

  test("rejects an unknown last_verified_commit", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const relativeClaimPath = "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md";
    const claimPath = path.join(cwd, relativeClaimPath);
    fs.writeFileSync(
      claimPath,
      fs.readFileSync(claimPath, "utf8").replace("last_verified_commit: null", "last_verified_commit: missing-commit")
    );

    const result = await dispatch(["audit", "--changed-files", relativeClaimPath], { cwd });

    expect(result.exitCode).toBe(6);
    expect(result.stdout).toContain("claim.last_verified_commit_invalid");
    expect(result.stdout).toContain("missing-commit");
  });

  test("rejects movable last_verified_commit references", async () => {
    const cwd = copyFixture(mockApp);
    initGitHistory(cwd);
    const relativeClaimPath = "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md";
    const claimPath = path.join(cwd, relativeClaimPath);
    fs.writeFileSync(
      claimPath,
      fs.readFileSync(claimPath, "utf8").replace("last_verified_commit: null", "last_verified_commit: HEAD")
    );
    commitAll(cwd, "Record movable verification reference");
    fs.appendFileSync(path.join(cwd, "src/auth.js"), "\n// committed after movable verification\n");
    commitAll(cwd, "Change source after verification");

    const result = await dispatch(["audit", "--changed-files", "src/auth.js"], { cwd });

    expect(result.exitCode).toBe(6);
    expect(result.stdout).toContain("claim.last_verified_commit_invalid");
    expect(result.stdout).toContain("full immutable Git commit object ID");
  });

  test("caches shared verification commit resolutions and failures", () => {
    for (const resolves of [true, false]) {
      const cwd = copyFixture(mockApp);
      const verificationCommit = (resolves ? "a" : "b").repeat(40);
      const invocationLog = path.join(cwd, "git-invocations.log");
      const fakeGit = path.join(cwd, "verification-git");
      fs.mkdirSync(path.join(cwd, ".git/objects"), { recursive: true });
      const resolutionCommand = "--no-replace-objects cat-file --batch-check=%(objectname) %(objecttype)";
      fs.writeFileSync(
        fakeGit,
        `#!/usr/bin/env bash
printf '%s\\n' "$*" >> ${JSON.stringify(invocationLog)}
case "$*" in
  "rev-parse --show-object-format") printf 'sha1\\n' ;;
  "rev-parse --git-path objects") printf '.git/objects\\n' ;;
  "count-objects -v") exit 0 ;;
  ${JSON.stringify(resolutionCommand)}) printf '%s\\n' "${verificationCommit} ${resolves ? "commit" : "missing"}" ;;
  *) exit 9 ;;
esac
`
      );
      fs.chmodSync(fakeGit, 0o755);

      for (const relativeClaimPath of [
        "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md",
        "docs/agent-memory/claims/tenancy/current_tenant_required_for_student_auth.md"
      ]) {
        const claimPath = path.join(cwd, relativeClaimPath);
        fs.writeFileSync(
          claimPath,
          fs
            .readFileSync(claimPath, "utf8")
            .replace("status: current", "status: stale")
            .replace("last_verified_commit: null", `last_verified_commit: ${verificationCommit}`)
        );
      }

      const result = auditMemory({ cwd, changedFiles: ["README.md"], gitBinary: fakeGit });
      const resolutionCalls = fs.readFileSync(invocationLog, "utf8").trim().split("\n").filter((line) => line === resolutionCommand);
      const invalidFindings = result.findings.filter((finding) => finding.code === "claim.last_verified_commit_invalid");

      expect(resolutionCalls).toHaveLength(1);
      expect(invalidFindings).toHaveLength(resolves ? 0 : 2);
    }
  });

  test("stops verification after the first unavailable Git subprocess", () => {
    const cwd = copyFixture(mockApp);
    const stalledGit = path.join(cwd, "stalled-git");
    const verificationCommit = "a".repeat(40);
    fs.writeFileSync(
      stalledGit,
      `#!/usr/bin/env bash
case "$*" in
  "rev-parse --show-object-format") while true; do :; done ;;
  "diff --no-renames --name-only ${verificationCommit}..HEAD") exit 0 ;;
  "rev-parse --is-inside-work-tree") while true; do :; done ;;
  *) exit 9 ;;
esac
`
    );
    fs.chmodSync(stalledGit, 0o755);

    for (const relativeClaimPath of [
      "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md",
      "docs/agent-memory/claims/tenancy/current_tenant_required_for_student_auth.md"
    ]) {
      const claimPath = path.join(cwd, relativeClaimPath);
      fs.writeFileSync(
        claimPath,
        fs.readFileSync(claimPath, "utf8").replace("last_verified_commit: null", `last_verified_commit: ${verificationCommit}`)
      );
    }

    const result = auditMemory({
      cwd,
      changedFiles: ["src/auth.js"],
      gitBinary: stalledGit,
      gitTimeoutMs: 50
    });
    const unavailable = result.findings.filter((finding) => finding.code === "claim.verification_check_unavailable");

    expect(result.ok).toBe(false);
    expect(unavailable).toHaveLength(1);
    expect(unavailable[0].message).toContain("timed out after 50ms");
  });
});
