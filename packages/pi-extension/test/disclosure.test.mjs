import { authorizeDisclosure, labelFixture } from "./disclosure-fixture.mjs";
import { pathToFileURL } from "node:url";
import * as core from "pi-bookie-core";
import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import registerBookie from "../dist/index.js";
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "bookie-disclosure-")),
    vault = join(dir, "vault");
  await cp(
    resolve(import.meta.dirname, "../../../fixtures/valid-vault"),
    vault,
    { recursive: true },
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  await labelFixture(vault);
  const tools = new Map(),
    commands = new Map(),
    handlers = new Map();
  registerBookie({
    registerTool: (t) => tools.set(t.name, t),
    registerCommand: (n, c) => commands.set(n, c),
    on: (n, f) => handlers.set(n, [...(handlers.get(n) || []), f]),
  });
  let endpoint = "https://api.example.invalid/v1",
    authHook = async () => {};
  const ctx = {
    cwd: dir,
    hasUI: true,
    isProjectTrusted: () => true,
    model: {
      provider: "fixture",
      id: "subject",
      api: "fixture-api",
      baseUrl: endpoint,
    },
    modelRegistry: {
      getApiKeyAndHeaders: async () => {
        await authHook();
        return { ok: true, apiKey: "secret-never-output", baseUrl: endpoint };
      },
    },
    sessionManager: { getSessionId: () => "session" },
    ui: { notify() {}, confirm: async () => true },
  };
  async function grant() {
    const inputs = [vault, "/projects/fixture/project.md"];
    await commands.get("bookie-context").handler("", {
      ...ctx,
      ui: {
        ...ctx.ui,
        input: async () => inputs.shift(),
        select: async (_, choices) =>
          choices.includes("Done") ? "Done" : choices[0],
      },
    });
  }
  const read = () =>
    tools
      .get("bookie_read")
      .execute(
        "read",
        { vault, selector: "path", value: "/projects/fixture/tasks/task.md" },
        undefined,
        undefined,
        ctx,
      );
  return {
    vault,
    ctx,
    tools,
    commands,
    handlers,
    grant,
    read,
    setEndpoint: (v) => (endpoint = v),
    setHook: (f) => (authHook = f),
  };
}
test("all tools fail closed before reading or mutating when model disclosure is absent", async (t) => {
  const f = await setup(t);
  for (const tool of f.tools.values())
    await assert.rejects(
      tool.execute(
        "blocked",
        {
          vault: f.vault,
          bundleId: "sha256:" + "a".repeat(64),
          registrationId: "sha256:" + "a".repeat(64),
          part: "final",
          requestPath: "secret-path",
          selector: "path",
          value: "secret-path",
          query: "secret-query",
          timing: "now",
          action: "create",
        },
        undefined,
        undefined,
        f.ctx,
      ),
      tool.name === "bookie_work"
        ? /Bookie work selection is unavailable or no longer authorized\./
        : ["bookie_read", "bookie_search"].includes(tool.name)
          ? /Bookie recall withheld/
          : /disclosure authority|Bookie consumer failed: denied/,
    );
  await f.grant();
  assert.match(JSON.stringify(await f.read()), /Fixture task/);
});
test("effective endpoint and model changes invalidate output and never expose credential material", async (t) => {
  const f = await setup(t);
  await f.grant();
  f.setEndpoint("https://other.invalid/v1");
  await assert.rejects(
    f.read(),
    (e) => /withheld/.test(e.message) && !e.message.includes("secret"),
  );
  await f.grant();
  f.ctx.model = { ...f.ctx.model, id: "different" };
  await assert.rejects(f.read(), /withheld/);
  f.setEndpoint("https://api.invalid/v1?token=private");
  await assert.rejects(f.grant(), /withheld/);
});
test("revocation after awaited provider resolution withholds body, details and errors", async (t) => {
  const f = await setup(t);
  await f.grant();
  let calls = 0;
  f.setHook(async () => {
    if (++calls === 2)
      await f.commands.get("bookie-context").handler("off", f.ctx);
  });
  await assert.rejects(f.read(), /withheld/);
});
test("search strips cross-project/global diagnostics and undeclared metadata; validation stays static", async (t) => {
  const f = await setup(t);
  await f.grant();
  const search = await f.tools
    .get("bookie_search")
    .execute(
      "search",
      { vault: f.vault, query: "Fixture" },
      undefined,
      undefined,
      f.ctx,
    );
  const value = JSON.parse(search.content[0].text).result;
  assert.equal(value.matchedCount, undefined);
  assert.equal(value.diagnostics, undefined);
  assert.equal(value.queryMode, "exact");
  assert.equal(value.matching, "literal-case-sensitive-substring");
  const lower = await f.tools
    .get("bookie_search")
    .execute(
      "lower",
      { vault: f.vault, query: "fixture" },
      undefined,
      undefined,
      f.ctx,
    );
  assert.notDeepEqual(
    JSON.parse(lower.content[0].text).result.results.map(
      (hit) => hit.source.path,
    ),
    value.results.map((hit) => hit.source.path),
  );
  await assert.rejects(
    f.tools
      .get("bookie_search")
      .execute(
        "recent",
        { vault: f.vault, mode: "recent" },
        undefined,
        undefined,
        f.ctx,
      ),
    /Recent mode is available only for managed project memory/,
  );
  await assert.rejects(
    f.tools.get("bookie_search").execute(
      "candidates",
      {
        vault: f.vault,
        mode: "candidates",
        query: "Fixture missing",
      },
      undefined,
      undefined,
      f.ctx,
    ),
    /Candidate mode is available only for managed project memory/,
  );
  assert.ok(
    value.results.every(
      (x) =>
        x.project === "/projects/fixture/project.md" ||
        x.source.path === "/projects/fixture/project.md",
    ),
  );
  const validation = await f.tools
    .get("bookie_validate")
    .execute("validation", { vault: f.vault }, undefined, undefined, f.ctx);
  assert.equal(
    JSON.parse(validation.content[0].text).result.diagnostics,
    undefined,
  );
  await f.commands.get("bookie-context").handler("off", f.ctx);
  await assert.rejects(f.read(), /withheld/);
});

