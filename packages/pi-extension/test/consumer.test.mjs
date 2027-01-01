import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerCheckpointScout } from "../dist/scout-checkpoint-source.js";
import {
  registeredDelegate,
  selectCheckpointEvidence,
} from "../dist/checkpoint-evidence.js";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  readRecallState,
  inspectConcept,
  registerProducerReference,
  updateRecallControl,
} from "pi-bookie-core";
import registerBookie from "../dist/index.js";
import {
  authorizeDisclosure,
  labelFixture,
  modelContext,
} from "./disclosure-fixture.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "bookie-consumer-")),
    vault = join(dir, "vault");
  await cp(
    resolve(import.meta.dirname, "../../../fixtures/valid-vault"),
    vault,
    { recursive: true },
  );
  await labelFixture(vault);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const commands = new Map(),
    tools = new Map(),
    handlers = new Map(),
    events = new Map(),
    branch = [];
  const pi = {
    registerTool: (tool) => tools.set(tool.name, tool),
    registerCommand: (n, c) => commands.set(n, c),
    on: (n, f) => handlers.set(n, [...(handlers.get(n) || []), f]),
    appendEntry: (customType, data) =>
      branch.push({ type: "custom", customType, data }),
    events: {
      on: (n, f) => {
        events.set(n, f);
        return () => events.delete(n);
      },
      emit: (n, r) => events.get(n)?.(r),
    },
  };
  registerBookie(pi);
  const ctx = modelContext({
    cwd: dir,
    hasUI: false,
    isProjectTrusted: () => true,
    sessionManager: {
      getSessionId: () => "session-one",
      getBranch: () => branch,
    },
    ui: { notify() {}, confirm: async () => true },
  });
  const emit = async (name, event = {}) => {
    let last;
    for (const f of handlers.get(name) || []) {
      const result = await f(event, ctx);
      if (result === undefined) continue;
      last = result;
      // Like Pi, give the next handler the list that this one returned.
      if (result.messages) event = { ...event, messages: result.messages };
    }
    return last;
  };
  await emit("session_start");
  await authorizeDisclosure(commands, vault, ctx);
  let sequence = 0;
  const call = async (name, args) => {
    assert.ok(tools.has(name), "Missing consumer " + name);
    return tools
      .get(name)
      .execute("call-" + ++sequence, args, undefined, undefined, ctx);
  };
  return { dir, vault, commands, tools, events, branch, ctx, emit, call };
}
const task = "/projects/fixture/tasks/task.md";
const parsed = (result) => JSON.parse(result.content[0].text);
async function register(f, operationId = "role:one") {
  const state = await readRecallState(f.vault);
  const project = await import("pi-bookie-core").then((c) =>
    c.inspectConcept(f.vault, { path: "/projects/fixture/project.md" }),
  );
  const record = {
    producer: "pi-daddy",
    producerInstance: "store-one",
    owner: { sessionId: "historical-owner", cwd: f.dir },
    operationId,
    executionId: "exec-one",
    kind: "operation-result",
    reference: {
      locator: "/private/result.json",
      sha256: "a".repeat(64),
      byteLength: 128,
    },
  };
  const result = await registerProducerReference(
    f.vault,
    {
      project: {
        path: project.source.path,
        sourceHash: project.source.sourceHash,
      },
      record,
      sensitivity: "public",
      expectedRevision: state.revision,
    },
    {
      assertAuthority: async () => {},
      resolveReference: async (r) => ({
        sha256: r.reference.sha256,
        byteLength: r.reference.byteLength,
      }),
    },
  );
  assert.equal(result.ok, true);
  return { result, record, project };
}
test("saved Scout source registers without a body and reopens in a new session with current body authority", async (t) => {
  const f = await fixture(t);
  const evidenceText =
    "A missing page does not invalidate the separately cited official transaction source.";
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const reference = {
    version: 1,
    producer: "pi-scout-research",
    kind: "research-brief",
    session: digest("session-one"),
    sha256: digest(evidenceText),
    bytes: Buffer.byteLength(evidenceText),
  };
  const reads = [];
  let broken = false;
  f.events.set("scout:resolve:v1", async (request) => {
    const { requestId, sessionId, cwd, offset } = request;
    const identity = { version: 1, requestId, sessionId, cwd };
    assert.deepEqual(request.reference, reference);
    if (sessionId !== "session-one") {
      assert.equal(
        await request.authorize?.({
          reference,
          destination: {
            provider: "fixture",
            model: "subject",
            api: "fixture-api",
            endpoint: digest("https://wrong.invalid/v1"),
          },
        }),
        false,
      );
      if (
        !(await request.authorize?.({
          reference,
          destination: {
            provider: "fixture",
            model: "subject",
            api: "fixture-api",
            endpoint: digest("https://fixture.invalid/v1"),
          },
        }))
      ) {
        request.reply({ ...identity, ok: false, status: "denied" });
        return;
      }
    }
    const text = broken ? "X".repeat(reference.bytes) : evidenceText;
    const end = Math.min(reference.bytes, offset + request.maxBytes),
      excerpt = text.slice(offset, end);
    reads.push({ sessionId, offset, length: Buffer.byteLength(excerpt) });
    request.reply({
      ...identity,
      ok: true,
      result: {
        ok: true,
        status: "resolved",
        reference,
        offset,
        excerpt,
        nextOffset: end === reference.bytes ? null : end,
        complete: offset === 0 && end === reference.bytes,
        truncated: end < reference.bytes,
        untrusted: true,
        semanticApproval: false,
      },
      assertCurrent: async () => {},
    });
  });
  const project = await inspectConcept(f.vault, {
    path: "/projects/fixture/project.md",
  });
  const grant = {
    vault: { root: f.vault },
    project: project.source,
    sensitivity: "public",
    assertCurrent: async () => {},
  };
  const pi = {
    events: { emit: (name, request) => f.events.get(name)?.(request) },
  };
  const saved = await registerCheckpointScout(
    pi,
    f.ctx,
    {
      kind: "research",
      sessionId: "session-one",
      callId: "scout-call-001",
      tool: "scout_research",
      reference,
    },
    grant,
    async () => {},
  );
  assert.ok(saved?.registrationId);
  assert.deepEqual(reads, [
    { sessionId: "session-one", offset: reference.bytes, length: 0 },
  ]);
  f.ctx.sessionManager.getSessionId = () => "session-two";
  await f.emit("session_start");
  await authorizeDisclosure(f.commands, f.vault, f.ctx);
  const args = {
    registrationId: saved.registrationId,
    part: "brief",
    maxBytes: 40,
  };
  await assert.rejects(f.call("bookie_reference_read", args), /denied/);
  await f.commands.get("bookie-context").handler("producer", {
    ...f.ctx,
    hasUI: true,
    ui: {
      notify() {},
      confirm: async () => true,
      select: async (_, choices) => choices[0],
    },
  });
  const first = parsed(await f.call("bookie_reference_read", args));
  assert.equal(first.truncated, true);
  assert.equal(first.nextOffset, 40);
  const last = parsed(
    await f.call("bookie_reference_read", {
      ...args,
      offset: first.nextOffset,
      maxBytes: 200,
    }),
  );
  assert.equal(last.nextOffset, null);
  assert.equal(last.complete, false);
  assert.equal(first.excerpt + last.excerpt, evidenceText);
  assert.equal(last.references[0].historical, true);
  assert.equal(last.references[0].approval, false);
  broken = true;
  await assert.rejects(f.call("bookie_reference_read", args), /stale/);
});

