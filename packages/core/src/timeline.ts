// One ephemeral project projection. Canonical records and the current
// disclosure policy remain authoritative for every observation.
import type { DatabaseSync } from "node:sqlite";
import {
  scanVaultForQuery,
  type ScannedQueryConcept,
} from "./vault-query-scan.js";
import { createPathTracker, verifyTrackedPaths } from "./vault-filesystem.js";
import { throwIfAborted } from "./vault-cancellation.js";
import { containsDetectedSecret } from "./vault-secret-detection.js";
import { sourceFor, signalsFor, validationLimits } from "./query-source.js";
import type {
  FilesystemConceptSource,
  FilesystemQueryOptions,
  RecallVaultOptions,
} from "./filesystem-query-model.js";

export type TimelineQuery = {
  uid: string;
  effectiveAt?: string;
  knownAt?: string;
};
export interface TimelineOptions extends FilesystemQueryOptions {
  readonly project: string;
  readonly include: NonNullable<RecallVaultOptions["include"]>;
  readonly onSource?: (
    check: (signal?: AbortSignal) => Promise<boolean>,
  ) => void;
}

type Source = { uid: string; source: FilesystemConceptSource };
type Claim = Source & {
  title: string;
  excerpt: string;
  truncated: boolean;
  effectiveAt: string;
  recordedAt: string;
  untrusted: true;
};
type Gap = "unavailable" | "stale" | "disputed";
export type TimelineResult =
  { status: Gap } | { status: "current"; item: Claim; inputs: Source[] };
type Ref = { uid: string; path: string; hash?: string; group?: string };
type Node = {
  item: Claim;
  parent?: Ref;
  required: Ref[];
  stale: boolean;
  safe: boolean;
};
const unavailable = (): TimelineResult => ({ status: "unavailable" });
const activity = /^ACT-[0-7][0-9A-HJKMNP-TV-Z]{25}$/u;
const record = (o: unknown): o is Record<string, unknown> =>
  o !== null && typeof o === "object" && !Array.isArray(o);
const canonical = (value: unknown) => {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(value)
  )
    return;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return;
  const iso = new Date(time).toISOString();
  return iso === value || iso.replace(".000Z", "Z") === value
    ? time
    : undefined;
};
function cutoff(value: unknown, now: number) {
  const t = value === undefined ? now : canonical(value);
  if (t === undefined || t > now)
    throw new TypeError("Use a valid UTC time up to now.");
  return t;
}

function reference(r: Record<string, unknown>): Ref | undefined {
  if (
    typeof r.target !== "string" ||
    typeof r.target_uid !== "string" ||
    !activity.test(r.target_uid)
  )
    return;
  const pin = r.target_source_hash;
  const group = r.alternative_group;
  if (
    pin !== undefined &&
    (typeof pin !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(pin))
  )
    return;
  if (
    group !== undefined &&
    (typeof group !== "string" ||
      !/^[a-z][a-z0-9_-]{0,31}$/u.test(group) ||
      r.kind !== "depends_on")
  )
    return;
  return {
    uid: r.target_uid,
    path: r.target,
    ...(pin ? { hash: pin } : {}),
    ...(group ? { group } : {}),
  };
}
const limit = 1024;
const linkLimit = 64;
const clean = (s: string) =>
  s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();

