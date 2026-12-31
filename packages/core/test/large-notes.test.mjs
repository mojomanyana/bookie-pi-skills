// Long notes and big stores: what is written comes back whole, and nothing is left out without a word.
import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  containsDetectedSecret,
  amendConceptWithPolicy,
  createCheckpointWithPolicy,
  createConceptWithPolicy,
  inspectConcept,
  inspectConcepts,
  inspectRecallScope,
  MAX_CHECKPOINT_PREVIEW_BYTES,
  prepareCheckpoint,
  queryVaultFts,
  recallTimeline,
  recallVault,
  searchVault,
  suggestVault,
  validateVault,
} from "../dist/index.js";

const fixture = resolve(import.meta.dirname, "../../../fixtures/valid-vault");
const project = "/projects/fixture/project.md";
const sections = [
  "outcome",
  "changed-artifacts",
  "decisions",
  "evidence",
  "validation",
  "unresolved-work",
  "next-action",
];
const digits = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const uid = (n) => {
  let text = "";
  for (let rest = n, i = 0; i < 25; i++, rest = Math.floor(rest / 32))
    text = digits[rest % 32] + text;
  return "ACT-0" + text;
};
/** Lines as in a real log, so that no two parts are the same. */
const log = (characters) => {
  let text = "";
  for (let i = 0; text.length < characters; i++)
    text += `| ${i} | Straße ${i % 97} | step ${i} took ${i % 13} s |\n`;
  return text.slice(0, characters).trimEnd();
};

async function vaultFor(t) {
  const parent = await mkdtemp(join(tmpdir(), "bookie-large-"));
  const root = join(parent, "vault");
  await cp(fixture, root, { recursive: true });
  t.after(() => rm(parent, { recursive: true, force: true }));
  return { parent, root };
}
const frontmatter = (n, title = `Note ${n}`) => ({
  type: "Activity",
  title,
  status: "stable",
  generated: { by: "human:test", at: "2026-09-14T12:00:00Z" },
  bookie: {
    profile: "1.0",
    uid: uid(n),
    project,
    occurred_at: "2026-09-14T12:00:00Z",
    sensitivity: "internal",
  },
});
const checkpoint = (n, outcome, extra = []) => ({
  path: `projects/fixture/activities/large-${n}.md`,
  frontmatter: frontmatter(n),
  fragments: [
    ...sections.map((section) => ({
      section,
      sensitivity: "internal",
      text: section === "outcome" ? outcome : "Nothing.",
    })),
    ...extra,
  ],
});
async function save(root, request) {
  const prepared = await prepareCheckpoint(root, request);
  assert.equal(prepared.ok, true, prepared.reason);
  const saved = await createCheckpointWithPolicy(prepared.publication);
  assert.equal(saved.ok, true, JSON.stringify(saved.diagnostics));
  return "/" + request.path;
}
/** Many small notes, written directly: saving each one the usual way would take minutes. */
async function notes(root, count, text = (n) => `Entry ${n}.`, from = 1) {
  const dir = join(root, "projects/fixture/activities");
  await mkdir(dir, { recursive: true });
  let batch = [];
  for (let n = from; n < from + count; n++) {
    batch.push(
      writeFile(
        join(dir, `many-${n}.md`),
        `---\n${JSON.stringify(frontmatter(n))}\n---\n# Outcome\n\n${text(n)}\n`,
      ),
    );
    if (batch.length === 200) await Promise.all(batch.splice(0));
  }
  await Promise.all(batch);
}
const internal = async (root) => {
  const manifest = join(root, "bookie.yaml");
  const text = await readFile(manifest, "utf8");
  if (!/- internal/u.test(text))
    await writeFile(
      manifest,
      text.replace("      - public\n", "      - public\n      - internal\n"),
    );
};