const allowProducer = (f) =>
  f.commands.get("bookie-context").handler("producer", {
    ...f.ctx,
    hasUI: true,
    ui: {
      notify() {},
      confirm: async () => true,
      select: async (_, choices) => choices[0],
    },
  });
function bridge(f, text = "Synthetic retained result") {
  f.events.set("pi-daddy:operation-artifacts:v1", async (request) => {
    await request.authorize?.();
    request.reply({
      version: 1,
      requestId: request.requestId,
      sessionId: request.sessionId,
      cwd: request.cwd,
      ok: true,
      producerInstance: "store-one",
      manifest: {
        version: 1,
        producer: "pi-daddy",
        owner: request.reference.owner,
        operation: {
          operationId: request.reference.operationId,
          executionId: request.reference.executionId,
          state: "settled",
          runtime: { work: "failed" },
        },
      },
      final: { text },
    });
  });
}

test("an Architect checkpoint follows only the matching retained execution under fresh-session permission", async (t) => {
  const f = await fixture(t);
  const { result, record, project } = await register(f);
  const getSession = () => "historical-owner";
  const toolCall = {
    type: "toolCall",
    name: "delegate",
    id: "design-call",
    arguments: { agent: "architect" },
  };
  const branch = [
    { type: "message", message: { role: "user" } },
    {
      type: "message",
      message: {
        role: "assistant",
        provider: "fixture",
        model: "subject",
        content: [toolCall],
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "delegate",
        toolCallId: "design-call",
        isError: false,
        details: {
          ok: true,
          cleanup: { identity: { executionId: record.executionId } },
        },
      },
    },
  ];
  const selection = selectCheckpointEvidence(
    {
      ...f.ctx,
      sessionManager: { getSessionId: getSession, getBranch: () => branch },
    },
    { includeEvidence: ["decision"] },
  );
  assert.equal(selection.status, "selected");
  const evidence = selection.sources[0];
  const { state: controls } = await readRecallState(f.vault);
  const ticket = {
    scope: { project: { uid: project.uid } },
    classes: ["public"],
    controls,
  };
  const id = registeredDelegate(evidence, f.dir, ticket);
  assert.equal(id, result.registrationId);
  assert.equal(
    registeredDelegate(
      { ...evidence, executionId: "a-different-run" },
      f.dir,
      ticket,
    ),
    undefined,
  );
  assert.equal(
    registeredDelegate(evidence, f.dir, {
      ...ticket,
      scope: { project: { uid: "different" } },
    }),
    undefined,
  );
  assert.equal(
    registeredDelegate(evidence, f.dir, { ...ticket, classes: [] }),
    undefined,
  );
  assert.equal(
    registeredDelegate(evidence, f.dir, {
      ...ticket,
      controls: {
        ...controls,
        controls: [
          {
            project: ticket.scope.project,
            target: { kind: "producer", registrationId: id },
            disposition: "suppressed",
          },
        ],
      },
    }),
    undefined,
  );
  bridge(f, "The Architect recommended a single conditional write.");
  const query = { registrationId: id, part: "final" };
  assert.notEqual(f.ctx.sessionManager.getSessionId(), getSession());
  await assert.rejects(f.call("bookie_reference_read", query), /denied/);
  await f.commands.get("bookie-context").handler("producer", {
    ...f.ctx,
    hasUI: true,
    ui: {
      notify() {},
      confirm: async () => true,
      select: async (_, choices) => choices[0],
    },
  });
  const reopened = parsed(await f.call("bookie_reference_read", query));
  assert.equal(
    reopened.excerpt,
    "The Architect recommended a single conditional write.",
  );
  assert.equal(reopened.references[0].registrationId, id);
});

test("no-shell context consumers retain references only and refuse stale or restored authority", async (t) => {
  const f = await fixture(t);
  const prepared = parsed(
    await f.call("bookie_context_prepare", {
      selectors: [{ path: task }],
      maxBytes: 2000,
    }),
  );
  assert.equal(prepared.status, "prepared");
  assert.ok(prepared.bundleId);
  assert.ok(!JSON.stringify(f.branch).includes("Fixture task body"));
  const read = parsed(
    await f.call("bookie_context_read", {
      bundleId: prepared.bundleId,
      maxBytes: 2000,
    }),
  );
  assert.equal(read.status, "resolved");
  assert.match(read.excerpt, /Fixture task/);
  assert.equal(read.untrusted, true);
  const checked = parsed(
    await f.call("bookie_context_read", {
      bundleId: prepared.bundleId,
      action: "revalidate",
    }),
  );
  assert.equal(checked.status, "resolved");
  assert.equal(checked.excerpt, "");
  await f.emit("session_start");
  await assert.rejects(
    f.call("bookie_context_read", { bundleId: prepared.bundleId }),
    /denied/,
  );
  await authorizeDisclosure(f.commands, f.vault, f.ctx);
  await assert.rejects(
    f.call("bookie_context_read", { bundleId: prepared.bundleId }),
    /stale/,
  );
  const rebuilt = parsed(
    await f.call("bookie_context_prepare", { fromBundleId: prepared.bundleId }),
  );
  assert.notEqual(rebuilt.bundleId, prepared.bundleId);
  await writeFile(
    join(f.vault, task),
    (await readFile(join(f.vault, task), "utf8")) + "\nAmended task\n",
  );
  await assert.rejects(
    f.call("bookie_context_read", { bundleId: rebuilt.bundleId }),
    /stale/,
  );
  const history = await f.emit("context_with_system", {
    messages: [
      {
        role: "toolResult",
        toolName: "bookie_context_read",
        toolCallId: "old",
        content: [{ type: "text", text: "OLD PRIVATE TEXT" }],
        details: { secret: "PRIVATE DETAILS" },
        isError: false,
        timestamp: 1,
      },
    ],
  });
  assert.ok(!JSON.stringify(history).includes("PRIVATE"));
  const restored = await f.emit("context_with_system", {
    messages: [
      {
        role: "toolResult",
        toolName: "bookie_context_prepare",
        toolCallId: "lost",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ...prepared,
              privateBody: "DO NOT RESTORE",
            }),
          },
        ],
        isError: false,
        timestamp: 1,
      },
    ],
  });
  assert.ok(JSON.stringify(restored).includes(prepared.bundleId));
  assert.ok(!JSON.stringify(restored).includes("DO NOT RESTORE"));
  assert.ok(!JSON.stringify(restored).includes(task));
});

