// Shared helpers for the audit integration tests. Split from audit.test.ts so each
// test file stays under Bun's 50 KB runtime-transpiler-cache threshold: Bun 1.3.0
// fails warm runs of cached test files with "Could not resolve: node:sqlite".
import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const repoRoot = path.resolve(".");
export const mockApp = path.join(repoRoot, "examples/mock-app");

export interface ClaimOptions {
  id: string;
  system?: string;
  status: string;
  sourceFiles: string[];
  relatedFiles: string[];
  symbols: string[];
  routes?: string[];
  tags: string[];
  deprecatedBy?: string;
}

export function copyFixture(source: string): string {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agent-memory-audit-"));
  fs.cpSync(source, target, { recursive: true });
  return target;
}

export function updateMemoryRoot(cwd: string, memoryRoot: string): void {
  const configPath = path.join(cwd, "agent-memory.config.yaml");
  fs.writeFileSync(configPath, fs.readFileSync(configPath, "utf8").replace("memory_root: docs/agent-memory", `memory_root: ${memoryRoot}`));
}

export function updateMemoryRootToRepoRoot(cwd: string): void {
  const configPath = path.join(cwd, "agent-memory.config.yaml");
  const config = fs
    .readFileSync(configPath, "utf8")
    .replace("memory_root: docs/agent-memory", "memory_root: .")
    .replace("  - claims/**/*.md", "  - docs/agent-memory/claims/**/*.md")
    .replace("  - graph/**/*.yaml", "  - docs/agent-memory/graph/**/*.yaml")
    .replace("  - indexes/**/*.yaml", "  - docs/agent-memory/indexes/**/*.yaml")
    .replace("  - recipes/**/*.yaml", "  - docs/agent-memory/recipes/**/*.yaml")
    .replace("  - waivers/**/*.yaml", "  - docs/agent-memory/waivers/**/*.yaml");
  fs.writeFileSync(configPath, config);
}

export function writeClaim(cwd: string, relativeMemoryPath: string, options: ClaimOptions): string {
  const relativePath = path.join("docs/agent-memory", relativeMemoryPath);
  const absolutePath = path.join(cwd, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, renderClaim(options));
  return relativePath.replaceAll(path.sep, "/");
}

export function renderClaim(options: ClaimOptions): string {
  const system = options.system ?? options.id.split(".")[0];
  const routes = options.routes ?? [];
  const deprecatedBy = options.deprecatedBy ? `deprecated_by: ${options.deprecatedBy}\n` : "";

  return `---
id: ${options.id}
type: fact
system: ${system}
status: ${options.status}
confidence: high
severity: important
title: ${options.id}
claim: ${options.id} claim.
${renderYamlField("source_files", options.sourceFiles)}
${renderYamlField("related_files", options.relatedFiles)}
${renderYamlField("symbols", options.symbols)}
${renderYamlField("routes", routes)}
${renderYamlField("tags", options.tags)}
verification:
  - bun test
${deprecatedBy}---

# ${options.id}

## Claim

${options.id} claim.
`;
}

export function renderYamlField(name: string, values: string[]): string {
  return values.length > 0 ? `${name}:\n${values.map((value) => `  - ${value}`).join("\n")}` : `${name}: []`;
}

export function appendGraphEdge(cwd: string, edge: { source: string; target: string; relation: string }): string {
  const relativePath = "docs/agent-memory/graph/auth-tenancy.yaml";
  const absolutePath = path.join(cwd, relativePath);
  fs.appendFileSync(
    absolutePath,
    `
  - source: ${edge.source}
    target: ${edge.target}
    relation: ${edge.relation}
    reason: Audit test relation.
    strength: 100
    bidirectional: false
`
  );
  return relativePath;
}

export function writePlan(cwd: string, relativeMemoryPath: string, options: { id: string; recipe: string }): string {
  const relativePath = path.join("docs/agent-memory", relativeMemoryPath);
  const absolutePath = path.join(cwd, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(
    absolutePath,
    `id: ${options.id}
title: OAuth change
system: auth
status: current
stages:
  - id: inspect
    title: Inspect
    goal: Inspect OAuth behavior.
    recipe_refs:
      - ${options.recipe}
`
  );
  return relativePath.replaceAll(path.sep, "/");
}

export function writeProfile(cwd: string, relativeMemoryPath: string, options: { id: string; priority: string; appliesWhen: string }): string {
  const relativePath = path.join("docs/agent-memory", relativeMemoryPath);
  const absolutePath = path.join(cwd, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(
    absolutePath,
    `id: ${options.id}
title: ${options.id}
status: current
category: review
priority: ${options.priority}
applies_when:
  ${options.appliesWhen}
snippet: Test profile trait.
`
  );
  return relativePath.replaceAll(path.sep, "/");
}

export function initGitHistory(cwd: string): void {
  git(cwd, ["init"]);
  commitAll(cwd, "Initial");
}

export function commitAll(cwd: string, message: string): void {
  git(cwd, ["add", "."]);
  git(cwd, ["-c", "user.name=Agent Memory Test", "-c", "user.email=test@example.test", "commit", "-m", message]);
}

export function git(cwd: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  expect(result.status).toBe(0);
}

export function gitOutput(cwd: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  expect(result.status).toBe(0);
  return result.stdout.trim();
}
