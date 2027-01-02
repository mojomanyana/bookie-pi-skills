import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendFile,
  cp,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import * as core from "../dist/index.js";

const date = (day) => "2026-05-" + String(day).padStart(2, "0") + "T12:00:00Z";
const uid = (n) => "ACT-" + String(n + 900).padStart(26, "0");
const directory = "/projects/fixture/activities/";
const project = "/projects/fixture/project.md";
async function kit(t) {
  const root = await mkdtemp(join(tmpdir(), "time-"));
  await cp(
    resolve(import.meta.dirname, "../../../fixtures/valid-vault"),
    root,
    { recursive: true },
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const template = JSON.parse(
    (await readFile(join(root, directory, "checkpoint.md"), "utf8")).split(
      "\n",
    )[1],
  );
  const denied = new Set();
  const options = {
    project,
    include: (r) =>
      !denied.has(r.uid) &&
      r.project === project &&
      r.sensitivity.value === "public",
  };
  const save = async (
    n,
    text,
    applied = 1,
    recorded = applied,
    refs = [],
    attrs = {},
  ) => {
    const meta = structuredClone(template);
    meta.title = text;
    meta.generated.at = date(recorded);
    Object.assign(meta.bookie, {
      uid: uid(n),
      occurred_at: date(applied),
      sensitivity: "public",
      ...attrs,
    });
    if (refs.length) meta.bookie.relations = refs;
    else delete meta.bookie.relations;
    const bytes =
      "---\n" + JSON.stringify(meta) + "\n---\n\n# Outcome\n\n" + text + "\n";
    const path = directory + "event-" + n + ".md";
    await writeFile(join(root, path), bytes);
    return {
      target: path,
      target_uid: uid(n),
      target_source_hash:
        "sha256:" + createHash("sha256").update(bytes).digest("hex"),
    };
  };
  const ask = (n, effective = 10, known = 10, extra = {}) =>
    core.recallTimeline(
      root,
      { uid: uid(n), effectiveAt: date(effective), knownAt: date(known) },
      { ...options, ...extra },
    );
  return { root, denied, options, save, ask };
}
const replaces = (target) => ({ kind: "supersedes", ...target });
const needs = (target, group) => ({
  kind: "depends_on",
  ...target,
  ...(group ? { alternative_group: group } : {}),
});
const absent = { status: "unavailable" };

test("a later correction can apply earlier without rewriting the earlier account", async (t) => {
  const { root, ask, save, denied } = await kit(t);
  const original = await save(1, "Blue paper");
  await save(2, "Green paper", 3, 6, [replaces(original)]);
  for (const [effective, known, title] of [
    [2, 8, "Blue paper"],
    [4, 5, "Blue paper"],
    [4, 6, "Green paper"],
    [3, 6, "Green paper"],
  ]) {
    const data = await ask(1, effective, known);
    assert.equal(data.status, "current");
    assert.equal(data.item.title, title);
    assert.equal(data.item.source.commit, null);
    assert.equal(data.item.untrusted, true);
    assert.match(data.item.source.sourceHash, /^sha256:[a-f0-9]{64}$/u);
  }
  assert.deepEqual(await ask(2, 4, 5), absent);
  denied.add(uid(2));
  assert.deepEqual(await ask(1), absent);
  assert.deepEqual(await ask(2), absent);
  denied.clear();
  await rename(join(root, original.target), join(root, directory, "moved.md"));
  assert.equal((await ask(1)).item.title, "Green paper");
  assert.equal((await ask(1, 2)).item.source.path, directory + "moved.md");
});

test("a revoked, replaced, edited or otherwise missing prerequisite cannot support a current answer", async (t) => {
  const { root, ask, save, denied } = await kit(t);
  const paper = await save(1, "Blue paper");
  const print = await save(2, "Blue order", 2, 2, [needs(paper)]);
  await save(3, "Ready for pickup", 3, 3, [needs(print)]);
  assert.equal((await ask(3)).status, "current");
  denied.add(uid(1));
  assert.deepEqual(await ask(3), absent);
  assert.deepEqual(await ask(3, 4, 4), absent);
  denied.clear();
  await save(4, "Green paper", 5, 6, [replaces(paper)]);
  assert.equal((await ask(3, 7, 5)).status, "current");
  assert.deepEqual(await ask(3), { status: "stale" });
  await appendFile(join(root, paper.target), "A change.\n");
  assert.notEqual((await ask(3, 4, 4)).status, "current");
  await rm(join(root, paper.target));
  assert.deepEqual(await ask(3), absent);
});
test("parallel corrections stay disputed and a context link never satisfies a mandatory requirement", async (t) => {
  const { ask, save, denied } = await kit(t);
  const first = await save(1, "Gate one");
  const second = await save(2, "Gate two", 3, 4, [replaces(first)]);
  await save(3, "Gate three", 3, 5, [replaces(first)]);
  assert.deepEqual(await ask(1), { status: "disputed" });
  assert.deepEqual(await ask(2), { status: "disputed" });
  assert.equal((await ask(1, 4, 4)).item.title, "Gate two");
  const hint = await save(4, "A hint");
  await save(5, "Route", 6, 6, [
    needs(second),
    { ...hint, kind: "relates_to" },
  ]);
  denied.add(uid(2));
  assert.deepEqual(await ask(5), absent);
});
test("only explicit alternatives allow a remaining independent source", async (t) => {
  const { ask, save, denied } = await kit(t);
  const a = await save(1, "Protected reason"),
    b = await save(2, "Other reason");
  await save(3, "A lamp", 2, 2, [needs(a, "supply"), needs(b, "supply")]);
  denied.add(uid(1));
  const result = await ask(3);
  assert.equal(result.status, "current");
  assert.doesNotMatch(JSON.stringify(result), /Protected reason|event-1\.md/u);
  assert.ok(!JSON.stringify(result).includes(uid(1)));
  denied.add(uid(2));
  assert.deepEqual(await ask(3), absent);
});
test("a correction cycle, duplicate identity, unpinned prerequisite or partial scan never certifies an answer", async (t) => {
  const { ask, save, root } = await kit(t);
  const a = await save(1, "First");
  const b = await save(2, "Second", 2, 2, [replaces(a)]);
  await save(1, "First", 1, 1, [replaces(b)]);
  assert.deepEqual(await ask(1), absent);
  await save(3, "Other", 4, 4, [
    { kind: "depends_on", target: a.target, target_uid: a.target_uid },
  ]);
  assert.notEqual((await ask(3)).status, "current");
  await save(4, "Note");
  assert.deepEqual(await ask(4, 5, 5, { maxConcepts: 1 }), absent);
  const path = join(root, directory, "event-4.md");
  await cp(path, join(root, directory, "clone.md"));
  assert.deepEqual(await ask(4), absent);
});
test("authority and calendar boundaries fail closed, and edits withdraw a previous observation", async (t) => {
  const { root, ask, save, options } = await kit(t);
  const item = await save(1, "A chair");
  assert.deepEqual(await ask(1, 3, 3, { include: undefined }), absent);
  assert.deepEqual(
    await ask(1, 3, 3, { project: "/different/project.md" }),
    absent,
  );
  for (const time of [
    "2026-02-30T00:00:00Z",
    "tomorrow",
    "2026-02-28",
    "9999-12-31T00:00:00Z",
  ])
    await assert.rejects(
      core.recallTimeline(root, { uid: uid(1), knownAt: time }, options),
    );
  await assert.rejects(ask(1, 5, 5, { signal: AbortSignal.abort() }));
  let recheck;
  const found = await ask(1, 5, 5, {
    onSource: (fn) => {
      recheck = fn;
    },
  });
  assert.equal(found.status, "current");
  assert.equal(await recheck(), true);
  await appendFile(join(root, item.target), "Update.\n");
  assert.equal(await recheck(), false);
});

test("withhold even a status when a stale or disputed record has another denied prerequisite", async (t) => {
  const { ask, save, denied } = await kit(t);
  const old = await save(1, "A plate");
  const secret = await save(2, "Restricted");
  await save(3, "The whole order", 2, 2, [needs(old), needs(secret)]);
  await save(4, "A cup", 3, 3, [replaces(old)]);
  assert.deepEqual(await ask(3), { status: "stale" });
  denied.add(uid(2));
  assert.deepEqual(await ask(3), absent);
  await save(5, "A bowl", 3, 3, [replaces(old)]);
  assert.deepEqual(await ask(3), absent);
  denied.clear();
  assert.deepEqual(await ask(3), { status: "disputed" });
  const root = await save(6, "Original");
  await save(7, "Replacement with protected dependency", 2, 2, [
    replaces(root),
    needs(secret),
  ]);
  await save(8, "Other replacement", 3, 3, [replaces(root)]);
  denied.add(uid(2));
  assert.deepEqual(await ask(6), absent);
  denied.clear();
  assert.deepEqual(await ask(6), { status: "disputed" });
});

test("a current observation expires when a scheduled correction becomes effective even without a file edit", async (t) => {
  const { save, root, options } = await kit(t);
  const original = await save(1, "Lamp");
  await save(2, "Lantern", 6, 4, [replaces(original)]);
  let recheck;
  const now = Date.now;
  try {
    Date.now = () => Date.parse(date(5));
    const result = await core.recallTimeline(
      root,
      { uid: uid(1) },
      {
        ...options,
        onSource: (f) => {
          recheck = f;
        },
      },
    );
    assert.equal(result.item.title, "Lamp");
    assert.equal(await recheck(), true);
    Date.now = () => Date.parse(date(6));
    assert.equal(await recheck(), false);
    assert.equal(
      (await core.recallTimeline(root, { uid: uid(1) }, options)).item.title,
      "Lantern",
    );
  } finally {
    Date.now = now;
  }
});

test("every authorized anchor in a long correction family resolves to the same decision", async (t) => {
  const { ask, save, denied } = await kit(t);
  let prev = await save(1, "Card 1");
  for (let i = 2; i <= 64; i++)
    prev = await save(i, "Card " + i, 1, 1, [replaces(prev)]);
  const initial = await ask(1);
  assert.equal(initial.status, "current");
  assert.equal(initial.item.title, "Card 64");
  for (const id of [32, 33, 64]) assert.deepEqual(await ask(id), initial);
  denied.add(uid(17));
  assert.deepEqual(await ask(64), absent);
  denied.clear();
  await save(65, "Card 65", 1, 1, [replaces(prev)]);
  for (const id of [1, 65]) {
    const result = await ask(id);
    assert.equal(result.item?.title, "Card 65");
  }
});

test("shared current prerequisites can reach the last correction without consuming the traversal allowance twice", async (t) => {
  const { ask, save, denied } = await kit(t);
  let latest = await save(1, "Leaf");
  for (let i = 2; i <= 24; i++)
    latest = await save(i, "Leaf " + i, 1, 1, [replaces(latest)]);
  const a = await save(25, "One", 2, 2, [needs(latest)]);
  const b = await save(26, "Two", 2, 2, [needs(latest)]);
  await save(27, "Decision", 3, 3, [needs(a), needs(b)]);
  const result = await ask(27);
  assert.equal(result.status, "current");
  assert.deepEqual(result.inputs.map((i) => i.uid).sort(), [
    uid(24),
    uid(25),
    uid(26),
  ]);
  await save(28, "Other version", 4, 4, [replaces(latest)]);
  assert.deepEqual(await ask(27), { status: "stale" });
  await save(29, "Disagreement", 4, 4, [replaces(latest)]);
  assert.deepEqual(await ask(27), { status: "disputed" });
  denied.add(uid(29));
  assert.deepEqual(await ask(27), absent);
});

test("a statement may rest on many others, or on a long chain of them", async (t) => {
  const { ask, save } = await kit(t);
  const readings = [];
  for (let i = 1; i <= 30; i++)
    readings.push(needs(await save(i, "Reading " + i)));
  await save(31, "Average", 2, 2, readings);
  const average = await ask(31);
  assert.equal(average.status, "current");
  assert.equal(average.inputs.length, 30);
  let step = await save(40, "Step 1");
  for (let i = 41; i <= 59; i++)
    step = await save(i, "Step " + (i - 39), 1, 1, [needs(step)]);
  assert.equal((await ask(59)).inputs?.length, 19);
});