test("producer metadata permission never grants body disclosure; explicit scoped permission reads bounded exact text", async (t) => {
  const f = await fixture(t);
  const { result } = await register(f);
  bridge(f, "😀".repeat(1000));
  await assert.rejects(
    f.call("bookie_reference_read", {
      registrationId: result.registrationId,
      part: "final",
    }),
    /denied/,
  );
  await f.commands.get("bookie-context").handler("producer", {
    ...f.ctx,
    hasUI: true,
    ui: {
      notify() {},
      confirm: async () => true,
      select: async (_, choices) => choices[0],
    },
  });
  const read = parsed(
    await f.call("bookie_reference_read", {
      registrationId: result.registrationId,
      part: "final",
      maxBytes: 20,
    }),
  );
  assert.equal(read.status, "resolved");
  assert.equal(read.truncated, true);
  assert.equal(read.complete, false);
  assert.equal(Buffer.byteLength(read.excerpt), 20);
  assert.ok(!read.excerpt.includes("�"));
  assert.equal(read.references[0].registrationId, result.registrationId);
  assert.equal(read.references[0].execution.work, "failed");
  assert.equal(read.references[0].approval, false);
  await assert.rejects(
    f.call("bookie_reference_read", {
      registrationId: result.registrationId,
      part: "partial",
    }),
    /incomplete/,
  );
  f.events.delete("pi-daddy:operation-artifacts:v1");
  await assert.rejects(
    f.call("bookie_reference_read", {
      registrationId: result.registrationId,
      part: "final",
    }),
    /unavailable/,
  );
  f.events.set("pi-daddy:operation-artifacts:v1", (request) =>
    request.reply({
      version: 1,
      requestId: "wrong-request",
      sessionId: request.sessionId,
      cwd: request.cwd,
      ok: false,
      code: "not-found",
      reason: "PRIVATE CAUSE",
    }),
  );
  await assert.rejects(
    f.call("bookie_reference_read", {
      registrationId: result.registrationId,
      part: "final",
    }),
    (error) =>
      error.status === "unavailable" &&
      error.causeUnknown === true &&
      !error.message.includes("PRIVATE"),
  );
  f.events.set("pi-daddy:operation-artifacts:v1", (request) =>
    request.reply({
      version: 1,
      requestId: request.requestId,
      sessionId: request.sessionId,
      cwd: request.cwd,
      ok: false,
      reason: "Unavailable",
      code: "not-found",
    }),
  );
  await assert.rejects(
    f.call("bookie_reference_read", {
      registrationId: result.registrationId,
      part: "final",
    }),
    /missing/,
  );
});

test("trusted resolver binds owner and exact authority through aggregate final checks", async (t) => {
  const f = await fixture(t);
  const { result, record, project } = await register(f);
  bridge(f);
  let allowed = true;
  let observed;
  const resolveRequest = (extra = {}) =>
    new Promise((resolve) =>
      f.events.get("bookie:resolve:v1")({
        version: 1,
        requestId: "test-request",
        sessionId: "session-one",
        cwd: f.dir,
        reference: {
          kind: "producer",
          registrationId: result.registrationId,
          part: "final",
        },
        authorizeBody: async (scope) => {
          observed = scope;
          if (!allowed) throw Error("private cause");
          return { sensitivity: "public" };
        },
        reply: resolve,
        ...extra,
      }),
    );
  const reply = await resolveRequest();
  assert.equal(reply.ok, true);
  assert.equal(reply.result.status, "resolved");
  assert.equal(observed.record.reference.sha256, record.reference.sha256);
  assert.equal(observed.part, "final");
  assert.equal(typeof reply.assertCurrent, "function");
  await reply.assertCurrent();
  allowed = false;
  await assert.rejects(reply.assertCurrent());
  allowed = true;
  const changed = await resolveRequest();
  bridge(f, "Amended retained result");
  await assert.rejects(changed.assertCurrent(), /stale/);
  bridge(f);
  const malformed = await resolveRequest({
    requestId: { private: "DO NOT REFLECT" },
    cwd: "x".repeat(5000),
  });
  assert.equal(malformed.ok, false);
  assert.ok(!JSON.stringify(malformed).includes("DO NOT REFLECT"));
  assert.ok(Buffer.byteLength(JSON.stringify(malformed)) < 1000);
  const wrong = await resolveRequest({ sessionId: "other" });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.status, "denied");
  allowed = true;
  const state = await readRecallState(f.vault);
  await updateRecallControl(
    f.vault,
    {
      project: {
        path: project.source.path,
        sourceHash: project.source.sourceHash,
      },
      expectedRevision: state.revision,
      control: {
        target: { kind: "producer", registrationId: result.registrationId },
        disposition: "suppressed",
      },
    },
    { assertAuthority: async () => {} },
  );
  const suppressed = await resolveRequest();
  assert.equal(suppressed.status, "suppressed");
  assert.ok(!JSON.stringify(suppressed).includes("Synthetic retained"));
});

test("context restoration withholds earlier outputs when a later aggregate check revokes authority", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const handlers = new Map();
  const filter = createBookieContextFilter({
    on: (name, fn) => handlers.set(name, fn),
  });
  const messages = ["one", "two"].map((id) => ({
    role: "toolResult",
    toolName: "bookie_context_read",
    toolCallId: id,
    content: [{ type: "text", text: "PROTECTED " + id }],
    details: { data: "PROTECTED DETAIL" },
    timestamp: 1,
    isError: false,
  }));
  let allowed = true;
  filter.remember("one", messages[0], async () => {
    if (!allowed) throw Error("revoked");
  });
  filter.remember("two", messages[1], async () => {
    allowed = false;
  });
  const changed = await handlers.get("context_with_system")({ messages });
  assert.ok(!JSON.stringify(changed).includes("PROTECTED"));
  allowed = true;
  filter.remember("one", messages[0], async () => {});
  filter.remember("two", messages[1], async () =>
    handlers.get("model_select")(),
  );
  const reset = await handlers.get("context_with_system")({ messages });
  assert.ok(!JSON.stringify(reset).includes("PROTECTED"));
});

test("ordinary history only exposes arguments with the validated Bookie result", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const handlers = new Map();
  const filter = createBookieContextFilter({
    on: (name, fn) => handlers.set(name, fn),
  });
  const call = {
    type: "toolCall",
    id: "a",
    name: "bookie_remember",
    arguments: { summary: "PRIVATE note" },
  };
  const other = {
    type: "toolCall",
    id: "b",
    name: "read",
    arguments: { path: "public.txt" },
  };
  const reply = {
    role: "toolResult",
    toolName: call.name,
    toolCallId: call.id,
    content: [{ type: "text", text: "PRIVATE receipt" }],
  };
  const text = { type: "text", text: "Keep this decision." };
  const messages = [{ role: "assistant", content: [text, call, other] }, reply];
  const saved = structuredClone(messages);
  const run = async () =>
    (await handlers.get("context_with_system")({ messages })).messages;
  const closed = async () => {
    const hidden = await run();
    assert.doesNotMatch(JSON.stringify(hidden), /PRIVATE/);
    assert.deepEqual(hidden[0].content, [
      text,
      { ...call, arguments: {} },
      other,
    ]);
    assert.deepEqual(messages, saved);
  };
  await closed();
  filter.remember(call.id, reply, async () => {});
  assert.equal((await run())[0], messages[0]);
  const earlier = {
    role: "assistant",
    content: [{ ...call, arguments: { summary: "OLD ARG" } }],
  };
  const history = [
    earlier,
    { ...reply, content: [{ type: "text", text: "OLD RESULT" }] },
    ...messages,
  ];
  const combined = (
    await handlers.get("context_with_system")({ messages: history })
  ).messages;
  assert.doesNotMatch(JSON.stringify(combined), /OLD/);
  assert.equal(combined[2], messages[0]);
  handlers.get("model_select")();
  await closed();
  filter.remember(call.id, reply, async () => {
    throw Error("revoked");
  });
  await closed();
});