// A derived statement may be shown only when every mandatory input still
// resolves to the exact version cited. A superseding input calls for review.
function answer(
  db: DatabaseSync,
  id: string,
  effective: number,
  known: number,
  nodes: Map<string, Node>,
  hidden: Set<string>,
  byPath: Map<string, string>,
): TimelineResult {
  const allowed = db.prepare(
    "SELECT uid FROM activities WHERE uid=? AND applied<=? AND recorded<=?",
  );
  const successors = db.prepare(
    "SELECT uid FROM activities WHERE parent=? AND applied<=? AND recorded<=? ORDER BY uid LIMIT 65",
  );
  const available = (uid: string) =>
    allowed.get(uid, effective, known) ? nodes.get(uid) : undefined;
  const permitted = (link: Ref) => {
    const n = available(link.uid);
    const occupant = byPath.get(link.path);
    if (!n || (occupant && occupant !== link.uid)) return;
    // A stable UID plus identical bytes can follow a move. A path alone cannot.
    if (n.item.source.path !== link.path && !link.hash) return;
    return n;
  };
  // Complete the disclosure check before returning even a status. A stale
  // first input must never reveal a second inaccessible input or dispute.
  const groups = (n: Node) => {
    const sets = new Map<string, Ref[]>();
    for (const [i, r] of n.required.entries()) {
      const key = r.group ?? "#" + i;
      sets.set(key, [...(sets.get(key) ?? []), r]);
    }
    return sets.values();
  };
  const visible = new Set<string>();
  const path = new Set<string>();
  let inspected = 0;
  function disclose(uid: string, depth: number): boolean {
    if (depth > 12 || path.has(uid)) return false;
    if (visible.has(uid)) return true;
    let n = available(uid);
    if (!n) return false;
    while (n.parent) {
      if (++inspected > linkLimit) return false;
      const p = permitted(n.parent);
      if (!p || (n.parent.hash && n.parent.hash !== p.item.source.sourceHash))
        return false;
      n = p;
    }
    const chain: Node[] = [n];
    const ids: string[] = [];
    try {
      for (const member of chain) {
        const key = member.item.uid;
        if (
          ++inspected > linkLimit ||
          !member.safe ||
          path.has(key) ||
          hidden.has(key)
        )
          return false;
        ids.push(key);
        path.add(key);
        for (const next of successors.all(key, effective, known)) {
          const child = available(String(next.uid));
          if (
            !child?.parent ||
            permitted(child.parent) !== member ||
            (child.parent.hash &&
              child.parent.hash !== member.item.source.sourceHash)
          )
            return false;
          chain.push(child);
          if (chain.length > linkLimit) return false;
        }
      }
      for (const member of chain) {
        for (const refs of groups(member)) {
          if (
            !refs.some(
              (r) => !!r.hash && !!permitted(r) && disclose(r.uid, depth + 1),
            )
          )
            return false;
        }
      }
      ids.forEach((k) => visible.add(k));
      return true;
    } finally {
      ids.forEach((k) => path.delete(k));
    }
  }
  if (!disclose(id, 0)) return unavailable();
  let visits = 0;
  const family = (uid: string): Node | Gap => {
    const seen = new Set<string>();
    let n = available(uid);
    if (!n) return "unavailable";
    while (n.parent) {
      if (++visits > linkLimit || seen.has(n.item.uid) || !n.safe)
        return "unavailable";
      seen.add(n.item.uid);
      const p = permitted(n.parent);
      if (!p || (n.parent.hash && p.item.source.sourceHash !== n.parent.hash))
        return "unavailable";
      n = p;
    }
    seen.clear();
    for (;;) {
      if (
        ++visits > linkLimit ||
        seen.has(n.item.uid) ||
        hidden.has(n.item.uid) ||
        !n.safe
      )
        return "unavailable";
      seen.add(n.item.uid);
      const next = successors.all(n.item.uid, effective, known);
      if (next.length === 0) return n.stale ? "stale" : n;
      if (next.length !== 1) return "disputed";
      const child = available(String(next[0]?.uid));
      if (
        !child?.parent ||
        permitted(child.parent) !== n ||
        (child.parent.hash && child.parent.hash !== n.item.source.sourceHash)
      )
        return "unavailable";
      n = child;
    }
  };
  const root = family(id);
  if (typeof root === "string") return { status: root };
  const checked = new Map<string, Source>();
  const visiting = new Set<string>();
  function visit(n: Node, depth: number): Gap | undefined {
    if (depth > 12 || visiting.has(n.item.uid)) return "unavailable";
    if (checked.has(n.item.uid)) return;
    visiting.add(n.item.uid);
    try {
      for (const refs of groups(n)) {
        let ok = false;
        const previous = new Map(checked);
        let gap: Gap = "stale";
        for (const r of refs) {
          const direct = permitted(r);
          if (
            !direct ||
            !r.hash ||
            (!visible.has(r.uid) && !disclose(r.uid, depth + 1))
          ) {
            gap = "unavailable";
            continue;
          }
          const current = family(r.uid);
          if (typeof current === "string") {
            if (current === "unavailable" || gap !== "unavailable")
              gap = current;
            continue;
          }
          if (current !== direct || current.item.source.sourceHash !== r.hash)
            continue;
          const issue = visit(direct, depth + 1);
          if (!issue) {
            ok = true;
            break;
          }
          if (issue === "unavailable" || gap !== "unavailable") gap = issue;
          checked.clear();
          previous.forEach((v, k) => checked.set(k, v));
        }
        if (!ok) return gap;
      }
      checked.set(n.item.uid, { uid: n.item.uid, source: n.item.source });
    } finally {
      visiting.delete(n.item.uid);
    }
  }
  const gap = visit(root, 0);
  if (gap) return { status: gap };
  checked.delete(root.item.uid);
  if (checked.size > 12) return unavailable();
  return { status: "current", item: root.item, inputs: [...checked.values()] };
}

function sourceCheck(
  tracker: ReturnType<typeof createPathTracker>,
  observed: number,
  expires: number,
) {
  return async (signal?: AbortSignal) => {
    if (!(await verifyTrackedPaths(tracker, signal))) return false;
    const now = Date.now();
    return now >= observed && now < expires;
  };
}