test("a search and a read name the note that replaces another only when its class is allowed", async (t) => {
  const f = await setup(t);
  const manifest = join(f.vault, "bookie.yaml");
  await writeFile(
    manifest,
    (await readFile(manifest, "utf8")).replace(
      "      - public\n",
      "      - public\n      - internal\n",
    ),
  );
  const old = "/projects/fixture/tasks/task.md";
  const put = async (name, uid, sensitivity, replaces) => {
    const path = `/projects/fixture/tasks/${name}.md`;
    const [, head, ...body] = (
      await readFile(join(f.vault, old.slice(1)), "utf8")
    ).split("\n");
    const value = JSON.parse(head);
    value.title = `Fixture task ${name}`;
    Object.assign(value.bookie, { uid, sensitivity, replaces });
    await writeFile(
      join(f.vault, path.slice(1)),
      ["---", JSON.stringify(value), ...body].join("\n"),
    );
    return path;
  };
  const draft = await put("draft", "TSK-00000000000000000000000401", "public");
  const final = await put("final", "TSK-00000000000000000000000402", "public", [
    draft,
  ]);
  await put("embargo", "TSK-00000000000000000000000403", "internal", [old]);
  await f.grant(); // the first class: public
  const ask = (tool, params) =>
    f.tools
      .get(tool)
      .execute(
        "ask",
        { vault: f.vault, ...params },
        undefined,
        undefined,
        f.ctx,
      );
  const search = await ask("bookie_search", { query: "Fixture task" });
  assert.deepEqual(
    JSON.parse(search.content[0].text).result.results.map((hit) => [
      hit.source.path,
      hit.replacedBy,
    ]),
    [
      [draft, final],
      [final, undefined],
      [old, undefined],
    ],
  );
  const read = await ask("bookie_read", { selector: "path", value: old });
  for (const answer of [search, read])
    assert.doesNotMatch(JSON.stringify(answer), /embargo/u);
});

