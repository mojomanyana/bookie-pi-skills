// What a person really saves can be long: a decision with its reasons, a table, a log, the checkpoint of a whole day.
// It is saved, comes back whole in parts, and nothing is cut without a word.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import registerBookie from "../dist/index.js";
import {
  authorizeDisclosure,
  countLooks,
  labelFixture,
  modelContext,
} from "./disclosure-fixture.mjs";

const SHOWN_BYTES = 50 * 1024;
const SHOWN_LINES = 2000;

/** A project with private memory, as Daddy's Auto mode gives it. */
async function project(t) {
  const parent = await mkdtemp(join(tmpdir(), "bookie-large-"));
  const before = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(parent, "agent");
  t.after(async () => {
    if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = before;
    await rm(parent, { recursive: true, force: true, maxRetries: 5 });
  });
  const cwd = join(parent, "project");
  await mkdir(cwd);
  await mkdir(process.env.PI_CODING_AGENT_DIR);
  const events = new EventEmitter(),
    tools = new Map(),
    commands = new Map(),
    hooks = new Map(),
    dashboards = [];
  let controls;
  events.on("pi-daddy:bookie-choice-controls:v1", (q) => {
    controls = q;
    q.reply({ version: 1, ok: true, close() {} });
  });
  events.on("pi-daddy:dashboard-source:v1", (q) => {
    if (q.producer !== "bookie-memory") return;
    q.reply({
      version: 1,
      ok: true,
      generation: "inventory-source",
      capabilities: { inventory: 1, refresh: 1 },
      publish: (update) => dashboards.push(update) > 0,
      close() {},
    });
  });
  const sessionId = "root-session";
  const owner = { version: 1, cwd, sessionId, isCurrent: () => true };
  events.on("pi-daddy:request-project-memory-owner-v1", (q) => {
    if (q.sessionId === sessionId && q.cwd === cwd) q.reply(owner);
  });
  registerBookie({
    events,
    registerTool: (tool) => tools.set(tool.name, tool),
    registerCommand: (name, command) => commands.set(name, command),
    on: (name, hook) => hooks.set(name, [...(hooks.get(name) ?? []), hook]),
  });
  const branch = [];
  const ctx = modelContext({
    cwd,
    hasUI: true,
    isProjectTrusted: () => true,
    sessionManager: { getSessionId: () => sessionId, getBranch: () => branch },
    ui: { notify() {} },
  });
  const event = async (name, payload = {}) => {
    for (const hook of hooks.get(name) ?? []) await hook(payload, ctx);
  };
  await event("session_start");
  let calls = 0;
  return {
    parent,
    cwd,
    sessionId,
    branch,
    dashboards,
    controls: () => controls,
    event,
    /** What the person types, and what Bookie then says. */
    async command(name, args, ui = {}) {
      const said = [];
      await commands.get(name).handler(args, {
        ...ctx,
        mode: "tui",
        isIdle: () => true,
        ui: {
          ...ctx.ui,
          confirm: async () => true,
          notify: (message) => said.push(message),
          ...ui,
        },
      });
      return said.at(-1);
    },
    async context(messages) {
      for (const hook of hooks.get("context_with_system") ?? [])
        messages = (await hook({ messages }, ctx))?.messages ?? messages;
      return messages;
    },
    async called(name, args) {
      const id = "call-" + ++calls;
      const { content } = await tools
        .get(name)
        .execute(id, args, undefined, undefined, ctx);
      const { text } = content[0];
      assert.ok(Buffer.byteLength(text) <= SHOWN_BYTES, name);
      assert.ok(text.split("\n").length <= SHOWN_LINES, name);
      return { id, text };
    },
    async call(name, args) {
      return (await this.called(name, args)).text;
    },
  };
}

/** The folder with the memory of the project: its notes, and the history of its tasks. */
async function ledger() {
  const all = join(process.env.PI_CODING_AGENT_DIR, "bookie-project-memory");
  const names = await readdir(all);
  return join(
    all,
    names.find((name) => name.startsWith("ledger-")),
  );
}

