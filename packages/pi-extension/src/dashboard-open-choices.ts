import { checkDashboardAbort } from "./dashboard-memory-inventory.js";
import {
  answeredChoiceIds,
  choiceDisposition,
  hasAnswerRecord,
} from "./choice-answer.js";
import { posix } from "node:path";
import { inspectConcept, loadConcept, searchVault } from "pi-bookie-core";
import {
  choiceFromActivity,
  MAX_TITLE,
  safeChoiceLine,
  shorten,
} from "./open-choice.js";

export interface ChoiceAccess {
  root: string;
  scope: { project: { path: string } };
  allows(value: unknown): boolean;
  assertCurrent(): Promise<void>;
}

export type ChoiceRow = {
  id: string;
  kind: "work";
  state: "observed";
  label: string;
  details?: string[];
};

const maxFullReads = 7;

export async function dashboardOpenChoices(
  access: ChoiceAccess,
  signal?: AbortSignal,
) {
  checkDashboardAbort(signal);
  await access.assertCurrent();
  const project = access.scope.project.path;
  const scan = await searchVault(
    access.root,
    {
      query: "# Unresolved work",
      filters: {
        project,
        type: "Activity",
        status: "stable",
        sensitivity: "internal",
        tag: "open-choice",
      },
    },
    {
      currentOnly: true,
      include: access.allows,
      // Answered questions are among them, so an open one can stand behind the first fifty.
      maxResults: 50_000,
      maxTotalTextBytes: 1_048_576,
      ...(signal ? { signal } : {}),
    },
  );
  checkDashboardAbort(signal);
  await access.assertCurrent();
  if (!scan.complete || !scan.results.length)
    return { rows: [], limited: !scan.complete || scan.resultsTruncated };
  // Skip settled rows in bulk and verify each displayed note's exact answer slot.
  const answers = await answeredChoiceIds(access, signal);
  if (!answers.complete) return { rows: [], limited: true };
  const rows: ChoiceRow[] = [];
  let answerChecks = 0;
  const dir = posix.join(posix.dirname(project), "activities");
  let limited = scan.resultsTruncated;
  let fullReads = 0;
  let bytes = 0;
  for (const hit of scan.results) {
    checkDashboardAbort(signal);
    if (posix.dirname(hit.source.path) !== dir) continue;
    const digest = /^note-([a-f0-9]{32})\.md$/u.exec(
      posix.basename(hit.source.path),
    )?.[1];
    if (!digest || hit.uid !== "ACT-0" + digest.slice(0, 25).toUpperCase())
      continue;
    const id = "open-choice-" + digest;
    if (answers.ids.has(id)) continue;
    let body = hit.excerpt;
    if (hit.matchedField !== "body" || hit.excerptTruncated) {
      if (fullReads >= maxFullReads) {
        limited = true;
        continue;
      }
      fullReads++;
      const record = await inspectConcept(
        access.root,
        { path: hit.source.path },
        signal ? { signal } : {},
      );
      if (
        !record.ok ||
        record.handling !== "ordinary" ||
        record.sourceTruncated ||
        record.source.sourceHash !== hit.source.sourceHash ||
        !access.allows(record)
      ) {
        limited = true;
        continue;
      }
      const parsed = loadConcept(Buffer.from(record.sourceText), {
        file: hit.source.path,
      });
      if (!parsed.ok) continue;
      body = parsed.concept.bodyText;
    }
    const label = choiceFromActivity(body);
    if (!label) continue;
    if (answerChecks >= 14 || rows.length === 7) {
      limited = true;
      continue;
    }
    answerChecks++;
    if (await hasAnswerRecord(access, id, signal)) continue;
    try {
      if (await choiceDisposition(access, id, signal)) continue;
    } catch {
      checkDashboardAbort(signal);
      limited = true;
      continue;
    }
    const row: ChoiceRow = {
      id,
      kind: "work",
      state: "observed",
      // Daddy refuses a dashboard with a line above 240 characters.
      label: shorten(label, 240),
      ...(safeChoiceLine(hit.title, MAX_TITLE)
        ? { details: [shorten(hit.title, 240)] }
        : {}),
    };
    // The v1 dashboard accepts eight rows and 4 KiB including the readiness row.
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes + size > 3500) {
      limited = true;
      continue;
    }
    rows.push(row);
    bytes += size;
  }
  checkDashboardAbort(signal);
  await access.assertCurrent();
  return { rows, limited };
}
