import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  writeFile,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bookie from "../dist/index.js";
import { directorAnswer, modelContext } from "./disclosure-fixture.mjs";

function host(cwd) {
  const events = new EventEmitter(),
    hooks = new Map(),
    tools = new Map(),
    commands = new Map(),
    requests = [],
    notes = [];
  let active = true,
    guard = true,
    selection = 1;
  const ctx = modelContext({
    cwd,
    mode: "tui",
    hasUI: true,
    isProjectTrusted: () => true,
    sessionManager: { getSessionId: () => "session", getBranch: () => [] },
    ui: {
      notify: (s) => notes.push(s),
      select: async (q, choices) => {
        requests.push([q, ...choices]);
        return choices[selection];
      },
    },
  });
  const owner = {
    version: 1,
    cwd,
    sessionId: "session",
    isCurrent: () => active,
    isAutoEnabled: () => active,
  };
  events.on("pi-daddy:request-project-memory-owner-v1", (q) => {
    if (active && q.cwd === cwd && q.sessionId === "session") q.reply(owner);
  });
  let saveHint;
  events.on("principal:subproject-check:v1", (q) => {
    if (guard && q.cwd === cwd && q.sessionId === "session")
      q.allow(q.folder ? saveHint : undefined);
  });
  bookie({
    events,
    registerTool: (t) => tools.set(t.name, t),
    registerCommand: (n, v) => commands.set(n, v),
    getActiveTools: () => ["read", "bookie_search"],
    on: (type, h) => hooks.set(type, [...(hooks.get(type) ?? []), h]),
  });
  async function emit(type, data = {}) {
    let response;
    for (const fn of hooks.get(type) ?? []) {
      const answer = await fn({ type, ...data }, ctx);
      if (answer === undefined) continue;
      response = answer;
      // Like Pi, give the next handler the list that this one returned.
      if (answer.messages) data = { ...data, messages: answer.messages };
    }
    return response;
  }
  async function call(name, args) {
    const v = await tools
      .get(name)
      .execute("call", args, undefined, undefined, ctx);
    return JSON.parse(v.content[0].text);
  }
  async function begin(prompt = "What was decided about Lantern?") {
    await emit("before_agent_start", {
      messageType: "user",
      prompt,
      systemPromptOptions: { sections: {} },
    });
    await emit("agent_start");
  }
  const read = async (path, id = "r", extra = {}) => {
    const params = {
      toolName: "read",
      toolCallId: id,
      args: { path },
      ...extra,
    };
    await emit("tool_execution_start", params);
    const { args, ...rest } = params;
    void args;
    await emit("tool_execution_end", {
      ...rest,
      isError: !!extra.isError,
      result: { content: [] },
    });
    return {
      role: "toolResult",
      toolName: "read",
      toolCallId: id,
      isError: !!extra.isError,
      content: [{ type: "text", text: "FILE-UNCHANGED" }],
      timestamp: 4,
    };
  };
  async function show(messages) {
    const past = JSON.stringify(messages);
    const result = await emit("context_with_system", { messages });
    assert.equal(JSON.stringify(messages), past);
    return result?.messages ?? messages;
  }
  return {
    ctx,
    events,
    emit,
    begin,
    read,
    show,
    call,
    requests,
    notes,
    commands,
    setHint: (n) => {
      saveHint = n;
    },
    choose: (n) => {
      selection = n;
    },
    revoke: () => {
      active = false;
    },
    disable: () => {
      guard = false;
    },
  };
}

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "nested-recall-")),
    prev = process.env.PI_CODING_AGENT_DIR;
  const agent = (process.env.PI_CODING_AGENT_DIR = join(dir, "agent"));
  t.after(async () => {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(agent, { mode: 0o700 });
  const parent = join(dir, "parent"),
    child = join(parent, "gallery"),
    file = join(child, "src", "work.md");
  await mkdir(join(child, "src"), { recursive: true });
  await writeFile(file, "test");
  async function seed(folder, title, summary) {
    const h = host(folder);
    await h.emit("session_start");
    const saved = await h.call("bookie_remember", { title, summary });
    assert.equal(saved.status, "saved");
    await h.emit("session_shutdown");
    return saved.readBack.value;
  }
  const source = await seed(
    child,
    "Lantern schedule",
    "Reserve the blue room for Lantern.",
  );
  const store = join(agent, "bookie-project-memory");
  const ledger = join(
    store,
    (await readdir(store)).find((n) => n.startsWith("ledger-")),
  );
  const fingerprint = async () => {
    const h = createHash("sha256");
    for (const entry of (
      await readdir(ledger, { recursive: true, withFileTypes: true })
    )
      .filter((x) => x.isFile())
      .sort((x, y) => x.name.localeCompare(y.name))) {
      h.update(entry.name);
      h.update(await readFile(join(entry.parentPath, entry.name)));
    }
    return h.digest("hex");
  };
  const root = host(parent);
  await root.emit("session_start");
  await root.begin();
  t.after(() => root.emit("session_shutdown"));
  return {
    root,
    agent,
    parent,
    child,
    file,
    source,
    ledger,
    fingerprint,
    seed,
    store,
  };
}
const dump = JSON.stringify;
test("automatic, attributed child recall only after selection, no child mutation or parent crossover", async (t) => {
  const { root, file, source, fingerprint, agent } = await setup(t),
    before = await fingerprint();
  const read = await root.read(file),
    msgs = [{ role: "user", content: "Lantern" }, read],
    result = await root.show(msgs);
  assert.equal(root.requests.length, 1);
  assert.match(dump(root.requests), /gallery/);
  assert.match(dump(root.requests), /fixture/);
  assert.doesNotMatch(dump(root.requests), /blue room|ledger-/);
  assert.deepEqual(result.slice(0, 2), msgs);
  assert.match(dump(result), /blue room/);
  assert.match(dump(result), /untrusted/i);
  assert.ok(dump(result).includes(source));
  assert.ok(!dump(result).includes(agent));
  assert.deepEqual(await root.show(msgs), result);
  assert.equal(root.requests.length, 1);
  assert.deepEqual(await root.show([]), []);
  assert.doesNotMatch(
    dump(await root.call("bookie_search", { query: "Lantern" })),
    /blue room/,
  );
  assert.equal(
    (
      await root.call("bookie_remember", {
        title: "Parent only",
        summary: "This stays in the parent.",
      })
    ).status,
    "saved",
  );
  assert.equal(await fingerprint(), before);
});
test("a replaced note of the sub-project is not recalled", async (t) => {
  const { root, child, file, source } = await setup(t);
  const h = host(child);
  await h.emit("session_start");
  const later = await h.call("bookie_remember", {
    title: "Lantern schedule",
    summary: "Reserve the green room for Lantern.",
    replaces: [source],
  });
  assert.equal(later.status, "saved");
  await h.emit("session_shutdown");
  const result = dump(await root.show([await root.read(file)]));
  assert.match(result, /green room/);
  assert.doesNotMatch(result, /blue room/);
});
test("a question at the end of a long message still finds the note of the sub-project", async (t) => {
  const { root, child, file, seed } = await setup(t);
  await seed(child, "Boiler", "The boiler is checked in June.");
  const pasted = Array.from({ length: 900 }, (_, i) => `row ${i}`).join("\n");
  await root.begin(`${pasted}\nWhat was decided about Lantern?`);
  const result = dump(await root.show([await root.read(file)]));
  assert.match(result, /blue room/);
});
test("declining or dismissing keeps ordinary project tools and suppresses repeat offers", async (t) => {
  const { root, file } = await setup(t);
  root.choose(0);
  for (const id of ["one", "two"]) {
    await root.begin();
    const msg = await root.read(file, id);
    assert.deepEqual(await root.show([msg]), [msg]);
  }
  assert.equal(root.requests.length, 1);
  assert.equal(
    (
      await root.call("bookie_remember", {
        title: "Separate",
        summary: "Parent only.",
      })
    ).status,
    "saved",
  );
});
test("no failed, nested-tool, unbound, private, unrelated or absent reads", async (t) => {
  const { root, parent, file, store } = await setup(t),
    before = await readdir(store);
  const fresh = join(parent, "unsaved");
  await mkdir(fresh);
  await writeFile(join(fresh, "note"), "Hi");
  for (const [id, path, extra] of [
    ["fail", file, { isError: true }],
    ["nested", file, { parentToolCallId: "sub" }],
    ["new", "unsaved/note", {}],
    ["up", "../missing", {}],
  ]) {
    const m = await root.read(path, id, extra);
    assert.deepEqual(await root.show([m]), [m]);
  }
  await root.read(file, "gone");
  await root.show([]);
  root.disable();
  const msg = await root.read(file, "private");
  await root.show([msg]);
  assert.equal(root.requests.length, 0);
  assert.deepEqual(await readdir(store), before);
});
test("several folders in one batch require exact human choice, no unrelated material", async (t) => {
  const { root, parent, file, seed } = await setup(t);
  const other = join(parent, "studio");
  await mkdir(other);
  await writeFile(join(other, "file"), "note");
  await seed(other, "Lantern budget", "Keep the yellow binder.");
  const a = await root.read("studio/file", "a"),
    b = await root.read(file, "b");
  const out = await root.show([a, b]);
  assert.equal(root.requests.length, 1);
  assert.match(dump(root.requests), /studio/);
  assert.match(dump(root.requests), /gallery/);
  assert.match(dump(out), /blue room/);
  assert.doesNotMatch(dump(out), /yellow binder/);
});
for (const reason of [
  "owner",
  "private",
  "model",
  "revocation",
  "tree",
  "shutdown",
  "replace",
  "destination",
  "trust",
]) {
  test("rechecks the grant after " + reason, async (t) => {
    const { root, file, child } = await setup(t);
    const m = await root.read(file);
    assert.match(dump(await root.show([m])), /blue room/);
    if (reason === "owner") root.revoke();
    if (reason === "private") root.disable();
    if (reason === "model") await root.emit("model_select");
    if (reason === "revocation")
      await root.commands.get("bookie-context").handler("off", root.ctx);
    if (reason === "tree") await root.emit("session_tree");
    if (reason === "shutdown") await root.emit("session_shutdown");
    if (reason === "replace") {
      await rename(child, child + "-old");
      await mkdir(child);
    }
    if (reason === "destination")
      root.ctx.model.baseUrl = "https://other.invalid/";
    if (reason === "trust") root.ctx.isProjectTrusted = () => false;
    assert.doesNotMatch(dump(await root.show([m])), /blue room/);
  });
}
test("a link does not select memory", async (t) => {
  const { root, child, parent } = await setup(t);
  await symlink(child, join(parent, "alias"), "junction");
  const m = await root.read("alias/src/work.md");
  assert.deepEqual(await root.show([m]), [m]);
  assert.equal(root.requests.length, 0);
});

test("an approved live save prompts one fresh lookup during the next parent search and never copies a note", async (t) => {
  const { root, file, child, seed } = await setup(t);
  const search = async (id, args = { query: "Lantern" }) => {
    await root.begin();
    await root.emit("tool_execution_start", {
      toolName: "bookie_search",
      toolCallId: id,
      args,
    });
    await root.emit("tool_execution_end", {
      toolName: "bookie_search",
      toolCallId: id,
      isError: false,
    });
    return dump(
      await root.show([
        {
          role: "toolResult",
          toolName: "bookie_search",
          toolCallId: id,
          isError: false,
          content: [],
        },
      ]),
    );
  };
  root.setHint("a".repeat(64));
  assert.doesNotMatch(await search("none"), /blue room/);
  const read = await root.read(file, "r");
  assert.match(dump(await root.show([read])), /blue room/);
  assert.doesNotMatch(await search("same"), /blue room/);
  await seed(
    child,
    "New Lantern outcome",
    "The revised Lantern date is Monday.",
  );
  root.setHint("b".repeat(64));
  assert.doesNotMatch(await search("other", { vault: "elsewhere" }), /Monday/);
  assert.match(await search("new"), /Monday/);
  assert.doesNotMatch(await search("again"), /Monday/);
  assert.equal(root.requests.length, 1);
  assert.doesNotMatch(
    dump(await root.call("bookie_search", { query: "Lantern" })),
    /Monday/,
  );
});

test("revoke in the middle of terminal selection and clear pending reads", async (t) => {
  const { root, file } = await setup(t);
  root.ctx.ui.select = async (_, items) => {
    await root.emit("session_tree");
    return items[1];
  };
  const m = await root.read(file);
  assert.deepEqual(await root.show([m]), [m]);
});

test("file and result identity must agree and the transcript remains unmodified", async (t) => {
  const { root, file } = await setup(t);
  const read = await root.read(file);
  const changed = { ...read, toolName: "grep" };
  assert.deepEqual(await root.show([changed]), [changed]);
  assert.equal(root.requests.length, 0);
});

test("source eligibility is checked before excerpt selection, no seed for an unknown folder", async (t) => {
  const { root, ledger, file, source } = await setup(t);
  const doc = join(ledger, "vault", source);
  const raw = await readFile(doc, "utf8");
  const hidden = raw.replace("sensitivity: internal", "sensitivity: private");
  assert.notEqual(hidden, raw);
  await writeFile(doc, hidden);
  const read = await root.read(file);
  assert.deepEqual(await root.show([read]), [read]);
  assert.doesNotMatch(dump(root.notes), /blue room/);
});

test("a changed child control file withdraws content on the next model request", async (t) => {
  const { root, file, ledger } = await setup(t);
  const read = await root.read(file);
  assert.match(dump(await root.show([read])), /blue room/);
  const { RECALL_STATE_FILE } = await import("pi-bookie-core");
  await rename(
    join(ledger, "vault", RECALL_STATE_FILE),
    join(ledger, "withdrawn"),
  );
  assert.doesNotMatch(dump(await root.show([read])), /blue room/);
});
test("where Director leads, it tells the user that nothing came from the subproject", async (t) => {
  for (const [change, text] of [
    [
      (raw) => raw.replace("sensitivity: internal", "sensitivity: private"),
      /no eligible excerpts/u,
    ],
    [() => "broken", /kept subproject history separate/u],
  ]) {
    const { root, ledger, file, source } = await setup(t);
    const doc = join(ledger, "vault", source);
    await writeFile(doc, change(await readFile(doc, "utf8")));
    const { said, ask } = directorAnswer();
    root.events.on("principal:director:v1", ask);
    const read = await root.read(file);
    assert.deepEqual(await root.show([read]), [read]);
    assert.deepEqual(root.notes, []);
    assert.equal(said.length, 1);
    assert.match(said[0][0], text);
  }
});
test("no session text remains appended after the agent ends", async (t) => {
  const { root, file } = await setup(t);
  const read = await root.read(file);
  assert.match(dump(await root.show([read])), /blue room/);
  await root.emit("agent_end", { messages: [] });
  assert.deepEqual(await root.show([read]), [read]);
});

test("an enclosing step is discoverable only by an interactive choice and rechecked on use", async (t) => {
  const { root, child, parent, fingerprint } = await setup(t);
  let ref, scope;
  root.events.on("principal:work-root:v1", (req) => req.allow());
  root.events.on("principal:work-consumer:v1", (req) =>
    req.accept((s, r) => {
      scope = s;
      ref = r;
      return { id: "w-" + r.note, state: "ready", version: 1 };
    }),
  );
  await root.call("bookie_remember", {
    title: "Private sample",
    summary: "Local project",
    nextAction: "Check the sample.",
  });
  assert.ok(ref);
  const h = host(child);
  h.events.on("principal:work-root:v1", (req) => req.allow());
  await h.emit("session_start");
  t.after(() => h.emit("session_shutdown"));
  await h.begin("Continue");
  let pending;
  h.events.emit("principal:bookie-work:v1", {
    version: 1,
    ctx: h.ctx,
    reply: (r) => (pending = r),
  });
  const local = await pending;
  const before = await fingerprint();
  assert.notEqual(local.scope, scope);
  const inspect = (other, folder) => {
    assert.equal(folder, parent);
    assert.equal(other, scope);
    return [{ ref, version: 1 }];
  };
  h.choose(0);
  assert.equal(await local.enclosing(inspect), null);
  assert.equal(h.requests.length, 1);
  assert.ok(h.requests[0][0].includes("subject"));
  h.choose(1);
  const chosen = await local.enclosing(inspect);
  assert.equal(chosen.scope, scope);
  assert.equal((await chosen.resolve(ref)).title, "Private sample");
  await assert.rejects(chosen.resolve({ ...ref, note: "b".repeat(32) }));
  assert.equal(await fingerprint(), before);
  h.disable();
  await assert.rejects(chosen.check());
  await assert.rejects(chosen.resolve(ref));
});
test("enclosing choices stop at the nearest binding and terminate on changed destination", async (t) => {
  const { child } = await setup(t);
  const h = host(join(child, "src"));
  h.events.on("principal:work-root:v1", (req) => req.allow());
  await h.emit("session_start");
  t.after(() => h.emit("session_shutdown"));
  await h.begin("Continue");
  let pending;
  h.events.emit("principal:bookie-work:v1", {
    version: 1,
    ctx: h.ctx,
    reply: (r) => (pending = r),
  });
  const local = await pending;
  let found;
  await local.enclosing((_, folder) => {
    found = folder;
    return [];
  });
  assert.equal(found, child);
  assert.equal(h.requests.length, 0);
  await h.emit("model_select");
  await assert.rejects(local.enclosing(() => []));
});

test("a scoped activity change withdraws stale progress and refreshes once on a later search", async (t) => {
  const { root, file } = await setup(t);
  let state = "ready",
    calls = 0;
  root.events.on("principal:child-progress:v1", ({ refs, reply }) => {
    assert.equal(refs.length, 1);
    assert.match(refs[0].note, /^[0-9a-f]{32}$/);
    calls++;
    reply({
      rows: [{ state, version: 1, command: "privateMarker" }],
      mark: (state === "ready" ? "a" : "b").repeat(64),
    });
  });
  const excerpt = (messages) =>
    messages.find((m) => m.customType === "bookie-subproject-v1")?.content ??
    "";
  const read = await root.read(file);
  assert.match(excerpt(await root.show([read])), /"state":"ready"/);
  state = "unresolved";
  assert.deepEqual(await root.show([read]), [read]);
  const search = async (id) => {
    await root.begin();
    const req = { toolName: "bookie_search", toolCallId: id };
    await root.emit("tool_execution_start", {
      ...req,
      args: { query: "Lantern" },
    });
    await root.emit("tool_execution_end", { ...req, isError: false });
    return excerpt(
      await root.show([
        { role: "toolResult", ...req, isError: false, content: [] },
      ]),
    );
  };
  const held = await search("held");
  assert.match(held, /"state":"unresolved"/);
  assert.doesNotMatch(held, /privateMarker/);
  assert.doesNotMatch(await search("repeat"), /blue room/);
  state = "ready";
  assert.match(await search("cleared"), /"state":"ready"/);
  assert.equal(root.requests.length, 1);
  const count = calls;
  root.revoke();
  state = "unresolved";
  assert.doesNotMatch(await search("closed"), /blue room|unresolved/);
  assert.equal(calls, count);
});
