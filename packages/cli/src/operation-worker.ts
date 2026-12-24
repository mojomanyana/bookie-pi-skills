import { inspectConcept, searchVault, validateVault } from "pi-bookie-core";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";
import type { ReadOperation } from "./operation-process.js";

async function perform(input: ReadOperation) {
  try {
    const result =
      input.command === "validate"
        ? await validateVault(
            input.vault,
            input.baseRef === undefined ? {} : { baseRef: input.baseRef },
          )
        : input.command === "search"
          ? await searchVault(input.vault, input.request)
          : await inspectConcept(input.vault, input.selector);
    return { kind: "result", command: input.command, result };
  } catch (error) {
    return {
      kind: error instanceof TypeError ? "invocation" : "failure",
      command: input.command,
    };
  }
}

// Keep the Windows process as the live root of the owned tree even when
// the parser exits. The parent still confirms both cleanup and process close.
function supervise(input: ReadOperation) {
  process.channel?.ref();
  let reported = false;
  function report(message: unknown) {
    if (reported) return;
    reported = true;
    if (process.connected) process.send?.(message);
  }
  const fail = () => report({ kind: "failure", command: input.command });
  try {
    const parser = new Worker(new URL(import.meta.url), {
      workerData: input,
      execArgv: [],
    });
    parser.once("message", report);
    parser.once("error", fail);
    parser.once("exit", fail);
    process.once("disconnect", () => {
      void parser.terminate();
    });
  } catch {
    fail();
  }
}

if (!isMainThread) {
  parentPort?.postMessage(await perform(workerData as ReadOperation));
} else {
  // One read operation per process. No raw errors or progress cross IPC.
  process.once("message", async (input: ReadOperation) => {
    if (process.platform === "win32") return supervise(input);
    process.send?.(await perform(input));
  });
}
