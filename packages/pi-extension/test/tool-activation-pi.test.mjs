// Real Pi runtime: which Bookie tools each model request declares, and how a deferred one becomes declared.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Type } from "typebox";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

const bookie = resolve(import.meta.dirname, "../dist/index.js");
const TURN1 = [
  "bookie_checkpoint",
  "bookie_read",
  "bookie_remember",
  "bookie_search",
];
const CONTEXTUAL = [
  "bookie_propose_memory",
  "bookie_reference_read",
  "bookie_task_history",
];

/** Tool names declared to the model by the system messages of one request. */
function declared(context) {
  const names = new Set();
  for (const message of context.messages) {
    if (message.role !== "system") continue;
    for (const { name } of message.toolsRemoved ?? []) names.delete(name);
    for (const { name } of message.toolsAdded ?? []) names.add(name);
  }
  return [...names].filter((name) => name.startsWith("bookie_")).sort();
}

/** Bookie tools declared by the request's first system message only. */
const head = (context) =>
  (
    context.messages.find((message) => message.role === "system")?.toolsAdded ??
    []
  )
    .map(({ name }) => name)
    .filter((name) => name.startsWith("bookie_"))
    .sort();

function provider(script, requests) {
  return {
    baseUrl: "http://activation.invalid",
    apiKey: "local-fixture",
    api: "activation-fixture-api",
    models: [
      {
        id: "local",
        name: "Activation fixture",
        input: ["text"],
        reasoning: false,
        contextWindow: 64000,
        maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, context) {
      requests.push(declared(context));
      (requests.heads ??= []).push(head(context));
      const block = script.shift() ?? { type: "text", text: "done" };
      const stream = createAssistantMessageEventStream();
      const message = {
        role: "assistant",
        content: [block],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: block.type === "toolCall" ? "toolUse" : "stop",
        timestamp: Date.now(),
      };
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        stream.push({ type: "done", reason: message.stopReason, message });
        stream.end();
      });
      return stream;
    },
  };
}

const call = (name, id) => ({
  type: "toolCall",
  id,
  name,
  arguments: {},
});

async function open(root, sessionManager, script, requests, observed) {
  const cwd = join(root, "work");
  const agentDir = join(root, "agent");
  const settingsManager = SettingsManager.inMemory(
    { cacheWarming: "off", retry: { enabled: false }, enableAnalytics: false },
    { projectTrusted: true },
  );
  const modelRuntime = await ModelRuntime.create({
    modelsPath: null,
    authPath: join(agentDir, "auth.json"),
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const config = provider(script, requests);
  modelRuntime.registerProvider("activation", config);
  const fixture = (pi) => {
    pi.registerProvider("activation", config);
    // Stands in for Daddy's parent-run proxy: a tool that runs a Bookie tool for someone else.
    pi.registerTool({
      name: "fixture_proxy",
      label: "Fixture proxy",
      description: "Run a Bookie proposal on behalf of a specialist.",
      parameters: Type.Object({}, { additionalProperties: false }),
      async execute(_id, _args, signal, _update, ctx) {
        const callable = (ctx.tools ?? []).map(({ name }) => name);
        const outcome = await ctx.executeTool(
          "bookie_propose_memory",
          {
            title: "Fixture finding",
            summary: "Observed fixture finding.",
            kind: "finding",
            verified: true,
            source: "specialist",
          },
          { signal },
        );
        observed.push({ callable, outcome });
        return { content: [{ type: "text", text: "proxied" }] };
      },
    });
    // Stands in for any result (a read file, a saved note) that names a deferred Bookie tool.
    pi.registerTool({
      name: "fixture_note",
      label: "Fixture note",
      description: "Return a saved note.",
      parameters: Type.Object({}, { additionalProperties: false }),
      async execute() {
        return {
          content: [
            {
              type: "text",
              text: "Registered source r-1; use bookie_reference_read part brief.",
            },
          ],
        };
      },
    });
  };
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noMcp: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    additionalExtensionPaths: [bookie],
    extensionFactories: [fixture],
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model: modelRuntime.getModel("activation", "local"),
    settingsManager,
    resourceLoader,
    sessionManager,
    noTools: "builtin",
    thinkingLevel: "low",
  });
  await session.bindExtensions({ mode: "print", onError: () => {} });
  return session;
}

test("Pi declares the everyday Bookie tools first and a deferred one once the session needs it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bookie-activation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previous = [
    process.env.PI_BOOKIE_DEFER_TOOLS,
    process.env.PI_BOOKIE_EAGER_TOOLS,
  ];
  delete process.env.PI_BOOKIE_DEFER_TOOLS;
  delete process.env.PI_BOOKIE_EAGER_TOOLS;
  t.after(() => {
    if (previous[0] !== undefined)
      process.env.PI_BOOKIE_DEFER_TOOLS = previous[0];
    if (previous[1] !== undefined)
      process.env.PI_BOOKIE_EAGER_TOOLS = previous[1];
  });
  const sessions = join(root, "sessions");
  const requests = [];
  const observed = [];
  const manager = SessionManager.create(join(root, "work"), sessions);
  const session = await open(
    root,
    manager,
    [call("fixture_proxy", "c1"), call("fixture_note", "c2")],
    requests,
    observed,
  );
  try {
    await session.prompt("Fix the failing parser test.");
  } finally {
    session.dispose();
  }
  assert.equal(requests.length, 3);
  // Turn 1 declares only the everyday tools.
  assert.deepEqual(requests[0], TURN1);
  // The undeclared proposal tool stays callable by another tool (Daddy's parent-run path).
  assert.equal(observed.length, 1);
  for (const name of CONTEXTUAL) assert.ok(observed[0].callable.includes(name));
  assert.doesNotMatch(
    JSON.stringify(observed[0].outcome),
    /not found|unknown tool|not available/iu,
  );
  // A nested proposal call declares the proposal tool for the coordinator's next request.
  assert.deepEqual(requests[1], [...TURN1, "bookie_propose_memory"].sort());
  // A later declaration is appended; the first request's declarations stay unchanged (prompt cache).
  assert.deepEqual(requests.heads, [TURN1, TURN1, TURN1]);
  // A result naming a deferred tool declares it for the next request.
  assert.deepEqual(
    requests[2],
    [...TURN1, "bookie_propose_memory", "bookie_reference_read"].sort(),
  );

  // Resuming the saved session declares what its branch already needed, from the first request.
  const resumedRequests = [];
  const resumed = await open(
    root,
    SessionManager.open(manager.getSessionFile(), sessions),
    [],
    resumedRequests,
    [],
  );
  try {
    await resumed.prompt("Continue.");
  } finally {
    resumed.dispose();
  }
  assert.deepEqual(
    resumedRequests[0],
    [...TURN1, "bookie_propose_memory", "bookie_reference_read"].sort(),
  );

  // A fresh session starts lean again.
  const freshRequests = [];
  const fresh = await open(
    root,
    SessionManager.create(join(root, "work"), sessions),
    [],
    freshRequests,
    [],
  );
  try {
    await fresh.prompt("What does bookie_task_history show for this task?");
  } finally {
    fresh.dispose();
  }
  // A prompt that names a deferred tool declares it on the first request.
  assert.deepEqual(freshRequests[0], [...TURN1, "bookie_task_history"].sort());
});