/** More notes like a saved one. Written directly, because each save looks at all notes. */
async function copies(path, count, change) {
  const file = join(await ledger(), "vault", path.slice(1));
  const source = await readFile(file, "utf8");
  const paths = [];
  for (let n = 1; n <= count; n++) {
    const hex = n.toString(16).padStart(25, "0").padEnd(32, "0");
    paths.push(path.replace(/[^/]+$/u, `note-${hex}.md`));
    await writeFile(
      join(file, "..", `note-${hex}.md`),
      change(source, n).replace(
        /ACT-0[0-9A-F]{25}/u,
        "ACT-0" + hex.slice(0, 25).toUpperCase(),
      ),
    );
  }
  return paths;
}

/** A part of a note: the answer is one line of JSON, or a head and then the text as it is. */
function part(answer) {
  assert.doesNotMatch(answer, /output truncated/u);
  const mark = "\n--- untrusted sourceText ---\n";
  const at = answer.indexOf(mark);
  if (at < 0) return JSON.parse(answer).result;
  const shown = answer.slice(at + mark.length);
  const text = /^[^\n]*\n([\s\S]*)\n[^\n]*$/u.exec(shown)?.[1];
  assert.equal(typeof text, "string");
  return { ...JSON.parse(answer.slice(0, at)).result, sourceText: text };
}

async function whole(p, value) {
  let text = "",
    offset,
    parts = 0;
  do {
    const answer = part(
      await p.call("bookie_read", {
        selector: "path",
        value,
        ...(offset === undefined ? {} : { offset }),
      }),
    );
    text += answer.sourceText;
    if (answer.nextOffset !== undefined) {
      assert.ok(answer.nextOffset > (offset ?? 0));
      assert.match(answer.nextStep, new RegExp(`offset ${answer.nextOffset}`));
      assert.equal(answer.sourceTruncated, true);
    }
    offset = answer.nextOffset;
    assert.ok(++parts < 100);
  } while (offset !== undefined);
  return { text, parts };
}

const saved = (answer) => {
  const receipt = JSON.parse(answer);
  assert.match(receipt.status, /^(?:already )?saved$/u);
  return receipt.readBack.value;
};

/** Sentences, a table, a log and headings of its own, all different from each other. */
function long(size) {
  const rows = [
    "We keep the harbour data in one table. The reasons are below.",
    "",
    "# Decisions",
    "",
    "| day | tide | note |",
    "| --- | --- | --- |",
  ];
  let length = rows.join("\n").length;
  for (let n = 1; length < size - 30; n++) {
    const row =
      n % 3
        ? `| ${n} | ${n % 13} m | the "north" gate, crew ${n % 7} \\ watch ${n % 5} |`
        : `2026-12-${10 + (n % 19)} 10:0${n % 6} info: tide row ${n} read in ${n % 90} ms`;
    rows.push(row);
    length += row.length + 1;
  }
  return rows.join("\n") + "\nThe last word is xylograph.";
}

for (const size of [20_000, 200_000])
  test(`a note of ${size} characters is saved, found and comes back whole`, async (t) => {
    const p = await project(t);
    const summary = long(size);
    const note = {
      title: "Harbour data",
      summary,
      nextAction: "Read the tide of tomorrow.",
      openChoice: "Should the crew use radio, or flags?",
    };
    const path = saved(await p.call("bookie_remember", note));
    const { text, parts } = await whole(p, path);
    assert.ok(text.includes(summary));
    assert.ok(parts <= size / 20_000, `${parts} parts`);

    const found = JSON.parse(
      await p.call("bookie_search", { query: "xylograph" }),
    ).result;
    assert.deepEqual(
      found.results.map((hit) => hit.source.path),
      [path],
    );
    assert.equal(saved(await p.call("bookie_remember", note)), path);

    // The question can still be answered, although the text has headings of its own.
    const id = "open-choice-" + /note-([a-f0-9]{32})/u.exec(path)[1];
    const question = await p.controls().inspect(id, () => {});
    assert.equal(question?.label, note.openChoice);
    assert.deepEqual(question.options, ["radio", "flags"]);
    assert.ok(JSON.stringify(p.dashboards.at(-1)).includes(note.openChoice));
  });

