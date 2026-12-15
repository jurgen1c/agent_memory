import { NotFoundError } from "../../../core/src/errors";
import { PACKAGE_NAME, PACKAGE_VERSION } from "../../../core/src/version";

interface HelpTopic {
  name: string;
  purpose: string;
  usage: string[];
  examples: string[];
  agentNotes: string[];
  phase: string;
}

const TOPICS: HelpTopic[] = [
  {
    name: "help",
    purpose: "Show command purpose, usage, examples, and agent notes.",
    usage: ["agent-memory help", "agent-memory help <command>"],
    examples: ["agent-memory help", "agent-memory help init"],
    agentNotes: ["Use help before inventing memory file structure or command flags."],
    phase: "Phase 1"
  },
  {
    name: "init",
    purpose: "Scaffold memory files and agent instructions in a consuming repository.",
    usage: [
      "agent-memory init --yes",
      "agent-memory init --yes --memory-key org-repository",
      "agent-memory init --yes --local",
      "agent-memory init --yes --wrapper",
      "agent-memory init --yes --local --package-manager npm",
      "agent-memory init --yes --wrapper --package-manager bun",
      "agent-memory init --yes --agent codex",
      "agent-memory init --yes --agent generic",
      "agent-memory init --yes --agent codex --skill-location .agents",
      "agent-memory init --yes --instructions-file CLAUDE.md",
      "agent-memory init --yes --instructions-file AGENTS.md --instructions-file CLAUDE.md",
      "agent-memory init --yes --install-hooks",
      "agent-memory init --yes --force"
    ],
    examples: [
      "agent-memory init --yes --memory-key org-repository --agent codex --install-hooks",
      "agent-memory init --yes --local --package-manager npm",
      "agent-memory init --yes --agent codex",
      "agent-memory init --yes --instructions-file AGENTS.md --instructions-file CLAUDE.md",
      "agent-memory init --yes --wrapper --package-manager bun"
    ],
    agentNotes: [
      "Fresh init defaults to global storage, retrieval format 2, and the agent-memory command; --local changes storage only. Existing configs without retrieval.default_format_version remain on format 1; follow it with agent-memory sync and agent-memory doctor. Use --local for config schema 1 with local storage, --wrapper to add bin/memory in global mode, and --memory-key to override offline key derivation. Safe to run repeatedly. Existing files are skipped unless --force is passed; configured instruction files keep local content and refresh only the managed agent-memory section. Repeat --instructions-file for multiple agent instruction targets. Use --skill-location with exactly one --agent target."
    ],
    phase: "Phase 2"
  },
  {
    name: "compile",
    purpose: "Compile canonical Markdown and YAML memory into the configured SQLite cache.",
    usage: ["agent-memory compile", "agent-memory compile --db .agent-memory/memory.sqlite", "agent-memory compile --json", "agent-memory compile --verbose"],
    examples: ["agent-memory compile", "agent-memory compile --verbose", "agent-memory compile --json"],
    agentNotes: [
      "Output reports the effective database path and compiled artifact counts; --verbose also reports repository and canonical memory roots.",
      "SQLite is generated cache, not source of truth, and should not be committed. In global mode the effective path is derived from AGENT_MEMORY_HOME, memory_key, and checkout identity."
    ],
    phase: "Phase 5"
  },
  {
    name: "validate",
    purpose: "Validate config, claims, graphs, indexes, recipes, and coverage rules.",
    usage: [
      "agent-memory validate",
      "agent-memory validate --json",
      "agent-memory validate --strict",
      "agent-memory validate --changed-files file1 file2"
    ],
    examples: ["agent-memory validate --json", "agent-memory validate --strict"],
    agentNotes: ["Validation prevents drift, broken references, missing evidence, and ambiguous memory."],
    phase: "Phase 4"
  },
  {
    name: "categories",
    phase: "AM-92",
    purpose: "List repository concern vocabulary and optional eligible claim counts (v2).",
    usage: ["agent-memory categories list [--counts] [--system SYSTEM] [--status STATUS] [--budget small|medium|full] [--max-bytes N] [--json]"],
    examples: ["agent-memory categories list --counts --json", "agent-memory query --format-version 2 --category security --json"],
    agentNotes: ["Includes zero-count categories and virtual uncategorized. Repeated system/status values are OR; facets are AND. Default statuses: current, proposed, needs_review. Complete vocabulary and filters must fit the UTF-8 byte cap; otherwise BUDGET_TOO_SMALL. Counts do not expand dependencies."]
  },
  {
    name: "query",
    purpose: "Search compiled memory by text and metadata.",
    usage: [
      'agent-memory query "student oauth tenant"',
      'agent-memory query "student oauth tenant" --system auth',
      'agent-memory query "student oauth tenant" --status current',
      'agent-memory query "student oauth tenant" --limit 20',
      'agent-memory query "student oauth tenant" --include-stale',
      'agent-memory query "student oauth tenant" --json'
    ],
    examples: ['agent-memory query "oauth" --system auth', 'agent-memory query "oauth" --json'],
    agentNotes: ["Requires a compiled SQLite database. Prefer query over manually scanning memory files."],
    phase: "Phase 6"
  },
  {
    name: "show",
    purpose: "Show one compiled claim and optionally its graph-related claims.",
    usage: ["agent-memory show <claim-id>", "agent-memory show <claim-id> --include-related", "agent-memory show <claim-id> --depth 2", "agent-memory show <claim-id> --json"],
    examples: [
      "agent-memory show auth.student_oauth.uid_is_tenant_scoped",
      "agent-memory show auth.student_oauth.uid_is_tenant_scoped --include-related"
    ],
    agentNotes: ["Use show when you need exact claim metadata, source files, tags, or related constraints."],
    phase: "Phase 6"
  },
  {
    name: "system",
    purpose: "Summarize compiled memory for one system.",
    usage: ["agent-memory system <system>", "agent-memory system <system> --json"],
    examples: ["agent-memory system auth", "agent-memory system tenancy --json"],
    agentNotes: ["Use system before editing a subsystem to inspect its critical claims, recipes, watched files, and graph activity."],
    phase: "Phase 6"
  },
  {
    name: "recipes",
    purpose: "List, search, and show reusable workflow recipes.",
    usage: [
      "agent-memory recipes list",
      "agent-memory recipes list --include-inactive",
      'agent-memory recipes search "student oauth"',
      'agent-memory recipes search "student oauth" --changed-files src/auth.js',
      "agent-memory recipes search \"student oauth\" --limit 5",
      "agent-memory recipes search \"student oauth\" --include-inactive",
      "agent-memory recipes show recipe.auth.modify_student_oauth",
      "agent-memory recipes show recipe.auth.modify_student_oauth --json"
    ],
    examples: ['agent-memory recipes search "student oauth"', "agent-memory recipes show recipe.auth.modify_student_oauth"],
    agentNotes: ["Requires a compiled SQLite database. Search hides stale, deprecated, and rejected recipes unless --include-inactive is passed."],
    phase: "Phase 11"
  },
  {
    name: "plans",
    purpose: "Deprecated. Search plan templates and manage local generated plan runs; removal is planned for the next minor release.",
    usage: [
      "agent-memory plans templates list",
      "agent-memory plans templates show plan_template.auth.oauth_change",
      'agent-memory plans suggest --task "change student oauth provider"',
      'agent-memory plans new --task "change student oauth provider"',
      'agent-memory plans new --template plan_template.auth.oauth_change --task "change student oauth provider"',
      "agent-memory plans show plan_run.20260702.oauth_change.1234abcd",
      "agent-memory plans next plan_run.20260702.oauth_change.1234abcd",
      "agent-memory plans complete-stage plan_run.20260702.oauth_change.1234abcd --stage inspect --evidence \"tests passed\"",
      "agent-memory plans block-stage plan_run.20260702.oauth_change.1234abcd --stage inspect --reason \"waiting on API docs\"",
      "agent-memory plans finish plan_run.20260702.oauth_change.1234abcd --confirm-unresolved",
      "agent-memory plans prune --completed --older-than 7d",
      "agent-memory plans promote plan_run.20260702.oauth_change.1234abcd --to-template"
    ],
    examples: [
      'agent-memory plans suggest --task "change student oauth provider"',
      'agent-memory plans new --template plan_template.auth.oauth_change --task "change student oauth provider"',
      "agent-memory context --plan plan_run.20260702.oauth_change.1234abcd --stage inspect"
    ],
    agentNotes: [
      "Deprecated: capture reusable workflows as recipes (agent-memory new recipe) and use your own task planning for one-off work. Every plans command prints a deprecation notice on stderr.",
      "Plan runs are generated local state under .agent-memory/plans. Finish or prune them instead of treating completed runs as durable memory."
    ],
    phase: "Contextual Workflows Phase 4"
  },
  {
    name: "profiles",
    purpose: "List, inspect, and match small profile traits for task-specific context guidance.",
    usage: [
      "agent-memory profiles list",
      "agent-memory profiles list --include-inactive",
      "agent-memory profiles show profile_trait.review.findings_first",
      'agent-memory profiles match --task "review auth changes"',
      'agent-memory profiles match --task "review auth changes" --changed-files src/auth.js',
      "agent-memory profiles match --recipe recipe.auth.modify_student_oauth",
      "agent-memory profiles match --system auth",
      "agent-memory profiles match --profile review",
      "agent-memory profiles match --profile-trait profile_trait.review.findings_first",
      "agent-memory profiles match --task \"review auth changes\" --json"
    ],
    examples: [
      'agent-memory profiles match --task "review auth changes"',
      "agent-memory profiles show profile_trait.review.findings_first",
      "agent-memory context --task \"review auth changes\" --profile review"
    ],
    agentNotes: ["Profile traits are memory context, not instruction hierarchy. Treat them as lower priority than system, developer, user, and repository instructions."],
    phase: "Contextual Workflows Phase 5"
  },
  {
    name: "registry",
    purpose: "Inspect and safely maintain the user-local global storage registry.",
    usage: [
      "agent-memory registry list",
      "agent-memory registry list --json",
      "agent-memory registry show <memory-key>",
      "agent-memory registry show <memory-key> --json",
      "agent-memory registry doctor",
      "agent-memory registry doctor --json",
      "agent-memory registry prune",
      "agent-memory registry prune --force",
      "agent-memory registry prune --force --json"
    ],
    examples: [
      "agent-memory registry list",
      "agent-memory registry show org-repository --json",
      "agent-memory registry doctor",
      "agent-memory registry prune"
    ],
    agentNotes: [
      "Registry output identifies the global home, memory keys, checkout roots, effective database paths, and stale or unsafe generated state. Use doctor before prune and show <memory-key> when diagnosing a moved checkout or collision.",
      "Registry commands inspect generated global state only. Prune is a dry run unless --force (or --yes) is supplied, removes stale entries only, and never deletes repository config, custom wrappers, or canonical docs/agent-memory content."
    ],
    phase: "Global Storage AM-72"
  },
  {
    name: "templates",
    purpose: "List, show, or copy built-in claim templates.",
    usage: [
      "agent-memory templates list",
      "agent-memory templates show claim:fact",
      "agent-memory templates show claim:constraint",
      "agent-memory templates copy claim:fact --to /tmp/fact.md",
      "agent-memory templates copy claim:fact --to /tmp/fact.md --force"
    ],
    examples: ["agent-memory templates list", "agent-memory templates show claim:constraint"],
    agentNotes: ["Use templates before creating claims so the durable memory shape stays consistent."],
    phase: "Phase 3"
  },
  {
    name: "new",
    purpose: "Create new memory artifacts from templates.",
    usage: [
      "agent-memory new claim --type fact --system auth --title \"Student OAuth UID is tenant scoped\"",
      "agent-memory new claim --interactive",
      "agent-memory new claim --type rule --system ci --severity critical",
      "agent-memory new claim --type fact --system auth --title \"Student OAuth UID is tenant scoped\" --source-file src/auth.js",
      "agent-memory new claim --type fact --system auth --title \"Student OAuth UID is tenant scoped\" --id auth.student_oauth.uid_is_tenant_scoped",
      "agent-memory new recipe --system auth --title \"Modify OAuth safely\" --trigger \"change oauth\" --step \"Inspect current identity resolution\" --verification-step \"bun test\"",
      "agent-memory new recipe --interactive"
    ],
    examples: [
      "agent-memory new claim --type fact --system auth --title \"Student OAuth UID is tenant scoped\"",
      "agent-memory new claim --type constraint --system auth --id auth.ios_webview.cookies_not_reliable --title \"Cookies are not reliable in iOS webview\"",
      "agent-memory new recipe --system auth --title \"Modify OAuth safely\" --source-file src/auth.js"
    ],
    agentNotes: [
      "Creates needs_review drafts and avoids overwriting existing artifacts. Claims start at low confidence; promote them only after replacing placeholders and completing verification. Prefer first-class YAML recipes over legacy recipe claims."
    ],
    phase: "Phase 3"
  },
  {
    name: "context",
    purpose: "Build task-ready memory context for agent work.",
    usage: [
      'agent-memory context --task "fix student oauth"',
      "agent-memory context --changed-files file1 file2",
      "agent-memory context --git-diff",
      "agent-memory context --task \"fix auth\" --budget small|medium|full",
      "agent-memory context --task \"fix auth\" --depth 2",
      "agent-memory context --task \"fix auth\" --include-inferred",
      "agent-memory context --task \"fix auth\" --no-include-inferred",
      "agent-memory context --recipe recipe.auth.modify_student_oauth",
      "agent-memory context --plan plan_run.20260702.oauth_change.1234abcd --stage inspect",
      "agent-memory context --task \"review auth\" --profile review",
      "agent-memory context --task \"review auth\" --profile-trait profile_trait.review.findings_first",
      "agent-memory context --task \"fix auth\" --json"
    ],
    examples: ['agent-memory context --changed-files src/auth.js', "agent-memory context --git-diff"],
    agentNotes: ["Requires a compiled SQLite database. Run this before editing code in a memory-enabled repo."],
    phase: "Phase 7"
  },
  {
    name: "coverage",
    purpose: "Check whether changed watched files have related memory updates or valid waivers.",
    usage: [
      "agent-memory coverage --changed-files file1 file2",
      "agent-memory coverage --git-diff",
      "agent-memory coverage --git-diff --base origin/main",
      "agent-memory coverage --git-diff --json"
    ],
    examples: ["agent-memory coverage --changed-files src/auth.js", "agent-memory coverage --git-diff --base origin/main"],
    agentNotes: ["Returns exit code 6 when watched code changed without a related claim, index, recipe, or waiver."],
    phase: "Phase 9"
  },
  {
    name: "audit",
    purpose: "Audit changed memory for deterministic stale-claim risks.",
    usage: [
      "agent-memory audit --changed-files file1 file2",
      "agent-memory audit --git-diff",
      "agent-memory audit --git-diff --base origin/main",
      "agent-memory audit --git-diff --json",
      "agent-memory audit --git-diff --strict",
      "agent-memory audit --format-version 2 --json",
      "agent-memory audit --quality [--limit N] [--json]"
    ],
    examples: ["agent-memory audit --changed-files docs/agent-memory/claims/auth/example.md", "agent-memory audit --git-diff --base origin/main", "agent-memory audit --quality"],
    agentNotes: [
      "Returns exit code 6 for strong unreviewed overlap or invalid stale markers; weak file overlap and tag-only overlap are advisory.",
      "Use --strict to retain legacy blocking behavior for every overlap and related-claim review finding.",
      "Use --quality to rank all non-deprecated claims by advisory signals (boilerplate or missing rationale, procedures stored as claims, single-file facts, overlong claims, decisions without provenance) for rewriting or pruning. It always exits 0.",
      "Audit follows retrieval.default_format_version (legacy apps default to 1). Explicit --format-version overrides it. Use --format-version 2 for separate structure, cache, verification metadata and Git check states. Git verification never executes stored commands or establishes claim truth."
    ],
    phase: "Phase 9"
  },
  {
    name: "doctor",
    purpose: "Check whether the compiled SQLite database is present, fresh, and compatible.",
    usage: ["agent-memory doctor", "agent-memory doctor --json"],
    examples: ["agent-memory doctor", "agent-memory doctor --json"],
    agentNotes: [
      "Output reports the effective database path plus freshness, schema, package, config, and repository checks with remediation for warnings.",
      "Use doctor when retrieval commands fail, after switching branches, or after moving a repository. Run agent-memory sync when the generated database is missing or stale."
    ],
    phase: "Phase 8"
  },
  {
    name: "sync",
    purpose: "Refresh the memory database and run validation and health checks.",
    usage: ["agent-memory sync", "agent-memory sync --json"],
    examples: ["agent-memory sync", "agent-memory sync --json", "bin/memory sync"],
    agentNotes: [
      "Output reports the effective database path, compiled counts, validation status, and doctor status.",
      "Use sync after init, pull, checkout, rebase, merge, canonical memory changes, or before agent work. bin/memory is the optional wrapper/local compatibility entry point."
    ],
    phase: "Phase 8"
  },
  {
    name: "upgrade",
    purpose: "Refresh generated repository support files while preserving local settings.",
    usage: [
      "agent-memory upgrade",
      "agent-memory upgrade --write",
      "agent-memory upgrade --write --force",
      "agent-memory upgrade --global",
      "agent-memory upgrade --global --write",
      "agent-memory upgrade --global --write --memory-key org-repository",
      "agent-memory upgrade --json",
      "agent-memory upgrade --adopt-retrieval --format-version 2 --json",
      "agent-memory upgrade --adopt-retrieval --format-version 2 --write",
      "agent-memory upgrade --adopt-retrieval --format-version 2 --default-format-version 2 --write"
    ],
    examples: [
      "agent-memory upgrade",
      "agent-memory upgrade --write",
      "agent-memory upgrade --global",
      "agent-memory upgrade --global --write --memory-key org-repository"
    ],
    agentNotes: [
      "Adoption requires --adopt-retrieval --format-version 2. Add --default-format-version 2 to preview/apply the per-app CLI default, or 1 to restore legacy defaults. Recompile after applying. Without this option the current default is preserved. Dry-run inventories only this checkout with fingerprints and advisory review signals. --write applies support/config and managed guidance only; canonical memory is never rewritten. --global is incompatible: migrate separately. Stale adoption inputs exit 5; invalid canonical/safe-path preflight exits 4 with no writes. Custom guidance is preserved unless forced. See packaged docs/features/category-retrieval/adoption.md for reviewed semantic changes and rollback.",
      "Dry-run by default. Normal upgrade preserves config values and unknown fields while adding defaults. Use --global first to preview local-to-global migration, then repeat with --write: it writes version 2, memory_key, and global scope transactionally; refreshes managed instructions, generated skills, and generated hooks; and preserves bin/memory plus the local SQLite cache.",
      "After a written migration, run agent-memory sync and agent-memory doctor. Remove a generated wrapper only when the written migration output explicitly marks cleanup as safe; custom wrappers remain preserved for manual review. Preserve the local cache unless you make a separate backup or retention decision. --memory-key overrides key derivation but does not bypass safe repository identity validation. Use --force only to replace eligible custom skill or hook files."
    ],
    phase: "Maintenance"
  },
  {
    name: "install-hooks",
    purpose: "Install configured non-blocking git hooks that sync from the repository root using the available command.",
    usage: ["agent-memory install-hooks", "agent-memory install-hooks --force", "agent-memory install-hooks --json"],
    examples: ["agent-memory install-hooks", "agent-memory install-hooks --force"],
    agentNotes: ["Hooks use agent-memory in global CLI-first mode or bin/memory when a usable wrapper exists, and warn without blocking git operations."],
    phase: "Phase 8"
  },
  {
    name: "ui",
    purpose: "Serve a local browser UI for inspecting and reviewing repository memory.",
    usage: ["agent-memory ui", "agent-memory ui --port 0", "agent-memory ui --host 127.0.0.1 --port 4317", "agent-memory ui --json"],
    examples: ["agent-memory ui", "agent-memory ui --port 0"],
    agentNotes: ["The UI binds locally by default and uses a session token for write actions."],
    phase: "Future UI"
  },
  {
    name: "install-skill",
    purpose: "Install agent-specific repository memory instructions from configured paths.",
    usage: [
      "agent-memory install-skill --agent codex",
      "agent-memory install-skill --agent generic",
      "agent-memory install-skill --agent codex --kind migration",
      "agent-memory install-skill --agent codex --kind migration --location .agents --refresh-legacy",
      "agent-memory install-skill --agent codex --location .codex",
      "agent-memory install-skill --agent generic --location .agents",
      "agent-memory install-skill --agent codex --location .agent-skills",
      "agent-memory install-skill --agent codex --path .codex/skills/repo-memory/SKILL.md",
      "agent-memory install-skill --agent codex --force",
      "agent-memory install-skill --agent generic --json"
    ],
    examples: ["agent-memory install-skill --agent codex", "agent-memory install-skill --agent codex --kind migration"],
    agentNotes: [
      "Use --location for roots like .codex, .agents, or .claude; migration skills write under repo-memory-migration.",
      "Rerunning refreshes unedited generated files and restores missing references. Review pre-hash files for local changes, then repeat the same command with --refresh-legacy to refresh them at the selected --location or --path. Edited hashed files and handwritten files still require --force."
    ],
    phase: "Phase 10"
  },
  {
    name: "migrate-docs",
    purpose: "Plan or create current memory drafts from existing repository docs.",
    usage: [
      "agent-memory migrate-docs --from docs/canonical --classify",
      "agent-memory migrate-docs --from docs/canonical --classify --force",
      "agent-memory migrate-docs --system-map .agent-memory/migrations/docs-canonical.yaml",
      "agent-memory migrate-docs --system-map .agent-memory/migrations/docs-canonical.yaml --automatic",
      "agent-memory migrate-docs --from docs/legacy --system auth",
      "agent-memory migrate-docs --from docs/legacy --system auth --automatic",
      "agent-memory migrate-docs --from docs/legacy --system auth --automatic --force",
      "agent-memory migrate-docs --from docs/legacy --system auth --json"
    ],
    examples: [
      "agent-memory migrate-docs --from docs/canonical --classify",
      "agent-memory migrate-docs --system-map .agent-memory/migrations/docs-canonical.yaml --automatic",
      "agent-memory migrate-docs --from docs/legacy --system auth",
      "agent-memory migrate-docs --from docs/legacy --system auth --automatic"
    ],
    agentNotes: [
      "For broad folders, first run --classify, review or edit the generated system map, then run --system-map with --automatic.",
      "Rerunning --classify skips an existing system map unless --force is passed.",
      "The --system value is still required for focused single-system migrations; it is the lowercase memory namespace for generated claim IDs and paths.",
      "Automatic mode creates needs_review, low-confidence drafts; agents must review and split them into precise atomic claims."
    ],
    phase: "Phase 10"
  },
  {
    name: "agent-manifest",
    purpose: "Return machine-readable command descriptions and repo-specific memory paths for agents.",
    usage: ["agent-memory agent-manifest", "agent-memory agent-manifest --json"],
    examples: ["agent-memory agent-manifest --json"],
    agentNotes: ["Use this when an agent needs a compact list of available memory commands."],
    phase: "Phase 10"
  }
];

