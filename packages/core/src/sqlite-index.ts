import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  DEFAULT_MAX_CONCEPT_BYTES,
  DEFAULT_MAX_YAML_DEPTH,
} from "./concept-loader.js";
import { replacedPaths } from "./query-source.js";
import { parseStrictYamlMapping } from "./strict-yaml.js";
import { DEFAULT_MAX_VAULT_CONCEPTS } from "./vault-limits.js";
import { containsDetectedSecret } from "./vault-secret-detection.js";

export interface IndexedNote {
  readonly path: string;
  readonly title: string;
  readonly snippet: string;
  readonly mtimeMs: number;
  readonly rank: number;
}

export interface QueryVaultFtsOptions {
  /** Sensitivity classes permitted for automatic recall. Defaults fail-closed to public + internal only. */
  readonly allowedSensitivities?: readonly string[];
}

const DEFAULT_ALLOWED_SENSITIVITIES = new Set(["public", "internal"]);
const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "not",
  "but",
  "can",
  "will",
  "should",
  "could",
  "would",
  "our",
  "your",
  "their",
  "into",
  "over",
  "under",
  "about",
  "there",
  "where",
  "when",
  "what",
  "which",
  "how",
  "why",
  "all",
  "any",
  "also",
  "just",
  "only",
  "make",
  "fix",
  "add",
  "use",
  "run",
  "please",
  "code",
  "file",
  "files",
]);

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): Record<string, unknown>[];
}

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

async function openSqlite(dbPath: string): Promise<SqliteDb | undefined> {
  try {
    const mod = (await import("node:sqlite")) as {
      DatabaseSync?: new (path: string) => SqliteDb;
    };
    if (!mod.DatabaseSync) return undefined;
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    return new mod.DatabaseSync(dbPath);
  } catch {
    return undefined;
  }
}

function collectMarkdownFiles(
  root: string,
  maxFiles = DEFAULT_MAX_VAULT_CONCEPTS,
): string[] {
  const results: string[] = [];
  if (!existsSync(root)) return results;
  const stack = [root];
  while (stack.length > 0 && results.length < maxFiles) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        results.push(full);
        if (results.length >= maxFiles) break;
      }
    }
  }
  return results;
}

function parseFrontmatterBlock(content: string): string | undefined {
  if (!content.startsWith("---")) return undefined;
  const end = content.indexOf("\n---", 3);
  return end > 0 ? content.slice(3, end) : undefined;
}

