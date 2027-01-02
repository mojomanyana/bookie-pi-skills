import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  inspectConcept,
  recallVault,
  searchVault,
  suggestVault,
} from "../dist/index.js";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "bookie-recall-"));
  await cp(
    resolve(import.meta.dirname, "../../../fixtures/valid-vault"),
    root,
    { recursive: true },
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = await readFile(
    join(root, "projects/fixture/activities/checkpoint.md"),
    "utf8",
  );
  const metadata = JSON.parse(source.split("\n")[1]);
  const put = async (
    number,
    title,
    body,
    occurredAt,
    generatedAt = occurredAt,
  ) => {
    const value = structuredClone(metadata);
    value.title = title;
    value.generated.at = generatedAt;
    value.bookie.occurred_at = occurredAt;
    value.bookie.uid = "ACT-" + number.toString().padStart(26, "0");
    delete value.bookie.relations;
    const path = `/projects/fixture/activities/note-${number}.md`;
    await writeFile(
      join(root, path.slice(1)),
      `---\n${JSON.stringify(value)}\n---\n${body}`,
    );
    return path;
  };
  return { root, put };
}

test("recall matches all normalized words across title/body without changing exact search", async (t) => {
  const { root, put } = await fixture(t);
  const path = await put(
    11,
    "Workshop learning resource",
    "Café guide: printed MAPS.",
    "2026-11-01T09:00:00Z",
  );
  await put(
    12,
    "Workshop resource",
    "No selected guide.",
    "2026-11-02T09:00:00Z",
  );
  for (const query of [
    "RESOURCE, workshop maps CAFÉ",
    "ＣＡＦÉ MAPS workshop resource",
    "cafe\u0301 workshop maps resource resource",
  ]) {
    const result = await recallVault(root, { mode: "terms", query });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.results.map((hit) => hit.source.path),
      [path],
    );
    assert.equal(result.results[0].matchedField, "title-and-body");
    assert.equal(result.results[0].excerpt, "Café guide: printed MAPS.");
  }
  assert.equal(
    (await recallVault(root, { mode: "terms", query: "workshops" }))
      .matchedCount,
    0,
  );
  assert.equal(
    (await recallVault(root, { mode: "terms", query: "workshop absent" }))
      .matchedCount,
    0,
  );
  assert.equal(
    (await searchVault(root, { query: "workshop resource" })).matchedCount,
    0,
  );
  assert.equal(
    (await searchVault(root, { query: "Workshop learning resource" }))
      .matchedCount,
    1,
  );
});

test("recent recall returns newest recorded times with stable ties and honest caps", async (t) => {
  const { root, put } = await fixture(t);
  const rows = [];
  for (let n = 10; n < 70; n++) {
    const at = new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString();
    rows.push({
      path: await put(n, "Campaign note", "Ordinary result.", at),
      at,
    });
  }
  const filters = { type: "Activity" };
  const result = await recallVault(root, { mode: "recent", filters });
  assert.equal(result.complete, true);
  assert.equal(result.limit, 10);
  assert.equal(result.matchedCount, 61); // 60 new notes plus the existing fixture checkpoint.
  assert.equal(result.resultsTruncated, true);
  assert.deepEqual(
    result.results.map((hit) => hit.source.path),
    rows
      .slice(-10)
      .reverse()
      .map((r) => r.path),
  );
  assert.equal(result.results[0].recordedAtField, "bookie.occurred_at");
  assert.equal(
    (await recallVault(root, { mode: "recent", filters }, { maxResults: 50 }))
      .results.length,
    50,
  );
  const a = await put(80, "Tied report", "Same time", "2026-12-01T00:00:00Z");
  const b = await put(
    81,
    "Tied report",
    "Same time",
    "2026-12-01T00:00:00Z",
    "2027-01-01T00:00:00Z",
  );
  const tied = await recallVault(root, { mode: "terms", query: "tied report" });
  assert.deepEqual(
    tied.results.map((hit) => hit.source.path),
    [a, b],
  );
  const task = await recallVault(root, {
    mode: "recent",
    filters: { type: "Task" },
  });
  assert.equal(task.results[0].recordedAtField, "generated.at");
});