export async function recallTimeline(
  root: string | URL,
  request: TimelineQuery,
  options: TimelineOptions,
): Promise<TimelineResult> {
  const now = Date.now();
  if (
    typeof request?.uid !== "string" ||
    !activity.test(request.uid) ||
    Object.keys(request).some(
      (k) => !["uid", "effectiveAt", "knownAt"].includes(k),
    )
  )
    throw new TypeError("Use one Activity UID.");
  const effective = cutoff(request.effectiveAt, now);
  const known = cutoff(request.knownAt, now);
  const signal = options?.signal;
  throwIfAborted(signal);
  if (
    typeof options?.include !== "function" ||
    typeof options.project !== "string" ||
    !options.project.startsWith("/")
  )
    return unavailable();
  let expires = Infinity;
  const tracker = createPathTracker();
  const nodes = new Map<string, Node>();
  const hidden = new Set<string>();
  const byPath = new Map<string, string>();
  let excessive = false;
  const validate = validationLimits(options);
  let database: DatabaseSync | undefined;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = (database = new DatabaseSync(":memory:"));
    db.exec(
      "PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; CREATE TABLE activities(uid TEXT PRIMARY KEY, applied INTEGER NOT NULL, recorded INTEGER NOT NULL, parent TEXT) STRICT; CREATE INDEX successors ON activities(parent,applied,recorded);",
    );
    const add = db.prepare("INSERT INTO activities VALUES(?,?,?,?)");
    const scan = await scanVaultForQuery({
      rootPath: root,
      limits: validate,
      tracker,
      ...(signal ? { signal } : {}),
      visit(c: ScannedQueryConcept) {
        if (excessive || c.project !== options.project || c.type !== "Activity")
          return;
        if (
          nodes.size >= limit ||
          hidden.size >= limit ||
          byPath.size >= limit
        ) {
          excessive = true;
          return;
        }
        byPath.set(c.sourcePath, c.uid);
        const meta = c.frontmatter.bookie,
          generated = c.frontmatter.generated;
        if (!record(meta) || !record(generated)) {
          excessive = true;
          return;
        }
        const source = sourceFor(c);
        const show =
          !c.excluded &&
          c.sensitivityClassification === "declared" &&
          options.include({ ...signalsFor(c), source }) === true;
        const links = Array.isArray(meta.relations) ? meta.relations : [];
        if (links.length > 32) {
          excessive = true;
          return;
        }
        let safe = true;
        let parent: Ref | undefined;
        const required: Ref[] = [];
        for (const r of links) {
          if (
            !record(r) ||
            !["supersedes", "depends_on"].includes(String(r.kind))
          )
            continue;
          const ref = reference(r);
          if (!ref) {
            if (r.kind === "supersedes") {
              excessive = true;
              return;
            }
            safe = false;
            continue;
          }
          if (r.kind === "supersedes") {
            if (parent) {
              excessive = true;
              return;
            }
            parent = ref;
          } else required.push(ref);
        }
        const applied = canonical(meta.occurred_at);
        const learned = canonical(generated.at);
        if (
          !show ||
          applied === undefined ||
          learned === undefined ||
          c.status !== "stable" ||
          containsDetectedSecret(c.title) ||
          containsDetectedSecret(c.bodyText)
        ) {
          if (parent) hidden.add(parent.uid);
          return;
        }
        const end = c.staleAfter
          ? Date.parse(c.staleAfter + "T00:00:00Z")
          : Infinity;
        const stale = effective >= end;
        if (request.effectiveAt === undefined) {
          if (applied > now) expires = Math.min(expires, applied);
          if (end > now) expires = Math.min(expires, end);
        }
        if (request.knownAt === undefined && learned > now)
          expires = Math.min(expires, learned);
        if (
          c.sourcePath.length > 400 ||
          clean(c.sourcePath) !== c.sourcePath ||
          c.title.length > 240
        )
          safe = false;
        const text = Array.from(clean(c.bodyText).slice(0, 962));
        const item: Claim = {
          uid: c.uid,
          title: clean(c.title),
          excerpt: text.slice(0, 480).join(""),
          truncated: text.length > 480,
          source,
          untrusted: true,
          effectiveAt: new Date(applied).toISOString(),
          recordedAt: new Date(learned).toISOString(),
        };
        nodes.set(c.uid, {
          item,
          safe,
          required,
          stale,
          ...(parent ? { parent } : {}),
        });
        add.run(c.uid, applied, learned, parent?.uid ?? null);
      },
    });
    if (
      excessive ||
      !scan.complete ||
      !scan.safeToReturn ||
      scan.rejectedConcepts ||
      scan.invalidUids.size
    )
      return unavailable();
    const result = answer(
      db,
      request.uid,
      effective,
      known,
      nodes,
      hidden,
      byPath,
    );
    throwIfAborted(signal);
    if (result.status !== "unavailable")
      options.onSource?.(sourceCheck(tracker, now, expires));
    return result;
  } catch {
    throwIfAborted(signal);
    return unavailable();
  } finally {
    database?.close();
  }
}