function parseFrontmatterObject(
  fm: string,
): Record<string, unknown> | undefined {
  const trimmed = fm.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Fail closed: missing or unrecognized sensitivity defaults to "restricted". Supports YAML & JSON frontmatter. */
function extractSensitivity(content: string): string {
  const fm = parseFrontmatterBlock(content);
  if (!fm) return "restricted";
  const jsonObj = parseFrontmatterObject(fm);
  if (jsonObj) {
    const bookie = jsonObj.bookie as Record<string, unknown> | undefined;
    const raw =
      typeof bookie?.sensitivity === "string"
        ? bookie.sensitivity
        : typeof jsonObj.sensitivity === "string"
          ? jsonObj.sensitivity
          : undefined;
    return raw ? raw.toLowerCase() : "restricted";
  }
  const match = /^\s*sensitivity\s*:\s*["']?([a-zA-Z0-9_-]+)["']?\s*$/m.exec(
    fm,
  );
  return match?.[1] ? match[1].toLowerCase() : "restricted";
}

/** The whole front matter as data. Undefined when it is no valid JSON or YAML. */
function frontmatterOf(
  content: string,
): Readonly<Record<string, unknown>> | undefined {
  const fm = parseFrontmatterBlock(content);
  if (!fm) return undefined;
  const yaml = parseStrictYamlMapping(fm, DEFAULT_MAX_YAML_DEPTH);
  return parseFrontmatterObject(fm) ?? (yaml.ok ? yaml.value : undefined);
}

function extractTitle(content: string, fallbackPath: string): string {
  const fm = parseFrontmatterBlock(content);
  if (fm) {
    const title = frontmatterOf(content)?.title;
    if (typeof title === "string" && title.trim()) {
      return title.trim();
    }
    const fmTitle = /^\s*title\s*:\s*["']?([^\r\n"']+)["']?\s*$/m.exec(fm);
    if (fmTitle?.[1]) return fmTitle[1].trim();
  }
  const heading = /^#\s+(.+)$/m.exec(content);
  if (heading?.[1]) return heading[1].trim();
  return fallbackPath;
}

function stripFrontmatter(content: string): string {
  if (!content.startsWith("---")) return content;
  const end = content.indexOf("\n---", 3);
  return end > 0 ? content.slice(end + 4).trim() : content;
}

/** A text in parts of at most 4,000 characters that end with a line, or else with a word. */
const PARTS = /[\s\S]{1,4000}(?:\n|$)|[\s\S]{1,4000}(?=\s)|[\s\S]{1,4000}/gu;

const MAX_WORDS = 200;
/** Ranking the notes takes longer with every word, so only this many decide. */
const RANKED_WORDS = 8;
/** The different words of a message. Of a very long one the first and the last hundred: a pasted text may stand on either side of what is asked. */
function extractKeywords(raw: string): string[] {
  const words = (raw.toLowerCase().match(/[a-z0-9_]{3,}/gu) ?? []).filter(
    (word) => !STOPWORDS.has(word),
  );
  const first = [...new Set(words)];
  if (first.length <= MAX_WORDS) return first;
  const last = [...new Set(words.reverse())];
  const half = MAX_WORDS / 2;
  return [...new Set([...first.slice(0, half), ...last.slice(0, half)])];
}

/**
 * Gives each of these notes an excerpt from the place where the words stand. The time of SQLite's excerpt grows with the
 * square of the hits in a text, up to minutes for a long log, so it only gets small parts of the notes to read.
 */
function addExcerpts(
  db: SqliteDb,
  rows: Record<string, unknown>[],
  words: readonly string[],
): void {
  db.exec(`
    PRAGMA temp_store = MEMORY;
    BEGIN;
    CREATE VIRTUAL TABLE temp.part USING fts5(
      note UNINDEXED,
      text,
      tokenize = 'porter unicode61'
    );
  `);
  // With its path, because another session may have put another note in this row meanwhile.
  const body = db.prepare(
    "SELECT body FROM note_fts WHERE rowid = ? AND path = ?",
  );
  const add = db.prepare("INSERT INTO temp.part (note, text) VALUES (?, ?)");
  const best = db.prepare(
    `SELECT snippet(part, 1, '', '', '…', 28) AS snippet
     FROM temp.part WHERE part MATCH ? AND note = ? ORDER BY rank LIMIT 1`,
  );
  const any = words.map((word) => `"${word}"*`).join(" OR ");
  for (const row of rows) {
    const text = String(body.all(row.id, row.path)[0]?.body ?? "");
    const parts = text.match(PARTS) ?? [];
    for (const [n, part] of parts.entries())
      add.run(
        row.id,
        (n > 0 ? "…" : "") + part + (n < parts.length - 1 ? "…" : ""),
      );
    // When the words stand in the title only, the beginning of the text.
    row.snippet =
      best.all(any, row.id)[0]?.snippet ?? /^[\s\S]{0,220}/u.exec(text)?.[0];
  }
  db.exec("ROLLBACK");
}

/** All at once, because each look for a path reads all texts. */
function forgetIn(
  db: SqliteDb,
  tables: readonly string[],
  paths: readonly string[],
): void {
  if (paths.length === 0) return;
  for (const table of tables)
    db.prepare(
      `DELETE FROM ${table} WHERE path IN (SELECT value FROM json_each(?))`,
    ).run(JSON.stringify(paths));
}

/** The old text of a note that has been changed or deleted since does not stay in the tables of an earlier version. */
function forgetInEarlierTables(
  db: SqliteDb,
  times: ReadonlyMap<string, number>,
): void {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE name IN ('doc_meta', 'doc_fts')",
    )
    .all();
  if (tables.length < 2) return;
  const old = db
    .prepare("SELECT path, mtime_ms FROM doc_meta")
    .all()
    .filter((row) => times.get(String(row.path)) !== Number(row.mtime_ms))
    .map((row) => String(row.path));
  forgetIn(db, ["doc_fts", "doc_meta"], old);
}

