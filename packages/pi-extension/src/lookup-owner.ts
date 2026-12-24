import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { workScope } from "./follow-up.js";

type Ticket = {
  root: string;
  scope: { project: { uid: string } };
  controlRevision: string;
  binding: { policyRevision: string; destination: unknown };
};
export type VerifySource = (signal?: AbortSignal) => Promise<boolean>;
export type Witness = { stamp: string; current: VerifySource };
type Offer = {
  key?: object;
  id?: unknown;
  revision?: unknown;
  current?: () => unknown;
  accept?: () => void;
};

// An optional listener must never hold the search open. A missing first
// answer falls through to search. An unverifiable receipt stays withheld.
async function bounded(value: unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), 500);
    });
    return await Promise.race([value, expired]);
  } finally {
    clearTimeout(timer);
  }
}

// Only an unfiltered implicit managed lookup may ask the current authority.
// The listener never supplies model-facing text, a file path, or a ticket.
export async function ownerHint(
  pi: Pick<ExtensionAPI, "events"> | undefined,
  ctx: ExtensionContext,
  ticket: Ticket,
  values: Record<string, unknown>,
  phase: "before" | "empty",
  receipts: WeakMap<object, Witness>,
  signal?: AbortSignal,
  source?: VerifySource,
) {
  const q = values.query;
  if (
    !pi?.events ||
    typeof q !== "string" ||
    !/^(?:w-[a-f0-9]{32}|f-[a-f0-9]{24})$/u.test(q) ||
    Object.keys(values).some((k) => k !== "query" && k !== "limit") ||
    (values.limit !== undefined &&
      (typeof values.limit !== "number" ||
        !Number.isSafeInteger(values.limit) ||
        values.limit < 1 ||
        values.limit > 50))
  )
    return;
  const replies: Promise<unknown>[] = [];
  try {
    pi.events.emit("principal:bookie-lookup:v1", {
      version: 1,
      ctx,
      scope: workScope(ticket.root, ticket.scope.project.uid),
      phase,
      query: q,
      limit: values.limit,
      reply: (value: unknown) =>
        replies.push(Promise.resolve(value).catch(() => undefined)),
    });
    if (replies.length !== 1) return;
    const offer = (await bounded(replies[0])) as Offer | undefined;
    const revision = offer?.revision;
    if (
      !offer ||
      offer.id !== q ||
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      typeof offer.current !== "function" ||
      typeof offer.accept !== "function" ||
      (await bounded(offer.current())) !== true ||
      replies.length !== 1
    )
      return;
    const key = offer.key;
    const stamp = createHash("sha256")
      .update(
        JSON.stringify([
          workScope(ticket.root, ticket.scope.project.uid),
          ticket.controlRevision,
          ticket.binding,
          q,
          values.limit,
          revision,
        ]),
      )
      .digest("hex");
    const paired =
      key &&
      typeof key === "object" &&
      ticket.controlRevision &&
      ticket.binding?.policyRevision &&
      ticket.binding.destination;
    if (phase === "before") {
      if (!paired || !key) return;
      const receipt = receipts.get(key);
      if (!receipt || receipt.stamp !== stamp) return;
      const timeout = AbortSignal.timeout(500);
      const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
      if ((await bounded(receipt.current(stop))) !== true || stop.aborted) {
        receipts.delete(key);
        return;
      }
    }
    const step = q.startsWith("f-")
      ? { action: "recover", finding: q, revision }
      : { action: "list", id: q };
    const current = offer.current;
    const accept = offer.accept;
    return {
      nextStep:
        "Director owns this reference. Use director_work " +
        JSON.stringify(step) +
        ". Use mode=search for a fresh word search or mode=exact for literal text.",
      accept() {
        if (phase === "empty" && paired && key && source)
          receipts.set(key, { stamp, current: source });
        accept();
      },
      current: recheck(current),
    };
  } catch {
    return;
  }
}

// A context receipt needs the owner's current permission only. It must not
// keep the original inventory or request key alive after the turn.
function recheck(current: () => unknown) {
  return async () => {
    if ((await bounded(current())) !== true) throw Error("Reference changed.");
  };
}