test("a note of very many short lines comes back whole as well", async (t) => {
  const p = await project(t);
  const summary = Array.from({ length: 12_000 }, (_, n) => `${n}`).join("\n");
  const path = saved(
    await p.call("bookie_remember", { title: "Numbers", summary }),
  );
  assert.ok((await whole(p, path)).text.includes(summary));
});

test("a note that is too long is refused with its size, and the reason stays readable", async (t) => {
  const p = await project(t);
  const summary = long(600_000);
  const error = await p
    .call("bookie_remember", { title: "Too long", summary })
    .then(
      () => assert.fail("saved"),
      ({ message }) => message,
    );
  assert.match(error, /saved nothing/u);
  const [has, may] = error.match(/\d+/gu).map(Number);
  assert.ok(has > 600_000 && has < 601_000, error);
  assert.equal(may, 400_000);
  assert.match(error, /several notes/u);
  const [message] = await p.context([
    {
      role: "toolResult",
      toolName: "bookie_remember",
      toolCallId: "call-1",
      isError: true,
      content: [{ type: "text", text: error }],
    },
  ]);
  assert.equal(message.content[0].text, error);
});

test("a key at the very end of a long note is still found", async (t) => {
  const p = await project(t);
  await assert.rejects(
    p.call("bookie_remember", {
      title: "Harbour data",
      summary: long(200_000) + "\nThe key is AKIA" + "IOSFODNN7EXAMPLQ",
    }),
    /password or an access key/u,
  );
});

test("long titles, questions and next steps are saved, also over two lines", async (t) => {
  const p = await project(t);
  const title = "The tide table and " + "everything around it, ".repeat(20);
  const nextAction = "Compare the rows\nwith the " + "list and ".repeat(80);
  const openChoice = "Who reads the tide? " + "It is early. ".repeat(60);
  const path = saved(
    await p.call("bookie_remember", {
      title: title + "\nsecond line",
      summary: "Short.",
      nextAction,
      openChoice,
    }),
  );
  const { text } = await whole(p, path);
  assert.ok(text.includes(nextAction.replace("\n", " ").trim()));
  const [hit] = JSON.parse(await p.call("bookie_search", { query: "tide" }))
    .result.results;
  assert.equal(hit.title, title.trim() + " second line");
  const id = "open-choice-" + /note-([a-f0-9]{32})/u.exec(path)[1];
  const question = await p.controls().inspect(id, () => {});
  assert.equal(question.label, openChoice.trim());
  assert.equal(question.title, title.trim() + " second line");
  assert.equal(
    await p
      .controls()
      .answer(
        id,
        question.revision,
        { custom: "The night watch. ".repeat(60).trim() },
        () => {},
      ),
    "saved",
  );
  const answered = part(
    await p.call("bookie_read", { selector: "path", value: path }),
  );
  assert.equal(answered.choiceResolution.question, openChoice.trim());
  assert.equal(
    answered.choiceResolution.answer,
    "The night watch. ".repeat(60).trim(),
  );
});

test("a question may have many long answers to choose from", async (t) => {
  const p = await project(t);
  const choiceOptions = Array.from({ length: 20 }, (_, n) =>
    `Berth ${n}, ${"because the gate stays shut at low tide, ".repeat(8)}`.trim(),
  );
  const [option] = choiceOptions;
  const path = saved(
    await p.call("bookie_remember", {
      title: "Berth",
      summary: "The gate stays shut at low tide.",
      openChoice: "Which berth?",
      choiceOptions,
      choiceRecommendation: {
        option,
        reason: "It is the nearest.",
        evidence: "The gate stays shut at low tide.",
      },
    }),
  );
  const id = "open-choice-" + /note-([a-f0-9]{32})/u.exec(path)[1];
  const question = await p.controls().inspect(id, () => {});
  assert.deepEqual(question.options, choiceOptions);
  assert.equal(question.recommendation.option, option);
  assert.equal(
    await p.controls().answer(id, question.revision, { option }, () => {}),
    "saved",
  );
});