test("revoked disclosure after a successful mutation preserves local outcome and warns against blind retry", async (t) => {
  const f = await setup(t);
  await f.grant();
  const request = {
    path: "people/disclosure-success.md",
    frontmatter: {
      type: "Person",
      title: "PROTECTED MUTATION TITLE",
      status: "draft",
      generated: { by: "human:test", at: "2026-11-04T12:00:00Z" },
      bookie: {
        profile: "1.0",
        uid: "PER-00000000000000000000000301",
        created_at: "2026-11-04T12:00:00Z",
        sensitivity: "public",
      },
    },
    bodyText: "PROTECTED MUTATION BODY",
  };
  const requestPath = join(f.vault, "../mutation.json");
  await writeFile(requestPath, JSON.stringify(request));
  let calls = 0;
  f.setHook(async () => {
    if (++calls === 2)
      await f.commands.get("bookie-context").handler("off", f.ctx);
  });
  await assert.rejects(
    f.tools
      .get("bookie_write")
      .execute(
        "write",
        { vault: f.vault, requestPath, action: "create" },
        undefined,
        undefined,
        f.ctx,
      ),
    (e) =>
      /may have changed/.test(e.message) && !e.message.includes("PROTECTED"),
  );
  assert.match(
    await readFile(join(f.vault, request.path), "utf8"),
    /PROTECTED MUTATION BODY/,
  );
});
test("capture off leaves independent disclosure valid; lifecycle reset does not", async (t) => {
  const f = await setup(t);
  await f.grant();
  await f.commands.get("bookie-capture").handler("off", f.ctx);
  assert.match(JSON.stringify(await f.read()), /Fixture task/);
  for (const handler of f.handlers.get("session_start") ?? [])
    await handler({ reason: "fork" }, f.ctx);
  await assert.rejects(f.read(), /withheld/);
});

test("mutation feedback remains withheld after disclosure revocation", async (t) => {
  const f = await setup(t);
  await f.grant();
  const requestPath = join(f.vault, "../invalid-path.json");
  await writeFile(
    requestPath,
    JSON.stringify({
      path: "/PRIVATE-PATH.md",
      frontmatter: {},
      bodyText: "PRIVATE BODY",
    }),
  );
  let calls = 0;
  f.setHook(async () => {
    if (++calls === 2)
      await f.commands.get("bookie-context").handler("off", f.ctx);
  });
  await assert.rejects(
    f.tools
      .get("bookie_write")
      .execute(
        "invalid",
        { vault: f.vault, action: "create", requestPath },
        undefined,
        undefined,
        f.ctx,
      ),
    (error) => {
      assert.match(error.message, /local state may have changed/u);
      assert.doesNotMatch(
        error.message,
        /PRIVATE|request\.path|vault-relative/u,
      );
      return true;
    },
  );
});