test("single-result context revalidates once per request without retaining validity", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const handlers = new Map();
  const filter = createBookieContextFilter({
    on: (name, fn) => handlers.set(name, fn),
  });
  const message = {
    role: "toolResult",
    toolName: "bookie_work",
    toolCallId: "single",
    content: [{ type: "text", text: "PROTECTED CURRENT BODY" }],
    details: { text: "PROTECTED DETAIL" },
    timestamp: 1,
    isError: false,
  };
  const ordinary = { role: "user", content: "Unrelated message", timestamp: 2 };
  let allowed = true;
  let calls = 0;
  filter.remember("single", message, async () => {
    calls++;
    await Promise.resolve();
    if (!allowed) throw Error("revoked");
  });
  for (let request = 1; request <= 2; request++) {
    const result = await handlers.get("context_with_system")({
      messages: [message, ordinary],
    });
    assert.deepEqual(result.messages[0].content, message.content);
    assert.equal("details" in result.messages[0], false);
    assert.equal(result.messages[1], ordinary);
    assert.equal(calls, request, "exactly one fresh validation per request");
  }
  allowed = false;
  const refused = await handlers.get("context_with_system")({
    messages: [message],
  });
  assert.equal(calls, 3, "later requests must revalidate authority");
  assert.ok(!JSON.stringify(refused).includes("PROTECTED"));
});

test("single-result context withholds rejection and lifecycle reset during validation", async (t) => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  for (const action of [
    "reject",
    "session_start",
    "session_shutdown",
    "session_tree",
    "model_select",
  ]) {
    await t.test(action, async () => {
      const handlers = new Map();
      const filter = createBookieContextFilter({
        on: (name, fn) => handlers.set(name, fn),
      });
      const message = {
        role: "toolResult",
        toolName: "bookie_context_read",
        toolCallId: "pending",
        content: [{ type: "text", text: "PROTECTED BODY" }],
        details: { text: "PROTECTED DETAIL" },
        timestamp: 1,
        isError: false,
      };
      const entered = Promise.withResolvers();
      const release = Promise.withResolvers();
      let allowed = true;
      let calls = 0;
      filter.remember("pending", message, async () => {
        calls++;
        entered.resolve();
        await release.promise;
        if (!allowed) throw Error("PROTECTED PRIVATE CAUSE");
      });
      const pending = handlers.get("context_with_system")({
        messages: [message],
      });
      await entered.promise;
      if (action === "reject") allowed = false;
      else handlers.get(action)();
      release.resolve();
      const refused = await pending;
      assert.equal(calls, 1);
      assert.ok(!JSON.stringify(refused).includes("PROTECTED"));
      assert.equal("details" in refused.messages[0], false);
    });
  }
});

test("a later failed context validator withholds the earlier sole successful result", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const handlers = new Map();
  const filter = createBookieContextFilter({
    on: (name, fn) => handlers.set(name, fn),
  });
  const messages = ["valid", "rejected"].map((id) => ({
    role: "toolResult",
    toolName: "bookie_context_read",
    toolCallId: id,
    content: [{ type: "text", text: "PROTECTED " + id }],
    details: { text: "PROTECTED DETAIL" },
    timestamp: 1,
    isError: false,
  }));
  const calls = [];
  filter.remember("valid", messages[0], async () => calls.push("valid"));
  filter.remember("rejected", messages[1], async () => {
    calls.push("rejected");
    await Promise.resolve();
    throw Error("PROTECTED PRIVATE CAUSE");
  });
  const result = await handlers.get("context_with_system")({ messages });
  assert.deepEqual(calls, ["valid", "rejected"]);
  assert.ok(!JSON.stringify(result).includes("PROTECTED"));
});

test("a rejected historical ticket cannot poison a later fresh authorized read", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const handlers = new Map();
  const filter = createBookieContextFilter({
    on: (name, fn) => handlers.set(name, fn),
  });
  const message = (id, text) => ({
    role: "toolResult",
    toolName: "bookie_context_read",
    toolCallId: id,
    content: [{ type: "text", text }],
    details: { private: "DETAIL" },
    timestamp: 1,
    isError: false,
  });
  const old = message("old", "OLD BODY"),
    first = message("fresh-one", "FRESH ONE");
  filter.remember("old", old, async () => {
    throw Error("private old-source cause");
  });
  filter.remember("fresh-one", first, async () => {});
  const refused = await handlers.get("context_with_system")({
    messages: [old, first],
  });
  assert.ok(!JSON.stringify(refused).includes("OLD BODY"));
  assert.ok(!JSON.stringify(refused).includes("FRESH ONE"));
  const second = message("fresh-two", "FRESH TWO");
  filter.remember("fresh-two", second, async () => {});
  const recovered = await handlers.get("context_with_system")({
    messages: [old, first, second],
  });
  assert.ok(!JSON.stringify(recovered).includes("OLD BODY"));
  assert.ok(!JSON.stringify(recovered).includes("private old-source cause"));
  assert.deepEqual(recovered.messages[2].content, second.content);
  assert.equal("details" in recovered.messages[2], false);
});

test("canonical read search validation and context survive producer metadata without producer body access", async (t) => {
  const f = await fixture(t);
  let producerReads = 0;
  f.events.set("pi-daddy:operation-artifacts:v1", () => {
    producerReads++;
    throw Error("PRODUCER BODY MUST STAY PRIVATE");
  });
  const messages = [];
  for (const [name, args] of [
    ["bookie_read", { vault: f.vault, selector: "path", value: task }],
    ["bookie_search", { vault: f.vault, query: "Fixture" }],
    ["bookie_validate", { vault: f.vault }],
  ]) {
    const value = await f.tools
      .get(name)
      .execute(name, args, undefined, undefined, f.ctx);
    messages.push({
      role: "toolResult",
      toolName: name,
      toolCallId: name,
      ...value,
      timestamp: 1,
      isError: false,
    });
  }
  const prepared = parsed(
    await f.call("bookie_context_prepare", {
      selectors: [{ path: task }],
      maxBytes: 2000,
    }),
  );
  const { result } = await register(f);
  const history = await f.emit("context_with_system", { messages });
  for (let i = 0; i < messages.length; i++)
    assert.deepEqual(history.messages[i].content, messages[i].content);
  const read = parsed(
    await f.call("bookie_context_read", {
      bundleId: prepared.bundleId,
      action: "read",
    }),
  );
  assert.equal(read.status, "resolved");
  assert.match(read.excerpt, /Fixture task/);
  await assert.rejects(
    f.call("bookie_read", {
      vault: f.vault,
      selector: "path",
      value: "/private/result.json",
    }),
  );
  await assert.rejects(
    f.call("bookie_context_prepare", {
      selectors: [{ path: "/private/result.json" }],
    }),
  );
  await assert.rejects(
    f.call("bookie_reference_read", {
      registrationId: result.registrationId,
      part: "final",
    }),
    /denied/,
  );
  assert.equal(producerReads, 0);
  assert.doesNotMatch(
    JSON.stringify({ history, read }),
    /PRODUCER BODY MUST STAY PRIVATE/,
  );
  await f.commands
    .get("bookie-context")
    .handler("off", { ...f.ctx, hasUI: true });
  await authorizeDisclosure(f.commands, f.vault, f.ctx);
  await assert.rejects(
    f.call("bookie_context_read", {
      bundleId: prepared.bundleId,
      action: "read",
    }),
    /stale/,
  );
  const revoked = await f.emit("context_with_system", { messages });
  assert.doesNotMatch(JSON.stringify(revoked), /Fixture task/);
});

