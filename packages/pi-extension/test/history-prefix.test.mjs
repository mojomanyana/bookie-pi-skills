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
  const run = async () =>
    (await hooks.get("context_with_system")({ messages })).messages;
  return {
    save,
    run,
    emit: (name, type = "user") => hooks.get(name)?.({ messageType: type }),
    revoke: (id) => {
      revoked = id;
    },
  };
}
const ids = (from, to) =>
  Array.from({ length: to - from }, (_, n) => String(from + n));
const retained = (results) =>
  results
    .filter((r) => r.content[0].text.startsWith("body "))
    .map((r) => r.toolCallId);

test("a system message between a call and its result does not hide what the call said", async () => {
  const hooks = new Map();
  const filter = createBookieContextFilter({
    on: (name, fn) => hooks.set(name, fn),
  });
  const call = {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "s1",
        name: "bookie_remember",
        arguments: { title: "Invoices", summary: "Always two decimals." },
      },
    ],
  };
  const system = {
    role: "system",
    content: "",
    toolsAdded: [{ name: "late_tool" }],
  };
  const result = {
    role: "toolResult",
    toolName: "bookie_remember",
    toolCallId: "s1",
    content: [{ type: "text", text: "saved" }],
  };
  filter.remember("s1", result, async () => {});
  const { messages } = await hooks.get("context_with_system")({
    messages: [call, system, result],
  });
  assert.deepEqual(messages[0], call);
  assert.deepEqual(messages[1], system);
});

test("a full history retires a bounded group from older requests and preserves later prefixes", async () => {
  const f = fixture();
  f.emit("before_agent_start");
  for (let i = 0; i < 64; i++) f.save();
  assert.equal(retained(await f.run()).length, 64);
  f.emit("before_agent_start");
  f.save();
  let prior = await f.run();
  assert.deepEqual(retained(prior), ids(32, 65));
  for (let i = 0; i < 3; i++) {
    f.save();
    const next = await f.run();
    assert.deepEqual(next.slice(0, prior.length), prior);
    assert.ok(retained(next).length <= 64);
    prior = next;
  }
  f.revoke("40");
  assert.deepEqual(retained(await f.run()), []);
  f.emit("session_tree");
  assert.deepEqual(retained(await f.run()), []);
});

test("keep the latest sixty-four results within a single request, including custom continuations", async () => {
  const f = fixture();
  for (let i = 0; i < 64; i++) f.save();
  f.emit("before_agent_start", "custom");
  f.save();
  assert.deepEqual(retained(await f.run()), ids(1, 65));
  f.emit("model_select");
  assert.deepEqual(retained(await f.run()), []);
});

test("a retained follow-up locates only its exact permitted result and discloses no content", async () => {
  const { createHash } = await import("node:crypto");
  const { registeredWorkResult } = await import("../dist/follow-up.js");
  const hash = (s) =>
    createHash("sha256").update(JSON.stringify(s)).digest("hex");
  const cwd = "sample-workspace";
  const project = { uid: "allowed" };
  const operation = hash("one");
  const record = {
    owner: { sessionId: "s", cwd },
    operationId: operation,
    executionId: "e",
    producer: "pi-daddy",
    kind: "operation-result",
    reference: { sha256: hash("receipt"), text: "untrusted answer" },
  };
  const row = {
    project,
    record,
    sensitivity: "internal",
    id: "sha256:" + hash("locator"),
  };
  const ticket = {
    producerBodyClass: () => undefined,
    controls: { registrations: [row], controls: [] },
    scope: { project },
    classes: ["internal"],
  };
  const evidence = {
    operation,
    stamp: hash([
      "principal-result-v1",
      operation,
      "s",
      "e",
      record.reference.sha256,
    ]),
  };
  const find = (a = ticket, b = evidence, c = cwd) =>
    registeredWorkResult(a, c, b);
  assert.deepEqual(find(), { registrationId: row.id, part: "manifest" });
  assert.deepEqual(find({ ...ticket, producerBodyClass: () => "sensitive" }), {
    registrationId: row.id,
    part: "manifest",
  });
  assert.deepEqual(find({ ...ticket, producerBodyClass: () => "internal" }), {
    registrationId: row.id,
    part: "final",
  });
  for (const change of [
    { producer: "other" },
    { kind: "unknown" },
    { owner: { cwd, sessionId: "stale" } },
    { executionId: "stale" },
    { reference: { sha256: hash("other") } },
  ]) {
    assert.equal(
      find({
        ...ticket,
        controls: {
          ...ticket.controls,
          registrations: [{ ...row, record: { ...record, ...change } }],
        },
      }),
      undefined,
    );
  }
  assert.equal(find({ ...ticket, classes: [] }), undefined);
  assert.equal(
    find({ ...ticket, scope: { project: { uid: "other" } } }),
    undefined,
  );
  assert.equal(find(ticket, evidence, "sibling"), undefined);
  assert.equal(
    find(ticket, { ...evidence, operation: hash("other") }),
    undefined,
  );
  assert.equal(
    find({
      ...ticket,
      controls: { ...ticket.controls, registrations: [row, row] },
    }),
    undefined,
  );
  assert.equal(
    find({
      ...ticket,
      controls: {
        ...ticket.controls,
        controls: [
          { project, target: { kind: "producer", registrationId: row.id } },
        ],
      },
    }),
    undefined,
  );
  assert.equal(
    find({ ...ticket, controls: { ...ticket.controls, registrations: [] } }),
    undefined,
  );
});

