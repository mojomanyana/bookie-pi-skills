import assert from "node:assert/strict";
import test from "node:test";
import {
  appendFile,
  cp,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { guardBookieTool } from "../dist/output-guard.js";

const query = "ACT-" + "6".padStart(26, "0");
const args = { mode: "timeline", query };
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "past-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(
    resolve(import.meta.dirname, "../../../fixtures/valid-vault"),
    root,
    { recursive: true },
  );
  const path = join(root, "projects/fixture/activities/checkpoint.md");
  const lines = (await readFile(path, "utf8")).split("\n");
  const meta = JSON.parse(lines[1]);
  meta.bookie.sensitivity = "public";
  lines[1] = JSON.stringify(meta);
  await writeFile(path, lines.join("\n"));
  const state = { ok: true, delivered: 0, fallback: 0 };
  const ticket = {
    root,
    managedWorkspace: true,
    scope: {
      project: { uid: "fixture", path: "/projects/fixture/project.md" },
    },
    allows: (r) => r.sensitivity.value === "public",
    assertCurrent: async () => {
      if (!state.ok) throw Error("private cause");
    },
  };
  const search = guardBookieTool(
    {
      name: "bookie_search",
      execute() {
        state.fallback++;
        throw Error("unexpected literal scan");
      },
    },
    { selectedRoot: async () => root, capture: async () => ticket },
    (_name, data) => data,
    {
      remember(_id, _value, check) {
        state.delivered++;
        state.check = check;
      },
    },
    {
      events: {
        emit() {
          throw Error("unexpected owner request");
        },
      },
    },
  );
  return {
    path,
    state,
    ticket,
    call: (p = args, signal) =>
      search.execute("id", p, signal, undefined, { cwd: root }),
  };
}

test("timeline uses the managed authorization and rechecks a returned result before projection", async (t) => {
  const { path, call, state } = await fixture(t);
  const now = await call();
  assert.equal(now.queryMode, "timeline");
  assert.equal(now.status, "current");
  assert.equal(now.item.title, "Fixture checkpoint");
  assert.equal(now.item.source.commit, null);
  assert.equal(now.item.untrusted, true);
  assert.equal(now.complete, true);
  assert.equal(state.fallback, 0);
  await state.check();
  state.ok = false;
  await assert.rejects(state.check());
  await assert.rejects(call(), (e) => !String(e).includes("private cause"));
  state.ok = true;
  await appendFile(path, "Updated data.\n");
  await assert.rejects(state.check());
});
test("missing, denied, wrong project and not yet recorded have the same bounded output", async (t) => {
  const { call, ticket } = await fixture(t);
  const missing = await call({
    ...args,
    query: "ACT-" + "7".padStart(26, "0"),
  });
  assert.equal(missing.status, "unavailable");
  assert.equal(missing.complete, false);
  assert.doesNotMatch(JSON.stringify(missing), /fixture|ACT-|checkpoint/i);
  assert.deepEqual(
    await call({ ...args, knownAt: "2025-01-01T00:00:00Z" }),
    missing,
  );
  ticket.scope.project.path = "/projects/another/project.md";
  assert.deepEqual(await call(), missing);
  ticket.scope.project.path = "/projects/fixture/project.md";
  ticket.allows = () => false;
  assert.deepEqual(await call(), missing);
});
test("no downgrade from an invalid timeline to literal search and no ignored time filter", async (t) => {
  const { call, ticket, state } = await fixture(t);
  for (const params of [
    { ...args, vault: ticket.root },
    { ...args, query: "notes" },
    { ...args, tag: "notes" },
    { ...args, effectiveAt: "invalid" },
    { query, mode: "search", knownAt: "2026-06-27T09:30:00Z" },
    { mode: "exact", query, effectiveAt: "2026-06-27T09:30:00Z" },
  ])
    await assert.rejects(call(params));
  await assert.rejects(call(args, AbortSignal.abort()));
  ticket.managedWorkspace = false;
  await assert.rejects(call());
  assert.equal(state.delivered, 0);
  assert.equal(state.fallback, 0);
});

test("an expired timeline retires only its own body and forces aggregate revalidation", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  for (const failure of ["changed", "revoked", "late"]) {
    const handlers = new Map();
    const filter = createBookieContextFilter({
      on: (name, callback) => handlers.set(name, callback),
    });
    const messages = ["old", "fresh"].map((id) => ({
      role: "toolResult",
      toolName: "bookie_search",
      toolCallId: id,
      content: [{ type: "text", text: "OBSERVED " + id }],
      details: { private: "HIDDEN DETAIL" },
      isError: false,
      timestamp: 1,
    }));
    let replayed = 0;
    filter.remember(
      "old",
      messages[0],
      async () => {
        throw Error("expired");
      },
      "body",
      async () => {
        if (failure === "revoked") throw Error("HIDDEN AUTHORITY");
        return false;
      },
    );
    filter.remember(
      "fresh",
      messages[1],
      async () => {
        replayed++;
        if (failure === "late") throw Error("HIDDEN REVOCATION");
      },
      "body",
      async () => true,
    );
    const sent = JSON.stringify(
      await handlers.get("context_with_system")({ messages }),
    );
    assert.doesNotMatch(sent, /OBSERVED old|HIDDEN/u);
    assert.equal(sent.includes("OBSERVED fresh"), failure === "changed");
    assert.equal(replayed, failure === "revoked" ? 0 : 1);
  }
});