test("a note of 200,000 characters is saved and can be read back whole, in parts", async (t) => {
  const { root } = await vaultFor(t);
  await internal(root);
  const outcome = log(200_000);
  const path = await save(root, checkpoint(1, outcome));
  const whole = await inspectConcept(root, { path });
  assert.equal(whole.ok, true);
  assert.equal(whole.sourceTruncated, false);
  assert.ok(whole.sourceText.includes(outcome));

  let text = "",
    parts = 0;
  for (let offset = 0; offset !== undefined; parts++) {
    const part = await inspectConcept(
      root,
      { path },
      { maxContentBytes: 39_999, contentOffset: offset },
    );
    assert.equal(part.ok, true);
    assert.equal(part.contentOffset, offset);
    text += part.sourceText;
    offset = part.nextOffset;
    assert.equal(part.sourceTruncated, offset !== undefined);
  }
  assert.ok(parts > 5);
  assert.equal(text, whole.sourceText);

  // A number in the middle of a letter goes back to its beginning; one behind the end gives an empty part.
  const letter = Buffer.from(whole.sourceText).indexOf("ß");
  const inside = await inspectConcept(
    root,
    { path },
    { maxContentBytes: 5, contentOffset: letter + 1 },
  );
  assert.equal(inside.contentOffset, letter);
  assert.ok(inside.sourceText.startsWith("ße"));
  const behind = await inspectConcept(
    root,
    { path },
    { contentOffset: 9_000_000 },
  );
  assert.equal(behind.sourceText, "");
  assert.equal(behind.nextOffset, undefined);

  // The other tools that read the same files accept it as well.
  const valid = await validateVault(root);
  assert.equal(valid.complete, true);
  assert.deepEqual(valid.diagnostics, []);
});

test("a checkpoint can have many pieces, and a text that is too long is refused with its size", async (t) => {
  const { root } = await vaultFor(t);
  await internal(root);
  assert.ok(MAX_CHECKPOINT_PREVIEW_BYTES >= 400_000);
  const pieces = Array.from({ length: 1_000 }, (_, n) => ({
    section: "decisions",
    sensitivity: "internal",
    text: `Decision ${n}.`,
  }));
  const many = await prepareCheckpoint(root, checkpoint(1, "Done.", pieces));
  assert.equal(many.ok, true, many.reason);
  assert.match(many.preview.bodyText, /Decision 999\./u);

  const refused = await prepareCheckpoint(root, checkpoint(2, log(420_000)));
  assert.equal(refused.reason, "bounds");
  assert.ok(refused.bytes > MAX_CHECKPOINT_PREVIEW_BYTES);
  // Also when the request alone is larger than any note file.
  const huge = await prepareCheckpoint(root, checkpoint(2, log(3_000_000)));
  assert.equal(huge.reason, "bounds");
  assert.ok(huge.bytes > 3_000_000);
});

test("a request that is too large for a file is refused because of its size, not because of a password", async (t) => {
  const { root } = await vaultFor(t);
  const bodyText = log(2_000_000);
  for (const result of [
    await createConceptWithPolicy(root, {
      path: "projects/fixture/tasks/large.md",
      frontmatter: { ...frontmatter(1), type: "Task" },
      bodyText,
    }),
    await amendConceptWithPolicy(root, {
      path: "projects/fixture/tasks/task.md",
      expectedSourceHash: "sha256:" + "0".repeat(64),
      edits: [],
      bodyText,
    }),
  ]) {
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.diagnostics.map(({ code }) => code),
      ["MUTATION-BOUNDS"],
    );
  }
});

test("a key at the very end of a long note, or across the border of two parts, is found", () => {
  const key = "ghp_" + "Ab1".repeat(12);
  const text = log(400_000);
  assert.equal(containsDetectedSecret(text), false);
  const began = performance.now();
  assert.equal(containsDetectedSecret(`${text}\nThe key is ${key}`), true);
  assert.equal(
    containsDetectedSecret(
      `${text.slice(0, 39_990)} ${key} ${text.slice(39_990)}`,
    ),
    true,
  );
  assert.ok(performance.now() - began < 5_000);
});

test("a store with more than 2,000 notes and more than 16 MiB still works", async (t) => {
  const { parent, root } = await vaultFor(t);
  await internal(root);
  const found = await inspectConcept(root, { path: project });
  assert.equal(found.ok, true);
  await notes(root, 2_050, (n) => `Entry ${n}. Harbour${n}x.`);
  const index = join(parent, "index.sqlite");
  for (const n of [1, 1_999, 2_000, 2_049, 2_050]) {
    const hits = await queryVaultFts(root, index, `harbour${n}x`, 3);
    assert.equal(hits[0]?.title, `Note ${n}`);
  }

  const long = log(1_000_000);
  await notes(root, 18, (n) => `Long entry ${n}.\n\n${long}`, 5_000);
  const scope = await inspectRecallScope(root, found.source);
  assert.equal(scope.ok, true, scope.reason);

  const timeline = await recallTimeline(
    root,
    { uid: uid(2_050) },
    { project, include: () => true },
  );
  assert.equal(timeline.status, "current");
});