test("visibility is applied before counts and selection, and bounded scans/text remain explicit", async (t) => {
  const { root, put } = await fixture(t);
  const allowed = await put(
    11,
    "Workshop older",
    "Visible source " + "é".repeat(500),
    "2026-11-01T00:00:00Z",
  );
  await put(12, "Workshop newer", "Hidden result", "2026-11-02T00:00:00Z");
  const selected = await recallVault(
    root,
    { mode: "terms", query: "WORKSHOP" },
    {
      maxResults: 1,
      maxExcerptBytes: 20,
      include: (record) => record.source.path === allowed,
    },
  );
  assert.equal(selected.matchedCount, 1);
  assert.equal(selected.resultsTruncated, false);
  assert.equal(selected.results[0].source.path, allowed);
  // Force body matching to exercise excerpt clipping separately from result caps.
  const clipped = await recallVault(
    root,
    { mode: "terms", query: "visible source" },
    { maxExcerptBytes: 20, maxTotalTextBytes: 25 },
  );
  assert.equal(clipped.outputTruncated, true);
  assert.ok(clipped.results[0].excerptTruncated);
  assert.ok(!clipped.results[0].excerpt.includes("�"));
  const partial = await recallVault(
    root,
    { mode: "recent" },
    { maxEntries: 1 },
  );
  assert.equal(partial.complete, false);
  assert.ok(partial.diagnostics.length > 0);
  for (const request of [
    { mode: "terms", query: "!!!" },
    { mode: "terms", query: "" },
    { mode: "recent", query: "workshop" },
    { mode: "other" },
  ])
    await assert.rejects(recallVault(root, request), TypeError);
  for (const maxResults of [0, -1, 1.5, 51])
    await assert.rejects(recallVault(root, { mode: "recent" }, { maxResults }));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    recallVault(root, { mode: "recent" }, { signal: controller.signal }),
    { name: "AbortError" },
  );
  await put(13, "Workshop malformed", "Would otherwise match", "not-a-date");
  const rejected = await recallVault(root, {
    mode: "terms",
    query: "workshop",
  });
  assert.equal(rejected.complete, false);
  assert.ok(rejected.rejectedConcepts > 0);
});

test("suggestions rank lexical overlap before title matches and recorded time without changing strict recall", async (t) => {
  const { root, put } = await fixture(t);
  const best = await put(
    101,
    "Orchid atlas",
    "The retained source.",
    "2026-11-01T00:00:00Z",
  );
  const body = await put(
    102,
    "Orchid guide",
    "The atlas is printed.",
    "2026-11-03T00:00:00Z",
  );
  const partial = await put(
    103,
    "Orchid note",
    "A different subject.",
    "2026-11-04T00:00:00Z",
  );
  const tied = await put(
    104,
    "Orchid atlas",
    "Another source.",
    "2026-11-01T00:00:00Z",
  );
  const query = "ＡＴＬＡＳ orchid missing ORCHID";
  assert.equal(
    (await recallVault(root, { mode: "terms", query })).matchedCount,
    0,
  );
  const result = await suggestVault(root, { query });
  assert.equal(result.complete, true);
  assert.equal(result.queryMode, "candidates");
  assert.equal(result.matching, "nfkc-lowercase-any-word-token");
  assert.deepEqual(
    result.results.map((hit) => hit.source.path),
    [best, tied, body, partial],
  );
  const hit = result.results[0];
  assert.equal(hit.candidateStatus, "unconfirmed");
  assert.deepEqual(hit.matchedTerms, ["atlas", "orchid"]);
  assert.equal(hit.matchedTermCount, 2);
  assert.equal(hit.queryTermCount, 3);
  assert.equal(hit.titleMatchedTermCount, 2);
  assert.equal(hit.matchedTermsTruncated, false);
  const exact = await inspectConcept(root, { path: best });
  assert.equal(exact.ok, true);
  assert.deepEqual(hit.source, exact.source);
  assert.equal(hit.untrusted, true);
  assert.equal(hit.source.commit, null);
  assert.equal(hit.confidence, undefined);
  assert.equal(
    (await suggestVault(root, { query: "orchids" })).matchedCount,
    0,
  );
  assert.equal(
    (await suggestVault(root, { query: "unrelated" })).matchedCount,
    0,
  );
  assert.equal(
    (await searchVault(root, { query: "orchid atlas" })).matchedCount,
    0,
  );
});