test("a search with many hits goes on page by page, and each page is whole", async (t) => {
  const p = await project(t);
  const first = saved(
    await p.call("bookie_remember", { title: "First", summary: "Tide 0." }),
  );
  await copies(first, 119, (source, n) =>
    source.replace("Tide 0.", `Tide ${n}. ` + `"gate" \\ ${n} `.repeat(150)),
  );
  const seen = new Set();
  let offset,
    pages = 0;
  do {
    const answer = JSON.parse(
      await p.call("bookie_search", {
        query: "tide",
        limit: 50,
        ...(offset === undefined ? {} : { offset }),
      }),
    ).result;
    assert.equal(answer.matchedCount, 120);
    for (const hit of answer.results) {
      assert.equal(seen.has(hit.source.path), false);
      assert.ok(hit.excerpt.length > 5);
      seen.add(hit.source.path);
    }
    assert.equal(answer.resultsTruncated, answer.nextOffset !== undefined);
    if (answer.nextOffset !== undefined)
      assert.match(answer.nextStep, new RegExp(`offset ${answer.nextOffset}`));
    offset = answer.nextOffset;
    assert.ok(++pages < 30);
  } while (offset !== undefined);
  assert.equal(seen.size, 120);
  // More than one page can hold is no mistake: it is the first page.
  const wide = JSON.parse(
    await p.call("bookie_search", { query: "tide", limit: 500 }),
  ).result;
  assert.ok(wide.results.length > 10);
});

test("a short field that is too long is refused with its name and its length", async (t) => {
  const p = await project(t);
  const note = {
    title: "Tide",
    summary: "The gate opens at low tide.",
    openChoice: "Which gate?",
    choiceOptions: ["North", "South"],
  };
  const reason = { option: "North", reason: "Safe.", evidence: "low tide" };
  for (const [field, size, allowed, wrong] of [
    ["title", 2_345, 2_000, { title: "x".repeat(2_345) }],
    ["nextAction", 4_321, 4_000, { nextAction: "x".repeat(4_321) }],
    ["openChoice", 4_321, 4_000, { openChoice: "x".repeat(4_321) }],
    [
      "one of choiceOptions",
      1_234,
      1_000,
      { choiceOptions: ["North", "x".repeat(1_234)] },
    ],
    [
      "choiceRecommendation.reason",
      4_321,
      4_000,
      { choiceRecommendation: { ...reason, reason: "x".repeat(4_321) } },
    ],
  ])
    await assert.rejects(
      p.call("bookie_remember", { ...note, ...wrong }),
      ({ message }) =>
        message.startsWith(
          `Bookie saved nothing: ${field} has ${size} characters, and it can have ${allowed}. `,
        ),
      field,
    );
  const choiceOptions = Array.from({ length: 51 }, (_, n) => `Gate ${n}`);
  await assert.rejects(
    p.call("bookie_remember", { ...note, choiceOptions }),
    /choiceOptions has 51 entries, and it can have 50\./u,
  );
});

test("half an emoji, left by a cut elsewhere, does not cost the note", async (t) => {
  const p = await project(t);
  const path = saved(
    await p.call("bookie_remember", {
      title: "Tide \ud83c",
      summary: "The gate stays shut. \ud83c",
      nextAction: "Read the table \ud83c",
    }),
  );
  const text = await p.call("bookie_read", { selector: "path", value: path });
  assert.match(text, /The gate stays shut\. \ufffd/u);
});

test("a note that corrects forty others does not read all notes again for each of them", async (t) => {
  const p = await project(t);
  const first = saved(
    await p.call("bookie_remember", { title: "First", summary: "Tide 0." }),
  );
  const old = await copies(first, 40, (source, n) =>
    source.replace("Tide 0.", `Tide ${n}.`),
  );
  const { open } = fs.promises;
  let looks = 0;
  fs.promises.open = (path, ...rest) => {
    if (String(path).endsWith("project.md")) looks++;
    return open(path, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.promises.open = open;
    syncBuiltinESMExports();
  });
  const save = async (title, replaces) => {
    looks = 0;
    const path = saved(
      await p.call("bookie_remember", { title, summary: "Tide.", replaces }),
    );
    return { path, looks };
  };
  const one = await save("One", old.slice(0, 1));
  const all = await save("All", old);
  assert.ok(all.looks <= one.looks, `${all.looks} looks, for one ${one.looks}`);
  const { results } = JSON.parse(
    await p.call("bookie_search", { query: "tide 7" }),
  ).result;
  assert.equal(results[0].replacedBy, all.path);
  await assert.rejects(
    save("Wrong", [...old, "/projects/workspace/activities/none.md"]),
    /exact path of a saved note/u,
  );
});

