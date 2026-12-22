import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  inspectConcept,
  loadConcept,
  containsDetectedSecret,
} from "pi-bookie-core";
import type { createManagedMemory } from "./managed-memory.js";
import type { createDisclosureAuthority } from "./disclosure-authority.js";
import { loadEcosystemConfig } from "./ecosystem-config.js";
import { wrapUntrustedSource } from "./untrusted-text.js";

type Managed = ReturnType<typeof createManagedMemory>;
type Disclosure = ReturnType<typeof createDisclosureAuthority>;
type Ticket = Awaited<ReturnType<Disclosure["capture"]>>;
type Locator = { path: string; stamp: string; snippet: string };
type Visible = {
  ticket: Ticket;
  id: string;
  sources: Locator[];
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
async function source(ticket: Ticket, path: string) {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    !safe(path) ||
    path.length > 400
  )
    throw unavailable();
  const item = await inspectConcept(
    ticket.root,
    { path },
    { maxContentBytes: 32000 },
  );
  if (
    !item.ok ||
    item.source.path !== path ||
    item.handling !== "ordinary" ||
    item.sourceTruncated ||
    !ticket.allows(item)
  )
    throw unavailable();
  const raw = loadConcept(Buffer.from(item.sourceText), { file: path });
  if (!raw.ok) throw unavailable();
  const name = raw.concept.frontmatter.title;
  if (typeof name !== "string" || !safe(name) || name.length > 200)
    throw unavailable();
  return {
    name,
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
    return (
      !ctx.signal?.aborted &&
      ctx.hasUI &&
      ctx.mode === "tui" &&
      ctx.isProjectTrusted?.() === true &&
      !process.env.PRINCIPAL_SESSION_PRIVATE &&
      !process.env.PRINCIPAL_DIRECTOR_OFF &&
      !process.env.PRINCIPAL_TODAY_OFF &&
      availability(ctx).allowed &&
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
    const sources: Locator[] = [];
    for (const hit of hits.slice(0, 3)) {
      const path = hit.path.startsWith("/") ? hit.path : "/" + hit.path;
      try {
        const { body, stamp } = await source(ticket, path);
        const excerpt = plain(hit.snippet.replace(/^…|…$/gu, ""));
        // An outdated or tampered index must never reintroduce an old excerpt.
        if (!excerpt || !safe(excerpt) || !body.includes(excerpt)) continue;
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
    snapshot = { ticket, sources, id, time: Date.now(), epoch: n };
    return true;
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
      await s.ticket.assertCurrent();
      let content = title;
      for (const { path, stamp, snippet } of s.sources) {
        const current = await source(s.ticket, path);
        if (stamp !== current.stamp || !current.body.includes(snippet))
          throw unavailable();
        const prefix = "\n- " + current.name + " (" + path + "): ";
        const room = 1400 - content.length - prefix.length;
        if (room > 0) content += prefix + snippet.slice(0, room);
      }
      if (content === title || containsDetectedSecret(content))
        throw unavailable();
      await s.ticket.assertCurrent();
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
      if (snapshot === s) clear();
    }
  });
  return { availability, bind, clear, valid };
}