test("aggregate rejection retires only the failed history entry for the next request", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const handlers = new Map(),
    filter = createBookieContextFilter({ on: (n, f) => handlers.set(n, f) });
  const message = (id) => ({
    role: "toolResult",
    toolName: "bookie_context_read",
    toolCallId: id,
    content: [{ type: "text", text: "BODY " + id }],
    timestamp: 1,
    isError: false,
  });
  const old = message("old"),
    fresh = message("fresh");
  let calls = 0;
  filter.remember("old", old, async () => {
    if (++calls > 1) throw Error("private cause");
  });
  filter.remember("fresh", fresh, async () => {});
  const first = await handlers.get("context_with_system")({
    messages: [old, fresh],
  });
  assert.doesNotMatch(JSON.stringify(first), /BODY/);
  const next = await handlers.get("context_with_system")({
    messages: [old, fresh],
  });
  assert.doesNotMatch(JSON.stringify(next.messages[0]), /BODY old/);
  assert.deepEqual(next.messages[1].content, fresh.content);
});

test("failed history retirement preserves a replacement remembered during validation", async (t) => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  for (const phase of ["initial", "aggregate"]) {
    await t.test(phase, async () => {
      const handlers = new Map(),
        filter = createBookieContextFilter({
          on: (n, f) => handlers.set(n, f),
        });
      const message = (id, text) => ({
        role: "toolResult",
        toolName: "bookie_context_read",
        toolCallId: id,
        content: [{ type: "text", text }],
        timestamp: 1,
        isError: false,
      });
      const old = message("same", "OLD BODY"),
        replacement = message("same", "NEW BODY"),
        other = message("other", "OTHER BODY");
      const entered = Promise.withResolvers(),
        release = Promise.withResolvers();
      let calls = 0;
      filter.remember("same", old, async () => {
        if (++calls === (phase === "initial" ? 1 : 2)) {
          entered.resolve();
          await release.promise;
          throw Error("private cause");
        }
      });
      filter.remember("other", other, async () => {});
      const pending = handlers.get("context_with_system")({
        messages: phase === "initial" ? [old] : [old, other],
      });
      await entered.promise;
      filter.remember("same", replacement, async () => {});
      release.resolve();
      assert.doesNotMatch(JSON.stringify(await pending), /BODY/);
      const next = await handlers.get("context_with_system")({
        messages: [old, replacement],
      });
      assert.doesNotMatch(JSON.stringify(next.messages[0]), /OLD BODY/);
      assert.deepEqual(next.messages[1].content, replacement.content);
    });
  }
});

test("producer bodies retain registry currentness during the owner read", async (t) => {
  const f = await fixture(t);
  const { result } = await register(f);
  bridge(f, "PRIVATE PRODUCER BODY");
  await f.commands.get("bookie-context").handler("producer", {
    ...f.ctx,
    hasUI: true,
    ui: {
      notify() {},
      confirm: async () => true,
      select: async (_, choices) => choices[0],
    },
  });
  const owner = f.events.get("pi-daddy:operation-artifacts:v1");
  f.events.set("pi-daddy:operation-artifacts:v1", async (request) => {
    await request.authorize();
    await register(f, "role:two");
    // The owner completes its already-authorized read after registration changes;
    // the consumer must independently reject the returned body on its final check.
    await owner({ ...request, authorize: undefined });
  });
  // On a busy computer the registration takes longer than Bookie waits for an
  // owner. The refusal must come from the final check, not from that limit.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await assert.rejects(
    f.call("bookie_reference_read", {
      registrationId: result.registrationId,
      part: "final",
    }),
    (error) => {
      assert.doesNotMatch(error.message, /PRIVATE PRODUCER BODY/);
      assert.match(error.message, /denied/);
      return true;
    },
  );
});