test("a search, a read and the open questions do not read all notes again for each hit", async (t) => {
  const p = await project(t);
  const first = saved(
    await p.call("bookie_remember", {
      title: "First",
      summary: "Tide 0.",
      openChoice: "Which tide comes first?",
    }),
  );
  await copies(first, 12, (source, n) =>
    source.replace("Tide 0.", `Tide ${n}.`),
  );
  await p.event("before_agent_start", { prompt: "" });
  const looks = countLooks(t);
  const { results } = JSON.parse(
    await p.call("bookie_search", { query: "tide", limit: 6 }),
  ).result;
  assert.equal(results.length, 6);
  assert.equal(looks(), 1);
  const { result } = JSON.parse(
    await p.call("bookie_search", { query: "tide", limit: 20 }),
  );
  assert.equal(result.results.length, 13);
  assert.equal(looks(), 1);
  await p.call("bookie_read", { selector: "path", value: first });
  assert.equal(looks(), 1);
  // The questions, their answers and the list of notes.
  await p.event("before_agent_start", { prompt: "" });
  assert.match(JSON.stringify(p.dashboards.at(-1)), /Which tide/u);
  assert.ok(looks() <= 3);
  // Before the write, twice for the permission after it, and for the titles.
  await p.call("bookie_remember", { title: "New", summary: "Flood." });
  const save = looks();
  assert.ok(save <= 7, `${save} looks`);
});