// Load the actual compiled authority with just its core import redirected. Real
// scope/state parsing stays in core; the seam emulates an old core or a revocation
// exactly while its final asynchronous state observation is pending.
async function authorityFixture(t) {
  const f = await setup(t);
  const dir = await mkdtemp(join(tmpdir(), "bookie-authority-import-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const shim = join(dir, "core.mjs"),
    factory = join(dir, "authority.mjs");
  const coreUrl = JSON.stringify(import.meta.resolve("pi-bookie-core"));
  await writeFile(
    shim,
    `import * as core from ${coreUrl}; export * from ${coreUrl};
    let hook; export const setHook=(value)=>{hook=value;};
    export async function readRecallState(...args){const result=await core.readRecallState(...args);return hook?hook(result):result;}`,
  );
  await cp(
    new URL("../dist/memory-readiness.js", import.meta.url),
    join(dir, "memory-readiness.js"),
  );
  const source = await readFile(
    new URL("../dist/disclosure-authority.js", import.meta.url),
    "utf8",
  );
  assert.equal(source.split('from "pi-bookie-core"').length, 2);
  await writeFile(
    factory,
    source.replace(
      'from "pi-bookie-core"',
      `from ${JSON.stringify(pathToFileURL(shim).href)}`,
    ),
  );
  const { createDisclosureAuthority } = await import(
    pathToFileURL(factory).href
  );
  const { setHook } = await import(pathToFileURL(shim).href);
  const commands = new Map();
  const authority = createDisclosureAuthority(
    { registerCommand: (n, c) => commands.set(n, c), on() {} },
    async (root) => ({ root, assertCurrent: async () => {} }),
  );
  await authorizeDisclosure(commands, f.vault, f.ctx);
  return { ...f, authority, commands, setReadHook: setHook };
}

test("canonical authority survives metadata while default registry authority remains exact", async (t) => {
  const f = await authorityFixture(t);
  const canonical = await f.authority.capture(f.vault, f.ctx, "canonical");
  const registry = await f.authority.capture(f.vault, f.ctx);
  const state = await core.readRecallState(f.vault);
  const record = {
    producer: "fixture",
    producerInstance: "one",
    owner: { sessionId: "one", cwd: f.vault },
    operationId: "one",
    executionId: "one",
    kind: "operation-result",
    reference: {
      locator: "fixture://one",
      sha256: "a".repeat(64),
      byteLength: 1,
    },
  };
  const added = await core.registerProducerReference(
    f.vault,
    {
      project: canonical.scope.project,
      record,
      sensitivity: "public",
      expectedRevision: state.revision,
    },
    {
      assertAuthority: async () => {},
      resolveReference: async () => record.reference,
    },
  );
  assert.equal(added.ok, true);
  await canonical.assertCurrent();
  await assert.rejects(registry.assertCurrent, /withheld/);
  await assert.rejects(
    f.authority.capture(f.vault, f.ctx, "unknown"),
    /withheld/,
  );
  await f.commands.get("bookie-context").handler("off", f.ctx);
  await authorizeDisclosure(f.commands, f.vault, f.ctx);
  await assert.rejects(canonical.assertCurrent, /withheld/);
  const fresh = await f.authority.capture(f.vault, f.ctx, "canonical");
  assert.notEqual(
    fresh.binding.policyRevision,
    canonical.binding.policyRevision,
  );
  await fresh.assertCurrent();
});

test("canonical authority fails closed for absent or malformed derived identity from an older core", async (t) => {
  const f = await authorityFixture(t);
  const current = await f.authority.capture(f.vault, f.ctx, "canonical");
  for (const value of [undefined, "not-a-hash"]) {
    f.setReadHook((result) => ({ ...result, controlsRevision: value }));
    await assert.rejects(
      f.authority.capture(f.vault, f.ctx, "canonical"),
      /withheld/,
    );
    await assert.rejects(current.assertCurrent, /withheld/);
    const strict = await f.authority.capture(f.vault, f.ctx);
    await strict.assertCurrent();
  }
});

test("capture and currentness refuse grant revocation during the final recall read", async (t) => {
  for (const phase of ["capture", "assertCurrent"]) {
    await t.test(phase, async (t) => {
      const f = await authorityFixture(t);
      const ticket = await f.authority.capture(f.vault, f.ctx, "canonical");
      f.setReadHook(async (result) => {
        await f.commands.get("bookie-context").handler("off", f.ctx);
        return result;
      });
      await assert.rejects(
        phase === "capture"
          ? f.authority.capture(f.vault, f.ctx, "canonical")
          : ticket.assertCurrent(),
        /withheld/,
      );
    });
  }
});

test("invalid checkpoint metadata stays a visible pre-write failure through context and reload", async (t) => {
  const f = await setup(t);
  await f.grant();
  const { createHash } = await import("node:crypto");
  const { readdir } = await import("node:fs/promises");
  async function inventory() {
    const files = await readdir(f.vault, {
      recursive: true,
      withFileTypes: true,
    });
    return Promise.all(
      files
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const path = join(entry.parentPath, entry.name);
          return [
            path,
            createHash("sha256")
              .update(await readFile(path))
              .digest("hex"),
          ];
        }),
    );
  }
  const before = await inventory();
  const sections = [
    "outcome",
    "changed-artifacts",
    "decisions",
    "evidence",
    "validation",
    "unresolved-work",
    "next-action",
  ];
  const original = {
    path: "projects/fixture/activities/feedback.md",
    frontmatter: {
      type: "Activity",
      title: "Private title must not be returned",
      status: "stable",
      generated: { by: "process:pi:session", at: "2026-11-09T00:00:00.000Z" },
      bookie: {
        profile: "1.0",
        uid: "ACT-00000000000000000000000160",
        project: "/projects/fixture/project.md",
        occurred_at: "2026-11-09T00:00:00.000Z",
        sensitivity: "public",
      },
    },
    fragments: sections.map((section) => ({
      section,
      sensitivity: "public",
      text: "PRIVATE FRAGMENT",
    })),
  };
  assert.equal((await core.prepareCheckpoint(f.vault, original)).ok, true);
  const messages = [];
  for (const name of ["actor", "uid", "both"]) {
    const request = structuredClone(original);
    if (name !== "uid")
      request.frontmatter.generated.by = "pi-session:PRIVATE-ACTOR";
    if (name !== "actor")
      request.frontmatter.bookie.uid =
        "ACT-40EE6F50-F831-4B23-AE92-C5FCD30EB2A1";
    const requestPath = join(f.vault, "..", name + ".json");
    const bytes = JSON.stringify(request);
    await writeFile(requestPath, bytes);
    let failure;
    await assert.rejects(
      f.tools
        .get("bookie_checkpoint")
        .execute(
          name,
          { vault: f.vault, requestPath, timing: "now" },
          undefined,
          undefined,
          f.ctx,
        ),
      (error) => {
        failure = error.message;
        assert.match(
          failure,
          /^Bookie checkpoint failed: input\. No checkpoint was written\./,
        );
        assert.match(failure, /generated\.by/);
        assert.match(failure, /bookie\.uid/);
        assert.doesNotMatch(failure, /PRIVATE|40EE6F50|may have changed/);
        return true;
      },
    );
    assert.equal(await readFile(requestPath, "utf8"), bytes);
    assert.deepEqual(await inventory(), before);
    messages.push({
      role: "toolResult",
      toolCallId: name,
      toolName: "bookie_checkpoint",
      isError: true,
      timestamp: 1,
      content: [{ type: "text", text: failure }],
      details: { private: "PRIVATE DETAILS" },
    });
  }
  const filter = async () => {
    let result = { messages };
    for (const handler of f.handlers.get("context_with_system") || [])
      result = (await handler(result, f.ctx)) ?? result;
    for (let i = 0; i < messages.length; i++) {
      assert.deepEqual(result.messages[i].content, messages[i].content);
      assert.equal(result.messages[i].isError, true);
      assert.equal(result.messages[i].details, undefined);
    }
  };
  await filter();
  await f.commands.get("bookie-context").handler("off", f.ctx);
  await filter();
  for (const handler of f.handlers.get("session_start") || [])
    await handler({ reason: "resume" }, f.ctx);
  await filter();
  await assert.rejects(f.read(), /disclosure authority|withheld/);
});