async function commitExportFixture(f) {
  // The existing consumer fixture labels only project records; the whole-vault
  // exporter also correctly requires the unselected Person's classification.
  const personPath = join(f.vault, "people/owner.md");
  const source = await readFile(personPath, "utf8"),
    end = source.indexOf("\n---\n", 4);
  const fm = JSON.parse(source.slice(4, end));
  fm.bookie.sensitivity = "public";
  await writeFile(personPath, "---\n" + JSON.stringify(fm) + source.slice(end));
  const git = (args) => {
    const result = spawnSync(
      "git",
      [
        "-c",
        "user.name=Bookie Export Tests",
        "-c",
        "user.email=bookie@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-C",
        f.vault,
        ...args,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(["init", "-q"]);
  git(["add", "-A"]);
  git(["commit", "-qm", "synthetic export source"]);
  return git(["rev-parse", "HEAD"]);
}

test("bounded Pi export returns real selected JSONL and rechecks disclosure on replay", async (t) => {
  const f = await fixture(t),
    commit = await commitExportFixture(f);
  const args = { selectors: [{ path: task }], commit };
  const result = await f.call("bookie_export", args),
    value = parsed(result);
  assert.equal(value.status, "exported");
  assert.equal(value.scope, "selected-records");
  assert.equal(value.complete, true);
  assert.equal(value.recordCount, 1);
  assert.equal(JSON.parse(value.jsonl.trim()).path, task);
  assert.equal(JSON.parse(value.jsonl.trim()).source_commit, commit);
  assert.equal(value.untrusted, true);
  assert.equal("sourceManifest" in value, false);
  const message = {
    role: "toolResult",
    toolName: "bookie_export",
    toolCallId: "call-1",
    content: result.content,
  };
  assert.match(
    JSON.stringify(
      await f.emit("context_with_system", { messages: [message] }),
    ),
    /Completed alongside/,
  );
  await register(f);
  assert.match(
    JSON.stringify(
      await f.emit("context_with_system", { messages: [message] }),
    ),
    /Completed alongside/,
    "metadata-only registration leaves canonical export usable",
  );
  await writeFile(
    join(f.vault, task),
    (await readFile(join(f.vault, task), "utf8")) +
      "\nCurrent body amendment\n",
  );
  assert.match(
    JSON.stringify(
      await f.emit("context_with_system", { messages: [message] }),
    ),
    /Completed alongside/,
    "permitted old committed body survives current body edits",
  );
  await f.commands
    .get("bookie-context")
    .handler("off", { ...f.ctx, hasUI: true });
  const replay = await f.emit("context_with_system", { messages: [message] });
  assert.doesNotMatch(JSON.stringify(replay), /Completed alongside/);
  await assert.rejects(f.call("bookie_export", args), /denied/);
});

test("bounded Pi export hides unselected preflight diagnostics and refuses replay after reclassification", async (t) => {
  const f = await fixture(t),
    commit = await commitExportFixture(f);
  const result = await f.call("bookie_export", {
    selectors: [{ path: task }],
    commit,
  });
  const message = {
    role: "toolResult",
    toolName: "bookie_export",
    toolCallId: "call-1",
    content: result.content,
  };
  const path = join(f.vault, task),
    original = await readFile(path, "utf8");
  await writeFile(
    path,
    original.replace('"sensitivity":"public"', '"sensitivity":"internal"'),
  );
  assert.doesNotMatch(
    JSON.stringify(
      await f.emit("context_with_system", { messages: [message] }),
    ),
    /Completed alongside/,
  );
  await writeFile(path, original);
  const hiddenPath = join(f.vault, "projects/fixture/research/Δ-findings.md");
  await writeFile(
    hiddenPath,
    "---\n" +
      JSON.stringify({ title: "PRIVATE UNSELECTED DIAGNOSTIC" }) +
      "\n---\nHidden bad record\n",
  );
  const invalidCommit = await commitExportFixture(f);
  await assert.rejects(
    f.call("bookie_export", {
      selectors: [{ path: task }],
      commit: invalidCommit,
    }),
    (error) => {
      assert.equal(error.message, "Bookie consumer failed: unavailable.");
      assert.doesNotMatch(
        JSON.stringify(error),
        /PRIVATE|Hidden|findings|sourceManifest|recordCount|outputHash/,
      );
      return true;
    },
  );
});

test("host metadata saves one checkpoint and resume retrieves its exact current Activity without restoring grants", async (t) => {
  const f = await fixture(t);
  const { createCheckpointMetadata } =
    await import("pi-bookie/dist/checkpoint-metadata.js");
  const metadata = createCheckpointMetadata({
    sessionId: f.ctx.sessionManager.getSessionId(),
  });
  const target = "projects/fixture/activities/host-checkpoint.md";
  const sections = [
    "outcome",
    "changed-artifacts",
    "decisions",
    "evidence",
    "validation",
    "unresolved-work",
    "next-action",
  ];
  const request = {
    path: target,
    frontmatter: {
      type: "Activity",
      title: "Resume checkpoint",
      status: "stable",
      generated: metadata.generated,
      bookie: {
        profile: "1.0",
        uid: metadata.uid,
        project: "/projects/fixture/project.md",
        occurred_at: metadata.occurred_at,
        sensitivity: "public",
      },
    },
    fragments: sections.map((section) => ({
      section,
      sensitivity: "public",
      text:
        section === "next-action"
          ? "Continue from the already verified draft; do not rebuild it."
          : "None.",
    })),
  };
  const requestPath = join(f.dir, "checkpoint.json");
  const requestBytes = JSON.stringify(request);
  await writeFile(requestPath, requestBytes, { flag: "wx" });
  const inputs = [f.vault, "/projects/fixture/project.md"];
  await f.commands.get("bookie-capture").handler("", {
    ...f.ctx,
    hasUI: true,
    ui: {
      ...f.ctx.ui,
      input: async () => inputs.shift(),
      select: async () => "Structured summaries",
    },
  });
  const saved = parsed(
    await f.call("bookie_checkpoint", {
      vault: f.vault,
      requestPath,
      timing: "now",
    }),
  );
  assert.equal(saved.result.status, "created");
  const activityBytes = await readFile(join(f.vault, target));
  const read = parsed(
    await f.call("bookie_read", {
      vault: f.vault,
      selector: "path",
      value: "/" + target,
    }),
  );
  const source = read.result.source;
  const first = parsed(
    await f.call("bookie_context_prepare", {
      selectors: [{ path: "/" + target, sourceHash: source.sourceHash }],
    }),
  );
  await f.emit("session_shutdown");
  await f.emit("session_start", { reason: "resume" });
  await assert.rejects(
    f.call("bookie_context_read", { bundleId: first.bundleId, action: "read" }),
    /denied|stale/,
  );
  await authorizeDisclosure(f.commands, f.vault, f.ctx);
  await assert.rejects(
    f.call("bookie_context_read", { bundleId: first.bundleId, action: "read" }),
    /stale/,
  );
  const rebuilt = parsed(
    await f.call("bookie_context_prepare", { fromBundleId: first.bundleId }),
  );
  const current = parsed(
    await f.call("bookie_context_read", {
      bundleId: rebuilt.bundleId,
      action: "read",
    }),
  );
  assert.equal(current.status, "resolved");
  assert.match(current.excerpt, /Continue from the already verified draft/);
  assert.match(current.excerpt, new RegExp(metadata.uid));
  assert.match(current.excerpt, new RegExp(source.sourceHash));
  await assert.rejects(
    f.call("bookie_checkpoint", { vault: f.vault, requestPath, timing: "now" }),
    /trusted approval/,
  );
  assert.deepEqual(await readFile(join(f.vault, target)), activityBytes);
  assert.equal(await readFile(requestPath, "utf8"), requestBytes);
  await writeFile(
    join(f.vault, target),
    Buffer.concat([activityBytes, Buffer.from("\nChanged source.\n")]),
  );
  await assert.rejects(
    f.call("bookie_context_read", {
      bundleId: rebuilt.bundleId,
      action: "read",
    }),
    /stale/,
  );
});

test("register a checkpoint's exact delegate receipt without dispatch or a prior dashboard registration", async (t) => {
  const f = await fixture(t);
  const { registerProducerBridge } = await import("../dist/producer-bridge.js");
  bridge(f);
  const transfers = [];
  const pi = {
    on() {},
    events: {
      on() {},
      emit(name, request) {
        transfers.push(request.action);
        f.events.get(name)(request);
      },
    },
  };
  const capture = registerProducerBridge(pi, { setReferenceSync() {} });
  const project = await inspectConcept(f.vault, {
    path: "/projects/fixture/project.md",
  });
  const grant = {
    vault: { root: f.vault },
    project: {
      path: project.source.path,
      sourceHash: project.source.sourceHash,
    },
    sensitivity: "public",
    assertCurrent: async () => {},
  };
  const executionId = "exec-checkpoint",
    toolCallId = "architect-call";
  const artifact = {
    version: 1,
    producer: "pi-daddy",
    owner: { sessionId: "session-one", cwd: f.dir },
    operationId: "role:checkpoint",
    executionId,
    manifest: {
      path: "/private/result.json",
      sha256: "b".repeat(64),
      bytes: 222,
    },
  };
  f.branch.push({
    type: "message",
    message: {
      role: "toolResult",
      toolName: "delegate",
      toolCallId,
      details: { operation: { artifact } },
    },
  });
  await capture.captureCheckpointResult(
    f.ctx,
    grant,
    toolCallId,
    "unrelated",
    async () => {},
  );
  assert.deepEqual(transfers, []);
  await capture.captureCheckpointResult(
    f.ctx,
    grant,
    toolCallId,
    executionId,
    async () => {},
  );
  assert.ok(transfers.length && transfers.every((action) => action === "read"));
  const { state } = await readRecallState(f.vault);
  assert.equal(
    state.registrations.filter((r) => r.record.executionId === executionId)
      .length,
    1,
  );
});

test("one active delivery keeps its sources with an undeclared checkpoint and an exact owner operation", async () => {
  const { deliveryForCheckpoint, legacyDeliveryStatus } =
    await import("../dist/checkpoint-evidence.js");
  const sessionId = "session-123";
  const deliveryId = "principal-delivery:" + "a".repeat(32);
  const operationId = "principal:" + "b".repeat(64);
  const row = {
    version: 1,
    cwd: "/project",
    sessionId,
    deliveryId,
    criteria: [{ kind: "review" }],
  };
  const entries = [
    { type: "message", message: { role: "user" } },
    { type: "custom", customType: "principal-delivery-v1", data: row },
  ];
  const ctx = {
    cwd: row.cwd,
    model: { provider: "fixture", id: "subject" },
    sessionManager: { getSessionId: () => sessionId, getBranch: () => entries },
  };
  function call(id, name, args, details) {
    entries.push(
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "fixture",
          model: "subject",
          content: [{ type: "toolCall", id, name, arguments: args }],
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: id,
          toolName: name,
          details,
          isError: false,
        },
      },
    );
  }
  call(
    "review-1",
    "delegate",
    { agent: "review" },
    { ok: true, operation: { operationId, state: "settled" } },
  );
  call(
    "check-1",
    "bash",
    { command: "python3 test_inventory.py && git status" },
    {},
  );
  assert.deepEqual(deliveryForCheckpoint(ctx, "Progress"), {
    sourceSessionId: sessionId,
    deliveryId,
  });
  const selected = selectCheckpointEvidence(
    ctx,
    { includeEvidence: ["validation"], evidenceCallIds: [operationId] },
    true,
  );
  assert.deepEqual(
    selected.sources.map((s) => s.callId),
    ["check-1", "review-1"],
  );
  assert.deepEqual(
    legacyDeliveryStatus({ by: "process:pi:" + sessionId }, deliveryId),
    { sourceSessionId: sessionId, deliveryId },
  );
  assert.equal(
    legacyDeliveryStatus({ by: "human:writer" }, deliveryId),
    undefined,
  );
  assert.equal(
    legacyDeliveryStatus(
      { by: "process:pi:" + sessionId },
      deliveryId + " " + ("principal-delivery:" + "b".repeat(32)),
    ),
    undefined,
  );
  call(
    "review-2",
    "delegate",
    { agent: "review" },
    { ok: true, operation: { operationId, state: "settled" } },
  );
  assert.equal(
    selectCheckpointEvidence(ctx, { evidenceCallIds: [operationId] }, true)
      .status,
    "evidence-selection-needed",
  );
  entries.push({
    type: "custom",
    customType: "principal-delivery-v1",
    data: { ...row, deliveryId: "principal-delivery:" + "c".repeat(32) },
  });
  assert.equal(deliveryForCheckpoint(ctx, "Progress"), undefined);
});

test("a long request keeps every source except old test runs, and says how many of those there are", () => {
  const entries = [{ type: "message", message: { role: "user" } }];
  const ctx = {
    cwd: "/project",
    model: { provider: "fixture", id: "subject" },
    sessionManager: {
      getSessionId: () => "session-123",
      getBranch: () => entries,
    },
  };
  const calls = [
    ["research", "research_brief", {}],
    ["architect", "delegate", { agent: "architect" }],
    ...Array.from({ length: 25 }, (_, i) => [
      "review-" + String(i).padStart(2, "0"),
      "delegate",
      { agent: "review" },
    ]),
    // A day of work in one request.
    ...Array.from({ length: 1_500 }, (_, i) => [
      "read-" + i,
      "read",
      { path: "file" },
    ]),
    ...Array.from({ length: 7 }, (_, i) => [
      "test-" + i,
      "bash",
      { command: "npm test" },
    ]),
  ];
  for (const [id, name, args] of calls)
    entries.push(
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "fixture",
          model: "subject",
          content: [{ type: "toolCall", id, name, arguments: args }],
        },
      },
      {
        type: "message",
        message: { role: "toolResult", toolCallId: id, toolName: name },
      },
    );
  const selected = selectCheckpointEvidence(ctx, {}, true);
  assert.equal(selected.status, "selected");
  assert.deepEqual(
    selected.sources.map((source) => source.callId),
    [
      "architect",
      "research",
      ...calls.map(([id]) => id).filter((id) => id.startsWith("review-")),
      "test-1",
      "test-2",
      "test-3",
      "test-4",
      "test-5",
      "test-6",
    ],
  );
  assert.equal(selected.leftOut, 1);
  assert.deepEqual(selected.missing, []);
});