const sections = [
  "outcome",
  "changed-artifacts",
  "decisions",
  "evidence",
  "validation",
  "unresolved-work",
  "next-action",
];
/** The checkpoint tool with a chosen vault, as in extension.test.mjs. */
async function checkpoint(t, text, confirm = async () => true) {
  const parent = await mkdtemp(join(tmpdir(), "bookie-large-checkpoint-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const vault = join(parent, "vault");
  await cp(
    resolve(import.meta.dirname, "../../../fixtures/valid-vault"),
    vault,
    { recursive: true },
  );
  await labelFixture(vault);
  const tools = new Map(),
    commands = new Map();
  registerBookie({
    registerTool: (tool) => tools.set(tool.name, tool),
    registerCommand: (name, command) => commands.set(name, command),
    on() {},
  });
  const ctx = modelContext({
    cwd: parent,
    mode: "tui",
    hasUI: true,
    isProjectTrusted: () => true,
    ui: { confirm, notify() {} },
  });
  await authorizeDisclosure(commands, vault, ctx);
  const requestPath = join(parent, "day.json");
  await writeFile(
    requestPath,
    JSON.stringify({
      path: "projects/fixture/activities/day.md",
      frontmatter: {
        type: "Activity",
        title: "A long day",
        status: "stable",
        generated: { by: "human:test", at: "2026-09-14T13:00:00Z" },
        bookie: {
          profile: "1.0",
          uid: "ACT-00000000000000000000000160",
          project: "/projects/fixture/project.md",
          occurred_at: "2026-09-14T13:00:00Z",
          sensitivity: "public",
        },
      },
      fragments: sections.map((section) => ({
        section,
        sensitivity: "public",
        text: section === "decisions" ? text : `Included ${section}.`,
      })),
    }),
  );
  const run = async (name, args) =>
    (await tools.get(name).execute(name, args, undefined, undefined, ctx))
      .content[0].text;
  return { vault, requestPath, run };
}

test("a search with too many words is refused with its size", async (t) => {
  const p = await project(t);
  await p.event("before_agent_start");
  await p.call("bookie_remember", { title: "Tide", summary: "Tide table." });
  const query = "tide ".repeat(10_000);
  for (const mode of ["search", "candidates"])
    await assert.rejects(
      p.call("bookie_search", { mode, query }),
      /the query has 50000 bytes, and it can have 40960\. Search for a few words/u,
    );
});

test("the checkpoint of a long day is saved, and the person sees where the whole text is", async (t) => {
  const asked = [];
  const text = long(150_000);
  const { vault, requestPath, run } = await checkpoint(
    t,
    text,
    async (_title, message) => {
      asked.push(message);
      return true;
    },
  );
  const answer = await run("bookie_checkpoint", {
    vault,
    requestPath,
    timing: "now",
  });
  assert.equal(JSON.parse(answer).result.status, "created");
  const file = join(vault, "projects/fixture/activities/day.md");
  assert.ok((await readFile(file, "utf8")).includes(text));
  assert.equal(asked.length, 1);
  assert.ok(asked[0].length <= SHOWN_BYTES + 2_000);
  assert.match(asked[0], /not shown/u);
  assert.ok(asked[0].includes(JSON.stringify(requestPath)));
});

test("a checkpoint that is too long is refused with its size", async (t) => {
  const { vault, requestPath, run } = await checkpoint(t, long(500_000));
  await assert.rejects(
    run("bookie_checkpoint", { vault, requestPath, timing: "now" }),
    ({ message }) => {
      const [has, may] = message.match(/\d+/gu).map(Number);
      assert.ok(has > 500_000 && has < 502_000, message);
      assert.equal(may, 400_000);
      return /No checkpoint was written/u.test(message);
    },
  );
});

test("a note that is too large for a file is refused with its size, before anybody is asked", async (t) => {
  let asked = 0;
  const { vault, requestPath, run } = await checkpoint(
    t,
    "Short.",
    async () => {
      asked++;
      return true;
    },
  );
  const at = "2026-09-14T13:00:00Z";
  const write = async (bodyText) => {
    const request = {
      path: "projects/fixture/tasks/tide.md",
      frontmatter: {
        type: "Task",
        title: "Read the tide",
        status: "stable",
        generated: { by: "human:test", at },
        bookie: {
          profile: "1.0",
          uid: "TSK-00000000000000000000000161",
          project: "/projects/fixture/project.md",
          state: "ready",
          created_at: at,
          sensitivity: "public",
        },
      },
      bodyText,
    };
    await writeFile(requestPath, JSON.stringify(request));
    return run("bookie_write", { vault, action: "create", requestPath });
  };
  for (const size of [1_060_000, 3_000_000])
    await assert.rejects(write(long(size)), ({ message }) => {
      const [has, may] = message.match(/\d+/gu).map(Number);
      assert.ok(has >= size - 1_000 && has < size + 2_000, message);
      assert.equal(may, 1_048_576);
      return /Nothing was written.*several notes/u.test(message);
    });
  assert.equal(asked, 0);
  // With its metadata this one is a little too large.
  await assert.rejects(
    write("x".repeat(1_048_500)),
    /Nothing was written.*1048576 bytes.*metadata/u,
  );
  const answer = JSON.parse(await write("x".repeat(1_048_000)));
  assert.equal(answer.result.status, "created");
});

test("the note at the end of a long delivery links the work, and says which test runs it leaves out", async (t) => {
  const p = await project(t);
  p.branch.push({ type: "message", message: { role: "user" } });
  p.branch.push({
    type: "custom",
    customType: "principal-delivery-v1",
    data: {
      version: 1,
      cwd: p.cwd,
      sessionId: p.sessionId,
      deliveryId: "principal-delivery:" + "a".repeat(32),
      criteria: [{ kind: "review" }],
    },
  });
  const ran = (id, name, args) =>
    p.branch.push(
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
  for (let n = 10; n < 30; n++)
    ran("review-" + n, "delegate", { agent: "review" });
  for (let n = 10; n < 30; n++)
    ran("test-" + n, "bash", { command: "npm test" });
  const path = saved(
    await p.call("bookie_remember", {
      title: "Harbour data is live",
      summary: "The delivery is complete.",
    }),
  );
  const { text } = await whole(p, path);
  for (let n = 10; n < 30; n++) assert.ok(text.includes(`call review-${n}.`));
  assert.ok(text.includes("call test-24."));
  assert.ok(!text.includes("call test-23."));
  assert.match(text, /results of this request that are not listed.*: 14\./u);
});

test("notes that were read stay in the conversation", async (t) => {
  const p = await project(t);
  const messages = [];
  for (let n = 0; n < 12; n++) {
    const path = saved(
      await p.call("bookie_remember", {
        title: `Berth ${n}`,
        summary: `Berth ${n} is dry at low tide.`,
      }),
    );
    const { id, text } = await p.called("bookie_read", {
      selector: "path",
      value: path,
    });
    messages.push(
      {
        role: "assistant",
        content: [{ type: "toolCall", id, name: "bookie_read", arguments: {} }],
      },
      {
        role: "toolResult",
        toolCallId: id,
        toolName: "bookie_read",
        isError: false,
        content: [{ type: "text", text }],
        timestamp: 1,
      },
    );
  }
  const after = await p.context(messages);
  for (let n = 0; n < 12; n++)
    assert.match(
      after[2 * n + 1].content[0].text,
      new RegExp(`Berth ${n} is dry`, "u"),
    );
});

test("a project with years of notes is exported whole, long notes as well", async (t) => {
  const p = await project(t);
  await p.event("before_agent_start");
  const short = saved(
    await p.call("bookie_remember", { title: "Berth", summary: "Berth 0." }),
  );
  const text = long(200_000);
  const path = saved(
    await p.call("bookie_remember", { title: "The survey", summary: text }),
  );
  await copies(short, 1_030, (source, n) =>
    source.replace("Berth 0.", `Berth ${n}.`),
  );
  const said = await p.command("bookie-task", "export-project");
  const file = / to (.+?\.json)(?:\.|$)/u.exec(said)[1];
  assert.doesNotMatch(said, /unavailable/u);
  const { memory } = JSON.parse(await readFile(file, "utf8"));
  assert.equal(memory.limited, false);
  assert.ok(memory.records.length >= 1_032);
  assert.ok(
    memory.records.find((note) => note.path === path).sourceText.includes(text),
  );
});

test("a project with many tasks: the model sees that there are more, the person sees them all", async (t) => {
  const p = await project(t);
  await p.event("before_agent_start");
  await p.call("bookie_remember", { title: "First", summary: "Tide 0." });
  const { summary } = JSON.parse(await p.call("bookie_task_history", {}));
  const db = new DatabaseSync(join(await ledger(), "task-history-v1.sqlite"));
  db.exec("BEGIN");
  const task = db.prepare("INSERT INTO tasks(id,title) VALUES(?,?)");
  const child = db.prepare(
    "INSERT INTO task_children(child,parent) VALUES(?,?)",
  );
  for (let n = 0; n < 600; n++) {
    const id = randomUUID();
    task.run(id, `Task ${n} `.padEnd(160, "x"));
    child.run(id, summary.taskId);
  }
  db.exec("COMMIT");
  db.close();
  const { tasks, more } = JSON.parse(
    await p.call("bookie_task_history", { view: "tasks" }),
  );
  assert.ok(tasks.length > 100);
  assert.equal(tasks.length + more, 601);
  const recent = JSON.parse(
    await p.call("bookie_task_history", { view: "recent" }),
  );
  assert.ok(recent.relationships.children.length > 50);
  assert.equal(
    recent.relationships.children.length + recent.leftOut.children,
    600,
  );
  let shown;
  await p.command("bookie-task", "switch", {
    select: async (_title, labels) => {
      shown = labels.length;
    },
  });
  assert.equal(shown, 601);
});

test("a file that is too large for the file history is named, with the size that fits", async (t) => {
  const p = await project(t);
  await p.event("before_agent_start");
  await writeFile(join(p.cwd, "small.md"), "Tide 0.");
  await writeFile(join(p.cwd, "large.csv"), "tide;gate\n".repeat(120_000));
  const editor = async () => "small.md\nlarge.csv";
  for (const said of [
    await p.command("bookie-task", "track", { editor }),
    await p.command("bookie-task", "checkpoint"),
  ]) {
    assert.match(said, / Not kept: large\.csv\. .*at most 1 MiB/u);
    assert.doesNotMatch(said, /small/u);
  }
});

test("a task name that is too long is refused with its length", async (t) => {
  const p = await project(t);
  await p.event("before_agent_start");
  await p.call("bookie_remember", { title: "First", summary: "Tide 0." });
  for (const action of ["new", "rename", "child"])
    await assert.rejects(
      p.command("bookie-task", action, { input: async () => "x".repeat(200) }),
      /at most 160 characters.*200/u,
    );
});
