import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { queryVaultFts } from "../dist/index.js";

test("queryVaultFts indexes YAML and JSON frontmatter public/internal notes, excludes restricted/secret notes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bookie-fts-"));
  const dbPath = join(dir, "index.sqlite");
  try {
    writeFileSync(
      join(dir, "allowed.md"),
      "---\ntitle: Rate limiter eviction\nsensitivity: internal\n---\nEvict expired sliding window keys cleanly.\n",
    );
    writeFileSync(
      join(dir, "json-activity.md"),
      '---\n{"type":"Activity","title":"JSON checkpoint","bookie":{"profile":"1.0","sensitivity":"internal"}}\n---\nEvict expired sliding window keys from JSON concept.\n',
    );
    writeFileSync(
      join(dir, "restricted.md"),
      "---\ntitle: Restricted secret\nsensitivity: restricted\n---\nEvict expired sliding window keys restricted details.\n",
    );
    writeFileSync(
      join(dir, "secret.md"),
      "---\ntitle: Leaked key note\nsensitivity: public\n---\nEvict expired keys with token ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD.\n",
    );

    const hits = await queryVaultFts(
      dir,
      dbPath,
      "please fix the evict expired keys in our code",
      5,
    );
    assert.equal(hits.length, 2);
    assert.deepEqual(hits.map((h) => h.path).sort(), [
      "allowed.md",
      "json-activity.md",
    ]);

    rmSync(join(dir, "allowed.md"));
    rmSync(join(dir, "json-activity.md"));
    const afterDelete = await queryVaultFts(dir, dbPath, "evict expired", 5);
    assert.equal(afterDelete.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function vault(t) {
  const dir = mkdtempSync(join(tmpdir(), "bookie-fts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "index.sqlite");
  return {
    db,
    write(name, title, body, seconds, bookie = "") {
      const file = join(dir, name);
      writeFileSync(
        file,
        `---\ntitle: ${title}\nsensitivity: internal\n${bookie}---\n${body}\n`,
      );
      utimesSync(file, seconds, seconds);
    },
    find: (query, limit = 5) => queryVaultFts(dir, db, query, limit),
  };
}
const paths = (hits) => hits.map((hit) => hit.path).sort();

test("only a note named in replaces leaves the reminder; an equal title or a file time decides nothing", async (t) => {
  const { write, find } = vault(t);
  // A copy or a Git checkout gives any file any time.
  write("a.md", "Retry limit", "The retry limit is three.", 3000);
  write("b.md", "Retry limit", "The retry limit of uploads is two.", 1000);
  write("c.md", "retry limit", "The retry limit of logins is one.", 1000);
  assert.deepEqual(paths(await find("retry limit")), ["a.md", "b.md", "c.md"]);
  // The text of a note replaces nothing.
  write("d.md", "Notes", "The retry limit changed. Replaces /b.md", 4000);
  assert.equal((await find("retry limit")).length, 4);
  // A replaced note does not use up a place either.
  const replaces = "bookie:\n  replaces:\n    - /a.md\n";
  write("e.md", "Retry limit", "The retry limit is five.", 500, replaces);
  assert.deepEqual(paths(await find("retry limit")), [
    "b.md",
    "c.md",
    "d.md",
    "e.md",
  ]);
  assert.equal((await find("retry limit", 4)).length, 4);
});

test("titles are read as YAML", async (t) => {
  const { write, find } = vault(t);
  const titles = {
    "single.md": ["'Don''t retry: twice'", "Don't retry: twice"],
    "double.md": ['"Use \\"strict\\" mode"', 'Use "strict" mode'],
    "folded.md": [">-\n  A title\n  on two lines", "A title on two lines"],
    "plain.md": ["Rate limiter", "Rate limiter"],
  };
  for (const [name, [title]] of Object.entries(titles))
    write(name, title, "# Outcome\n\nolivine", 1000);
  const replaces = "bookie:\n  replaces: [/plain.md]\n";
  write("later.md", "Later", "olivine", 1000, replaces);
  const read = async () =>
    Object.fromEntries((await find("olivine")).map((x) => [x.path, x.title]));
  const expected = { "later.md": "Later" };
  for (const name of ["single.md", "double.md", "folded.md"])
    expected[name] = titles[name][1];
  assert.deepEqual(await read(), expected);
});

test("the index looks for the old text of a note only when there is one, because that reads all texts", async (t) => {
  const { db, write, find } = vault(t);
  let scans = 0;
  const { prepare } = DatabaseSync.prototype;
  t.after(() => {
    DatabaseSync.prototype.prepare = prepare;
  });
  DatabaseSync.prototype.prepare = function (sql) {
    const statement = prepare.call(this, sql);
    if (!/^DELETE FROM \w+_fts\b/u.test(sql)) return statement;
    return { run: (...values) => (scans++, statement.run(...values)) };
  };
  for (let n = 0; n < 20; n++) write(`${n}.md`, "Tide", `olivine ${n}`, 1000);
  write("key.md", "Key", "olivine ghp_" + "Ab1".repeat(12), 1000);
  assert.equal((await find("olivine", 20)).length, 20);
  assert.equal(scans, 0);
  // A changed note, one that holds a key now, and one that is gone: each is looked for once.
  write("1.md", "Tide", "basalt", 2000);
  write("2.md", "Tide", "olivine ghp_" + "Ab1".repeat(12), 2000);
  rmSync(join(db, "..", "3.md"));
  assert.equal((await find("olivine", 20)).length, 17);
  assert.deepEqual(paths(await find("basalt")), ["1.md"]);
  assert.equal(scans, 3);
});

test("a note that another session puts into the index at the same moment is reminded all the same", async (t) => {
  const { db, write, find } = vault(t);
  write("tide.md", "Tide", "olivine", 1000);
  const { exec } = DatabaseSync.prototype;
  t.after(() => {
    DatabaseSync.prototype.exec = exec;
  });
  let sessions = 0;
  DatabaseSync.prototype.exec = function (sql) {
    if (sql === "BEGIN IMMEDIATE" && sessions++ === 0) {
      const other = new DatabaseSync(db);
      const { mtimeMs } = statSync(join(db, "..", "tide.md"));
      other
        .prepare("INSERT INTO note_meta VALUES (?, ?, 'x', 'Tide', ?, '[]')")
        .run("tide.md", Math.floor(mtimeMs), "internal");
      other
        .prepare("INSERT INTO note_fts VALUES (?, 'Tide', 'olivine')")
        .run("tide.md");
      other.close();
    }
    return exec.call(this, sql);
  };
  assert.deepEqual(paths(await find("olivine")), ["tide.md"]);
  assert.equal(sessions, 1);
});
