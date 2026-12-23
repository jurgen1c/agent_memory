import { afterEach } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Register cleanup in the calling suite, including for partial fixture copies. */
export function useTemporaryDirectories() {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });
  return (prefix: string) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    roots.push(root);
    return root;
  };
}
