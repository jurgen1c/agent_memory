import fs from "node:fs";
import path from "node:path";
import {
  findGitRepositoryRoot,
  isPathInside,
  nearestExistingAncestor,
  PathContainmentError,
  resolveContainedPath,
  type ResolvedContainedPath
} from "@jurgen1c/agent-core/repository";
import { AgentMemoryError } from "./errors";
import type { RepoInfo } from "./types";

// Match Git's discovery boundary. The helper includes stopAt in its search,
// whereas Git stops before entering a ceiling directory from below.
function gitDiscoveryLimit(cwd: string): string | undefined {
  const ceilings = process.env.GIT_CEILING_DIRECTORIES;
  if (!ceilings) return undefined;
  const ancestor = nearestExistingAncestor(cwd);
  if (!ancestor) return undefined;
  const start = fs.realpathSync(ancestor);
  let limit: string | undefined;
  for (const entry of ceilings.split(path.delimiter)) {
    if (!path.isAbsolute(entry) || !fs.existsSync(entry)) continue;
    const ceiling = fs.realpathSync(entry);
    if (ceiling === start || !isPathInside(ceiling, start)) continue;
    const child = path.join(ceiling, path.relative(ceiling, start).split(path.sep)[0]);
    if (!limit || isPathInside(limit, child)) limit = child;
  }
  return limit;
}

export function findRepoRoot(cwd = process.cwd()): RepoInfo {
  const resolvedCwd = path.resolve(cwd);
  const root = findGitRepositoryRoot(resolvedCwd, { stopAt: gitDiscoveryLimit(resolvedCwd) });

  if (root !== null) {
    return {
      root,
      detectedBy: "git",
      warnings: []
    };
  }

  return {
    root: resolvedCwd,
    detectedBy: "cwd",
    warnings: ["Not inside a git repository; using current working directory as repo root."]
  };
}

export function resolveInsideRepo(repoRoot: string, targetPath: string): string {
  if (path.isAbsolute(targetPath)) {
    return path.normalize(targetPath);
  }

  return path.resolve(repoRoot, targetPath);
}

/** Resolve a source reference even when the last file or directory is missing. */
export function resolveReferenceTarget(repoRoot: string, reference: ResolvedContainedPath): string {
  const { absolutePath, existingAncestorPath, realExistingAncestorPath, realRootPath } = reference;
  let realPath = realExistingAncestorPath;
  if (absolutePath === existingAncestorPath) return realPath;

  // The nearest existing ancestor stops before a dangling link. Walk the
  // remaining components in filesystem order so links followed by .. resolve
  // relative to their physical parent. Bound expansion in case of a cycle.
  const pending = path.relative(existingAncestorPath, absolutePath).split(path.sep).reverse();
  let links = 0;
  while (pending.length) {
    const next = path.resolve(realPath, pending.pop()!);
    if (!isPathInside(realRootPath, next)) throw new AgentMemoryError(`Reference escapes the repository: ${absolutePath}`);
    let stat: fs.Stats | undefined;
    try {
      stat = fs.lstatSync(next, { throwIfNoEntry: false });
    } catch (error) {
      // A directory replaced by a file makes each former descendant missing.
      // Keep walking so any later .. still goes through containment checks.
      if (!(error instanceof Error && "code" in error && error.code === "ENOTDIR")) throw error;
    }
    if (!stat?.isSymbolicLink()) {
      realPath = next;
      continue;
    }
    if (++links > 40) throw new AgentMemoryError(`Too many symbolic links in reference: ${absolutePath}`);
    let target = fs.readlinkSync(next);
    if (path.isAbsolute(target)) {
      const root = [realRootPath, path.resolve(repoRoot)].find(root => target === root || target.startsWith(root + path.sep));
      if (!root) throw new AgentMemoryError(`Reference escapes the repository: ${absolutePath}`);
      realPath = realRootPath;
      target = target.slice(root.length);
    }
    pending.push(...target.split(path.sep).filter(Boolean).reverse());
  }
  return realPath;
}

/** Compare output targets through directory aliases even before the files exist. */
export function canonicalTargetIdentity(filePath: string): string {
  const absolutePath = path.resolve(filePath);
  const existingAncestor = nearestExistingAncestor(absolutePath);
  if (existingAncestor === null) return absolutePath;
  return path.resolve(fs.realpathSync(existingAncestor), path.relative(existingAncestor, absolutePath));
}

export function resolveRepoOutputPath(repoRoot: string, targetPath: string): string {
  if (path.isAbsolute(targetPath)) {
    return path.normalize(targetPath);
  }

  try {
    return resolveContainedPath(repoRoot, targetPath, { rejectFinalSymlink: true }).absolutePath;
  } catch (error) {
    if (!(error instanceof PathContainmentError)) throw error;
    const throughSymlink = error.reason === "symlink_escape" || error.reason === "final_symlink";
    throw new AgentMemoryError(
      throughSymlink
        ? `Relative output path escapes repository root through a symlink: ${targetPath}`
        : `Relative output path escapes repository root: ${targetPath}`,
      {
        details: ["Use a path inside the repository, or an absolute path when writing outside the repository is intentional."],
        cause: error
      }
    );
  }
}

/**
 * Resolves a file that lives beside an already resolved skill file, such as its
 * references or a sibling skill. Inside the repository the result gets the same
 * containment and symlink checks as the skill itself. A skill configured outside the
 * repository on purpose keeps its files beside it.
 */
export function resolveRepoSiblingOutputPath(repoRoot: string, absoluteBasePath: string, relativePath: string): string {
  const target = path.join(path.dirname(absoluteBasePath), relativePath);
  if (path.isAbsolute(absoluteBasePath) && !isPathInside(repoRoot, absoluteBasePath) && !isPathInside(repoRoot, target)) {
    return target;
  }

  return resolveRepoOutputPath(repoRoot, path.relative(repoRoot, target));
}

export function normalizeRepoRelativePath(repoRoot: string, targetPath: string): string {
  return normalizeRepoRelative(repoRoot, targetPath, false);
}

export function normalizeRepoRelativeOutputPath(repoRoot: string, targetPath: string): string {
  return normalizeRepoRelative(repoRoot, targetPath, true);
}

function normalizeRepoRelative(repoRoot: string, targetPath: string, rejectFinalSymlink: boolean): string {
  const portablePath = targetPath.replaceAll("\\", "/");

  if (path.posix.isAbsolute(portablePath) || path.win32.isAbsolute(targetPath)) {
    throw new AgentMemoryError(`Path must be repository-relative: ${targetPath}`, {
      details: ["Choose a path inside the repository."]
    });
  }

  try {
    const resolved = resolveContainedPath(repoRoot, portablePath, { rejectFinalSymlink });
    if (!rejectFinalSymlink) resolveReferenceTarget(repoRoot, resolved);
    const relativePath = path.relative(repoRoot, resolved.absolutePath).split(path.sep).join("/");

    if (relativePath.length === 0) {
      throw new AgentMemoryError(`Path must name a file inside the repository: ${targetPath}`);
    }

    return relativePath;
  } catch (error) {
    if (!(error instanceof PathContainmentError)) throw error;
    const throughSymlink = error.reason === "symlink_escape" || error.reason === "final_symlink";
    throw new AgentMemoryError(
      throughSymlink
        ? `Path escapes repository root through a symlink: ${targetPath}`
        : `Path escapes repository root: ${targetPath}`,
      {
        details: ["Choose a repository-relative path that stays inside the repository."],
        cause: error
      }
    );
  }
}

export { isPathInside };