test("the reminder index knows the last words of a long note, also in a file of more than 512 KiB", async (t) => {
  const { parent, root } = await vaultFor(t);
  await notes(
    root,
    1,
    () => `${log(200_000)}\n\nThe lighthouse keeper decides.`,
  );
  await notes(root, 1, () => `${log(700_000)}\n\nThe windmill stays.`, 2);
  const index = join(parent, "index.sqlite");
  const [first] = await queryVaultFts(root, index, "lighthouse keeper", 3);
  assert.equal(first?.title, "Note 1");
  assert.match(first.snippet, /lighthouse keeper/u);
  const [second] = await queryVaultFts(root, index, "windmill", 3);
  assert.equal(second?.title, "Note 2");
});

test("the reminder is quick among long logs that say its words in every line, and shows the place that fits best", async (t) => {
  const { parent, root } = await vaultFor(t);
  await notes(root, 4, (n) => {
    let text = "";
    for (let i = 0; text.length < 400_000; i++)
      text += `Line ${i}: the gate ${(n * 7 + i) % 991} stays shut at tide ${i % 97}.\n`;
    return `${text}The harbour master opens gate ${n} at tide 45.\n${text}`;
  });
  const index = join(parent, "index.sqlite");
  await queryVaultFts(root, index, "harbour", 3);
  const began = performance.now();
  const hits = await queryVaultFts(
    root,
    index,
    "Who opens a gate at tide 45?",
    3,
  );
  const took = performance.now() - began;
  assert.equal(hits.length, 3);
  for (const { title, snippet } of hits)
    assert.match(
      snippet,
      new RegExp(`^….*master opens gate ${title.slice(5)} at tide 45\\.`, "u"),
    );
  assert.ok(took < 3_000, `${took} ms`);
});

