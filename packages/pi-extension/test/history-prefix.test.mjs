import assert from "node:assert/strict";
import test from "node:test";
import { createBookieContextFilter } from "../dist/context-filter.js";

function fixture() {
  const hooks = new Map();
  const filter = createBookieContextFilter({
    on: (name, fn) => hooks.set(name, fn),
  });
  const messages = [];
  let revoked;
  function save() {
    const id = String(messages.length);
    const result = {
      role: "toolResult",
      toolName: "bookie_search",
      toolCallId: id,
      content: [{ type: "text", text: "body " + id }],
      details: { internal: true },
    };
    filter.remember(id, result, async () => {
      if (revoked === id) throw Error("revoked");
    });
    messages.push(result);
  }
  const run = async () => (await hooks.get("context")({ messages })).messages;
  return {
    save,
    run,
    emit: (name, type = "user") => hooks.get(name)?.({ messageType: type }),
    revoke: (id) => {
      revoked = id;
    },
  };
}
const retained = (results) =>
  results
    .filter((r) => r.content[0].text.startsWith("body "))
    .map((r) => r.toolCallId);

test("a full history retires a bounded group from older requests and preserves later prefixes", async () => {
  const f = fixture();
  f.emit("before_agent_start");
  for (let i = 0; i < 8; i++) f.save();
  assert.equal(retained(await f.run()).length, 8);
  f.emit("before_agent_start");
  f.save();
  let prior = await f.run();
  assert.deepEqual(retained(prior), ["4", "5", "6", "7", "8"]);
  for (let i = 0; i < 3; i++) {
    f.save();
    const next = await f.run();
    assert.deepEqual(next.slice(0, prior.length), prior);
    assert.ok(retained(next).length <= 8);
    prior = next;
  }
  f.revoke("7");
  assert.deepEqual(retained(await f.run()), []);
  f.emit("session_tree");
  assert.deepEqual(retained(await f.run()), []);
});

test("keep the latest eight results within a single request, including custom continuations", async () => {
  const f = fixture();
  for (let i = 0; i < 8; i++) f.save();
  f.emit("before_agent_start", "custom");
  f.save();
  assert.deepEqual(retained(await f.run()), [
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
  ]);
  f.emit("model_select");
  assert.deepEqual(retained(await f.run()), []);
});