test("an alternate tool payload cannot restore a withheld answer or override authorized text", async () => {
  const handlers = new Map();
  const filter = createBookieContextFilter({
    on: (name, fn) => handlers.set(name, fn),
  });
  const message = {
    role: "toolResult",
    toolName: "bookie_search",
    toolCallId: "one",
    isError: false,
    content: [{ type: "text", text: "observed result" }],
    structuredContent: "unapproved result",
    nestedCalls: [{ out: "unapproved result" }],
  };
  const project = async () =>
    (await handlers.get("context_with_system")({ messages: [message] }))
      .messages[0];
  filter.remember("one", message, async () => {});
  const allowed = await project();
  assert.equal(allowed.content[0].text, "observed result");
  assert.doesNotMatch(JSON.stringify(allowed), /unapproved/);
  filter.reset();
  assert.doesNotMatch(
    JSON.stringify(await project()),
    /observed result|unapproved/,
  );
  assert.equal(message.structuredContent, "unapproved result");
});

test("research handoff checks exact author, note receipt, project and current body rights", async () => {
  const { registeredResearch } = await import("../dist/follow-up.js");
  const { createHash } = await import("node:crypto");
  const sha = (v) => createHash("sha256").update(v).digest("hex");
  const r = {
    version: 1,
    producer: "pi-scout-research",
    kind: "research-brief",
    session: sha("original"),
    sha256: sha("source"),
    bytes: 653,
  };
  const record = {
    producer: r.producer,
    kind: r.kind,
    producerInstance: "scout:resolve:v1",
    operationId: "first",
    executionId: "first",
    owner: { sessionId: "original", cwd: "work" },
    reference: { locator: r.session, sha256: r.sha256, byteLength: r.bytes },
  };
  const id = "sha256:" + sha("registered");
  const project = { uid: "current" };
  const row = { record, id, project, sensitivity: "internal" };
  const ticket = {
    scope: { project },
    classes: ["internal"],
    controls: { registrations: [row], controls: [] },
    producerBodyClass: () => undefined,
  };
  const source = {
    kind: "research",
    sessionId: "original",
    callId: "first",
    tool: "scout_research",
    reference: r,
    registrationId: id,
    status: "partial",
    summary: "private summary",
  };
  const resolve = (a = ticket, x = source) =>
    registeredResearch(a, "work", [x]);
  const expected = { registrationId: id, part: "manifest", status: "partial" };
  assert.deepEqual(resolve(), [expected]);
  assert.deepEqual(
    resolve({ ...ticket, producerBodyClass: () => "internal" }),
    [{ ...expected, part: "brief" }],
  );
  assert.deepEqual(
    resolve({ ...ticket, producerBodyClass: () => "restricted" }),
    [expected],
  );
  const hidden = [{ status: "unavailable" }];
  for (const patch of [
    { project: { uid: "other" } },
    { sensitivity: "private" },
    { id: "sha256:" + sha("different") },
    ...[
      { executionId: "other" },
      { operationId: "other" },
      { owner: { sessionId: "original", cwd: "other" } },
      { owner: { sessionId: "different", cwd: "work" } },
      { reference: { ...record.reference, byteLength: 2 } },
      { reference: { ...record.reference, sha256: sha("different") } },
      { producerInstance: "other" },
    ].map((change) => ({ record: { ...record, ...change } })),
  ]) {
    assert.deepEqual(
      resolve({
        ...ticket,
        controls: { registrations: [{ ...row, ...patch }], controls: [] },
      }),
      hidden,
    );
  }
  assert.deepEqual(
    resolve({
      ...ticket,
      controls: { registrations: [row, row], controls: [] },
    }),
    hidden,
  );
  assert.deepEqual(
    resolve({
      ...ticket,
      controls: {
        registrations: [row],
        controls: [
          { project, target: { kind: "producer", registrationId: id } },
        ],
      },
    }),
    hidden,
  );
  assert.deepEqual(
    resolve(ticket, { ...source, status: "private summary" }),
    hidden,
  );
  assert.deepEqual(
    resolve(ticket, {
      ...source,
      reference: { ...r, session: sha("different") },
    }),
    hidden,
  );
});

test("a refused call keeps its text for the model that has to correct it; other calls stay blank", async () => {
  const hooks = new Map();
  createBookieContextFilter({ on: (name, fn) => hooks.set(name, fn) });
  const call = (id, content, isError = true) => {
    const name = "bookie_remember";
    hooks.get("tool_execution_end")({
      toolName: name,
      toolCallId: id,
      isError,
      result: { content },
    });
    const args = { title: "Limit", summary: "x".repeat(2001) };
    return [
      {
        role: "assistant",
        content: [{ type: "toolCall", id, name, arguments: args }],
      },
      { role: "toolResult", toolName: name, toolCallId: id, isError, content },
    ];
  };
  const messages = [
    ...call("refused", [
      { type: "text", text: 'Validation failed for tool "bookie_remember":\n' },
    ]),
    ...call("unknown", [{ type: "text", text: "disk full: /private/path" }]),
    ...call("saved", [{ type: "text", text: "{}" }], false),
  ];
  const kept = async () =>
    (await hooks.get("context_with_system")({ messages })).messages
      .filter((message) => message.role === "assistant")
      .filter((message) => message.content[0].arguments.title)
      .map((message) => message.content[0].id);
  assert.deepEqual(await kept(), ["refused"]);
  hooks.get("model_select")({});
  assert.deepEqual(await kept(), []);
});