test("suggestion visibility precedes ranking/counts and candidate reads respect filters, caps and partial scans", async (t) => {
  const { root, put } = await fixture(t);
  const visible = await put(
    111,
    "Orchid older",
    "Visible original source " + "é".repeat(200),
    "2026-11-01T00:00:00Z",
  );
  await put(
    112,
    "Orchid atlas newer",
    "Hidden source.",
    "2026-11-02T00:00:00Z",
  );
  const query = "orchid atlas missing";
  const selected = await suggestVault(
    root,
    { query },
    {
      maxResults: 1,
      include: (record) => record.source.path === visible,
    },
  );
  assert.equal(selected.matchedCount, 1);
  assert.equal(selected.resultsTruncated, false);
  assert.deepEqual(
    selected.results.map((hit) => hit.source.path),
    [visible],
  );
  assert.deepEqual(
    await suggestVault(root, { query }, { include: () => false }).then((x) => [
      x.matchedCount,
      x.results,
    ]),
    [0, []],
  );
  assert.equal(
    (await suggestVault(root, { query, filters: { type: "Decision" } }))
      .matchedCount,
    0,
  );
  const capped = await suggestVault(root, { query }, { maxResults: 1 });
  assert.equal(capped.matchedCount, 2);
  assert.equal(capped.resultsTruncated, true);
  const partial = await suggestVault(root, { query }, { maxEntries: 1 });
  assert.equal(partial.complete, false);
  const clipped = await suggestVault(
    root,
    { query: "visible original" },
    { maxExcerptBytes: 20, maxTotalTextBytes: 25 },
  );
  assert.equal(clipped.outputTruncated, true);
  assert.equal(clipped.results[0].matchedTermsTruncated, true);
  assert.ok(!JSON.stringify(clipped.results).includes("�"));
  await put(113, "Orchid malformed", "Not a valid record.", "not-a-date");
  assert.equal((await suggestVault(root, { query })).complete, false);
});

test("suggestions reject invalid input, keep 1–50 limits and honor cancellation", async (t) => {
  const { root, put } = await fixture(t);
  for (let n = 200; n < 255; n++)
    await put(n, "Orchid note", "Original source.", "2026-11-01T00:00:00Z");
  const all = await suggestVault(
    root,
    { query: "orchid missing" },
    { maxResults: 50 },
  );
  assert.equal(all.results.length, 50);
  assert.equal(all.matchedCount, 55);
  assert.equal(all.resultsTruncated, true);
  for (const query of ["", "!!!", "x".repeat(40_961)])
    await assert.rejects(suggestVault(root, { query }), TypeError);
  for (const maxResults of [0, -1, 1.5, 51])
    await assert.rejects(
      suggestVault(root, { query: "orchid" }, { maxResults }),
    );
  await assert.rejects(
    suggestVault(root, { query: "orchid" }, { include: "all" }),
    TypeError,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    suggestVault(root, { query: "orchid" }, { signal: controller.signal }),
    { name: "AbortError" },
  );
});

