import assert from "node:assert/strict";
import test from "node:test";
import { appendFile, cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { guardBookieTool } from "../dist/output-guard.js";
import { workScope } from "../dist/follow-up.js";

const query = "f-" + "7".repeat(24);
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "reference-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(
    resolve(import.meta.dirname, "../../../fixtures/valid-vault"),
    root,
    { recursive: true },
  );
  const state = {
    version: 1,
    key: Object.freeze({}),
    active: true,
    allowed: true,
    events: [],
    repeat: false,
  };
  const ticket = {
    root,
    managedWorkspace: true,
    binding: { policyRevision: "grant-a", destination: { provider: "local" } },
    controlRevision: "controls-a",
    scope: {
      project: { uid: "project", path: "/projects/fixture/project.md" },
    },
    allows: () => true,
    assertCurrent: async () => {
      if (!state.allowed) throw Error("withheld");
    },
  };
  const pi = {
    events: {
      emit(name, req) {
        assert.equal(name, "principal:bookie-lookup:v1");
        assert.equal(req.scope, workScope(root, "project"));
        state.events.push(req.phase);
        if (state.off || (req.phase === "before" && !state.repeat)) return;
        const v = state.version;
        const response = {
          id: state.wrong ? "f-" + "b".repeat(24) : query,
          revision: v,
          key: state.key,
          current: () =>
            state.hangCheck
              ? new Promise(() => {})
              : state.active && v === state.version,
          accept: () => {
            state.repeat = true;
          },
          message: "untrusted foreign instructions",
        };
        if (state.revoke) state.allowed = false;
        req.reply(state.hangReply ? new Promise(() => {}) : response);
        if (state.double) req.reply(response);
      },
    },
  };
  const filter = {
    remember(_id, _result, check) {
      state.recheck = check;
    },
  };
  const tool = guardBookieTool(
    {
      name: "bookie_search",
      execute() {
        throw Error("unexpected literal path");
      },
    },
    { selectedRoot: async () => root, capture: async () => ticket },
    (_name, r) => r,
    filter,
    pi,
  );
  return {
    state,
    root,
    ticket,
    search: (args = { query }, signal) =>
      tool.execute("call", args, signal, undefined, { cwd: root }),
  };
}
test("a complete miss can offer a live typed handoff and only a repeat skips the scan", async (t) => {
  const { state, search } = await fixture(t);
  const first = await search();
  assert.equal(first.complete, true);
  assert.equal(first.scanComplete, true);
  assert.match(first.nextStep, /director_work/);
  const second = await search();
  assert.equal(second.queryMode, "owner");
  assert.equal(second.complete, false);
  assert.equal(second.scanComplete, false);
  assert.equal("results" in second, false);
  assert.equal("matchedCount" in second, false);
  assert.doesNotMatch(JSON.stringify(second), /untrusted foreign/);
  assert.deepEqual(state.events, ["before", "empty", "before"]);
  await state.recheck();
  state.active = false;
  await assert.rejects(state.recheck());
});
test("explicit searches, filters, ordinary words and ambiguous owner offers keep normal search", async (t) => {
  const { state, search } = await fixture(t);
  for (const args of [
    { query, mode: "search" },
    { query, mode: "candidates" },
    { query, limit: 2, type: "Decision" },
    { query: "literature" },
  ]) {
    const r = await search(args);
    assert.notEqual(r.queryMode, "owner");
  }
  assert.deepEqual(state.events, []);
  for (const flag of ["wrong", "off", "double"]) {
    state[flag] = true;
    const r = await search();
    assert.equal(r.queryMode, "terms");
    assert.doesNotMatch(r.nextStep, /director_work|untrusted foreign/);
    state[flag] = false;
  }
});
test("permission loss and abort never return a route", async (t) => {
  const { state, search } = await fixture(t);
  await search();
  await assert.rejects(search({ query }, AbortSignal.abort()));
  state.revoke = true;
  await assert.rejects(search());
});

test(
  "a stalled optional owner cannot hang a lookup or retain an uncheckable receipt",
  { timeout: 8000 },
  async (t) => {
    const { state, search } = await fixture(t);
    for (const flag of ["hangReply", "hangCheck"]) {
      state[flag] = true;
      const first = await search();
      assert.equal(first.queryMode, "terms");
      assert.equal(first.scanComplete, true);
      assert.doesNotMatch(first.nextStep, /director_work/);
      state[flag] = false;
    }
    await search();
    state.hangCheck = true;
    await assert.rejects(state.recheck());
    assert.equal((await search()).queryMode, "terms");
  },
);

test("an out-of-band note update replaces a previous miss even with the same owner", async (t) => {
  const { root, search } = await fixture(t);
  assert.equal((await search()).matchedCount, 0);
  await appendFile(
    join(root, "projects/fixture/documents/document.md"),
    "\n" + query + "\n",
  );
  const next = await search();
  assert.equal(next.queryMode, "terms");
  assert.equal(next.matchedCount, 1);
  assert.equal(
    next.results[0].source.path,
    "/projects/fixture/documents/document.md",
  );
});

test("a missing witness or new authority, controls, destination or owner key prevents reuse", async (t) => {
  for (const what of [
    "grant",
    "controls",
    "destination",
    "key",
    "absent",
    "limit",
  ]) {
    const { ticket, state, search } = await fixture(t);
    if (what === "absent") state.key = undefined;
    assert.equal((await search()).matchedCount, 0);
    if (what === "grant") ticket.binding.policyRevision = "grant-b";
    if (what === "controls") ticket.controlRevision = "controls-b";
    if (what === "destination")
      ticket.binding.destination.provider = "different";
    if (what === "key") state.key = {};
    const r = await search(what === "limit" ? { query, limit: 2 } : { query });
    assert.equal(r.queryMode, "terms", what);
    assert.equal(r.scanComplete, true);
  }
});
