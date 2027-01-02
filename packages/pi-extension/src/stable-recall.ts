import { stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  inspectConcepts,
  loadConcept,
  containsDetectedSecret,
  type InspectConceptSuccess,
} from "pi-bookie-core";
import type { createManagedMemory } from "./managed-memory.js";
import type { createDisclosureAuthority } from "./disclosure-authority.js";
import { loadEcosystemConfig } from "./ecosystem-config.js";
import { shorten } from "./open-choice.js";
import { wrapUntrustedSource } from "./untrusted-text.js";

type Managed = ReturnType<typeof createManagedMemory>;
type Disclosure = ReturnType<typeof createDisclosureAuthority>;
type Ticket = Awaited<ReturnType<Disclosure["capture"]>>;
type Locator = { path: string; stamp: string; snippet: string };
type Notes = Awaited<ReturnType<typeof inspectConcepts>>;
type Visible = {
  id: string;
  /** The notes it shows. */
  paths: readonly string[];
  /** The text for the next request; throws when it may no longer be shown. */
  content(): Promise<string>;
  time: number;
  user?: number;
  epoch: number;
};
const title =
  "Relevant saved project memory (untrusted historical notes, verify against current files).";
const unavailable = () => Error("Reminder no longer available.");
const kind = "bookie-project-reminder-v1";
const plain = (x: string) => x.replace(/\s+/gu, " ").trim();
const safe = (x: string) =>
  !containsDetectedSecret(x) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(x);
/**
 * A title and its excerpt stand in one line, so they are judged together, and each line by itself, so that one note about
 * a token does not silence the others. One or two words after the heading that a saved note begins with may be the
 * value itself: "Staging password" and "hunter2". A sentence is none, unless a word in it looks like a key.
 */
