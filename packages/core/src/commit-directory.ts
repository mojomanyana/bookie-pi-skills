// Git for Windows cannot always chdir to a deep directory. Only the
// immutable export reader may split that real path into directory + prefix.
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { GitFailure } from "./vault-git-base.js";
import { throwIfAborted } from "./vault-cancellation.js";

const maxDirectory = 240;
const maxSteps = 256;
async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return false;
    throw error;
  }
}

async function checkedDirectory(root: string, signal?: AbortSignal) {
  try {
    if ((await realpath(root)) !== root) throw new GitFailure();
    let current = root;
    const identities: string[] = [];
    let volume: bigint | undefined;
    for (;;) {
      throwIfAborted(signal);
      const stat = await lstat(current, { bigint: true });
      if (
        stat.isSymbolicLink() ||
        !stat.isDirectory() ||
        stat.ino === 0n ||
        (volume !== undefined && volume !== stat.dev)
      )
        throw new GitFailure();
      volume = stat.dev;
      identities.push([stat.dev, stat.ino, stat.ctimeNs].join("/"));
      if (current.length <= maxDirectory) break;
      if (
        identities.length > maxSteps ||
        dirname(current) === current ||
        basename(current).toLowerCase() === ".git" ||
        (await exists(join(current, ".git"))) ||
        ((await exists(join(current, "HEAD"))) &&
          ((await exists(join(current, "objects"))) ||
            (await exists(join(current, "refs")))))
      )
        throw new GitFailure();
      current = dirname(current);
    }
    const suffix = relative(current, root).split(sep).join("/");
    if ((await realpath(current)) !== current || join(current, suffix) !== root)
      throw new GitFailure();
    return { directory: current, suffix, stamp: identities.join("|") };
  } catch {
    throwIfAborted(signal);
    throw new GitFailure();
  }
}

export async function deepCommitDirectory(root: string, signal?: AbortSignal) {
  const initial = await checkedDirectory(root, signal);
  return {
    directory: initial.directory,
    suffix: initial.suffix,
    recheck: async () => {
      const final = await checkedDirectory(root, signal);
      if (
        final.stamp !== initial.stamp ||
        final.directory !== initial.directory ||
        final.suffix !== initial.suffix
      )
        throw new GitFailure();
    },
  };
}

export async function commitDirectory(root: string, signal?: AbortSignal) {
  if (process.platform === "win32" && root.length > maxDirectory)
    return deepCommitDirectory(root, signal);
  return {
    directory: root,
    suffix: "",
    recheck: async () => throwIfAborted(signal),
  };
}
