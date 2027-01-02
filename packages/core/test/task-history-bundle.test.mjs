import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  openTaskHistory,
  exportTaskBundle,
  importTaskBundle,
  readImportedTaskBundle,
  exportHistoryArchive,
  importHistoryArchive,
  readImportedHistoryArchive,
  captureTaskFiles,
  assertTaskFileSet,
  publishTaskFiles,
} from "../dist/index.js";

const noChange = async () => {};
async function workspace(t, projectId) {
  const root = await mkdtemp(join(tmpdir(), "bookie-bundle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const vault = join(root, "vault");
  await mkdir(vault, { mode: 0o700 });
  const store = await openTaskHistory({
    vault,
    projectId,
    assertCurrent: noChange,
  });
  return { root, store };
}
function rehash(bundle) {
  const body = { ...bundle };
  delete body.bundleId;
  return {
    ...body,
    bundleId: createHash("sha256").update(JSON.stringify(body)).digest("hex"),
  };
}

test("a selected task travels with exact bytes, preserves limits, and cannot change the destination task", async (t) => {
  const a = await workspace(t, "PRJ-00000000000000000000000001");
  const b = await workspace(t, "PRJ-00000000000000000000000002");
  const unrelated = await a.store.selectNew("Other study");
  await a.store.append(unrelated, {
    version: 1,
    owner: "scout",
    kind: "research",
    operationId: "other-study",
    state: "recorded",
    label: "Unrelated finding",
  });
  const wanted = await a.store.selectNew("Design research");
  await a.store.append(wanted, {
    version: 1,
    owner: "scout",
    kind: "research",
    operationId: "study-1",
    state: "partial",
    label: "Interview recorded with unresolved questions",
  });
  await writeFile(join(a.root, "notes.txt"), "Original observation\n");
  const captured = await captureTaskFiles(
    a.root,
    ["notes.txt", "absent.txt"],
    noChange,
  );
  await a.store.capture(wanted, captured);
  await writeFile(join(a.root, "notes.txt"), "Later observation\n");
  await assert.rejects(exportTaskBundle(a.store, wanted), /pending/);
  await publishTaskFiles(a.store);
  const bundle = await exportTaskBundle(a.store, wanted);
  assert.equal(bundle.observations.length, 1);
  assert.equal(bundle.observations[0].event.state, "partial");
  assert.equal(
    Buffer.from(bundle.blobs[0].data, "base64").toString(),
    "Original observation\n",
  );
  assert.equal(
    bundle.checkpoints[0].manifest.entries.find((e) => e.path === "absent.txt")
      .status,
    "missing",
  );
  assert.equal(JSON.stringify(bundle).includes("Unrelated finding"), false);
  const other = await b.store.selectNew("Current local work");
  await writeFile(join(b.root, "notes.txt"), "User work\n");
  const first = await importTaskBundle(
    b.store,
    JSON.parse(JSON.stringify(bundle)),
  );
  assert.equal(first.duplicate, false);
  assert.equal((await importTaskBundle(b.store, bundle)).duplicate, true);
  assert.deepEqual(
    await readImportedTaskBundle(b.store, bundle.bundleId),
    bundle,
  );
  assert.deepEqual(await b.store.selected(), other);
  assert.equal(
    await readFile(join(b.root, "notes.txt"), "utf8"),
    "User work\n",
  );
  assert.equal((await b.store.project(other)).observations, 0);
  const tampered = structuredClone(bundle);
  tampered.blobs[0].data = Buffer.from("Altered observation\n").toString(
    "base64",
  );
  await assert.rejects(importTaskBundle(b.store, rehash(tampered)), /blob/);
  const conflicting = structuredClone(bundle);
  conflicting.observations[0].event.label = "Different claim";
  await assert.rejects(
    importTaskBundle(b.store, rehash(conflicting)),
    /different content/,
  );
  assert.deepEqual(
    await readImportedTaskBundle(b.store, bundle.bundleId),
    bundle,
  );
});

test("project export captures every local root and dependencies while a task bundle follows only descendants", async (t) => {
  const src = await workspace(t, "PRJ-00000000000000000000000001");
  const dst = await workspace(t, "PRJ-00000000000000000000000002");
  const unrelated = await src.store.selectNew("External preparation");
  const parent = await src.store.selectNew("Creative work");
  const child = await src.store.createChild(parent, "Editorial review");
  await src.store.addDependency(child, unrelated.taskId);
  await assert.rejects(src.store.addDependency(child, child.taskId));
  const selected = await src.store.selectExisting(parent.taskId);
  const empty = async () => ({ records: [], limited: false });
  const single = await exportHistoryArchive(src.store, selected, "task", empty);
  assert.equal(single.bundles.length, 1);
  assert.equal(single.bundles[0].subtasks[0].parentId, parent.taskId);
  assert.deepEqual(single.bundles[0].subtasks[0].prerequisites, [
    unrelated.taskId,
  ]);
  assert.equal(JSON.stringify(single).includes("External preparation"), false);
  const all = await exportHistoryArchive(src.store, selected, "project", empty);
  assert.equal(all.bundles.length, 2);
  assert.deepEqual(
    new Set(all.bundles.map((b) => b.taskId)),
    new Set([parent.taskId, unrelated.taskId]),
  );
  assert.deepEqual(await src.store.selected(), selected);
  const active = await dst.store.selectNew("Existing notes");
  const receipt = await importHistoryArchive(dst.store, all);
  assert.equal(receipt.duplicate, false);
  assert.equal((await importHistoryArchive(dst.store, all)).duplicate, true);
  assert.deepEqual(
    await readImportedHistoryArchive(dst.store, all.archiveId),
    all,
  );
  assert.deepEqual(await dst.store.selected(), active);
  const damaged = structuredClone(all);
  delete damaged.archiveId;
  damaged.bundles = damaged.bundles.filter(
    (b) => b.taskId !== unrelated.taskId,
  );
  await assert.rejects(
    importHistoryArchive(dst.store, {
      ...damaged,
      archiveId: createHash("sha256")
        .update(JSON.stringify(damaged))
        .digest("hex"),
    }),
    /prerequisite/,
  );
  const injected = structuredClone(all);
  injected.bundles[0].projectId = "PRJ-00000000000000000000000002";
  await assert.rejects(importHistoryArchive(dst.store, injected));
  assert.deepEqual(
    await readImportedHistoryArchive(dst.store, all.archiveId),
    all,
  );
});

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
/** A note as Bookie saves it. */
function note(number, text) {
  const sourceText = [
    "---",
    JSON.stringify({
      type: "Activity",
      title: `Note ${number}`,
      bookie: {
        profile: "1.0",
        uid: "ACT-0" + String(number).padStart(25, "0"),
        project: "/projects/workspace/project.md",
        sensitivity: "internal",
      },
    }),
    "---",
    "",
    text,
    "",
  ].join("\n");
  return {
    path: `/projects/workspace/activities/note-${number.toString(16).padStart(32, "0")}.md`,
    sourceHash: "sha256:" + sha256(sourceText),
    sourceText,
    tasks: [],
  };
}

/** Saves one more file, as an earlier version did that did not know this kind of key yet. */
async function captureAsBefore({ root, store }, task, name, text) {
  await writeFile(join(root, "a.txt"), "Harmless\n");
  await writeFile(join(root, name), "x");
  await store.capture(
    task,
    await captureTaskFiles(root, ["a.txt", name], noChange),
  );
  const db = new DatabaseSync(join(root, "task-history-v1.sqlite"));
  const old = sha256("x");
  db.prepare("UPDATE staging SET digest=?, bytes=? WHERE digest=?").run(
    sha256(text),
    Buffer.from(text),
    old,
  );
  db.prepare(
    "UPDATE checkpoints SET manifest=replace(replace(manifest,?,?),'\"size\":1}',?) WHERE object IS NULL",
  ).run(old, sha256(text), `"size":${text.length}}`);
  db.close();
  await publishTaskFiles(store);
}
/** The archive of a version that did not leave anything out. */
function complete(archive, text, extra = []) {
  const { archiveId, ...body } = structuredClone(archive);
  assert.match(archiveId, /^[0-9a-f]{64}$/);
  body.bundles = body.bundles.map((bundle) =>
    rehash({
      ...bundle,
      blobs: bundle.blobs.map((blob) =>
        blob.sha256 === sha256(text)
          ? { sha256: blob.sha256, data: Buffer.from(text).toString("base64") }
          : blob,
      ),
    }),
  );
  body.memory.records.push(...extra);
  return { ...body, archiveId: sha256(JSON.stringify(body)) };
}

test("a file or a note that looks like a key only now is left out, and the rest of the archive travels", async (t) => {
  const from = await workspace(t, "PRJ-00000000000000000000000001");
  const to = await workspace(t, "PRJ-00000000000000000000000002");
  const secret = "DB_PASSWORD=pineapple\n";
  const task = await from.store.selectNew("Login work");
  await captureAsBefore(from, task, "setup.txt", secret);
  const left = { sha256: sha256(secret), withheld: true };
  const kept = {
    sha256: sha256("Harmless\n"),
    data: Buffer.from("Harmless\n").toString("base64"),
  };
  const texts = (bundle) =>
    [...bundle.blobs].sort((a) => ("withheld" in a ? 1 : -1));

  // Export: the list of files still names it, with its size and digest.
  const single = await exportTaskBundle(from.store, task);
  assert.deepEqual(texts(single), [kept, left]);
  assert.deepEqual(
    single.checkpoints[0].manifest.entries.map((e) => [e.path, e.status]),
    [
      ["a.txt", "file"],
      ["setup.txt", "file"],
    ],
  );
  const plain = note(1, "Berth 1.");
  const all = await exportHistoryArchive(from.store, task, "project", () => ({
    records: [plain, note(2, secret)],
    limited: false,
  }));
  assert.deepEqual(texts(all.bundles[0]), [kept, left]);
  assert.deepEqual(all.memory, { records: [plain], limited: true });

  // Import: the archive of the earlier version holds the text; it is not kept here.
  const old = complete(all, secret, [note(2, secret)]);
  const receipt = await importHistoryArchive(to.store, old);
  assert.equal(receipt.duplicate, false);
  assert.deepEqual(receipt.leftOut, { files: 1, notes: 1 });
  assert.equal((await importHistoryArchive(to.store, old)).duplicate, true);
  const saved = await to.store.readImport(receipt.bundleId);
  assert.equal(saved.includes("pineapple"), false);
  assert.equal(saved.includes(Buffer.from(secret).toString("base64")), false);
  const read = await readImportedHistoryArchive(to.store, receipt.bundleId);
  assert.deepEqual(read, all);
  const oldBundle = old.bundles[0];
  const second = await importTaskBundle(to.store, oldBundle);
  assert.deepEqual(second.leftOut, { files: 1, notes: 0 });
  assert.deepEqual(
    await readImportedTaskBundle(to.store, second.bundleId),
    single,
  );

  // Reading what the earlier version imported, and importing the same work again.
  const before = await workspace(t, "PRJ-00000000000000000000000002");
  const facts = [oldBundle.checkpoints[0]].map((row) => ({
    taskId: oldBundle.taskId,
    id: row.checkpointId,
    digest: sha256(JSON.stringify(row)),
  }));
  for (const [id, archive] of [
    [old.archiveId, old],
    [oldBundle.bundleId, oldBundle],
  ])
    await before.store.retainImport(
      old.projectId,
      oldBundle.taskId,
      id,
      JSON.stringify(archive),
      facts,
    );
  assert.deepEqual(
    await readImportedHistoryArchive(before.store, old.archiveId),
    all,
  );
  assert.deepEqual(
    await readImportedTaskBundle(before.store, oldBundle.bundleId),
    single,
  );
  await importHistoryArchive(before.store, old);
  await importHistoryArchive(before.store, all);

  // A text that is missing without a word is still a damaged archive.
  await assert.rejects(
    importTaskBundle(to.store, rehash({ ...single, blobs: [kept] })),
    /missing/,
  );
});

test("years of work fit one archive: many tasks, events, file versions and long notes", async (t) => {
  const from = await workspace(t, "PRJ-00000000000000000000000001");
  const to = await workspace(t, "PRJ-00000000000000000000000002");
  const main = await from.store.selectNew("Years of work");
  await writeFile(join(from.root, "notes.txt"), "The first version\n");
  await from.store.capture(
    main,
    await captureTaskFiles(from.root, ["notes.txt"], noChange),
  );
  await publishTaskFiles(from.store);
  // The rest is written directly: one step of the store for each would take minutes.
  const db = new DatabaseSync(join(from.root, "task-history-v1.sqlite"));
  db.exec("BEGIN");
  const task = db.prepare("INSERT INTO tasks(id,title) VALUES(?,?)");
  for (let n = 0; n < 300; n++) task.run(randomUUID(), `Task ${n}`);
  const event = db.prepare(
    "INSERT INTO observations(id,task,instant,payload) VALUES(?,?,?,?)",
  );
  for (let n = 0; n < 12_000; n++) {
    const work = {
      version: 1,
      owner: "scout",
      operationId: `study-${n}`,
      kind: "research",
      state: "recorded",
      label: `Finding ${n}`,
    };
    event.run(
      sha256(
        JSON.stringify([
          main.taskId,
          work.owner,
          work.operationId,
          work.kind,
          work.state,
        ]),
      ),
      main.taskId,
      new Date(1_750_000_000_000 + n * 1_000).toISOString(),
      JSON.stringify(work),
    );
  }
  const saved = db.prepare("SELECT * FROM checkpoints").get();
  const version = db.prepare(
    "INSERT INTO checkpoints(id,task,instant,manifest,boundary,object) VALUES(?,?,?,?,?,?)",
  );
  for (let n = 0; n < 1_500; n++)
    version.run(
      randomUUID(),
      main.taskId,
      saved.instant,
      saved.manifest,
      saved.boundary,
      saved.object,
    );
  const records = Array.from({ length: 1_200 }, (_, n) =>
    note(
      n,
      n < 36
        ? `The gate at berth ${n} is shut. `.repeat(30_000)
        : `Berth ${n}.`,
    ),
  ).sort((a, b) => (a.path < b.path ? -1 : 1));
  const link = db.prepare(
    "INSERT INTO note_links(task,path,digest) VALUES(?,?,?)",
  );
  for (const { path, sourceHash } of records)
    link.run(main.taskId, path, sourceHash);
  db.exec("COMMIT");
  db.close();

  const archive = await exportHistoryArchive(
    from.store,
    main,
    "project",
    async (links) => {
      assert.equal(links.length, 1_200);
      return { records, limited: false };
    },
  );
  assert.equal(archive.bundles.length, 301);
  const years = archive.bundles.find((b) => b.taskId === main.taskId);
  assert.equal(years.observations.length, 12_000);
  assert.equal(years.checkpoints.length, 1_501);
  const receipt = await importHistoryArchive(
    to.store,
    JSON.parse(JSON.stringify(archive)),
  );
  assert.equal(receipt.duplicate, false);
  assert.deepEqual(receipt.leftOut, { files: 0, notes: 0 });
  const again = await readImportedHistoryArchive(to.store, archive.archiveId);
  assert.equal(again.memory.records.length, 1_200);
  assert.ok(Buffer.byteLength(JSON.stringify(again)) > 32 * 1024 * 1024);
  assert.deepEqual(again, archive);
});

test("the files of a task may be large together", async (t) => {
  const { root, store } = await workspace(t, "PRJ-00000000000000000000000001");
  const task = await store.selectNew("Large sources");
  const names = Array.from({ length: 20 }, (_, n) => `part-${n}.txt`).sort();
  for (const name of names)
    await writeFile(join(root, name), `${name} `.repeat(100_000).slice(0, 1e6));
  await store.capture(task, await captureTaskFiles(root, names, noChange));
  await publishTaskFiles(store);
  const bundle = await exportTaskBundle(store, task);
  assert.deepEqual(
    bundle.checkpoints[0].manifest.entries.map(({ path, size }) => [
      path,
      size,
    ]),
    names.map((name) => [name, 1e6]),
  );
  assert.equal(bundle.blobs.length, 20);
});

test("a list of too many files is refused with its length", () => {
  assert.throws(
    () => assertTaskFileSet(Array.from({ length: 40 }, (_, n) => `${n}.txt`)),
    /This list has 40 files.*at most 32.*auto-files/u,
  );
  assert.throws(() => assertTaskFileSet(["../outside.txt"]), /relative/u);
  assert.doesNotThrow(() => assertTaskFileSet(["src/a.ts"]));
});