test("a pinned review uses only freshly prepared exact inputs with active permission", async (t) => {
  const f = await fixture(t);
  const original = parsed(
    await f.call("bookie_context_prepare", {
      selectors: [{ path: task }],
      maxBytes: 2000,
    }),
  );
  const resolve = (key, extra = {}) =>
    new Promise((reply) =>
      f.events.get("bookie:resolve:v1")({
        version: 1,
        sessionId: "session-one",
        cwd: f.dir,
        requestId: "trial",
        reply,
        reference: { kind: "context", bundleId: original.bundleId },
        pinContext: true,
        contextKey: key,
        maxBytes: 24000,
        ...extra,
      }),
    );
  const first = await resolve();
  assert.match(first.contextKey, /^sha256:[a-f0-9]{64}$/);
  await first.assertCurrent();
  const read = () => resolve(first.contextKey);
  await f.emit("session_start");
  assert.equal((await read()).ok, false);
  await authorizeDisclosure(f.commands, f.vault, f.ctx);
  assert.equal((await read()).ok, false);
  const second = parsed(
    await f.call("bookie_context_prepare", { fromBundleId: original.bundleId }),
  );
  assert.notEqual(second.bundleId, original.bundleId);
  assert.equal((await resolve()).ok, false);
  assert.equal(
    (await resolve(first.contextKey, { pinContext: false })).ok,
    false,
  );
  assert.equal((await resolve("sha256:" + "0".repeat(64))).ok, false);
  const valid = await read();
  assert.equal(valid.ok, true);
  assert.equal(valid.result.excerpt, first.result.excerpt);
  await valid.assertCurrent();
  const path = join(f.vault, task);
  await writeFile(path, (await readFile(path, "utf8")) + "\nChanged\n");
  await assert.rejects(valid.assertCurrent());
  assert.equal((await read()).ok, false);
});

const SHOWN_BYTES = 50 * 1024;
/** Lines with characters that take more room in JSON, no two alike. */
const lines = (name, characters) => {
  let text = "";
  for (let n = 1; text.length < characters; n++)
    text += `| ${n} | "${name}" | Straße ${n % 97} |\n`;
  return text.trimEnd();
};
/** Several tasks of the project, each with a text of its own. */
async function longTasks(f, count, characters) {
  const source = await readFile(join(f.vault, task), "utf8");
  const head = JSON.parse(source.split("\n")[1]);
  head.bookie.relations.length = 1;
  const texts = [];
  const selectors = [];
  for (let n = 0; n < count; n++) {
    const path = `/projects/fixture/tasks/long-${n}.md`;
    const text = lines("long " + n, characters);
    head.bookie.uid = "TSK-" + String(900 + n).padStart(26, "0");
    await writeFile(
      join(f.vault, path),
      `---\n${JSON.stringify(head)}\n---\n\n# Task\n\n${text}\n`,
    );
    texts.push(text);
    selectors.push({ path });
  }
  return { texts, selectors };
}
/** All parts of an answer. Each is no longer than what Pi shows, and names the next one. */
async function allParts(f, name, args, field = "excerpt") {
  let text = "",
    offset,
    parts = 0,
    last;
  do {
    const answer = await f.call(name, {
      ...args,
      ...(offset === undefined ? {} : { offset }),
    });
    assert.ok(Buffer.byteLength(answer.content[0].text) <= SHOWN_BYTES);
    last = parsed(answer);
    text += last[field];
    assert.equal(last.complete, parts === 0 && last.nextOffset === null);
    if (last.nextOffset !== null) {
      assert.equal(last.nextOffset, Buffer.byteLength(text));
      assert.match(last.nextStep, new RegExp(`offset ${last.nextOffset}\\b`));
    }
    offset = last.nextOffset ?? undefined;
    assert.ok(++parts < 100);
  } while (offset !== undefined);
  return { text, parts, last };
}

