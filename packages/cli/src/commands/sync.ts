import { syncMemory, type SyncResult } from "../../../core/src/sync";
import type { ExitCode } from "../../../core/src/types";
import { AgentMemoryError } from "../../../core/src/errors";

export interface SyncCommandContext {
  cwd?: string;
}

export interface SyncCommandResult {
  exitCode: ExitCode;
  stdout: string;
}

export async function runSyncCommand(args: string[], context: SyncCommandContext = {}): Promise<SyncCommandResult> {
  const json = parseSyncArgs(args);
  const result = await syncMemory({ cwd: context.cwd });

  return {
    exitCode: result.doctor.healthy ? 0 : 5,
    stdout: json ? JSON.stringify(result, null, 2) : renderSyncResult(result)
  };
}

function parseSyncArgs(args: string[]): boolean {
  let json = false;

  for (const arg of args) {
    if (arg === "--json") {
      json = true;
      continue;
    }

    throw new AgentMemoryError(`Unknown sync option: ${arg}`, {
      details: ["Run `agent-memory help sync` for usage."]
    });
  }

  return json;
}

function renderSyncResult(result: SyncResult): string {
  const lines = [
    "Agent Memory synced.",
    "",
    `Database: ${result.compile.databasePath}`,
    `Claims: ${result.compile.counts.claims}`,
    `Relations: ${result.compile.counts.explicitRelations + result.compile.counts.inferredRelations}`,
    `Validation: ${result.validation.valid ? "passed" : "failed"}`,
    `Doctor: ${result.doctor.healthy ? "passed" : "warnings"}`
  ];

  if (result.compile.warnings.length > 0) {
    lines.push(
      "",
      `Missing referenced files (${result.compile.warnings.length}); update the claims' source_files/related_files or deprecate claims that no longer apply:`,
      ...result.compile.warnings.map((warning) => `- ${warning}`)
    );
  }

  const doctorWarnings = result.doctor.checks.filter((check) => check.status !== "ok");

  if (doctorWarnings.length > 0) {
    lines.push("", "Doctor warnings:");

    for (const check of doctorWarnings) {
      lines.push(`- ${check.name}: ${check.message}`, ...(check.remediation ? [`  ${check.remediation}`] : []));
    }
  }

  return lines.join("\n");
}