export function renderHelp(topicName?: string): string {
  if (topicName) {
    const topic = TOPICS.find((candidate) => candidate.name === topicName);

    if (!topic) {
      throw new NotFoundError(`Unknown help topic: ${topicName}`, {
        details: [`Known topics: ${TOPICS.map((topic) => topic.name).join(", ")}`]
      });
    }

    const v2 = ["query", "context", "show"].includes(topicName) ? "\n\nRetrieval defaults: new apps use v2; existing apps without retrieval.default_format_version stay v1. Explicit --format-version overrides the per-app setting for query/context/show/audit.\nV2 retrieval:\n  --format-version 2 --json --budget small|medium|full --max-bytes N\n  query/context: --task TEXT, --changed-files PATH..., --symbol VALUE, --route VALUE\n  Repeated --category/--tag/--system/--status filters use OR within each facet, AND across facets.\n  --limit N caps optional roots; --depth 0..10 caps optional graph expansion only.\n  --baseline explicitly enables zero-match fallback. --include-inferred adds optional inferred edges.\n  Tasks use Unicode NFKC lowercase prefix OR tokens (maximum 64 KiB).\n  Budgets are complete UTF-8 envelope bytes: 4096/16384/65536; max-bytes accepts 512..16777216.\n  show v2 returns the complete body/metadata/sections or BUDGET_TOO_SMALL.\n  Check taskMatches, completeness, reasons, warnings and omitted counts.\n  CACHE_STALE or CACHE_SCHEMA_UNSUPPORTED requires compile in the selected checkout.\n  Use categories list to discover concern tags; category-only browsing needs no task. Unknown categories/systems/statuses are errors; unknown ordinary tags match nothing. Default statuses: current, proposed, needs_review. Required dependencies may cross all facets with outsideFilters. context also accepts --recipe ID, --plan ID --stage ID, --profile ALIAS and --profile-trait ID. Existing selectors/eligibility apply; complete recipe and plan-stage requirements enter the same closure. Collections report empty/no_match/matched/not_requested and totalEligible/matched before byte packing. Query collections are not_requested. All command suggestions are suggested_not_run." : "";
    return renderTopic(topic) + v2;
  }

  return [
    `${PACKAGE_NAME} ${PACKAGE_VERSION}`,
    "",
    "Repository-local agent memory based on atomic claims, graph relationships, recipes, and generated indexes.",
    "",
    "Usage:",
    "  agent-memory <command> [options]",
    "",
    "Available now:",
    "  help                 Show command help.",
    "  init                 Scaffold memory files and agent instructions in a consuming repository.",
    "  templates            List, show, and copy built-in templates.",
    "  new                  Create a safe claim or recipe draft.",
    "  validate             Validate canonical memory files.",
    "  compile              Build the configured SQLite memory cache.",
    "  categories           List concern vocabulary and optional eligible counts (v2).",
    "  query                Search compiled claims.",
    "  show                 Show one compiled claim.",
    "  system               Summarize compiled memory for one system.",
    "  recipes              List, search, and show reusable workflow recipes.",
    "  plans                Deprecated: search workflow templates and manage plan runs.",
    "  profiles             Match task-specific profile traits for context guidance.",
    "  registry             Inspect and maintain global registry state.",
    "  context              Build agent-ready task or file context.",
    "  coverage             Check watched-file memory coverage.",
    "  audit                Audit deterministic stale-claim risks.",
    "  doctor               Check compiled database health.",
    "  sync                 Compile, validate, and doctor memory.",
    "  upgrade              Refresh generated support files for a newer agent-memory version.",
    "  install-hooks        Install non-blocking git sync hooks.",
    "  ui                   Serve the local memory review UI.",
    "  install-skill        Install agent memory instructions.",
    "  migrate-docs         Plan or draft memory from existing docs.",
    "  agent-manifest       Print machine-readable agent command metadata.",
    "  --version            Print package version.",
    "",
    "Planned command groups:",
    "  governance",
    "",
    "Examples:",
    "  agent-memory help",
    "  agent-memory help context",
    "  agent-memory --version",
    "",
    "Agent Notes:",
    "  Canonical memory lives in docs/agent-memory; generated SQLite follows the configured local or global scope.",
    "  Do not treat SQLite as source of truth.",
    "  Use command help instead of inventing file formats."
  ].join("\n");
}

function renderTopic(topic: HelpTopic): string {
  return [
    `agent-memory ${topic.name}`,
    "",
    `Phase: ${topic.phase}`,
    "",
    "Purpose:",
    `  ${topic.purpose}`,
    "",
    "Usage:",
    ...topic.usage.map((line) => `  ${line}`),
    "",
    "Examples:",
    ...topic.examples.map((line) => `  ${line}`),
    "",
    "Agent Notes:",
    ...topic.agentNotes.map((line) => `  ${line}`)
  ].join("\n");
}