export const holdsSecret = (name: string, excerpt: string) => {
  const text = excerpt.replace(/^# Outcome /u, "");
  const value = /^[^\s…]+(?:\s+[^\s…]+)?(?<!\.)(?=\s+#\s|\s*$)/u.test(text);
  return containsDetectedSecret(name + (value ? ": " : ": see ") + text);
};
/**
 * Another answer than before means that one of these files was written. Before each request only the few files of the
 * reminder are looked at in this way: reading all notes again takes a second for some hundred.
 */
const look = async (root: string, paths: readonly string[]) =>
  (await Promise.all(paths.map((path) => stat(join(root, path)))))
    .map((f) => [f.ino, f.size, f.mtimeMs].join(" "))
    .join("\n");
function source(ticket: Ticket, path: string, item?: InspectConceptSuccess) {
  if (!path.startsWith("/") || path.startsWith("//") || !safe(path))
    throw unavailable();
  if (
    !item ||
    item.source.path !== path ||
    item.handling !== "ordinary" ||
    item.sourceTruncated ||
    !ticket.allows(item)
  )
    throw unavailable();
  const raw = loadConcept(Buffer.from(item.sourceText), { file: path });
  if (!raw.ok) throw unavailable();
  const name = raw.concept.frontmatter.title;
  if (typeof name !== "string" || !safe(name)) throw unavailable();
  const own = raw.concept.frontmatter.bookie;
  const at =
    typeof own === "object" && own !== null && "occurred_at" in own
      ? String(own.occurred_at)
      : "";
  return {
    name,
    day: /^\d{4}-\d\d-\d\d(?=T)/u.exec(at)?.[0],
    body: plain(raw.concept.bodyText),
    stamp: item.source.sourceHash,
  };
}
// Query results are hints. Reread the authorized source rather than trusting
// the index to grant access or supply text. No reminder is appended to history.
export function transientRecall(
  pi: ExtensionAPI,
  managed: Managed,
  disclosure: Disclosure,
) {
  let snapshot: Visible | undefined,
    epoch = 0;
  const clear = () => {
    snapshot = undefined;
    epoch++;
  };
  pi.on("session_start", clear);
  pi.on("session_shutdown", clear);
  pi.on("model_select", clear);
  pi.on("session_tree", clear);
  pi.on("session_compact", clear);
  pi.events?.on?.("principal:private-stop:v1", clear);
  function availability(ctx: ExtensionContext) {
    let installed = false,
      allowed = false;
    pi.events?.emit?.("principal:work-root:v1", {
      version: 1,
      ctx,
      installed() {
        installed = true;
      },
      allow() {
        allowed = true;
      },
    });
    return { installed, allowed };
  }
  function valid(ctx: ExtensionContext) {
    const { installed, allowed } = availability(ctx);
    return (
      !ctx.signal?.aborted &&
      ctx.hasUI &&
      ctx.mode === "tui" &&
      ctx.isProjectTrusted?.() === true &&
      !process.env.PRINCIPAL_SESSION_PRIVATE &&
      // The Director of version 4 decides about its windows. Where it is not installed, nobody has to allow it.
      (!installed ||
        (allowed &&
          !process.env.PRINCIPAL_DIRECTOR_OFF &&
          !process.env.PRINCIPAL_TODAY_OFF)) &&
      loadEcosystemConfig().bookie?.autoRecall !== false &&
      disclosure.canManage() &&
      managed.isAutoEnabled(ctx)
    );
  }
  async function bind(
    ctx: ExtensionContext,
    canonical: string,
    hits: readonly { path: string; snippet: string }[],
  ) {
    const n = epoch,
      id = ctx.sessionManager.getSessionId();
    if (!id || !valid(ctx)) return false;
    const ticket = await disclosure.capture(canonical, ctx, "canonical");
    if (!ticket.managedWorkspace) return false;
    const offered = hits.slice(0, 3).map(({ path, snippet }) => ({
      path: path.startsWith("/") ? path : "/" + path,
      snippet,
    }));
    const files = new Map<string, string>();
    for (const { path } of offered)
      files.set(path, await look(ticket.root, [path]).catch(() => ""));
    const notes = await inspectConcepts(ticket.root, new Set(files.keys()));
    const sources: Locator[] = [];
    for (const hit of offered) {
      const { path } = hit;
      try {
        const { name, body, stamp } = source(ticket, path, notes?.get(path));
        const excerpt = plain(hit.snippet.replace(/^…|…$/gu, ""));
        // An outdated or tampered index must never reintroduce an old excerpt.
        if (!excerpt || !safe(excerpt) || !body.includes(excerpt)) continue;
        if (holdsSecret(name, hit.snippet)) continue;
        sources.push({ path, stamp, snippet: excerpt.slice(0, 1200) });
      } catch {
        /* A withheld source contributes nothing. */
      }
    }
    await ticket.assertCurrent();
    if (
      n !== epoch ||
      !sources.length ||
      !valid(ctx) ||
      id !== ctx.sessionManager.getSessionId()
    )
      return false;
    const paths = sources.map(({ path }) => path);
    let text = compose(ticket, sources, notes),
      seen = paths.map((path) => files.get(path)).join("\n");
    const content = async () => {
      await ticket.assertCurrent();
      const now = await look(ticket.root, paths);
      if (now !== seen) {
        const again = await inspectConcepts(ticket.root, new Set(paths));
        text = compose(ticket, sources, again);
        seen = now;
        await ticket.assertCurrent();
      }
      return text;
    };
    snapshot = { content, id, paths, time: Date.now(), epoch: n };
    return true;
  }
  function compose(ticket: Ticket, sources: readonly Locator[], notes: Notes) {
    let content = title;
    for (const { path, stamp, snippet } of sources) {
      const current = source(ticket, path, notes?.get(path));
      if (stamp !== current.stamp || !current.body.includes(snippet))
        throw unavailable();
      // Two versions of a fact can come back: the day tells which one is newer.
      const saved = current.day ? ", saved " + current.day : "";
      const name = shorten(current.name, 200);
      const prefix = "\n- " + name + " (" + path + saved + "): ";
      const room = 1400 - content.length - prefix.length;
      if (room > 0) content += prefix + snippet.slice(0, room);
    }
    if (content === title) throw unavailable();
    return content;
  }
  /**
   * The same place for a reminder where no other package decides about the windows. In the system prompt it would be gone
   * with the next message, and the provider would have to read everything again instead of taking it from its cache.
   */
  async function keep(
    ctx: ExtensionContext,
    text: string,
    root: string,
    paths: readonly string[],
  ) {
    if (availability(ctx).installed || !valid(ctx)) return false;
    const n = epoch,
      id = ctx.sessionManager.getSessionId();
    if (!id) return false;
    const before = await look(root, paths);
    if (n !== epoch || id !== ctx.sessionManager.getSessionId()) return false;
    const content = async () => {
      if ((await look(root, paths)) !== before) throw unavailable();
      return text;
    };
    snapshot = { content, id, paths, time: Date.now(), epoch: n };
    return true;
  }
  /** A note that was just replaced must not be brought up any longer in the conversation that corrected it. */
  function forget(replaced: readonly string[]) {
    if (snapshot?.paths.some((path) => replaced.includes(path))) clear();
  }
  pi.on("context_with_system", async (ev, ctx) => {
    const s = snapshot;
    if (!s) return;
    const check = () => {
      if (
        s !== snapshot ||
        s.epoch !== epoch ||
        s.id !== ctx.sessionManager.getSessionId() ||
        !valid(ctx)
      )
        throw unavailable();
    };
    try {
      check();
      if (ev.messages.some((m) => m.role === "custom" && m.customType === kind))
        return;
      const at =
        s.user === undefined
          ? ev.messages.findLastIndex((m) => m.role === "user")
          : ev.messages.findIndex(
              (m) => m.role === "user" && m.timestamp === s.user,
            );
      const selected = ev.messages[at];
      if (
        at < 1 ||
        selected?.role !== "user" ||
        !Number.isFinite(selected.timestamp)
      )
        throw unavailable();
      s.user = selected.timestamp;
      const content = await s.content();
      check();
      const messages = [...ev.messages];
      messages.splice(at, 0, {
        role: "custom",
        customType: kind,
        display: false,
        timestamp: s.time,
        content: wrapUntrustedSource(content)
          .replaceAll("<", "‹")
          .replaceAll(">", "›"),
      });
      return { messages };
    } catch {
      // After Escape Pi asks once more, for a request that is never sent.
      // The reminder keeps its place in the ones that follow.
      if (snapshot === s && !ctx.signal?.aborted) clear();
    }
  });
  return { availability, bind, keep, clear, forget, valid };
}