test("the index of version 4 stays as version 4 left it, so that going back does not make it slow", async (t) => {
  const { parent, root } = await vaultFor(t);
  await notes(
    root,
    1,
    () => `${log(100_000)}\n\nThe lighthouse keeper decides.`,
  );
  const index = join(parent, "index.sqlite");
  const { DatabaseSync } = await import("node:sqlite");
  const old = (use) => {
    const db = new DatabaseSync(index);
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  const path = "projects/fixture/activities/many-1.md";
  const { mtimeMs } = await stat(join(root, path));
  const indexed = (mtime) =>
    old((db) => {
      db.exec(`
      CREATE TABLE IF NOT EXISTS doc_meta (path TEXT PRIMARY KEY, mtime_ms INTEGER NOT NULL, sha256 TEXT NOT NULL, title TEXT NOT NULL, sensitivity TEXT NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS doc_fts USING fts5(path UNINDEXED, title, body, tokenize = 'porter unicode61');`);
      db.prepare(
        "INSERT INTO doc_meta VALUES (?, ?, 'x', 'Outcome', 'internal')",
      ).run(path, Math.floor(mtime));
      db.prepare("INSERT INTO doc_fts VALUES (?, 'Outcome', ?)").run(
        path,
        log(32_000),
      );
    });
  indexed(mtimeMs);
  const rows = () =>
    old((db) => [
      db.prepare("SELECT * FROM doc_meta").all(),
      db.prepare("SELECT * FROM doc_fts").all(),
    ]);
  const before = rows();
  // What version 4 did not know is found all the same, and with the right title.
  const [note] = await queryVaultFts(root, index, "lighthouse", 3);
  assert.equal(note?.title, "Note 1");
  assert.deepEqual(rows(), before);
  // The old text of a note that is changed or deleted does not stay there. Version 4 reads a changed one again.
  const file = join(root, path);
  await utimes(file, 1_000, 1_000);
  await queryVaultFts(root, index, "lighthouse", 3);
  assert.deepEqual(rows(), [[], []]);
  indexed(1_000_000);
  await rm(file);
  await queryVaultFts(root, index, "lighthouse", 3);
  assert.deepEqual(rows(), [[], []]);
});

test("the reminder looks at every word of a long message, wherever the question stands", async (t) => {
  const { parent, root } = await vaultFor(t);
  await notes(root, 40, (n) => `The pump ${n} of the harbour was cleaned.`);
  await notes(root, 1, () => "The lighthouse keeper decides.", 41);
  const index = join(parent, "index.sqlite");
  const question = "What did the lighthouse keeper decide?";
  for (const message of [
    `Good morning. We cleaned the pumps of the harbour again today, which took longer than planned. ${question}`,
    `${question}\n${log(60_000)}`,
    `${log(60_000)}\n${question}`,
  ]) {
    const [first] = await queryVaultFts(root, index, message, 3);
    assert.equal(first?.title, "Note 41", message.slice(0, 40));
  }
});

test("every hit of a search can be reached, page by page", async (t) => {
  const { root } = await vaultFor(t);
  await notes(root, 120, (n) => `Harbour entry ${n}.`);
  const include = (record) => record.type === "Activity";
  for (const [name, find] of [
    [
      "terms",
      (options) =>
        recallVault(root, { mode: "terms", query: "harbour" }, options),
    ],
    [
      "recent",
      (options) =>
        recallVault(
          root,
          { mode: "recent" },
          { ...options, currentOnly: true },
        ),
    ],
    [
      "candidates",
      (options) => suggestVault(root, { query: "harbour lamp" }, options),
    ],
    [
      "exact",
      (options) =>
        searchVault(
          root,
          {
            query: "Harbour",
            filters: { type: "Activity", project },
          },
          options,
        ),
    ],
  ]) {
    const paths = [];
    let total;
    for (let offset = 0; offset !== undefined;) {
      const page = await find({ maxResults: 50, offset, include });
      paths.push(...page.results.map((hit) => hit.source.path));
      total = page.matchedCount;
      const more = offset + page.results.length < page.matchedCount;
      assert.equal(page.resultsTruncated, more, name);
      offset = more ? offset + page.results.length : undefined;
    }
    assert.ok(total >= 120, name);
    assert.equal(paths.length, total, name);
    assert.equal(new Set(paths).size, total, name);
  }
});

test("a hit in a long note shows the place, and where to read on", async (t) => {
  const { root } = await vaultFor(t);
  const text =
    log(120_000) + "\nThe Größe of the heron is noted.\n" + log(50_000);
  await notes(root, 1, () => text);
  const { source } = (
    await recallVault(root, { mode: "terms", query: "heron" })
  ).results[0];
  const file = await readFile(join(root, source.path));
  for (const search of [
    (query) => recallVault(root, { mode: "terms", query }),
    (query) => suggestVault(root, { query: query + " nowhere" }),
    (query) => searchVault(root, { query }),
  ])
    for (const [query, shown] of [
      ["heron", "Größe of the heron is noted"],
      ["Straße 0", "| 0 | Straße 0 |"],
    ]) {
      const [hit] = (await search(query)).results;
      assert.ok(hit.excerpt.includes(shown), hit.excerpt);
      assert.ok(Buffer.byteLength(hit.excerpt) <= 1_024);
      assert.equal(hit.excerptTruncated, true);
      const at = hit.excerptOffset ?? file.indexOf("# Outcome");
      assert.equal(
        file.subarray(at, at + Buffer.byteLength(hit.excerpt)).toString(),
        hit.excerpt,
      );
      const read = await inspectConcept(
        root,
        { path: source.path },
        { contentOffset: at, maxContentBytes: 2_000 },
      );
      assert.ok(read.sourceText.includes(shown));
    }
});

test("a pasted paragraph can be searched for", async (t) => {
  const { root } = await vaultFor(t);
  const paragraph = Array.from({ length: 1_200 }, (_, n) => `word${n}`).join(
    " ",
  );
  assert.ok(paragraph.length > 8_000);
  await notes(root, 1, () => paragraph);
  const found = await recallVault(root, { mode: "terms", query: paragraph });
  assert.equal(found.matchedCount, 1);
});

test("several notes are read with one look at the store, or none when it cannot be read whole", async (t) => {
  const { root } = await vaultFor(t);
  await internal(root);
  await notes(root, 3, (n) => log(n * 50_000));
  const at = (n) => `/projects/fixture/activities/many-${n}.md`;
  await writeFile(join(root, at(2)), "No front matter.\n");
  const found = await inspectConcepts(
    root,
    new Set([at(1), at(2), at(3), at(4)]),
  );
  assert.deepEqual([...found.keys()].sort(), [at(1), at(2), at(3)]);
  for (const n of [1, 3])
    assert.deepEqual(
      found.get(at(n)),
      await inspectConcept(root, { path: at(n) }),
    );
  assert.equal(found.get(at(2)), undefined);
  assert.equal(
    await inspectConcepts(root, new Set([at(1)]), { maxConcepts: 1 }),
    undefined,
  );
});

test("a note with a long title takes part in the course of a fact over time", async (t) => {
  const { root } = await vaultFor(t);
  await internal(root);
  const request = checkpoint(1, "The port is 8080.");
  request.frontmatter.title = "Port of the server, ".repeat(40).trim();
  await save(root, request);
  const timeline = await recallTimeline(
    root,
    { uid: uid(1) },
    { project, include: () => true },
  );
  assert.equal(timeline.status, "current");
  assert.equal(timeline.item.title, request.frontmatter.title);
});
