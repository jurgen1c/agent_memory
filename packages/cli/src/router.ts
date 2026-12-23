import { withDefaultFormatVersion } from "./commands/format_default";
import { runCategoriesCommand } from "./commands/categories";
import { runRetrievalV2Command, usesV2Retrieval } from "./commands/retrieval_v2";
import { AgentMemoryError, formatError, NotFoundError, toAgentMemoryError } from "../../core/src/errors";
import type { ExitCode } from "../../core/src/types";
import { PACKAGE_NAME, PACKAGE_VERSION } from "../../core/src/version";
import { runAgentManifestCommand } from "./commands/agent_manifest";
import { runVersionedAuditCommand } from "./commands/audit";
import { runCompileCommand } from "./commands/compile";
import { runContextCommand } from "./commands/context";
import { runCoverageCommand } from "./commands/coverage";
import { runDoctorCommand } from "./commands/doctor";
import { renderHelp } from "./commands/help";
import { runInstallHooksCommand } from "./commands/install_hooks";
import { runInstallSkillCommand } from "./commands/install_skill";
import { runMigrateDocsCommand } from "./commands/migrate_docs";
import { runInitCommand } from "./commands/init";
import { runNewCommand } from "./commands/new";
import { runPlansCommand } from "./commands/plans";
import { runProfilesCommand } from "./commands/profiles";
import { runQueryCommand } from "./commands/query";
import { runRegistryCommand } from "./commands/registry";
import { runRecipesCommand } from "./commands/recipes";
import { runShowCommand } from "./commands/show";
import { runSystemCommand } from "./commands/system";
import { runSyncCommand } from "./commands/sync";
import { runTemplatesCommand } from "./commands/templates";
import { runUiCommand } from "./commands/ui";
import { runUpgradeCommand } from "./commands/upgrade";
import { runValidateCommand } from "./commands/validate";
import { PLANS_DEPRECATION_NOTICE } from "../../core/src/plans";

export interface CliStreams {
  stdout: Pick<NodeJS.WriteStream, "write">;
  stderr: Pick<NodeJS.WriteStream, "write">;
}

export interface CliResult {
  exitCode: ExitCode;
  stdout?: string;
  stderr?: string;
}