/**
 * Rebuildable local SQLite FTS5 index over a canonical OKF Markdown vault.
 * Uses Node 24's built-in `node:sqlite` (zero native npm dependencies, zero daemon).
 * Enforces fail-closed sensitivity filtering and secret detection before indexing/returning.
 * The index holds only what its last caller may see, so a search answers like one with a new index. Callers with
 * different `allowedSensitivities` may share a file, but each change of them reads the notes of the other classes again.
 */
export async function queryVaultFts(
  vaultDir: string,
  indexDbPath: string,
  query: string,
  limit = 5,
  options: QueryVaultFtsOptions = {},
): Promise<IndexedNote[]> {
  if (!existsSync(vaultDir)) return [];
  const allowed = options.allowedSensitivities
    ? new Set(options.allowedSensitivities.map((s) => s.toLowerCase()))
    : DEFAULT_ALLOWED_SENSITIVITIES;
  const db = await openSqlite(indexDbPath);
  if (!db) return [];
  try {
    // An earlier version keeps its own tables, doc_meta and doc_fts, in the same file. Nothing is added to them: with whole
    // long notes in them its reminder would take a minute.
    db.exec(`
      CREATE TABLE IF NOT EXISTS note_meta (
        path TEXT PRIMARY KEY,
        mtime_ms INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        title TEXT NOT NULL,
        sensitivity TEXT NOT NULL,
        replaces TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS note_fts USING fts5(
        path UNINDEXED,
        title,
        body,
        tokenize = 'porter unicode61'
      );
    `);

    const files = collectMarkdownFiles(vaultDir);
    const seen = new Set<string>();
    const times = new Map<string, number>();
    const insertMeta = db.prepare(
      "INSERT INTO note_meta (path, mtime_ms, sha256, title, sensitivity, replaces) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const deleteMeta = db.prepare("DELETE FROM note_meta WHERE path = ?");
    const deleteFts = db.prepare("DELETE FROM note_fts WHERE path = ?");
    /** Looks through all texts, so it is only for a note that is there. */
    const forget = (path: string) => {
      deleteMeta.run(path);
      deleteFts.run(path);
    };
    const insertFts = db.prepare(
      "INSERT INTO note_fts (path, title, body) VALUES (?, ?, ?)",
    );

    db.exec("BEGIN IMMEDIATE");
    try {
      // Read only now, because until here another session may have put the same notes in.
      const existing = new Map<string, number>();
      // What an earlier caller might see and this one may not goes first: such a note must neither replace one that this
      // caller may see, nor count when words and notes are ranked.
      const hidden: string[] = [];
      for (const row of db
        .prepare("SELECT path, mtime_ms, sensitivity FROM note_meta")
        .all())
        if (allowed.has(String(row.sensitivity)))
          existing.set(String(row.path), Number(row.mtime_ms));
        else hidden.push(String(row.path));
      forgetIn(db, ["note_fts", "note_meta"], hidden);
      for (const full of files) {
        const rel = relative(vaultDir, full).replace(/\\/g, "/");
        let st;
        try {
          st = statSync(full);
        } catch {
          continue;
        }
        const mtimeMs = Math.floor(st.mtimeMs);
        times.set(rel, mtimeMs);
        if (st.size > DEFAULT_MAX_CONCEPT_BYTES) continue;
        if (existing.get(rel) === mtimeMs) {
          seen.add(rel);
          continue;
        }
        let raw: string;
        try {
          raw = readFileSync(full, "utf8");
        } catch {
          continue;
        }
        const sensitivity = extractSensitivity(raw);
        const title = extractTitle(raw, rel);
        const body = stripFrontmatter(raw);
        // Fail closed: never index excluded/restricted/secret-bearing notes into FTS.
        if (!allowed.has(sensitivity) || containsDetectedSecret(raw)) continue;
        seen.add(rel);
        const sha = createHash("sha256").update(raw).digest("hex");
        const replaces = replacedPaths(frontmatterOf(raw) ?? {});
        if (existing.has(rel)) forget(rel);
        insertMeta.run(
          rel,
          mtimeMs,
          sha,
          title,
          sensitivity,
          JSON.stringify(replaces.map((path) => path.slice(1))),
        );
        insertFts.run(rel, title, body);
      }

      for (const stalePath of existing.keys())
        if (!seen.has(stalePath)) forget(stalePath);
      forgetInEarlierTables(db, times);
      db.exec("COMMIT");
    } catch (txErr) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* ignore rollback failure */
      }
      throw txErr;
    }

    const capped = Math.max(1, Math.min(20, limit));
    const allowedList = [...allowed];
    if (allowedList.length === 0) return [];
    const placeholders = allowedList.map(() => "?").join(",");
    // A note that a later one replaces stays findable, but takes no place here. Another session may have put notes in
    // again that only its caller may see, so the later one has to be visible as well.
    const current = `m.path NOT IN (SELECT r.value FROM note_meta later, json_each(later.replaces) r
                    WHERE later.sensitivity IN (${placeholders}))`;

    const words = extractKeywords(query);
    let keywords = words;
    if (words.length > RANKED_WORDS) {
      // The words that the fewest notes hold say most about what a long message asks for.
      const holding = db.prepare(
        "SELECT count(*) AS notes FROM note_fts WHERE note_fts MATCH ?",
      );
      keywords = words
        .map((word) => ({
          word,
          notes: Number(holding.all(`"${word}"*`)[0]?.notes ?? 0),
        }))
        .filter(({ notes }) => notes > 0)
        .sort((left, right) => left.notes - right.notes)
        .slice(0, RANKED_WORDS)
        .map(({ word }) => word);
      if (keywords.length === 0) return [];
    }
    const runMatch = (expr: string) =>
      db
        .prepare(
          `SELECT f.rowid AS id, f.path, f.title, m.mtime_ms,
                  bm25(note_fts) AS rank
           FROM note_fts f
           JOIN note_meta m ON m.path = f.path
           WHERE note_fts MATCH ? AND m.sensitivity IN (${placeholders}) AND ${current}
           ORDER BY rank ASC, m.mtime_ms DESC, m.path
           LIMIT ?`,
        )
        .all(expr, ...allowedList, ...allowedList, capped);

    let rows: Record<string, unknown>[] = [];
    if (keywords.length === 0) {
      rows = db
        .prepare(
          `SELECT m.path, m.title, m.mtime_ms, substr(f.body, 1, 220) AS snippet, 0 AS rank
           FROM note_meta m JOIN note_fts f ON f.path = m.path
           WHERE m.sensitivity IN (${placeholders}) AND ${current}
           ORDER BY m.mtime_ms DESC, m.path LIMIT ?`,
        )
        .all(...allowedList, ...allowedList, capped);
    } else {
      // Prefer strict AND on filtered keywords first; fall back to OR only when AND returns 0.
      const andExpr = keywords.map((t) => `"${t}"*`).join(" AND ");
      rows = runMatch(andExpr);
      if (rows.length === 0 && keywords.length > 1) {
        const orExpr = keywords.map((t) => `"${t}"*`).join(" OR ");
        rows = runMatch(orExpr);
      }
      addExcerpts(db, rows, keywords);
    }

    return rows
      .map((row) => ({
        path: String(row.path),
        title: String(row.title),
        snippet: String(row.snippet ?? "")
          .replace(/\s+/g, " ")
          .trim(),
        mtimeMs: Number(row.mtime_ms ?? 0),
        rank: Number(row.rank ?? 0),
      }))
      .filter(
        (note) => !containsDetectedSecret(`${note.title}\n${note.snippet}`),
      );
  } catch {
    return [];
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}