test("context preserves fixed uncertain-write warnings but never arbitrary exception text or success bodies", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const handlers = new Map();
  createBookieContextFilter({
    on: (name, handler) => handlers.set(name, handler),
  });
  const warning =
    "Bookie local state may have changed; protected output withheld. Inspect locally before retrying.";
  const values = [
    { isError: true, text: warning },
    { isError: true, text: "PRIVATE exception /home/private/token" },
    { isError: false, text: warning },
  ];
  const messages = values.map((value, i) => ({
    role: "toolResult",
    toolCallId: String(i),
    toolName: "bookie_checkpoint",
    isError: value.isError,
    timestamp: 1,
    content: [{ type: "text", text: value.text }],
    details: { secret: "PRIVATE" },
  }));
  const { messages: filtered } = await handlers.get("context_with_system")({
    messages,
  });
  assert.equal(filtered[0].content[0].text, warning);
  assert.match(filtered[1].content[0].text, /reference-only history/);
  assert.match(filtered[2].content[0].text, /reference-only history/);
  assert.doesNotMatch(JSON.stringify(filtered), /PRIVATE/);
});

test("safe failure remains when a different remembered result loses authority", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const { checkpointPreparationFailureMessage } =
    await import("../dist/output-guard.js");
  const handlers = new Map();
  const filter = createBookieContextFilter({
    on: (name, handler) => handlers.set(name, handler),
  });
  const message = (toolCallId, isError, text) => ({
    role: "toolResult",
    toolName: "bookie_checkpoint",
    toolCallId,
    isError,
    timestamp: 1,
    content: [{ type: "text", text }],
  });
  const safe = message(
    "safe",
    true,
    checkpointPreparationFailureMessage("input"),
  );
  const privateBody = message("private", false, "PRIVATE BODY");
  filter.remember("private", privateBody, async () => {
    throw Error("revoked");
  });
  const result = await handlers.get("context_with_system")({
    messages: [safe, privateBody],
  });
  assert.deepEqual(result.messages[0].content, safe.content);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE BODY/);
});