export interface CliContext {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** Deprecation notices go to stderr so JSON on stdout stays parseable. */
function withDeprecationNotice<T extends CliResult>(result: T, notice: string): T {
  return { ...result, stderr: result.stderr ? `${notice}\n${result.stderr}` : notice };
}

export async function runCli(args: string[], streams: CliStreams = process, context: CliContext = {}): Promise<ExitCode> {
  try {
    const result = await dispatch(args, context);

    if (result.stdout) {
      streams.stdout.write(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`);
    }

    if (result.stderr) {
      streams.stderr.write(result.stderr.endsWith("\n") ? result.stderr : `${result.stderr}\n`);
    }

    return result.exitCode;
  } catch (error) {
    const agentMemoryError = toAgentMemoryError(error);
    streams.stderr.write(`${formatError(agentMemoryError)}\n`);
    return agentMemoryError.exitCode;
  }
}

export async function dispatch(args: string[], context: CliContext = {}): Promise<CliResult> {
  const [command, ...rest] = args;

  if (!command || command === "help" || command === "--help" || command === "-h") {
    return {
      exitCode: 0,
      stdout: renderHelp(command === "help" ? rest[0] : undefined)
    };
  }

  if (command === "--version" || command === "-v" || command === "version") {
    return {
      exitCode: 0,
      stdout: `${PACKAGE_NAME} ${PACKAGE_VERSION}`
    };
  }

  if (command === "categories") {
    if (rest.includes("--help") || rest.includes("-h")) return { exitCode: 0, stdout: renderHelp("categories") };
    return runCategoriesCommand(rest, context.cwd);
  }

  if (command === "init") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("init")
      };
    }

    return {
      exitCode: 0,
      stdout: runInitCommand(rest, { cwd: context.cwd })
    };
  }

  if (command === "templates") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("templates")
      };
    }

    return {
      exitCode: 0,
      stdout: runTemplatesCommand(rest, context.cwd)
    };
  }

  if (command === "validate") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("validate")
      };
    }

    return runValidateCommand(rest, { cwd: context.cwd });
  }

  if (command === "compile") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("compile")
      };
    }

    return runCompileCommand(rest, { cwd: context.cwd });
  }

  if (command === "query") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("query")
      };
    }

    const versionedArgs = withDefaultFormatVersion(rest, context.cwd);
    if (usesV2Retrieval(versionedArgs, command)) return runRetrievalV2Command("query", versionedArgs, context.cwd);
    return runQueryCommand(rest, { cwd: context.cwd });
  }

  if (command === "show") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("show")
      };
    }

    const versionedArgs = withDefaultFormatVersion(rest, context.cwd);
    if (usesV2Retrieval(versionedArgs, command)) return runRetrievalV2Command("show", versionedArgs, context.cwd);
    return runShowCommand(rest, { cwd: context.cwd });
  }

  if (command === "recipes") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("recipes")
      };
    }

    return runRecipesCommand(rest, { cwd: context.cwd });
  }

  if (command === "plans") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("plans")
      };
    }

    return withDeprecationNotice(await runPlansCommand(rest, { cwd: context.cwd }), PLANS_DEPRECATION_NOTICE);
  }

  if (command === "profiles") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("profiles")
      };
    }

    return runProfilesCommand(rest, { cwd: context.cwd });
  }

  if (command === "registry") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("registry")
      };
    }

    return runRegistryCommand(rest, { env: context.env });
  }

  if (command === "system") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("system")
      };
    }

    return runSystemCommand(rest, { cwd: context.cwd });
  }

  if (command === "context") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("context")
      };
    }

    const versionedArgs = withDefaultFormatVersion(rest, context.cwd);
    const result = usesV2Retrieval(versionedArgs, command)
      ? await runRetrievalV2Command("context", versionedArgs, context.cwd)
      : await runContextCommand(rest, { cwd: context.cwd });
    const usesPlan = rest.some((arg) => arg === "--plan" || arg.startsWith("--plan="));
    return usesPlan ? withDeprecationNotice(result, PLANS_DEPRECATION_NOTICE) : result;
  }

  if (command === "coverage") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("coverage")
      };
    }

    return runCoverageCommand(rest, { cwd: context.cwd });
  }

  if (command === "audit") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("audit")
      };
    }

    return runVersionedAuditCommand(withDefaultFormatVersion(rest, context.cwd), { cwd: context.cwd });
  }

  if (command === "doctor") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("doctor")
      };
    }

    return runDoctorCommand(rest, { cwd: context.cwd });
  }

  if (command === "sync") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("sync")
      };
    }

    return runSyncCommand(rest, { cwd: context.cwd });
  }

  if (command === "upgrade") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("upgrade")
      };
    }

    return runUpgradeCommand(rest, { cwd: context.cwd });
  }

  if (command === "install-hooks") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("install-hooks")
      };
    }

    return runInstallHooksCommand(rest, { cwd: context.cwd });
  }

  if (command === "ui") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("ui")
      };
    }

    return runUiCommand(rest, { cwd: context.cwd });
  }

  if (command === "install-skill") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("install-skill")
      };
    }

    return runInstallSkillCommand(rest, { cwd: context.cwd });
  }

  if (command === "agent-manifest") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("agent-manifest")
      };
    }

    return runAgentManifestCommand(rest, { cwd: context.cwd });
  }

  if (command === "migrate-docs") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("migrate-docs")
      };
    }

    return runMigrateDocsCommand(rest, { cwd: context.cwd });
  }

  if (command === "new") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return {
        exitCode: 0,
        stdout: renderHelp("new")
      };
    }

    return {
      exitCode: 0,
      stdout: await runNewCommand(rest, { cwd: context.cwd })
    };
  }

  throw new NotFoundError(`Unknown command: ${command}`, {
    details: ["Run `agent-memory help` to see available commands."]
  });
}

export function assertNoArgs(command: string, args: string[]): void {
  if (args.length > 0) {
    throw new AgentMemoryError(`Unexpected arguments for ${command}: ${args.join(" ")}`);
  }
}
