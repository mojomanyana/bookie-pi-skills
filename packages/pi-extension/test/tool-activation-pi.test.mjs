// Real Pi runtime: which Bookie tools each model request declares, how a deferred one becomes declared, what the
// model reads when a note that it wants to save holds a key, and how a long note comes back.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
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
import { packageKeys } from "../../core/test/fixtures/secret-notes.mjs";

const bookie = resolve(import.meta.dirname, "../dist/index.js");
const TURN1 = ["bookie_remember", "bookie_search"];
const CONTEXTUAL = [
  "bookie_checkpoint",
  "bookie_propose_memory",
  "bookie_read",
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
      (requests.sent ??= []).push(structuredClone(context.messages));
      const next = script.shift() ?? { type: "text", text: "done" };
      // A step that depends on an answer is a function of the conversation.
      const block = typeof next === "function" ? next(context.messages) : next;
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

const call = (name, id, args = {}) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});

async function open(
  root,
  sessionManager,
  script,
  requests,
  observed,
  managed = false,
) {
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
    // Stands in for the host that lets Bookie keep notes for this project.
    if (managed)
      pi.events.on(
        "pi-daddy:request-project-memory-owner-v1",
        ({ cwd, sessionId, reply }) =>
          reply({ version: 1, cwd, sessionId, isCurrent: () => true }),
      );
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
  await session.bindExtensions({
    mode: "print",
    onError: () => {},
    // Notes are kept only where a person sits in front of Pi.
    ...(managed ? { mode: "rpc", uiContext: { notify() {} } } : {}),
  });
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

test("after a Bookie result, a tool declared later still leaves everything sent before as it was", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bookie-activation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requests = [];
  const session = await open(
    root,
    SessionManager.create(join(root, "work"), join(root, "sessions")),
    [
      call("bookie_search", "c1", { mode: "recent" }),
      call("fixture_note", "c2"),
      call("bookie_search", "c3", { mode: "recent" }),
    ],
    requests,
    [],
  );
  try {
    await session.prompt("Fix the failing parser test.");
  } finally {
    session.dispose();
  }
  assert.equal(requests.length, 4);
  // The tool is declared, but not at the front.
  assert.ok(!requests[1].includes("bookie_reference_read"));
  assert.ok(requests[2].includes("bookie_reference_read"));
  assert.deepEqual(requests.heads, [TURN1, TURN1, TURN1, TURN1]);
  // A provider reads from its cache what a request has in common with the one before, from the first message on.
  for (const [i, before] of requests.sent.slice(0, -1).entries())
    assert.deepEqual(requests.sent[i + 1].slice(0, before.length), before);
});