test("the model reads what to do when a record or a checkpoint holds a key", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const { checkpointPreparationFailureMessage, writeFailureMessage } =
    await import("../dist/output-guard.js");
  const handlers = new Map();
  createBookieContextFilter({
    on: (name, handler) => handlers.set(name, handler),
  });
  const texts = [
    writeFailureMessage([{ code: "WRITE-SECRET" }]),
    checkpointPreparationFailureMessage("secret-policy"),
  ];
  const { messages } = await handlers.get("context_with_system")({
    messages: texts.map((text, at) => ({
      role: "toolResult",
      toolCallId: String(at),
      toolName: ["bookie_write", "bookie_checkpoint"][at],
      isError: true,
      timestamp: 1,
      content: [{ type: "text", text }],
    })),
  });
  for (const [at, message] of messages.entries()) {
    assert.equal(message.content[0].text, texts[at]);
    assert.match(texts[at], /was written.*a password or an access key/u);
    assert.match(texts[at], /without the value.*where it is kept/u);
  }
});

test("remember native validation feedback never restores arguments or untrusted diagnostic paths", async () => {
  const { createBookieContextFilter } =
    await import("../dist/context-filter.js");
  const handlers = new Map();
  const filter = createBookieContextFilter({
    on: (name, handler) => handlers.set(name, handler),
  });
  const native = {
    role: "toolResult",
    toolCallId: "native-input",
    toolName: "bookie_remember",
    isError: true,
    content: [
      {
        type: "text",
        text: 'Validation failed for tool "bookie_remember":\n  - PRIVATE_PATH: PRIVATE_RULE\n\nReceived arguments:\n{"summary":"PRIVATE_BODY"}',
      },
    ],
    details: { private: "PRIVATE_DETAILS" },
  };
  const run = (messages) => handlers.get("context_with_system")({ messages });
  const visible = (await run([native])).messages[0];
  assert.equal(visible.isError, true);
  assert.equal(visible.toolCallId, native.toolCallId);
  assert.equal(visible.details, undefined);
  assert.match(visible.content[0].text, /summary must be text and not empty/);
  assert.doesNotMatch(
    JSON.stringify(visible),
    /PRIVATE|Received arguments|reference-only/,
  );
  for (const event of ["session_start", "model_select", "session_tree"]) {
    handlers.get(event)();
    assert.deepEqual((await run([native])).messages[0], visible);
  }
  const body = {
    ...native,
    toolCallId: "revoked",
    isError: false,
    content: [{ type: "text", text: "PRIVATE_READ" }],
  };
  filter.remember(body.toolCallId, body, async () => {
    throw Error("revoked");
  });
  const aggregate = await run([native, body]);
  assert.deepEqual(aggregate.messages[0], visible);
  assert.doesNotMatch(JSON.stringify(aggregate), /PRIVATE/);
  for (const modified of [
    { isError: false },
    { toolName: "bookie_read" },
    {
      content: [
        {
          type: "text",
          text: 'Validation failed for tool "bookie_read":\nPRIVATE',
        },
      ],
    },
    {
      content: [
        {
          type: "text",
          text: 'PRIVATE Validation failed for tool "bookie_remember":\n',
        },
      ],
    },
    { content: [{ type: "text", text: "PRIVATE arbitrary exception" }] },
    {
      content: [
        ...native.content,
        { type: "text", text: "PRIVATE extra content" },
      ],
    },
  ]) {
    const result = await run([{ ...native, ...modified }]);
    assert.match(result.messages[0].content[0].text, /reference-only history/);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
});

test("a dashboard ticket looks at the memory folder once, after it has read what it guards", async (t) => {
  const f = await authorityFixture(t);
  const granted = await f.authority.capture(f.vault, f.ctx, "canonical");
  f.authority.reset();
  let looks = 0,
    replaced = false;
  const ticket = await f.authority.captureDashboard({
    scope: granted.scope,
    vault: {
      root: f.vault,
      assertCurrent: async () => {
        looks++;
        if (replaced) throw Error("another folder");
      },
    },
  });
  looks = 0;
  await ticket.assertCurrent();
  assert.equal(looks, 1);
  f.setReadHook((state) => {
    replaced = true;
    return state;
  });
  await assert.rejects(ticket.assertCurrent, /another folder/);
});

test("task admission repeats only an observed concurrent directory change and keeps the original ticket", async (t) => {
  const f = await authorityFixture(t);
  const granted = await f.authority.capture(f.vault, f.ctx, "canonical");
  f.authority.reset();
  const project = {
    scope: granted.scope,
    vault: { root: f.vault, assertCurrent: async () => {} },
  };
  const ticket = await f.authority.captureDashboard(project);
  const unstable = {
    ok: false,
    reason: "vault",
    concurrentDirectoryChange: true,
  };
  let reads = 0;
  f.setReadHook((state) => (++reads === 1 ? unstable : state));
  await ticket.assertCurrent();
  assert.equal(reads, 2);
  reads = 0;
  f.setReadHook(() => {
    reads++;
    return { ok: false, reason: "invalid-state" };
  });
  await assert.rejects(ticket.assertCurrent, /withheld/);
  assert.equal(reads, 1);
  reads = 0;
  f.setReadHook((state) =>
    ++reads === 1
      ? unstable
      : { ...state, controlsRevision: "sha256:" + "1".repeat(64) },
  );
  await assert.rejects(ticket.assertCurrent, /withheld/);
  assert.equal(reads, 2);
  reads = 0;
  f.setReadHook(() => {
    reads++;
    return unstable;
  });
  await assert.rejects(ticket.assertCurrent, /withheld/);
  assert.ok(reads > 1 && reads <= 6);
  reads = 0;
  f.setReadHook(() => {
    reads++;
    setTimeout(() => f.authority.reset(), 1);
    return unstable;
  });
  await assert.rejects(ticket.assertCurrent, /withheld/);
  assert.equal(reads, 1);
});