test("many long notes fit one packet, which comes back whole in parts", async (t) => {
  const f = await fixture(t);
  const { texts, selectors } = await longTasks(f, 30, 9_000);
  const answer = await f.call("bookie_context_prepare", { selectors });
  assert.ok(Buffer.byteLength(answer.content[0].text) <= SHOWN_BYTES);
  const { bundleId, references } = parsed(answer);
  assert.equal(references.length, 30);
  assert.ok(references.every((row) => row.truncated === false));
  // A day of work later the packet is still there.
  for (let n = 0; n < 400; n++)
    f.branch.push({ type: "custom", customType: "other", data: { n } });
  const { text, parts } = await allParts(f, "bookie_context_read", {
    bundleId,
  });
  assert.ok(parts > 5);
  for (const wanted of texts) assert.ok(text.includes(wanted));
  const again = parsed(
    await f.call("bookie_context_prepare", { fromBundleId: bundleId }),
  );
  assert.equal(again.references.length, 30);
});

test("another package gets a long text in one piece", async (t) => {
  const f = await fixture(t);
  const { texts, selectors } = await longTasks(f, 20, 12_000);
  const { bundleId } = parsed(
    await f.call("bookie_context_prepare", { selectors }),
  );
  const answer = await new Promise((reply) =>
    f.events.get("bookie:resolve:v1")({
      version: 1,
      sessionId: "session-one",
      cwd: f.dir,
      requestId: "whole",
      reply,
      reference: { kind: "context", bundleId },
      maxBytes: 400_000,
    }),
  );
  assert.equal(answer.ok, true);
  assert.equal(answer.result.complete, true);
  assert.equal(answer.result.references.length, 20);
  for (const wanted of texts) assert.ok(answer.result.excerpt.includes(wanted));
});

test("the long answer of a specialist can be read to its end", async (t) => {
  const f = await fixture(t);
  const { result } = await register(f);
  const answer = lines("Prüfung 😀", 200_000);
  bridge(f, answer);
  await allowProducer(f);
  const { text } = await allParts(f, "bookie_reference_read", {
    registrationId: result.registrationId,
    part: "final",
  });
  assert.equal(text, answer);
  // The model may still ask for less.
  const short = parsed(
    await f.call("bookie_reference_read", {
      registrationId: result.registrationId,
      part: "final",
      maxBytes: 500,
      offset: 1_000,
    }),
  );
  assert.ok(Buffer.byteLength(short.excerpt) <= 500);
  // Never from the middle of a character.
  assert.ok(short.offset <= 1_000 && short.offset > 996);
  assert.ok(answer.includes(short.excerpt));
  assert.equal(
    short.nextOffset,
    short.offset + Buffer.byteLength(short.excerpt),
  );
});

test("a long export goes on in parts", async (t) => {
  const f = await fixture(t);
  const { selectors } = await longTasks(f, 4, 30_000);
  const commit = await commitExportFixture(f);
  const { text, last } = await allParts(
    f,
    "bookie_export",
    { selectors, commit },
    "jsonl",
  );
  const records = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    records.map((record) => record.path).sort(),
    selectors.map(({ path }) => path),
  );
  assert.equal(last.byteLength, Buffer.byteLength(text));
  assert.equal(
    last.outputHash,
    "sha256:" + createHash("sha256").update(text).digest("hex"),
  );
});

test("a packet that is too large says how large it is and what to do", async (t) => {
  const f = await fixture(t);
  const { selectors } = await longTasks(f, 3, 400_000);
  for (const [args, problem] of [
    [
      { selectors },
      /^Bookie prepared nothing: the chosen notes have 1\d{6} bytes together, and one packet can have 1048576\. .*bookie_read/u,
    ],
    [
      {
        selectors: Array.from({ length: 201 }, (_, n) => ({
          path: `/projects/fixture/tasks/none-${n}.md`,
        })),
      },
      /^Bookie prepared nothing: 201 notes were named, and one packet can have 200\./u,
    ],
    [
      { selectors: selectors.slice(0, 2), maxBytes: 5_000 },
      /^Bookie prepared nothing: the chosen notes have 10000 bytes together, and one packet can have 5000\./u,
    ],
  ]) {
    const error = await f.call("bookie_context_prepare", args).then(
      () => assert.fail(),
      (value) => value,
    );
    assert.match(error.message, problem);
    // The reason also stays readable in the next request.
    const { messages } = await f.emit("context_with_system", {
      messages: [
        {
          role: "toolResult",
          toolName: "bookie_context_prepare",
          toolCallId: "refused",
          isError: true,
          content: [{ type: "text", text: error.message }],
          timestamp: 1,
        },
      ],
    });
    assert.equal(messages[0].content[0].text, error.message);
  }
});

test("a long Scout brief is read to its end", async (t) => {
  const f = await fixture(t);
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const brief = JSON.stringify({ findings: lines("finding", 300_000) });
  const reference = {
    version: 1,
    producer: "pi-scout-research",
    kind: "research-brief",
    session: digest("session-one"),
    sha256: digest(brief),
    bytes: Buffer.byteLength(brief),
  };
  f.events.set("scout:resolve:v1", (request) => {
    const { requestId, sessionId, cwd, offset, maxBytes } = request;
    const bytes = Buffer.from(brief);
    let end = Math.min(bytes.length, offset + maxBytes);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    request.reply({
      version: 1,
      requestId,
      sessionId,
      cwd,
      ok: true,
      result: {
        ok: true,
        status: "resolved",
        reference,
        offset,
        excerpt: bytes.subarray(offset, end).toString("utf8"),
        nextOffset: end === bytes.length ? null : end,
        complete: offset === 0 && end === bytes.length,
        truncated: end < bytes.length,
        untrusted: true,
        semanticApproval: false,
      },
      assertCurrent: async () => {},
    });
  });
  const project = await inspectConcept(f.vault, {
    path: "/projects/fixture/project.md",
  });
  const saved = await registerCheckpointScout(
    { events: { emit: (name, request) => f.events.get(name)?.(request) } },
    f.ctx,
    {
      kind: "research",
      sessionId: "session-one",
      callId: "scout-call-001",
      tool: "scout_research",
      reference,
    },
    {
      vault: { root: f.vault },
      project: project.source,
      sensitivity: "public",
      assertCurrent: async () => {},
    },
    async () => {},
  );
  assert.ok(saved?.registrationId);
  await authorizeDisclosure(f.commands, f.vault, f.ctx);
  await allowProducer(f);
  const { text } = await allParts(f, "bookie_reference_read", {
    registrationId: saved.registrationId,
    part: "brief",
  });
  assert.equal(text, brief);
});
