/* eslint-disable preserve-caught-error -- This disclosure boundary intentionally drops private provider/filesystem causes. */
import {
  choiceHistoryIds,
  hasChoiceRecords,
  historyChoice,
  projectChoiceMetadata,
} from "./choice-answer.js";
import { legacyDeliveryStatus } from "./checkpoint-evidence.js";
import { CHOICE_INTERPRETATION } from "./memory-guidance.js";
import {
  DEFAULT_MAX_CONCEPT_BYTES,
  inspectConcepts,
  loadConcept,
  MAX_CHECKPOINT_PREVIEW_BYTES,
  MAX_CONTEXT_TEXT_BYTES,
  MAX_FILESYSTEM_QUERY_BYTES,
  MAX_SELECTED_NOTES,
} from "pi-bookie-core";
import { MAX_LINE, MAX_OPTION, MAX_OPTIONS, MAX_TITLE } from "./open-choice.js";
import type {
  MutationDiagnostic,
  PrepareCheckpointFailureReason,
} from "pi-bookie-core";
import type { createBookieContextFilter } from "./context-filter.js";
import { ownerHint, type Witness, type VerifySource } from "./lookup-owner.js";
import {
  managedRecall,
  managedTimeline,
  RECALL_INPUT_ERROR,
} from "./managed-recall.js";
import { resolve } from "node:path";
import {
  ProjectMemoryUnavailable,
  isProjectMemoryUnavailableMessage,
} from "./memory-readiness.js";
import type {
  AgentToolResult,
  ExtensionAPI,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import {
  DISCLOSURE_WITHHELD,
  MUTATION_WITHHELD,
  WrongRecallVault,
  type createDisclosureAuthority,
} from "./disclosure-authority.js";
const payloads = new WeakMap<object, object>();
export function retainToolPayload<T extends object>(
  result: T,
  payload: object,
): T {
  payloads.set(result, payload);
  return result;
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
/** Names the later note of these only when the model may see it as well. */
async function nameLater(
  ticket: { root: string; allows(value: unknown): boolean },
  notes: readonly Record<string, unknown>[],
  signal?: AbortSignal,
): Promise<Record<string, unknown>[]> {
  const later = new Set(
    notes.flatMap(({ replacedBy }) =>
      typeof replacedBy === "string" ? [replacedBy] : [],
    ),
  );
  if (later.size === 0) return [...notes];
  const found = await inspectConcepts(ticket.root, later, {
    maxContentBytes: 1,
    ...(signal ? { signal } : {}),
  });
  return notes.map(({ replacedBy, ...note }) =>
    typeof replacedBy === "string" && ticket.allows(found?.get(replacedBy))
      ? { ...note, replacedBy }
      : note,
  );
}
type BookieToolName =
  | "bookie_read"
  | "bookie_search"
  | "bookie_validate"
  | "bookie_write"
  | "bookie_checkpoint";
export function guardBookieTool<P extends TSchema, D, S>(
  tool: ToolDefinition<P, D, S>,
  authority: ReturnType<typeof createDisclosureAuthority>,
  format: (
    name: BookieToolName,
    result: object,
    mode: "filesystem",
    complete: boolean,
  ) => AgentToolResult<D>,
  contextFilter?: ReturnType<typeof createBookieContextFilter>,
  pi?: Pick<ExtensionAPI, "events">,
): ToolDefinition<P, D, S> {
  const receipts = new WeakMap<object, Witness>();
  return {
    ...tool,
    async execute(callId, params, signal, _onUpdate, ctx) {
      const values: unknown = params;
      const mutation =
        tool.name === "bookie_write" || tool.name === "bookie_checkpoint";
      const recall =
        tool.name === "bookie_read" || tool.name === "bookie_search";
      let entered = false;
      let ticket: Awaited<ReturnType<typeof authority.capture>> | undefined;
      try {
        const suppliedVault =
          object(values) && typeof values.vault === "string"
            ? values.vault
            : undefined;
        if (suppliedVault === "@" || suppliedVault === "")
          throw Error(DISCLOSURE_WITHHELD);
        const root =
          suppliedVault === undefined
            ? await authority.selectedRoot(ctx)
            : resolve(ctx.cwd, suppliedVault.replace(/^@/, ""));
        const input =
          object(values) && values.vault === undefined
            ? { ...params, vault: root }
            : params;
        const canonical = recall || tool.name === "bookie_validate";
        ticket = await authority.capture(
          root,
          ctx,
          canonical ? "canonical" : "registry",
          suppliedVault !== undefined && recall,
        );
        entered = true;
        if (tool.name === "bookie_search" && object(values)) {
          if (values.mode === "timeline") {
            const { result, check, inspect } = await managedTimeline(
              ticket,
              values,
              signal,
            );
            await check();
            signal?.throwIfAborted();
            const output = format(
              "bookie_search",
              result,
              "filesystem",
              result.complete,
            );
            contextFilter?.remember(callId, output, check, "scan", inspect);
            return output;
          }
          if (values.effectiveAt !== undefined || values.knownAt !== undefined)
            throw Error(RECALL_INPUT_ERROR);
          const bytes = Buffer.byteLength(String(values.query));
          if (bytes > MAX_FILESYSTEM_QUERY_BYTES)
            throw Error(SIZE_ERRORS.query(bytes));
        }
        const managedSearch =
          tool.name === "bookie_search" &&
          ticket.managedWorkspace &&
          object(values) &&
          values.mode !== "exact";
        let source: VerifySource | undefined;
        let owner: Awaited<ReturnType<typeof ownerHint>>;
        if (managedSearch && !suppliedVault) {
          signal?.throwIfAborted();
          owner = await ownerHint(
            pi,
            ctx,
            ticket,
            values,
            "before",
            receipts,
            signal,
          );
          if (owner) {
            const routed = {
              mode: "filesystem",
              queryMode: "owner",
              complete: false,
              scanComplete: false,
              status: "routed",
              nextStep: owner.nextStep,
            };
            const verify = ticket.assertCurrent;
            const valid = owner.current;
            const check = async () => {
              await valid();
              await verify();
            };
            await check();
            signal?.throwIfAborted();
            const formatted = format(
              "bookie_search",
              routed,
              "filesystem",
              false,
            );
            contextFilter?.remember(callId, formatted, check);
            owner.accept();
            return formatted;
          }
        }
        const raw = managedSearch
          ? await managedRecall(
              ticket,
              values,
              signal,
              !suppliedVault &&
                typeof values.query === "string" &&
                /^(?:w-[a-f0-9]{32}|f-[a-f0-9]{24})$/u.test(values.query)
                ? (check) => {
                    source = check;
                  }
                : undefined,
            )
          : payloads.get(
              await tool.execute(callId, input, signal, undefined, ctx),
            );
        if (!object(raw)) throw Error(DISCLOSURE_WITHHELD);
        let filtered: Record<string, unknown>;
        let shorter: ((shown: number) => object) | undefined;
        if (tool.name === "bookie_read") {
          if (!ticket.allows(raw)) throw Error(DISCLOSURE_WITHHELD);
          const [note] = await nameLater(ticket, [raw], signal);
          filtered = Object.fromEntries(
            Object.entries(note!).filter(
              ([key]) =>
                ![
                  "diagnostics",
                  "rejectedConcepts",
                  "diagnosticsTruncated",
                ].includes(key),
            ),
          );
          if (
            raw.type === "Activity" &&
            raw.handling === "ordinary" &&
            !raw.contentOffset &&
            typeof raw.sourceText === "string" &&
            object(raw.source) &&
            typeof raw.source.path === "string"
          ) {
            const parsed = loadConcept(Buffer.from(raw.sourceText), {
              file: raw.source.path,
            });
            const metadata = parsed.ok && parsed.concept.frontmatter.bookie;
            const locator =
              object(metadata) &&
              (metadata.delivery_checkpoint ??
                (parsed.ok &&
                  legacyDeliveryStatus(
                    parsed.concept.frontmatter.generated,
                    parsed.concept.bodyText,
                  )));
            if (
              object(locator) &&
              typeof locator.sourceSessionId === "string" &&
              /^[a-z0-9-]{8,80}$/iu.test(locator.sourceSessionId) &&
              typeof locator.deliveryId === "string" &&
              /^principal-delivery:[a-f0-9]{32}$/u.test(locator.deliveryId)
            ) {
              filtered.deliveryStatus = {
                action: "status",
                sourceSessionId: locator.sourceSessionId,
                deliveryId: locator.deliveryId,
              };
            }
          }
          const ref = historyChoice(ticket, raw);
          if (ref) {
            Object.assign(filtered, await projectChoiceMetadata(ticket, ref));
          }
        } else if (tool.name === "bookie_search") {
          let found: Record<string, unknown>[] = Array.isArray(raw.results)
            ? raw.results
            : [];
          // A managed search has looked only at what the model may see.
          if (!managedSearch) found = await nameLater(ticket, found, signal);
          const first = object(values) ? Number(values.offset ?? 0) : 0;
          // Each hit with its place in the whole list, so that the next page can begin behind the last one shown.
          const results: { hit: Record<string, unknown>; at: number }[] = [];
          let checked = 0,
            limited = false,
            end = raw.resultsTruncated ? first + found.length : undefined;
          const candidates = [];
          for (const [index, hit] of found.entries()) {
            if (!ticket.allows(hit)) continue;
            const ref = historyChoice(ticket, hit);
            const plain =
              ref?.kind === "note" && !(await hasChoiceRecords(ticket, ref.id));
            candidates.push({
              hit,
              at: first + index,
              ref: plain ? undefined : ref,
            });
          }
          // A large general search often mostly finds ordinary notes. Check the
          // receipt index once, then spend exact reads only on linked choices.
          const index =
            candidates.filter((x) => x.ref).length > 8
              ? await choiceHistoryIds(ticket)
              : undefined;
          for (const { hit, at, ref } of candidates) {
            if (
              !ref ||
              (ref.kind === "note" &&
                index?.complete &&
                !index.truncated &&
                !index.ids.has(ref.id))
            ) {
              results.push({ hit, at });
              continue;
            }
            // Each linked choice costs several looks at all notes: the ninth one begins the next page.
            if (++checked > 8) {
              end = at;
              break;
            }
            try {
              results.push({
                hit: { ...hit, ...(await projectChoiceMetadata(ticket, ref)) },
                at,
              });
            } catch {
              limited = true;
            }
          }
          const page = (shorter = (shown: number) => {
            const next = results[shown]?.at ?? end;
            const hits = results.slice(0, shown).map(({ hit }) => hit);
            return {
              mode: "filesystem",
              ...(hits.some(
                (hit) =>
                  "choiceResolution" in hit || "choiceDisposition" in hit,
              )
                ? { choiceInterpretation: CHOICE_INTERPRETATION }
                : {}),
              complete: raw.complete === true && next === undefined && !limited,
              results: hits,
              ...(next === undefined
                ? {}
                : {
                    nextOffset: next,
                    nextStep: `More notes match. Call bookie_search again with offset ${next} for the next ones.`,
                  }),
              resultsTruncated: next !== undefined || limited,
            };
          });
          filtered = {
            ...page(results.length),
            scope: "selected project and allowed classes",
            outputTruncated: raw.outputTruncated === true,
            ...(managedSearch
              ? {
                  queryMode: raw.queryMode,
                  matching: raw.matching,
                  ordering: raw.ordering,
                  limit: raw.limit,
                  matchedCount: raw.matchedCount,
                  scanComplete: raw.complete === true,
                  ...(raw.queryMode === "candidates"
                    ? {
                        interpretation:
                          "Unconfirmed lexical candidates, not established identity. Offer useful possibilities and none of these or clarification; exact-read a selected source before relying on it. None of these does not establish empty history.",
                      }
                    : {}),
                  ...(raw.queryMode === "terms" &&
                  raw.complete === true &&
                  !raw.resultsTruncated &&
                  !raw.outputTruncated &&
                  !limited &&
                  raw.matchedCount === 0 &&
                  results.length === 0
                    ? {
                        nextStep:
                          "No strict word match in this complete search. Try mode=candidates or shorter key terms in the same project before concluding there is no relevant history. Do not change scope or start new research automatically.",
                      }
                    : {}),
                }
              : {
                  queryMode: "exact",
                  matching: "literal-case-sensitive-substring",
                  ordering: "path-asc",
                }),
          };
        } else if (tool.name === "bookie_validate") {
          filtered = {
            status:
              "Local validation completed; detailed vault diagnostics are available only locally.",
            complete: true,
          };
        } else if (mutation) {
          filtered = {
            ...(typeof raw.ok === "boolean" ? { ok: raw.ok } : {}),
            ...(typeof raw.operation === "string"
              ? { operation: raw.operation }
              : {}),
            ...(typeof raw.outcome === "string"
              ? { outcome: raw.outcome }
              : {}),
            status:
              typeof raw.status === "string"
                ? raw.status
                : typeof raw.outcome === "string"
                  ? raw.outcome
                  : "completed",
            detailsWithheld: true,
          };
        } else throw Error(DISCLOSURE_WITHHELD);
        if (
          managedSearch &&
          !suppliedVault &&
          filtered.queryMode === "terms" &&
          filtered.complete === true &&
          filtered.outputTruncated === false &&
          filtered.scanComplete === true &&
          filtered.resultsTruncated === false &&
          filtered.matchedCount === 0 &&
          Array.isArray(filtered.results) &&
          !filtered.results.length
        ) {
          owner = await ownerHint(
            pi,
            ctx,
            ticket,
            values,
            "empty",
            receipts,
            signal,
            source,
          );
          if (owner) filtered.nextStep = owner.nextStep;
        }
        const verify = ticket.assertCurrent;
        const valid = owner?.current;
        const check = valid
          ? async () => {
              await valid();
              await verify();
            }
          : verify;
        await check();
        if (owner) signal?.throwIfAborted();
        const answer = () =>
          format(
            tool.name as BookieToolName,
            filtered,
            "filesystem",
            filtered.complete !== false,
          );
        let formatted = answer();
        // One answer holds what Pi shows of it. A page ends before that, never in the middle of a hit.
        let shown = Array.isArray(filtered.results)
          ? filtered.results.length
          : 0;
        while (
          shorter &&
          shown > 1 &&
          object(formatted.details) &&
          formatted.details.outputTruncated
        ) {
          shown = Math.floor(shown * 0.8);
          filtered = { ...filtered, ...shorter(shown) };
          formatted = answer();
        }
        contextFilter?.remember(callId, formatted, check);
        owner?.accept();
        return formatted;
      } catch (error) {
        // Neither arbitrary underlying errors nor result.details can escape this boundary.
        if (recall && !entered) {
          if (error instanceof WrongRecallVault)
            throw Error(WrongRecallVault.detail);
          if (
            error instanceof ProjectMemoryUnavailable &&
            isProjectMemoryUnavailableMessage(error.message)
          )
            throw Error(error.message);
        }
        if (ticket) {
          try {
            await ticket.assertCurrent();
          } catch {
            throw Error(
              mutation && entered ? MUTATION_WITHHELD : DISCLOSURE_WITHHELD,
            );
          }
          if (error instanceof Error) {
            if (error.name === "AbortError")
              throw new DOMException(
                "Bookie request was aborted.",
                "AbortError",
              );
            if (
              SAFE_ERRORS.has(error.message) ||
              isSizeError(error.message) ||
              /^Bookie (write|checkpoint) failed: [A-Z0-9,-]{1,256}\.$/.test(
                error.message,
              )
            )
              throw Error(error.message);
          }
        }
        throw Error(
          mutation && entered ? MUTATION_WITHHELD : DISCLOSURE_WITHHELD,
        );
      }
    },
  };
}

/** The advice after a refusal because of a password or a key. It also helps when the suspicion was wrong. */
const WITHOUT_THE_KEY =
  "without the value, and say where it is kept instead, for example: the key is in the variable NPM_TOKEN. If the text holds none, put no colon or equals sign after words such as password, key or token, and leave out long ids.";

// Only fixed public contract guidance may cross the disclosure boundary.
// Diagnostic files, values, arbitrary pointers and validator messages stay private.
const AUTHORING_FEEDBACK = {
  checkpointInput:
    "Bookie checkpoint failed: input. No checkpoint was written. Check complete Activity metadata and all seven fragment sections. generated.by must be human:<id>, process:<id>, or <producer>/<version>; bookie.uid must be ACT- followed by a 26-character ULID. Use the packaged checkpoint metadata helper for host-owned identity and UTC time.",
  path: "Bookie write failed: MUTATION-PATH. Check request.path: use a vault-relative Markdown path without a leading slash, dot segments or backslashes, outside reserved/excluded locations.",
  checkpointVault:
    "Bookie checkpoint failed: vault. Check request.path: use a vault-relative Markdown path without a leading slash or dot segments, with an existing safe parent in the selected vault.",
  sensitivity:
    "Bookie checkpoint failed: sensitivity-policy. Check frontmatter.bookie.sensitivity and fragments[].sensitivity against the vault's declared classes; the Activity class must not be excluded. Preserve the content's true classification.",
  state:
    "Bookie write failed: CONCEPT-SCHEMA. Check frontmatter.bookie.state against the concept type's allowed states. Task states: proposed, ready, in_progress, blocked, done, cancelled.",
  bounds: `Bookie write failed: MUTATION-BOUNDS. Nothing was written: a note file can have ${DEFAULT_MAX_CONCEPT_BYTES} bytes with its metadata, and one request can change 256 metadata fields. The request file is unchanged. Split it into several notes or requests. If the request is small, another Markdown file in the vault is larger than that.`,
  secret: `Bookie write failed: WRITE-SECRET. Nothing was written: the record seems to hold a password or an access key. Write it again ${WITHOUT_THE_KEY}`,
  checkpointSecret: `Bookie checkpoint failed: secret-policy. No checkpoint was written: it seems to hold a password or an access key. Write it again ${WITHOUT_THE_KEY}`,
} as const;

export function writeFailureMessage(
  diagnostics: readonly MutationDiagnostic[],
): string {
  const codes = [...new Set(diagnostics.map(({ code }) => code))].sort();
  if (codes.length === 1 && codes[0] === "MUTATION-PATH")
    return AUTHORING_FEEDBACK.path;
  if (codes.length === 1 && codes[0] === "WRITE-SECRET")
    return AUTHORING_FEEDBACK.secret;
  if (
    codes.length === 1 &&
    (codes[0] === "MUTATION-BOUNDS" || codes[0] === "CONCEPT-SIZE")
  )
    return AUTHORING_FEEDBACK.bounds;
  if (
    codes.length === 1 &&
    codes[0] === "CONCEPT-SCHEMA" &&
    diagnostics.some(
      ({ instancePath, keyword }) =>
        instancePath === "/bookie/state" && keyword === "enum",
    )
  )
    return AUTHORING_FEEDBACK.state;
  return `Bookie write failed: ${codes.join(",") || "MUTATION-INPUT"}.`;
}

export function checkpointPreparationFailureMessage(
  reason: PrepareCheckpointFailureReason,
  bytes?: number,
): string {
  if (bytes !== undefined) return SIZE_ERRORS.checkpoint(bytes);
  if (reason === "input") return AUTHORING_FEEDBACK.checkpointInput;
  if (reason === "vault") return AUTHORING_FEEDBACK.checkpointVault;
  if (reason === "sensitivity-policy") return AUTHORING_FEEDBACK.sensitivity;
  if (reason === "secret-policy") return AUTHORING_FEEDBACK.checkpointSecret;
  return `Bookie checkpoint failed: ${reason}.`;
}

export const MAX_REQUEST_BYTES = 8_000_000;

type SizeError = (size: number, allowed?: number) => string;
const tooLong =
  (field: string): SizeError =>
  (size, allowed) =>
    `Bookie saved nothing: ${field} has ${size} characters, and it can have ${allowed}. Put the long text into summary, which can be long, and save the note again.`;
/** A refusal because of the size says how much it was and how much it may be. Only the two numbers are variable. */
export const SIZE_ERRORS = {
  note: (bytes: number) =>
    `Bookie saved nothing: this note has ${bytes} bytes, and one note can have ${MAX_CHECKPOINT_PREVIEW_BYTES}. Save it as several notes, or keep the long part in a file of the project and name that file in a short note.`,
  proposal: (bytes: number) =>
    `Bookie proposed nothing: this note has ${bytes} bytes, and one note can have ${MAX_CHECKPOINT_PREVIEW_BYTES}. Propose it as several notes, or keep the long part in a file of the project and name that file in a short note.`,
  checkpoint: (bytes: number) =>
    `Bookie checkpoint failed: bounds. No checkpoint was written: its text has ${bytes} bytes, and one checkpoint can have ${MAX_CHECKPOINT_PREVIEW_BYTES}. The request file is unchanged. Write it as several checkpoints.`,
  write: (bytes: number) =>
    `Bookie write failed: MUTATION-BOUNDS. Nothing was written: this text has ${bytes} bytes, and a note file can have ${DEFAULT_MAX_CONCEPT_BYTES}. The request file is unchanged. Write it as several notes.`,
  request: (bytes: number) =>
    `Bookie wrote nothing: the request file has ${bytes} bytes, and it can have ${MAX_REQUEST_BYTES}. The file is unchanged. Split it into several requests.`,
  query: (bytes: number) =>
    `Bookie searched nothing: the query has ${bytes} bytes, and it can have ${MAX_FILESYSTEM_QUERY_BYTES}. Search for a few words of it.`,
  packet: (bytes: number, allowed = MAX_CONTEXT_TEXT_BYTES) =>
    `Bookie prepared nothing: the chosen notes have ${bytes} bytes together, and one packet can have ${allowed}. Choose fewer notes, or read them one by one with bookie_read.`,
  selection: (notes: number) =>
    `Bookie prepared nothing: ${notes} notes were named, and one packet can have ${MAX_SELECTED_NOTES}. Prepare several packets.`,
  title: tooLong("title"),
  nextAction: tooLong("nextAction"),
  doneWhen: tooLong("doneWhen"),
  openChoice: tooLong("openChoice"),
  option: tooLong("one of choiceOptions"),
  reason: tooLong("choiceRecommendation.reason"),
  evidence: tooLong("choiceRecommendation.evidence"),
  options: (count: number) =>
    `Bookie saved nothing: choiceOptions has ${count} entries, and it can have ${MAX_OPTIONS}. Keep the likely answers there, name the others in summary, and save the note again.`,
} satisfies Record<string, SizeError>;
export const isSizeError = (text: string) => {
  const [size = 0, allowed] = (text.match(/\d+/gu) ?? []).map(Number);
  return Object.values<SizeError>(SIZE_ERRORS).some(
    (say) => say(size, allowed) === text,
  );
};

export const REMEMBER_INPUT_ERROR = `Bookie rejected this input before saving: title must be 1–${MAX_TITLE} characters, and summary must not be empty. nextAction and openChoice, when supplied, must be 1–${MAX_LINE} characters of plain text, choiceOptions up to ${MAX_OPTIONS} different texts of 1–${MAX_OPTION} characters, choiceRecommendation one of them with evidence copied from the summary, and deliveryUrl a safe public URL. Correct the input and retry; this validation failure saved no note.`;

export const REMEMBER_SECRET_ERROR = `Bookie saved nothing: the title, summary, nextAction, openChoice or another field seems to hold a password or an access key. Save the note again ${WITHOUT_THE_KEY}`;

export const PROPOSAL_INPUT_ERROR = `Invalid memory proposal (empty, a title of more than ${MAX_TITLE} characters, or secret detected). If it holds a password or an access key, propose it again ${WITHOUT_THE_KEY}`;

export const REMEMBER_REPLACES_ERROR =
  "Bookie saved nothing: each path in replaces must be the exact path of a saved note of this project, as a reminder or bookie_search shows it. Correct or omit replaces and retry.";

export const REMEMBER_SCHEMA_ERROR =
  "Bookie tool input validation failed: title and summary must be text and not empty; so must nextAction and openChoice, when supplied; replaces, when supplied, lists paths of saved notes. Use only the documented fields and types. Correct the input and retry the save; do not repeat completed project work.";

const SAFE_ERRORS = new Set([
  REMEMBER_INPUT_ERROR,
  REMEMBER_SECRET_ERROR,
  REMEMBER_REPLACES_ERROR,
  REMEMBER_SCHEMA_ERROR,
  PROPOSAL_INPUT_ERROR,
  RECALL_INPUT_ERROR,
  "Bookie exact search needs a query. Recent mode is available only for managed project memory.",
  "Bookie candidate search is unavailable. Candidate mode is available only for managed project memory.",
  ...Object.values(AUTHORING_FEEDBACK),
  "Bookie needs a short non-sensitive project title and summary.",
  "Bookie needs a short non-sensitive project title and summary, and a safe public URL if supplied.",
  "Bookie could not confirm the save. Recall this note before retrying.",
  "Routine memory is unavailable. This workspace needs current Pi Daddy Auto and Bookie capture and disclosure authority.",
  "Bookie read failed: not-found.",
  "Bookie read failed: invalid-selector.",
  "Bookie read failed: incomplete.",
  "Bookie checkpoint failed: secret-policy.",
  "Bookie approval must come from trusted host authority, not tool arguments.",
  "Bookie authority expired or was revoked.",
  "Bookie capture permission was revoked.",
  "Bookie capture project revision changed; select it again.",
  "Bookie checkpoint failed: bounds.",
  "Bookie checkpoint is already staged.",
  "Bookie checkpoint may have changed canonical files; reread and validate before retrying.",
  "Bookie checkpoint requires trusted approval in non-interactive mode.",
  "Bookie read rejected by sensitivity policy.",
  "Bookie search could not complete safely.",
  "Bookie validation could not complete safely.",
  "Bookie write may have changed canonical files; reread and validate before retrying.",
  "Bookie write request file is invalid.",
  "Bookie write requires trusted approval in non-interactive mode.",
  "Bookie write was not approved.",
  "changed request file",
  "unsafe request file",
]);

/** Fixed public failures contain no vault data, authority or successful read body. */
export function isStaticBookieErrorMessage(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (isProjectMemoryUnavailableMessage(value) ||
      value === WrongRecallVault.detail ||
      SAFE_ERRORS.has(value) ||
      isSizeError(value) ||
      value === DISCLOSURE_WITHHELD ||
      value === MUTATION_WITHHELD ||
      value === "Bookie request was aborted.")
  );
}
