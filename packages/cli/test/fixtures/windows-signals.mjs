// Node on Windows forcibly terminates a process for child.kill("SIGINT").
// Deliver the same event to the CLI's real handler through test-only IPC.
import { basename } from "node:path";
import { isMainThread } from "node:worker_threads";
if (
  process.platform === "win32" &&
  process.channel &&
  isMainThread &&
  basename(process.argv[1] ?? "") === "cli.js"
) {
  process.on("message", (stop) => {
    if (stop === "SIGINT" || stop === "SIGTERM") process.emit(stop, stop);
  });
  process.channel.unref();
}
