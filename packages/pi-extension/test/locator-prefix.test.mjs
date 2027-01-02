import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { createBookieContextFilter } from "../dist/context-filter.js";

// Director's part is only there when it took over a next action.
const forms = [(v) => v, ({ status, readBack }) => ({ status, readBack })];

function fake() {
  const hooks = new Map(),
    f = createBookieContextFilter({ on: (k, v) => hooks.set(k, v) });
  const messages = [];
  let revoked, during;
  function put(locator = false, alter = (v) => v) {
    const id = String(messages.length),
      key = String(id).padStart(32, "a");
    const value = {
      status: "saved",
      readBack: {
        selector: "path",
        value: "/studio/activities/note-" + key + ".md",
      },
      director: { id: "w-" + key, state: "ready", version: 1 },
    };
    const text = locator ? JSON.stringify(alter(value)) : "example " + id;
    const m = {
      role: "toolResult",
      toolCallId: id,
      toolName: locator ? "bookie_remember" : "bookie_search",
      content: [{ type: "text", text }],
      details: { extra: "local" },
    };
    f.remember(
      id,
      m,
      async () => {
        if (revoked === id) throw Error("withdrawn");
        if (during) await during(id);
      },
      locator ? "save" : "body",
    );
    messages.push(m);
  }
  const invoke = async () =>
    (await hooks.get("context_with_system")({ messages })).messages;
  return {
    f,
    put,
    invoke,
    messages,
    exec: async () =>
      (await invoke()).map(
        (m, i) => m.content[0].text === messages[i].content[0].text,
      ),
    emit: (k) => hooks.get(k)?.({ messageType: "user" }),
    deny: (id) => {
      revoked = id;
    },
    onCheck: (fn) => {
      during = fn;
    },
  };
}
test("seven independent save locators preserve every preceding result and the exact read-back path", async () => {
  const x = fake();
  for (let n = 0; n < 5; n++) x.put();
  x.emit("before_agent_start");
  x.put();
  for (let n = 0; n < 7; n++) {
    const before = await x.invoke();
    x.put(true);
    const next = await x.invoke();
    assert.deepEqual(next.slice(0, before.length), before);
    assert.ok(next.every((row) => row.details === undefined));
    assert.ok((await x.exec()).every(Boolean));
  }
  x.deny("10");
  assert.ok((await x.exec()).every((v) => !v));
  x.emit("model_select");
  assert.ok((await x.exec()).every((v) => !v));
});
test("sixty-four locators and sixty-four full bodies are separate hard bounds", async () => {
  for (const form of forms) {
    const x = fake();
    for (let n = 0; n < 64; n++) {
      x.put();
      x.put(true, form);
    }
    assert.deepEqual(await x.exec(), Array(128).fill(true));
    x.put(true, form);
    const result = await x.exec();
    // The sixty-fifth save retires the thirty-two oldest together.
    assert.deepEqual(
      [1, 3, 61, 63, 65].map((n) => result[n]),
      [false, false, false, false, true],
    );
    assert.equal(result.filter(Boolean).length, 129 - 32);
    x.emit("session_shutdown");
    assert.ok((await x.exec()).every((v) => !v));
  }
});
test("saves after the sixty-fourth do not rewrite an older message every time", async () => {
  for (const form of forms) {
    const x = fake();
    let sent = [],
      rewrites = 0;
    for (let n = 0; n < 96; n++) {
      x.put(true, form);
      const next = await x.invoke();
      if (!isDeepStrictEqual(next.slice(0, sent.length), sent)) rewrites++;
      sent = next;
    }
    assert.equal(rewrites, 1);
  }
});
test("only exact, bounded, non-content immediate save locators get reserved space", async () => {
  for (const change of [
    (v) => ({ ...v, evidence: ["a"] }),
    (v) => ({ ...v, status: "staged" }),
    (v) => ({ ...v, summary: "demo" }),
    (v) => ({ ...v, director: { ...v.director, id: "w-" + "1".repeat(32) } }),
    (v) => ({
      ...v,
      readBack: { ...v.readBack, value: "/parent/../" + v.readBack.value },
    }),
    (v) => ({
      ...v,
      readBack: {
        ...v.readBack,
        value: "/" + "f".repeat(2000) + v.readBack.value,
      },
    }),
    (v) => ({ ...v, readBack: { ...v.readBack, body: "demo" } }),
    (v) => ({ ...v, director: { ...v.director, version: 0 } }),
    (v) => ({ ...v, director: { ...v.director, state: "arbitrary" } }),
    (v) => ({ ...v, director: null }),
    ({ status, readBack }) => ({ status, readBack, nextStep: "demo" }),
    ({ status, readBack }) => ({ status, readBack: { ...readBack, body: "" } }),
  ]) {
    const x = fake();
    for (let n = 0; n < 64; n++) x.put();
    x.put(true, change);
    const result = await x.exec();
    assert.equal(result[0], false);
    assert.equal(result.filter(Boolean).length, 64);
  }
});
test("a replacement call or reset during disclosure scrubs the whole pending replay", async () => {
  for (const mode of ["reset", "replace"]) {
    const x = fake();
    x.put();
    x.put(true);
    x.onCheck((id) => {
      if (id === "1") {
        if (mode === "reset") x.f.reset();
        else x.f.remember("0", { content: [] }, async () => {});
      }
    });
    assert.deepEqual(await x.exec(), [false, false]);
  }
});
test("a locator is never reusable by a different tool", async () => {
  const x = fake();
  x.put(true);
  x.messages[0].toolName = "bookie_read";
  assert.deepEqual(await x.exec(), [false]);
});
