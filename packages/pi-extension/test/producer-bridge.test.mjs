import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  inspectConcept,
  producerReferenceId,
  RECALL_STATE_FILE,
  readRecallState,
} from "pi-bookie-core";
import registerBookie from "../dist/index.js";
import { directorAnswer, labelFixture } from "./disclosure-fixture.mjs";
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "bookie-producer-")),
    vault = join(dir, "vault");
  const previousProfile = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(dir, "profile");
  t.after(() => {
    if (previousProfile === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousProfile;
  });
  await cp(
    resolve(import.meta.dirname, "../../../fixtures/valid-vault"),
    vault,
    { recursive: true },
  );
  await labelFixture(vault);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const commands = new Map(),
    handlers = new Map(),
    events = new Map(),
    notices = [],
    requests = [];
  const pi = {
    registerTool() {},
    registerCommand: (n, c) => commands.set(n, c),
    on: (n, f) => handlers.set(n, [...(handlers.get(n) || []), f]),
    events: {
      on: (n, f) => {
        events.set(n, f);
        return () => events.delete(n);
      },
      emit: (n, r) => events.get(n)?.(r),
    },
  };
  registerBookie(pi);
  const owner = { sessionId: "owner", cwd: dir };
  const ctx = {
    cwd: dir,
    hasUI: true,
    isProjectTrusted: () => true,
    sessionManager: { getSessionId: () => owner.sessionId },
    ui: { notify: (m) => notices.push(m), confirm: async () => true },
  };
  for (const handler of handlers.get("session_start")) await handler({}, ctx);
  const reference = (id) => ({
    version: 1,
    producer: "pi-daddy",
    owner,
    operationId: `role:${id}`,
    executionId: `exec:${id}`,
    manifest: {
      path: `/private/producer/${id}/result.json`,
      sha256: "a".repeat(64),
      bytes: 128,
    },
  });
  let fail = false;
  /** What Daddy says of its list; a test changes it. */
  const page = { uncertain: 1, issues: 0 };
  const refs = [reference("one"), reference("two")];
  events.set("pi-daddy:operation-artifacts:v1", (r) => {
    requests.push(r);
    const base = {
      version: 1,
      requestId: r.requestId,
      sessionId: r.sessionId,
      cwd: r.cwd,
    };
    if (r.action === "list")
      r.reply({
        ...base,
        ok: true,
        producerInstance: "b".repeat(64),
        references: refs,
        scanned: 3,
        ...page,
        complete: true,
      });
    else
      r.reply({
        ...base,
        ok: !(fail && r.reference.operationId === "role:two"),
        producerInstance: "b".repeat(64),
        final: { text: "PRIVATE FINAL MUST NOT BE SAVED" },
      });
  });
  const inputs = [vault, "/projects/fixture/project.md"];
  await commands.get("bookie-capture").handler("", {
    ...ctx,
    ui: {
      ...ctx.ui,
      input: async () => inputs.shift(),
      select: async (title) =>
        title === "Bookie capture content"
          ? "Producer reference metadata"
          : "public",
    },
  });
  return {
    vault,
    commands,
    ctx,
    events,
    notices,
    requests,
    page,
    setFail: (v) => (fail = v),
    sync: () => commands.get("bookie-capture").handler("sync", ctx),
  };
}
test("metadata sync is idempotent, labels references and never retains producer output", async (t) => {
  const f = await setup(t);
  await f.sync();
  await f.sync();
  const state = await readRecallState(f.vault);
  assert.equal(state.ok, true);
  assert.equal(state.state.registrations.length, 2);
  assert.ok(state.state.registrations.every((r) => r.sensitivity === "public"));
  assert.ok(!JSON.stringify(state).includes("PRIVATE FINAL"));
  assert.ok(f.requests.every((r) => ["list", "read"].includes(r.action)));
  assert.match(f.notices.at(-1), /0 registered, 2 reused/);
});
test("enabling review sync catches up missed references without dispatch or a manual first scan", async (t) => {
  const f = await setup(t);
  f.events.get("bookie:review-sync-settings:v1")({ action: "changed" });
  await f.sync(); // queued after automatic registration; both use the same vault
  assert.match(f.notices.at(-2), /2 registered, 0 reused/);
  assert.match(f.notices.at(-1), /0 registered, 2 reused/);
  assert.equal((await readRecallState(f.vault)).state.registrations.length, 2);
  assert.ok(f.requests.every((r) => ["list", "read"].includes(r.action)));
});
/** The automatic sync, and what it said. The manual one behind it tells when it is over. */
async function automatic(f) {
  f.notices.length = 0;
  f.events.get("bookie:review-sync-settings:v1")({ action: "changed" });
  await f.sync().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 50));
  return f.notices.filter((line) => !/^Bookie producer sync/u.test(line));
}
function director(f, leads, tell) {
  const { said, ask } = directorAnswer({ leads, ...(tell ? { tell } : {}) });
  f.events.set("principal:director:v1", ask);
  return said;
}
test("the automatic sync speaks of new results and of what is missing, and says nothing when there was nothing new", async (t) => {
  const f = await setup(t);
  assert.match((await automatic(f)).join(), /complete: 2 registered/u);
  assert.deepEqual(await automatic(f), []);
  f.page.issues = 1;
  assert.match((await automatic(f)).join(), /partial: .* 1 unavailable/u);
  f.page.issues = 0;
  await f.sync();
  assert.match(f.notices.at(-1), /0 registered, 2 reused/u, "asked for");
});
test("when Director leads the window, the automatic sync works without a word", async (t) => {
  const f = await setup(t);
  const said = director(f, () => true);
  assert.deepEqual(await automatic(f), []);
  assert.equal((await readRecallState(f.vault)).state.registrations.length, 2);
  f.page.issues = 1;
  assert.deepEqual(await automatic(f), []);
  f.setFail(true);
  assert.deepEqual(await automatic(f), [], "Daddy answers next time");
  assert.deepEqual(await automatic(f), [], "or later");
  assert.deepEqual(said, [], "nor through Director");
  f.setFail(false);
  f.page.issues = "damaged";
  // Director stays out of this window, or its answer fails: Bookie speaks for itself again.
  for (const leads of [
    () => false,
    () => {
      throw Error("broken");
    },
  ]) {
    const said = director(f, leads);
    assert.match((await automatic(f)).join(), /could not finish/u);
    assert.deepEqual(said, []);
  }
});
test("beside Director a list that is damaged is told once, and by Director, for it does not get better by itself", async (t) => {
  const f = await setup(t);
  const said = director(f, () => true);
  writeFileSync(join(f.vault, RECALL_STATE_FILE), "{ this is no list");
  assert.deepEqual(await automatic(f), []);
  assert.deepEqual(await automatic(f), []);
  assert.equal(said.length, 1);
  assert.match(said[0][0], /could not finish automatic review sync/u);
  assert.equal(said[0][1], "warning");
});
test("what Director does not take over, Bookie says itself, once", async (t) => {
  for (const tell of [
    () => false,
    () => {
      throw Error("broken");
    },
    "an earlier Director",
  ]) {
    const f = await setup(t);
    director(f, () => true, tell);
    writeFileSync(join(f.vault, RECALL_STATE_FILE), "{ this is no list");
    const lines = await automatic(f);
    assert.equal(lines.length, 1, lines.join());
    assert.match(lines[0], /could not finish/u);
    assert.deepEqual(await automatic(f), []);
  }
});
test("a result that could not be linked while the sync was switched off goes through Director too", async (t) => {
  const f = await setup(t);
  const profile = process.env.PI_CODING_AGENT_DIR;
  const daddy = "pi-daddy:operation-artifacts:v1";
  const answer = f.events.get(daddy);
  const settings = (autoSyncReviews) => {
    mkdirSync(profile, { recursive: true });
    writeFileSync(
      join(profile, "ecosystem.json"),
      JSON.stringify({ bookie: { autoSyncReviews } }),
    );
  };
  const hint = async () => {
    settings(true);
    f.notices.length = 0;
    f.events.set(daddy, (r) => {
      settings(false);
      answer({ ...r, reply: (v) => r.reply({ ...v, ok: false }) });
    });
    f.events.get("pi-daddy:operation-artifact-ready:v1")({
      version: 1,
      reference: {
        owner: { sessionId: "owner", cwd: f.ctx.cwd },
        operationId: "role:one",
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    return f.notices.join();
  };
  assert.match(await hint(), /reference capture incomplete/u);
  const said = director(f, () => true);
  assert.equal(await hint(), "");
  assert.match(said.join(), /reference capture incomplete/u);
});
test("failed mid-page registration retries from a fresh scan without skipping the missing record", async (t) => {
  const f = await setup(t);
  f.setFail(true);
  await assert.rejects(f.sync(), /registration refused/);
  assert.equal((await readRecallState(f.vault)).state.registrations.length, 1);
  f.setFail(false);
  await f.sync();
  assert.equal((await readRecallState(f.vault)).state.registrations.length, 2);
  assert.ok(
    f.requests
      .filter((r) => r.action === "list")
      .every((r) => r.cursor === undefined),
  );
});
test("what passes by itself gets a second try before the user hears of it", async (t) => {
  const daddy = "pi-daddy:operation-artifacts:v1";
  const late = (f) => f.setFail(true);
  /** Another window writes into the list while Bookie asks Daddy for a result. */
  const changed = (f) => {
    const answer = f.events.get(daddy),
      list = join(f.vault, RECALL_STATE_FILE);
    f.events.set(daddy, (r) => {
      if (r.action === "read") {
        const state = JSON.parse(readFileSync(list, "utf8"));
        state.sequence++;
        state.previousRevision = "sha256:" + "c".repeat(64);
        writeFileSync(list, JSON.stringify(state) + "\n");
      }
      answer(r);
    });
    f.setFail = () => f.events.set(daddy, answer);
  };
  for (const trouble of [late, changed]) {
    const f = await setup(t);
    trouble(f);
    assert.deepEqual(await automatic(f), []);
    f.setFail(false);
    const asked = Date.now();
    while (!f.notices.length && Date.now() < asked + 25_000)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.match(f.notices.join(), /automatic review sync complete/u);
    trouble(f);
    assert.match((await automatic(f)).join(), /could not finish/u, "only one");
  }
});
/** 1024 results of earlier work. `fill` puts them into the list, and `name` lets a note name them all. */
async function earlierResults(f) {
  await f.sync();
  const { state } = await readRecallState(f.vault);
  const project = await inspectConcept(f.vault, {
    path: "/projects/fixture/project.md",
  });
  assert.equal(project.ok, true);
  const [first] = state.registrations;
  const registrations = Array.from({ length: 1024 }, (_, n) => {
    const record = { ...first.record, operationId: "role:earlier-" + n };
    return { ...first, id: producerReferenceId(record), record };
  });
  const fill = () =>
    writeFile(
      join(f.vault, RECALL_STATE_FILE),
      JSON.stringify({ ...state, registrations }) + "\n",
    );
  const name = async () => {
    const task = join(f.vault, "projects/fixture/tasks/task.md");
    await writeFile(
      task,
      `${await readFile(task, "utf8")}\n${registrations.map(({ id }) => id).join("\n")}\n`,
    );
  };
  return { fill, name };
}
test("after 1024 results the next one is still registered; only when notes name them all does Bookie say so, once", async (t) => {
  const f = await setup(t);
  const { fill, name } = await earlierResults(f);
  await fill();
  await f.sync();
  assert.match(f.notices.at(-1), /2 registered, 0 reused/);
  await name();
  await fill();
  await assert.rejects(f.sync(), /1024 links .* new notes cannot link/u);
  f.notices.length = 0;
  const settings = f.events.get("bookie:review-sync-settings:v1");
  for (let n = 0; n < 2; n++) {
    settings({ action: "changed" });
    await f.sync().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(f.notices.length, 1, f.notices.join("\n"));
  assert.match(f.notices[0], /1024 links .* new notes cannot link/u);
});
test("new notes cannot link to new results: Director tells the user when it leads, once", async (t) => {
  const f = await setup(t);
  const { fill, name } = await earlierResults(f);
  await name();
  await fill();
  const said = director(f, () => true);
  assert.deepEqual(await automatic(f), []);
  assert.deepEqual(await automatic(f), []);
  assert.equal(said.length, 1);
  assert.match(said[0][0], /1024 links .* new notes cannot/u);
  assert.equal(said[0][1], "warning");
});
test("absent optional producer leaves Bookie records intact and reports unavailable", async (t) => {
  const f = await setup(t);
  await f.sync();
  const before = await readRecallState(f.vault);
  f.events.delete("pi-daddy:operation-artifacts:v1");
  await assert.rejects(f.sync(), /unavailable/);
  assert.equal((await readRecallState(f.vault)).revision, before.revision);
});