/** The model saves these notes one after the other. Returns what it reads for each, and all that Bookie kept. */
async function saveNotes(t, notes) {
  const root = await mkdtemp(join(tmpdir(), "bookie-notes-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, "work"));
  const requests = [];
  const session = await open(
    root,
    SessionManager.create(join(root, "work"), join(root, "sessions")),
    notes.map((step, at) => {
      if (typeof step === "function") return step;
      const { tool = "bookie_remember", ...note } = step;
      return call(tool, `note-${at}`, note);
    }),
    requests,
    [],
    true,
  );
  try {
    // Naming the rarely used tools declares them.
    await session.prompt(
      "Keep these notes, or use bookie_propose_memory. bookie_read shows them.",
    );
  } finally {
    session.dispose();
  }
  const answers = requests.sent
    .at(-1)
    .filter(({ role }) => role === "toolResult")
    .map(({ content, isError }) => ({ isError, text: content[0].text }));
  assert.equal(answers.length, notes.length);
  const kept = [];
  for (const entry of await readdir(join(root, "agent"), {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile())
      kept.push(await readFile(join(entry.parentPath, entry.name), "latin1"));
  return { answers, kept: kept.join("\n") };
}

/** The refusal says what to do instead, also for a note that holds no key, and does not repeat the key. */
function assertKeyRefused({ isError, text }, key, refusal = /saved nothing/u) {
  assert.equal(isError, true, text);
  assert.match(text, refusal);
  assert.match(text, /a password or an access key/u);
  assert.match(text, /without the value.*where it is kept/u);
  assert.match(text, /holds none/u);
  assert.equal(text.includes(key), false);
}

test("through Pi, a long note comes back whole, and its parts stay in the conversation", async (t) => {
  const summary = Array.from(
    { length: 1_200 },
    (_, line) => `Line ${line}: the ferry leaves pier ${line % 9} at noon.`,
  ).join("\n");
  assert.ok(summary.length > 50_000);
  const latest = (messages) => JSON.parse(messages.at(-1).content[0].text);
  let value;
  const { answers } = await saveNotes(t, [
    { title: "Timetable", summary },
    (messages) => {
      ({ value } = latest(messages).readBack);
      return call("bookie_read", "part-1", { selector: "path", value });
    },
    (messages) => {
      const offset = latest(messages).result.nextOffset;
      return call("bookie_read", "part-2", { selector: "path", value, offset });
    },
  ]);
  // These are the answers as they stand in the last request.
  const [first, second] = answers
    .slice(1)
    .map(({ text }) => JSON.parse(text).result);
  assert.ok((first.sourceText + second.sourceText).includes(summary));
  assert.equal(second.nextOffset, undefined);
});

for (const [kind, key] of Object.entries(packageKeys))
  test(`Pi refuses a note with a key of this kind: ${kind}`, async (t) => {
    const { answers, kept } = await saveNotes(t, [
      { title: "Registry", summary: `The build uses ${key} for now.` },
    ]);
    assertKeyRefused(answers[0], key);
    assert.equal(kept.includes(key), false);
  });

test("through Pi, max_tokens alone is saved, with a key it is not", async (t) => {
  const settings = "The model runs with max_tokens: 4096, temperature: 0.2.";
  const title = "max_tokens: 4096";
  const keys = Object.values(packageKeys);
  const { answers, kept } = await saveNotes(t, [
    ...keys.map((key) => ({ title, summary: `${settings}\nKey: ${key}` })),
    { title, summary: settings },
  ]);
  for (const [at, key] of keys.entries()) {
    assertKeyRefused(answers[at], key);
    assert.equal(kept.includes(key), false);
  }
  assert.equal(JSON.parse(answers.at(-1).text).status, "saved");
  assert.ok(kept.includes(settings));
});

test("through Pi, a key is refused in every part of a note, and the advice in the refusal works", async (t) => {
  const key = packageKeys.npm;
  const title = "Registry";
  const summary = "The build logs in to the registry.";
  const { answers, kept } = await saveNotes(t, [
    { title: `Registry ${key}`, summary },
    { title: "The registry password:", summary: "pineapple" },
    { title: "Registry password", summary: "pineapple (staging)" },
    { title, summary, nextAction: `Log in with ${key}.` },
    { title, summary, openChoice: `Should CI use ${key}, or none?` },
    { title: "Registry password", summary: "Rotated weekly." },
    { title, summary: `${summary} The key is in the variable NPM_TOKEN.` },
  ]);
  for (const { text } of answers.splice(-2))
    assert.equal(JSON.parse(text).status, "saved");
  for (const answer of answers) assertKeyRefused(answer, key);
  assert.equal(kept.includes("pineapple"), false);
  assert.equal(kept.includes(key), false);
});

test("through Pi, a short note is saved although its title names a password or a token", async (t) => {
  const { answers } = await saveNotes(t, [
    { title: "Reset the password", summary: "Deployed." },
    { title: "Forgot password", summary: "Anna decides." },
    { title: "Refresh token", summary: "Solved." },
    { title: "Secrets", summary: "Vault." },
    { title: "Tokens", summary: "2,440 before, 990 after." },
  ]);
  for (const { text } of answers)
    assert.equal(JSON.parse(text).status, "saved", text);
});

test("through Pi, a proposal with a key is refused and says what to do instead", async (t) => {
  const key = packageKeys.npm;
  const { answers, kept } = await saveNotes(t, [
    {
      tool: "bookie_propose_memory",
      title: "Registry",
      summary: `The build uses ${key} for now.`,
      kind: "finding",
      verified: true,
    },
  ]);
  assertKeyRefused(answers[0], key, /Invalid memory proposal/u);
  assert.equal(kept.includes(key), false);
});
