import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dispatch, runCli } from "../../packages/cli/src/router";
import { useTemporaryDirectories } from "./temporary_directories";

const makeTempDirectory = useTemporaryDirectories();
const repoRoot = path.resolve(".");
const mockApp = path.join(repoRoot, "examples/mock-app");

describe("context command", () => {
  test("builds task context with matched claims, related claims, recipes, files, and verification", async () => {
    const cwd = await compiledMockApp();
    const result = await dispatch(["context", "--task", "fix student oauth in ios webview", "--depth", "1"], { cwd });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("# Agent Memory Context");
    expect(result.stdout).toContain("Task: fix student oauth in ios webview");
    expect(result.stdout).toContain("## Matched Claims");
    expect(result.stdout).toContain("auth.student_oauth.uid_is_tenant_scoped");
    expect(result.stdout).toContain("## Related Claims");
    expect(result.stdout).toContain("tenancy.current_tenant.required_for_student_auth");
    expect(result.stdout).toContain("## Matched Recipes");
    expect(result.stdout).toContain("recipe.auth.modify_student_oauth");
    expect(result.stdout).toContain("Matched because:");
    expect(result.stdout).toContain("Current procedure");
    expect(result.stdout).toContain("Independently review");
    expect(result.stdout).toContain("## Verification");
    expect(result.stdout).toContain("bun test");
  });

  test.each(["deprecated", "needs_review"])("labels %s recipes as reference material and keeps their commands out of task verification", async (status) => {
    const cwd = copyFixture(mockApp);
    const file = path.join(cwd, "docs/agent-memory/recipes/auth/modify_student_oauth.yaml");
    replaceStatus(file, status);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("bun test", "historical-check"));
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    const args = ["context", "--task", "student oauth", "--format-version", "1"];
    const result = await dispatch(args, { cwd });
    expect(result.stdout).toContain(`Modify student OAuth safely (${status})`);
    expect(result.stdout).toContain("Reference only");
    expect(result.stdout).toContain("Matched because:");
    expect(result.stdout).not.toContain("historical-check");
    expect(result.stdout).not.toContain("Follow these repository procedures");
    expect(result.stdout).not.toContain("Current procedure");
    const json = JSON.parse((await dispatch([...args, "--json"], { cwd })).stdout);
    expect(json.matchedRecipes[0].verification).toEqual(["historical-check"]);
    expect(json.verificationSteps).not.toContain("historical-check");
  });

  test("renders recipes before claims and relevant files last", async () => {
    const cwd = await compiledMockApp();
    const result = await dispatch(["context", "--task", "fix student oauth in ios webview"], { cwd });
    const position = (heading: string) => result.stdout.indexOf(heading);

    expect(result.exitCode).toBe(0);
    expect(position("## Matched Recipes")).toBeGreaterThan(-1);
    expect(position("## Matched Recipes")).toBeLessThan(position("## Critical Rules and Constraints"));
    expect(position("## Critical Rules and Constraints")).toBeLessThan(position("## Matched Claims"));
    expect(position("## Verification")).toBeLessThan(position("## Relevant Files"));
    expect(result.stdout.trimEnd().split("\n## ").at(-1)?.startsWith("Relevant Files")).toBe(true);
  });

  test("prints each claim body once when a critical claim also matches", async () => {
    const cwd = await compiledMockApp();
    const result = await dispatch(["context", "--task", "fix student oauth in ios webview"], { cwd });
    const body = "Student auth requests must resolve a tenant before constructing an OAuth identity.";

    expect(result.exitCode).toBe(0);
    expect(result.stdout.split(body).length - 1).toBe(1);
    const critical = result.stdout.split("## Critical Rules and Constraints")[1].split("## Matched Claims")[0];
    expect(critical).toContain("Type: constraint");
    expect(critical).toContain("System: tenancy");
    expect(result.stdout).toContain("Shown under Critical Rules and Constraints.");
  });

  test("tells the agent when no recipe matched a task", async () => {
    const cwd = copyFixture(mockApp);
    fs.rmSync(path.join(cwd, "docs/agent-memory/recipes"), { recursive: true });
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    const result = await dispatch(["context", "--task", "fix student oauth"], { cwd });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("No recipe matched this task.");
    expect(result.stdout).toContain("record it as a recipe before finishing");

    const fileOnly = await dispatch(["context", "--changed-files", "README.md"], { cwd });
    expect(fileOnly.stdout).not.toContain("No recipe matched this task.");
  });

  test("labels baseline fallback claims and does not match recipes through them", async () => {
    const cwd = await compiledMockApp();
    const result = await dispatch(["context", "--task", "zzqx unrelated topic", "--format-version", "1"], { cwd });
    const json = JSON.parse((await dispatch(["context", "--task", "zzqx unrelated topic", "--format-version", "1", "--json"], { cwd })).stdout);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("No claims matched this task or these files. Showing baseline claims");
    expect(result.stdout).toContain("No recipe matched this task.");
    expect(json.baselineFallback).toBe(true);
    expect(json.matchedClaims.map((claim: { severity: string }) => claim.severity)).toEqual(["critical", "important"]);
    expect(json.matchedRecipes).toEqual([]);
    // Baseline claims did not match, so they add no related claims, files or verification.
    expect(json.relatedClaims).toEqual([]);
    expect(json.relevantFiles).toEqual([]);
    expect(json.verificationSteps).toEqual([]);
    expect(result.stdout).not.toContain("## Verification");

    const matched = JSON.parse((await dispatch(["context", "--task", "student oauth", "--format-version", "1", "--json"], { cwd })).stdout);
    expect(matched.baselineFallback).toBe(false);
    expect(matched.matchedRecipes.map((recipe: { id: string }) => recipe.id)).toContain("recipe.auth.modify_student_oauth");
  });

  test("an unmatched task does not label explicit recipe requirements as baseline", async () => {
    const cwd = await compiledMockApp();
    const args = ["context", "--task", "zzqx", "--recipe", "recipe.auth.modify_student_oauth", "--format-version", "1"];
    const result = await dispatch(args, { cwd });
    expect(result.stdout).toContain("### auth.student_oauth.uid_is_tenant_scoped");
    expect(result.stdout).not.toContain("baseline");
    const json = JSON.parse((await dispatch([...args, "--json"], { cwd })).stdout);
    expect(json.baselineFallback).toBe(false);
    expect(json.baselineClaimIds).toEqual([]);
  });

  test("claims a selected recipe requires are task context, not baseline, and are not crowded out", async () => {
    const cwd = copyFixture(mockApp);
    for (const index of [1, 2, 3]) {
      writeFactClaim(path.join(cwd, `docs/agent-memory/claims/aaa/filler_${index}.md`), {
        id: `aaa.filler.claim_${index}`,
        title: `Filler claim ${index}`,
        claim: `Filler baseline claim number ${index} sorts ahead of the recipe claims.`
      });
    }
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    const args = ["context", "--task", "zzqx unrelated topic", "--recipe", "recipe.auth.modify_student_oauth", "--budget", "small", "--format-version", "1"];
    const json = JSON.parse((await dispatch([...args, "--json"], { cwd })).stdout);
    const human = (await dispatch(args, { cwd })).stdout;
    const matchedIds = json.matchedClaims.map((claim: { id: string }) => claim.id);

    expect(json.baselineFallback).toBe(true);
    expect(matchedIds).toEqual(expect.arrayContaining(["auth.student_oauth.uid_is_tenant_scoped", "tenancy.current_tenant.required_for_student_auth"]));
    expect(matchedIds).toHaveLength(3);
    expect(json.baselineClaimIds).toEqual(["aaa.filler.claim_1"]);
    expect(human).not.toContain("Showing baseline claims");
    expect(human).toContain("### aaa.filler.claim_1 (baseline)");
    expect(human).not.toContain("uid_is_tenant_scoped (baseline)");
    // The required claims keep their related claims and files.
    expect(json.relatedClaims.length).toBeGreaterThan(0);
    expect(json.relevantFiles).toEqual(expect.arrayContaining(["src/auth.js"]));
  });

  test.each(["current", "deprecated"])("accounts for a %s second-pass recipe before filling baseline slots", async status => {
    const cwd = copyFixture(mockApp);
    const memory = path.join(cwd, "docs/agent-memory");
    const authId = "auth.student_oauth.uid_is_tenant_scoped";
    writeRecipe(cwd, ["tenancy.current_tenant.required_for_student_auth"]);
    replaceStatus(path.join(memory, "recipes/auth/modify_student_oauth.yaml"), status);
    const auth = path.join(memory, "claims/auth/student_oauth_uid_is_tenant_scoped.md");
    fs.writeFileSync(path.join(cwd, "src/identity.js"), "");
    fs.writeFileSync(auth, fs.readFileSync(auth, "utf8").replace("src/auth.js", "src/identity.js").replace("bun test", "verify-identity"));
    fs.mkdirSync(path.join(memory, "profiles"), { recursive: true });
    fs.writeFileSync(path.join(memory, "profiles/auth.yaml"), `id: profile_trait.review.identity
title: Identity review
category: risk_lens
priority: high
status: current
applies_when:
  systems: [auth]
snippet: Check identity boundaries.
`);
    const args = ["context", "--task", "zzqx", "--recipe", "recipe.auth.recipe_limit", "--depth", "0", "--budget", "small", "--json"];
    for (const crowded of [false, true]) {
      if (crowded) {
        for (const name of ["one", "two"]) {
          const file = path.join(memory, `claims/aaa/${name}.md`);
          writeFactClaim(file, { id: `aaa.filler.${name}`, title: `Filler ${name}`, claim: `Baseline claim ${name}.` });
          fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("severity: normal", "severity: critical"));
        }
      }
      expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
      const json = JSON.parse((await dispatch(args, { cwd })).stdout);
      expect(json.matchedRecipes.map((recipe: { id: string }) => recipe.id)).toEqual(["recipe.auth.recipe_limit", "recipe.auth.modify_student_oauth"]);
      const ids = json.matchedClaims.map((claim: { id: string }) => claim.id);
      expect(ids.length).toBeLessThanOrEqual(3);
      expect(ids.includes(authId) && !json.baselineClaimIds.includes(authId)).toBe(status === "current");
      expect(json.verificationSteps.includes("verify-identity")).toBe(status === "current");
      expect(json.relevantFiles.includes("src/identity.js")).toBe(status === "current");
      expect(json.profileTraits.length).toBe(status === "current" ? 1 : 0);
    }
  });

  test("keeps the most severe baseline claims when recipe requirements take a slot", async () => {
    const cwd = copyFixture(mockApp);
    for (const name of ["alpha", "beta", "required"]) {
      writeFactClaim(path.join(cwd, `docs/agent-memory/claims/aaa/${name}.md`), {
        id: `aaa.baseline.${name}`, title: `Baseline ${name}`, claim: `Baseline claim for ${name}.`
      });
    }
    writeRecipe(cwd, ["aaa.baseline.required"]);
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    const args = ["context", "--task", "zzqx", "--recipe", "recipe.auth.recipe_limit", "--budget", "small", "--json"];
    const json = JSON.parse((await dispatch(args, { cwd })).stdout);
    expect(json.matchedClaims.map((claim: { id: string }) => claim.id)).toEqual([
      "aaa.baseline.required", "tenancy.current_tenant.required_for_student_auth", "auth.student_oauth.uid_is_tenant_scoped"
    ]);
  });

  test("budgets related claims by unused edges and retains graph verification for baseline matches", async () => {
    const cwd = copyFixture(mockApp);
    fs.writeFileSync(path.join(cwd, "src/audit.js"), "");
    writeClaim(cwd, { id: "auth.audit.log", title: "Audit log", sourceFile: "src/audit.js" });
    const file = path.join(cwd, "docs/agent-memory/claims/auth/log.md");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("bun test", "verify-audit"));
    fs.appendFileSync(path.join(cwd, "docs/agent-memory/graph/auth-tenancy.yaml"), `
  - source: auth.student_oauth.uid_is_tenant_scoped
    target: tenancy.current_tenant.required_for_student_auth
    relation: same_area
    strength: 20
  - source: auth.student_oauth.uid_is_tenant_scoped
    target: auth.audit.log
    relation: requires
    strength: 90
`);
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    for (const task of [[], ["--task", "zzqx"]]) {
      const args = ["context", ...task, "--recipe", "recipe.auth.modify_student_oauth", "--budget", "small", "--json"];
      const json = JSON.parse((await dispatch(args, { cwd })).stdout);
      expect(json.relatedClaims.map((item: { relation: { strength: number } }) => item.relation.strength)).toEqual([95, 90]);
      expect(json.relevantFiles).toContain("src/audit.js");
      expect(json.verificationSteps).toContain("verify-audit");
      expect(json.baselineClaimIds).toEqual([]);
    }
  });

  test("lists each related claim once when several matched claims reach it", async () => {
    const cwd = copyFixture(mockApp);
    const claimsDir = path.join(cwd, "docs/agent-memory/claims");
    writeFactClaim(path.join(claimsDir, "auth/session_cookie_is_tenant_scoped.md"), {
      id: "auth.session.cookie_is_tenant_scoped",
      title: "Session cookie is tenant scoped",
      claim: "Student session cookies carry the tenant so oauth refresh stays inside one tenant."
    });
    writeFactClaim(path.join(claimsDir, "ops/audit_log_records_tenant.md"), {
      id: "ops.audit_log.records_tenant",
      title: "Audit log records tenant",
      claim: "Every audit log entry records the tenant that performed the action."
    });
    fs.writeFileSync(
      path.join(cwd, "docs/agent-memory/graph/audit.yaml"),
      `id: graph.audit
name: Audit relationships

edges:
  - source: auth.student_oauth.uid_is_tenant_scoped
    target: ops.audit_log.records_tenant
    relation: same_area
    strength: 60
  - source: auth.session.cookie_is_tenant_scoped
    target: ops.audit_log.records_tenant
    relation: same_area
    strength: 50
`
    );
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    const result = await dispatch(["context", "--task", "student oauth session cookie", "--budget", "full", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);
    const relatedIds: string[] = parsed.relatedClaims.map((related: { claim: { id: string } }) => related.claim.id);

    expect(result.exitCode).toBe(0);
    expect(parsed.matchedClaims.map((claim: { id: string }) => claim.id)).toEqual(
      expect.arrayContaining(["auth.student_oauth.uid_is_tenant_scoped", "auth.session.cookie_is_tenant_scoped"])
    );
    expect(relatedIds.filter((id) => id === "ops.audit_log.records_tenant")).toHaveLength(1);
    expect(new Set(relatedIds).size).toBe(relatedIds.length);
  });

  test("lists a related claim under its strongest relation whichever seed reaches it first", async () => {
    const cwd = copyFixture(mockApp);
    const claimsDir = path.join(cwd, "docs/agent-memory/claims");
    writeFactClaim(path.join(claimsDir, "auth/session_cookie_is_tenant_scoped.md"), {
      id: "auth.session.cookie_is_tenant_scoped",
      title: "Session cookie is tenant scoped",
      claim: "Student session cookies carry the tenant so oauth refresh stays inside one tenant."
    });
    writeFactClaim(path.join(claimsDir, "ops/audit_log_records_tenant.md"), {
      id: "ops.audit_log.records_tenant",
      title: "Audit log records tenant",
      claim: "Every audit log entry records the tenant that performed the action."
    });
    fs.writeFileSync(
      path.join(cwd, "docs/agent-memory/graph/audit.yaml"),
      `id: graph.audit
name: Audit relationships

edges:
  - source: auth.student_oauth.uid_is_tenant_scoped
    target: ops.audit_log.records_tenant
    relation: same_area
    strength: 90
  - source: auth.session.cookie_is_tenant_scoped
    target: ops.audit_log.records_tenant
    relation: requires
    strength: 40
`
    );
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    for (const task of ["student oauth session cookie", "session cookie student oauth"]) {
      const parsed = JSON.parse((await dispatch(["context", "--task", task, "--budget", "full", "--json"], { cwd })).stdout);
      const audit = parsed.relatedClaims.filter((related: { claim: { id: string } }) => related.claim.id === "ops.audit_log.records_tenant");
      expect(audit).toHaveLength(1);
      expect(audit[0].relation.relation).toBe("requires");
    }
  });

  test("lists verification steps that differ only by a Run prefix once, recipes first", async () => {
    const cwd = copyFixture(mockApp);
    const claimPath = path.join(cwd, "docs/agent-memory/claims/tenancy/current_tenant_required_for_student_auth.md");
    fs.writeFileSync(claimPath, fs.readFileSync(claimPath, "utf8").replace("verification:\n  - bun test", "verification:\n  - Run bun test."));
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);

    const result = await dispatch(["context", "--task", "fix student oauth in ios webview", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.verificationSteps).toEqual(["bun test"]);
  });

  test("preserves distinct quoted arguments and trailing periods in commands", async () => {
    const cwd = copyFixture(mockApp);
    const file = path.join(cwd, "docs/agent-memory/recipes/auth/modify_student_oauth.yaml");
    fs.appendFileSync(file, '  - bun test -t "a  b"\n  - bun test -t "a b"\n  - bun test .\n');
    expect((await dispatch(["compile"], { cwd })).exitCode).toBe(0);
    const result = await dispatch(["context", "--task", "student oauth", "--json"], { cwd });
    expect(JSON.parse(result.stdout).verificationSteps).toEqual(["bun test", 'bun test -t "a  b"', 'bun test -t "a b"', "bun test ."]);
  });

  test("handles punctuation in task text without FTS syntax errors", async () => {
    const cwd = await compiledMockApp();
    const result = await dispatch(["context", "--task", "fix ios-webview oauth", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.matchedClaims.some((claim: { id: string }) => claim.id === "auth.student_oauth.uid_is_tenant_scoped")).toBe(true);
  });

  test("builds changed-file context using claim files and watched indexes", async () => {
    const cwd = await compiledMockApp();
    const result = await dispatch(["context", "--changed-files", "src/auth.js", "--budget", "small"], { cwd });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("## Changed Files");
    expect(result.stdout).toContain("src/auth.js");
    expect(result.stdout).toContain("auth.student_oauth.uid_is_tenant_scoped");
    expect(result.stdout).toContain("recipe.auth.modify_student_oauth");
    expect(result.stdout).toContain("## Relevant Files");
  });

  test("normalizes changed-file paths to repo-relative form", async () => {
    const cwd = await compiledMockApp();
    const result = await dispatch(["context", "--changed-files", "./src/auth.js", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.changedFiles).toEqual(["src/auth.js"]);
    expect(parsed.relevantFiles).toContain("src/auth.js");
    expect(parsed.relevantFiles).not.toContain("./src/auth.js");
  });

  test("normalizes absolute changed-file paths to repo-relative form", async () => {
    const cwd = await compiledMockApp();
    const absolutePath = path.join(cwd, "src/auth.js");
    const result = await dispatch(["context", "--changed-files", absolutePath, "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.changedFiles).toEqual(["src/auth.js"]);
    expect(parsed.matchedClaims.some((claim: { id: string }) => claim.id === "auth.student_oauth.uid_is_tenant_scoped")).toBe(true);
  });

  test("builds git-diff context", async () => {
    const cwd = await compiledMockApp();
    initGitHistory(cwd);
    fs.appendFileSync(path.join(cwd, "src/auth.js"), "\n// changed by context test\n");

    const result = await dispatch(["context", "--git-diff"], { cwd });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("src/auth.js");
    expect(result.stdout).toContain("auth.student_oauth.uid_is_tenant_scoped");
  });

  test("supports JSON output", async () => {
    const cwd = await compiledMockApp();
    const result = await dispatch(["context", "--task", "student oauth tenant", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.matchedClaims.some((claim: { id: string }) => claim.id === "auth.student_oauth.uid_is_tenant_scoped")).toBe(true);
    expect(parsed.relatedClaims.some((related: { claim: { id: string } }) => related.claim.id === "tenancy.current_tenant.required_for_student_auth")).toBe(true);
    expect(parsed.recipes[0].id).toBe("recipe.auth.modify_student_oauth");
    expect(parsed.recipes[0].score).toBeUndefined();
    expect(parsed.recipes[0].reasons).toBeUndefined();
    expect(parsed.matchedRecipes[0].id).toBe("recipe.auth.modify_student_oauth");
    expect(parsed.matchedRecipes[0].score).toBeGreaterThan(0);
    expect(parsed.matchedRecipes[0].reasons.length).toBeGreaterThan(0);
    expect(parsed.matchedRecipes[0].reasons.some((reason: { code: string }) => reason.code === "fts_match")).toBe(true);
    expect(parsed.verificationSteps).toContain("bun test");
  });

  test("expands explicit recipe context with required claims", async () => {
    const cwd = await compiledMockApp();
    const result = await dispatch(["context", "--recipe", "recipe.auth.modify_student_oauth", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.matchedRecipes[0].id).toBe("recipe.auth.modify_student_oauth");
    expect(parsed.matchedRecipes[0].reasons).toContainEqual({
      code: "explicit_recipe",
      detail: "recipe.auth.modify_student_oauth"
    });
    expect(parsed.matchedClaims.map((claim: { id: string }) => claim.id)).toContain("auth.student_oauth.uid_is_tenant_scoped");
    expect(parsed.matchedClaims.map((claim: { id: string }) => claim.id)).toContain("tenancy.current_tenant.required_for_student_auth");
    expect(parsed.verificationSteps).toContain("bun test");
  });

  test("resolves explicit inactive recipes", async () => {
    const cwd = copyFixture(mockApp);
    replaceStatus(path.join(cwd, "docs/agent-memory/recipes/auth/modify_student_oauth.yaml"), "stale");
    const compile = await dispatch(["compile"], { cwd });
    expect(compile.exitCode).toBe(0);

    const result = await dispatch(["context", "--recipe", "recipe.auth.modify_student_oauth", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.matchedRecipes[0]).toMatchObject({
      id: "recipe.auth.modify_student_oauth",
      status: "stale"
    });
    expect(parsed.matchedRecipes[0].reasons).toContainEqual({
      code: "explicit_recipe",
      detail: "recipe.auth.modify_student_oauth"
    });
    expect(parsed.warnings).toContain("recipe.auth.modify_student_oauth has status stale.");
  });

  test("caps required claims expanded from explicit recipes", async () => {
    const cwd = copyFixture(mockApp);
    const requiredClaimIds = [
      "auth.student_oauth.uid_is_tenant_scoped",
      "tenancy.current_tenant.required_for_student_auth",
      "auth.recipe_limit.extra_one",
      "auth.recipe_limit.extra_two",
      "auth.recipe_limit.extra_three"
    ];

    writeClaim(cwd, {
      id: "auth.recipe_limit.extra_one",
      title: "Extra recipe limit claim one",
      sourceFile: "src/auth.js"
    });
    writeClaim(cwd, {
      id: "auth.recipe_limit.extra_two",
      title: "Extra recipe limit claim two",
      sourceFile: "src/tenant.js"
    });
    writeClaim(cwd, {
      id: "auth.recipe_limit.extra_three",
      title: "Extra recipe limit claim three",
      sourceFile: "src/auth.js"
    });
    writeRecipe(cwd, requiredClaimIds);

    const compile = await dispatch(["compile"], { cwd });
    expect(compile.exitCode).toBe(0);

    const result = await dispatch(["context", "--recipe", "recipe.auth.recipe_limit", "--budget", "small", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.matchedRecipes[0].id).toBe("recipe.auth.recipe_limit");
    expect(parsed.matchedClaims.map((claim: { id: string }) => claim.id)).toEqual(requiredClaimIds.slice(0, 3));
  });

  test("uses configured recipe match limit", async () => {
    const cwd = copyFixture(mockApp);
    const configPath = path.join(cwd, "agent-memory.config.yaml");
    fs.writeFileSync(
      configPath,
      fs.readFileSync(configPath, "utf8").replace("include_inferred_edges_by_default: false", "include_inferred_edges_by_default: false\n  recipe_match_limit: 1")
    );
    writeSimpleRecipe(cwd, "recipe.auth.recipe_limit_extra", "recipe_limit_extra.yaml");

    const compile = await dispatch(["compile"], { cwd });
    expect(compile.exitCode).toBe(0);

    const result = await dispatch(["context", "--task", "student oauth tenant", "--budget", "full", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.matchedRecipes).toHaveLength(1);
  });

  test("honors configured recipe diagnostics setting", async () => {
    const cwd = await compiledMockAppWithConfig((config) =>
      config.replace("include_inferred_edges_by_default: false", "include_inferred_edges_by_default: false\n  include_recipe_diagnostics: false")
    );

    const result = await dispatch(["context", "--task", "student oauth tenant", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.matchedRecipes[0].id).toBe("recipe.auth.modify_student_oauth");
    expect(parsed.matchedRecipes[0].reasons).toEqual([]);
  });

  test("uses configured context defaults when command flags are omitted", async () => {
    const cwd = await compiledMockAppWithConfig((config) =>
      config.replace("default_budget: medium", "default_budget: small").replace("default_depth: 1", "default_depth: 0")
    );

    const result = await dispatch(["context", "--task", "student oauth", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.budget).toBe("small");
    expect(parsed.depth).toBe(0);
    expect(parsed.relatedClaims).toEqual([]);
  });

  test("uses configured inferred-edge default when command flag is omitted", async () => {
    const cwd = await compiledMockAppWithConfig((config) =>
      config.replace("include_inferred_edges_by_default: false", "include_inferred_edges_by_default: true")
    );

    const result = await dispatch(["context", "--task", "student oauth tenant", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.relatedClaims.some((related: { relation: { origin: string } }) => related.relation.origin === "inferred")).toBe(true);
  });

  test("lets context command flags override configured defaults", async () => {
    const cwd = await compiledMockAppWithConfig((config) =>
      config
        .replace("default_budget: medium", "default_budget: small")
        .replace("default_depth: 1", "default_depth: 0")
        .replace("include_inferred_edges_by_default: false", "include_inferred_edges_by_default: true")
    );

    const result = await dispatch(
      ["context", "--task", "student oauth tenant", "--budget", "full", "--depth", "1", "--no-include-inferred", "--json"],
      { cwd }
    );
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(parsed.budget).toBe("full");
    expect(parsed.depth).toBe(1);
    expect(parsed.relatedClaims.length).toBeGreaterThan(0);
    expect(parsed.relatedClaims.some((related: { relation: { origin: string } }) => related.relation.origin === "inferred")).toBe(false);
  });

  test("surfaces directly matched stale claims with warnings", async () => {
    const cwd = copyFixture(mockApp);
    const claimPath = path.join(cwd, "docs/agent-memory/claims/auth/student_oauth_uid_is_tenant_scoped.md");
    fs.writeFileSync(claimPath, fs.readFileSync(claimPath, "utf8").replace("status: current", "status: stale"));

    const compile = await dispatch(["compile"], { cwd });
    expect(compile.exitCode).toBe(0);

    const result = await dispatch(["context", "--task", "student oauth", "--json"], { cwd });
    const parsed = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(
      parsed.matchedClaims.some(
        (claim: { id: string; status: string }) => claim.id === "auth.student_oauth.uid_is_tenant_scoped" && claim.status === "stale"
      )
    ).toBe(true);
    expect(parsed.warnings).toContain("auth.student_oauth.uid_is_tenant_scoped has status stale.");
  });

  test("reports missing compiled database", async () => {
    const cwd = copyFixture(mockApp);
    let stderr = "";
    const exitCode = await runCli(
      ["context", "--task", "student oauth"],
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

    expect(exitCode).toBe(7);
    expect(stderr).toContain("Compiled memory database not found");
    expect(stderr).toContain("agent-memory compile");
  });
});

async function compiledMockApp(): Promise<string> {
  const cwd = copyFixture(mockApp);
  const compile = await dispatch(["compile"], { cwd });
  expect(compile.exitCode).toBe(0);
  return cwd;
}

async function compiledMockAppWithConfig(updateConfig: (config: string) => string): Promise<string> {
  const cwd = copyFixture(mockApp);
  const configPath = path.join(cwd, "agent-memory.config.yaml");
  fs.writeFileSync(configPath, updateConfig(fs.readFileSync(configPath, "utf8")));
  const compile = await dispatch(["compile"], { cwd });
  expect(compile.exitCode).toBe(0);
  return cwd;
}

function writeFactClaim(filePath: string, claim: { id: string; title: string; claim: string }): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    `---
id: ${claim.id}
type: fact
system: ${claim.id.split(".")[0]}
status: current
confidence: high
severity: normal

title: ${claim.title}

claim: ${claim.claim}

source_files:
  - src/tenant.js

tags:
  - tenancy

verification:
  - bun test

last_verified_commit: null
---

# ${claim.title}

## Claim

${claim.claim}
`
  );
}

function copyFixture(source: string): string {
  const target = makeTempDirectory("agent-memory-context-");
  fs.cpSync(source, target, { recursive: true });
  return target;
}

function initGitHistory(cwd: string): void {
  expect(spawnSync("git", ["init"], { cwd, encoding: "utf8" }).status).toBe(0);
  expect(spawnSync("git", ["add", "."], { cwd, encoding: "utf8" }).status).toBe(0);
  expect(
    spawnSync("git", ["-c", "user.name=Agent Memory Test", "-c", "user.email=test@example.test", "commit", "-m", "Initial"], {
      cwd,
      encoding: "utf8"
    }).status
  ).toBe(0);
}

function writeClaim(cwd: string, claim: { id: string; title: string; sourceFile: string }): void {
  const idParts = claim.id.split(".");
  const fileName = `${idParts[idParts.length - 1]}.md`;
  const targetPath = path.join(cwd, "docs/agent-memory/claims/auth", fileName);
  fs.writeFileSync(
    targetPath,
    `---
id: ${claim.id}
type: fact
system: auth
status: current
confidence: high
severity: important

title: ${claim.title}

claim: ${claim.title} is required for recipe limit regression coverage.

source_files:
  - ${claim.sourceFile}

related_files: []
symbols: []
routes: []
tags:
  - auth
verification:
  - bun test

last_verified_commit: null
---

# ${claim.title}
`
  );
}

function replaceStatus(filePath: string, nextStatus: string): void {
  fs.writeFileSync(filePath, fs.readFileSync(filePath, "utf8").replace("status: current", `status: ${nextStatus}`));
}

function writeRecipe(cwd: string, requiredClaimIds: string[]): void {
  const targetPath = path.join(cwd, "docs/agent-memory/recipes/auth/recipe_limit.yaml");
  fs.writeFileSync(
    targetPath,
    `id: recipe.auth.recipe_limit
title: Recipe limit regression
system: auth
status: current

required_claims:
${requiredClaimIds.map((id) => `  - ${id}`).join("\n")}

intent_triggers:
  - recipe limit regression

relevant_files:
  - src/auth.js

steps:
  - Keep required claims within the selected context budget.

verification:
  - bun test
`
  );
}

function writeSimpleRecipe(cwd: string, id: string, fileName: string): void {
  const targetPath = path.join(cwd, "docs/agent-memory/recipes/auth", fileName);
  fs.writeFileSync(
    targetPath,
    `id: ${id}
title: Student OAuth tenant recipe
system: auth
status: current

required_claims:
  - auth.student_oauth.uid_is_tenant_scoped

intent_triggers:
  - student oauth tenant

relevant_files:
  - src/auth.js

steps:
  - Review tenant-scoped OAuth behavior.

verification:
  - bun test
`
  );
}