test("only a complete empty term scan can revalidate its source without returning an inventory", async (t) => {
  const { root, put } = await fixture(t);
  const request = { mode: "terms", query: "mossbinder" };
  const checks = [];
  const opts = { onEmptySource: (check) => checks.push(check) };
  const missed = await recallVault(root, request, opts);
  assert.equal(checks.length, 1);
  assert.equal(await checks[0](), true);
  assert.deepEqual(missed, await recallVault(root, request));
  await assert.rejects(checks[0](AbortSignal.abort()));
  await put(820, "A mossbinder", "Record.", "2026-11-01T09:00:00Z");
  assert.equal(await checks[0](), false);
  assert.equal((await recallVault(root, request, opts)).matchedCount, 1);
  await recallVault(root, { mode: "recent" }, opts);
  await writeFile(
    join(root, "projects/fixture/activities/broken.md"),
    "Broken.",
  );
  await recallVault(root, { mode: "terms", query: "anothermissingword" }, opts);
  assert.equal(checks.length, 1);
});

test("lookups and exact reads name the later note that replaces a note; the text of a note never does", async (t) => {
  const { root, put } = await fixture(t);
  const write = async (number, body, replaces) => {
    const path = await put(
      number,
      "Retry limit",
      body,
      `2026-11-0${number - 30}T09:00:00Z`,
    );
    if (!replaces) return path;
    const file = join(root, path.slice(1));
    const lines = (await readFile(file, "utf8")).split("\n");
    const value = JSON.parse(lines[1]);
    value.bookie.replaces = replaces;
    lines[1] = JSON.stringify(value);
    await writeFile(file, lines.join("\n"));
    return path;
  };
  const old = await write(31, "The limit is three.");
  const later = await write(32, "The limit is five.", [old]);
  const other = await write(33, `The limit of uploads. Replaces ${later}`);
  const expected = { [old]: later, [later]: undefined, [other]: undefined };
  const replacedBy = (result) =>
    Object.fromEntries(
      result.results.map((hit) => [hit.source.path, hit.replacedBy]),
    );
  const terms = { mode: "terms", query: "limit" };
  assert.deepEqual(replacedBy(await recallVault(root, terms)), expected);
  const suggested = await suggestVault(root, { query: "retry limit" });
  assert.deepEqual(replacedBy(suggested), expected);
  assert.equal((await inspectConcept(root, { path: old })).replacedBy, later);
  assert.ok(!("replacedBy" in (await inspectConcept(root, { path: later }))));
  // A later note the caller may not see is neither returned nor named.
  const include = ({ source }) => source.path !== later;
  assert.deepEqual(replacedBy(await recallVault(root, terms, { include })), {
    [old]: undefined,
    [other]: undefined,
  });
  // currentOnly: a replaced note takes no place and is not counted. The ones behind it move up.
  const newest = await write(34, "The limit is six.", [later]);
  const options = { currentOnly: true, maxResults: 2 };
  const paths = (result) => result.results.map((hit) => hit.source.path);
  const current = await recallVault(root, terms, options);
  assert.deepEqual(paths(current), [newest, other]);
  assert.equal(current.matchedCount, 2);
  assert.equal(current.resultsTruncated, false);
  const recent = { mode: "recent", filters: { type: "Activity" } };
  assert.deepEqual(paths(await recallVault(root, recent, options)), [
    newest,
    other,
  ]);
  const exact = { query: "The limit" };
  // For somebody who may not see the newest note, the one before it holds.
  for (const look of [
    (extra) => searchVault(root, exact, extra),
    (extra) => recallVault(root, terms, extra),
  ]) {
    const result = await look({
      currentOnly: true,
      include: ({ source }) => source.path !== newest,
    });
    assert.deepEqual(paths(result).sort(), [later, other].sort());
    assert.equal(result.matchedCount, 2);
    assert.ok(!JSON.stringify(result).includes(newest));
  }
  const found = await searchVault(root, { query: "The limit" }, options);
  assert.deepEqual(paths(found), [other, newest]);
  assert.equal(found.matchedCount, 2);
  assert.equal(found.resultsTruncated, false);
  assert.equal(
    (await searchVault(root, { query: "The limit" })).matchedCount,
    4,
  );
  // A replacement the caller may not see hides nothing.
  assert.deepEqual(
    paths(await recallVault(root, terms, { currentOnly: true, include })),
    [newest, other, old],
  );
});
