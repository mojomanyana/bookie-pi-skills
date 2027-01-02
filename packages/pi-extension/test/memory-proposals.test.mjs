import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import registerBookie from "../dist/index.js";
import { reconcileProposalAgainstMatches } from "../dist/memory-proposals.js";
import { packageKeys } from "../../core/test/fixtures/secret-notes.mjs";

async function setupBookieProposalHarness(t, opts = {}) {
  const root = await mkdtemp(join(tmpdir(), "bookie-proposals-"));
  const workspace = join(root, "workspace");
  const agentDir = join(root, "agent");
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    await rm(root, { recursive: true, force: true });
  });
  const { mkdir } = await import("node:fs/promises");
  await mkdir(workspace, { recursive: true });
  await mkdir(agentDir, { recursive: true });

  const tools = new Map();
  const handlers = new Map();
  const events = new Map();
  let daddyAutoEnabled = opts.daddyAutoEnabled ?? false;
  let bookieOwnerActive = opts.bookieOwnerActive ?? true;
  let confirmCalls = 0;
  let confirmMessage;
  let confirmAnswer = opts.confirmAnswer ?? false;

  const pi = {
    registerTool: (tool) => tools.set(tool.name, tool),
    registerCommand() {},
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    events: {
      on: (name, fn) => events.set(name, [...(events.get(name) ?? []), fn]),
      emit(name, payload) {
        if (
          name === "pi-daddy:request-project-memory-owner-v1" &&
          bookieOwnerActive
        ) {
          payload.reply?.({
            version: 1,
            sessionId: "proposal-session",
            cwd: workspace,
            isCurrent: () => bookieOwnerActive,
            isAutoEnabled: () => daddyAutoEnabled,
          });
          return;
        }
        for (const fn of events.get(name) ?? []) fn(payload);
      },
    },
  };
  registerBookie(pi);

  const endpoint = "https://provider.example.invalid/v1";
  const ctx = {
    cwd: workspace,
    mode: "tui",
    hasUI: opts.hasUI ?? true,
    isProjectTrusted: () => true,
    model: {
      provider: "fixture",
      id: "subject",
      api: "fixture-api",
      baseUrl: endpoint,
    },
    modelRegistry: {
      getApiKeyAndHeaders: async () => ({
        ok: true,
        apiKey: "fixture-secret",
        baseUrl: endpoint,
      }),
    },
    sessionManager: {
      getSessionId: () => "proposal-session",
      getBranch: () => [],
    },
    ui: {
      notify() {},
      confirm:
        opts.noConfirmFn === true
          ? undefined
          : async (_title, message) => {
              confirmCalls++;
              confirmMessage = message;
              return confirmAnswer;
            },
    },
  };

  for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
  const propose = (params) =>
    tools
      .get("bookie_propose_memory")
      .execute("call-1", params, undefined, undefined, ctx);

  const savedNotes = [];
  async function countSavedNotes() {
    let count = 0;
    savedNotes.length = 0;
    async function walk(dir) {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.name.startsWith("note-") && entry.name.endsWith(".md")) {
          count++;
          savedNotes.push(full);
        }
      }
    }
    await walk(agentDir);
    return count;
  }

  return {
    propose,
    countSavedNotes,
    savedNotes,
    setAuto: (v) => {
      daddyAutoEnabled = v;
    },
    setOwnerActive: (v) => {
      bookieOwnerActive = v;
    },
    setConfirmAnswer: (v) => {
      confirmAnswer = v;
    },
    confirmCalls: () => confirmCalls,
    confirmMessage: () => confirmMessage,
  };
}

test("reconcileProposalAgainstMatches identifies duplicates, conflicts, and novel notes", () => {
  const existing = [
    {
      path: "/projects/demo/activities/note-1.md",
      uid: "ACT-01",
      title: "Use SQLite WAL mode",
      excerpt:
        "All Bookie indexes must use SQLite WAL mode for concurrent reads.",
    },
  ];

  const dup = reconcileProposalAgainstMatches(
    {
      title: "use sqlite wal mode",
      summary:
        "All Bookie indexes must use SQLite WAL mode for concurrent reads",
    },
    existing,
  );
  assert.equal(dup.status, "duplicate");
  assert.equal(dup.existingPath, "/projects/demo/activities/note-1.md");

  const conflict = reconcileProposalAgainstMatches(
    {
      title: "Use SQLite WAL mode",
      summary: "Disable WAL mode and use DELETE journal instead.",
    },
    existing,
  );
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.existingUid, "ACT-01");

  const novel = reconcileProposalAgainstMatches(
    {
      title: "Retry policy for read-only roles",
      summary: "Replay-safe specialists retry once automatically.",
    },
    existing,
  );
  assert.equal(novel.status, "novel");
});

test("Bookie enabled with Daddy Auto OFF still requires confirmation for a coordinator-verified proposal", async (t) => {
  const h = await setupBookieProposalHarness(t, {
    bookieOwnerActive: true,
    daddyAutoEnabled: false,
    confirmAnswer: false,
  });
  const declined = await h.propose({
    title: "API retry backoff decision",
    summary: "Use exponential backoff capped at 30s.",
    kind: "decision",
    verified: true,
  });
  assert.equal(declined.details.status, "declined");
  assert.equal(declined.details.daddyAutoEnabled, false);
  assert.equal(
    h.confirmCalls(),
    1,
    "operator confirmation must be requested when Daddy Auto is off",
  );
  assert.equal(
    await h.countSavedNotes(),
    0,
    "declined proposal must not write durable storage",
  );

  // Confirming interactively persists the verified note.
  h.setConfirmAnswer(true);
  const confirmed = await h.propose({
    title: "API retry backoff decision",
    summary: "Use exponential backoff capped at 30s.",
    kind: "decision",
    verified: true,
  });
  assert.equal(confirmed.details.status, "saved");
  assert.equal(h.confirmCalls(), 2);
  assert.equal(await h.countSavedNotes(), 1);
});

test("Daddy Auto ON with coordinator-verified finding saves automatically without prompting", async (t) => {
  const h = await setupBookieProposalHarness(t, {
    bookieOwnerActive: true,
    daddyAutoEnabled: true,
  });
  const saved = await h.propose({
    title: "Verified build failure root cause",
    summary: "Missing lockfile refresh caused typebox resolution failure.",
    kind: "finding",
    verified: true,
    evidence: "npm run build",
  });
  assert.equal(saved.details.status, "saved");
  assert.equal(
    h.confirmCalls(),
    0,
    "Daddy Auto ON with coordinator-verified finding saves automatically",
  );
  assert.equal(await h.countSavedNotes(), 1);
});

test("specialist uncorroborated verified flag never writes durable storage even when Daddy Auto is ON", async (t) => {
  const h = await setupBookieProposalHarness(t, {
    bookieOwnerActive: true,
    daddyAutoEnabled: true,
  });
  // Case A: specialist role without coordinator acceptance
  const proposed = await h.propose({
    title: "Specialist finding about cache",
    summary: "Cache invalidation skips stale keys on reload.",
    kind: "finding",
    verified: true,
    specialist: "investigate",
  });
  assert.equal(proposed.details.status, "proposed");
  assert.equal(proposed.details.accepted, false);
  assert.equal(proposed.details.needsCoordinatorAcceptance, true);
  assert.equal(proposed.details.uncorroboratedSpecialistFlag, true);
  assert.equal(h.confirmCalls(), 0);
  assert.equal(await h.countSavedNotes(), 0);

  // Case B: proxied specialist attempting to spoof coordinatorAccepted=true (source pinned to specialist)
  const spoofed = await h.propose({
    title: "Specialist finding about cache",
    summary: "Cache invalidation skips stale keys on reload.",
    kind: "finding",
    verified: true,
    specialist: "investigate",
    source: "specialist",
    coordinatorAccepted: true,
  });
  assert.equal(spoofed.details.status, "proposed");
  assert.equal(spoofed.details.accepted, false);
  assert.equal(await h.countSavedNotes(), 0);

  // Case C: coordinator reviews and explicitly accepts it with Daddy Auto ON -> persists cleanly
  const accepted = await h.propose({
    title: "Specialist finding about cache",
    summary: "Cache invalidation skips stale keys on reload.",
    kind: "finding",
    verified: true,
    specialist: "investigate",
    source: "coordinator",
    coordinatorAccepted: true,
  });
  assert.equal(accepted.details.status, "saved");
  assert.equal(await h.countSavedNotes(), 1);
});

test("a long proposal is saved whole, and the person sees how much more there is", async (t) => {
  const h = await setupBookieProposalHarness(t, { confirmAnswer: true });
  const line = (n) => `Finding ${n}: the export writes this row twice.`;
  const summary = Array.from({ length: 5_000 }, (_, n) => line(n)).join("\n");
  assert.ok(summary.length > 200_000);
  const proposal = {
    title: `Export findings ${"of the long night ".repeat(60)}`.trim(),
    summary,
    kind: "finding",
    verified: true,
    specialist: "investigate the export and the import ".repeat(10).trim(),
    evidence: `npm test\n${"packages/export/test/rows.test.ts\n".repeat(400)}`,
  };
  const waiting = await h.propose({ ...proposal, source: "specialist" });
  assert.equal(waiting.details.status, "proposed");
  // The caller has its own text: the answer does not repeat all of it, and says so.
  assert.ok(waiting.content[0].text.length < 10_000);
  assert.match(
    waiting.content[0].text,
    new RegExp(`${summary.length} characters in all, as you sent them`, "u"),
  );

  const saved = await h.propose({ ...proposal, coordinatorAccepted: true });
  assert.equal(saved.details.status, "saved");
  assert.match(h.confirmMessage(), /Finding 1000:/u);
  assert.match(h.confirmMessage(), /\[\d+ more lines are saved too/u);
  assert.equal(await h.countSavedNotes(), 1);
  const note = await readFile(h.savedNotes[0], "utf8");
  assert.ok(note.includes(summary));
  assert.ok(note.includes(proposal.evidence.trim()));

  const again = await h.propose({ ...proposal, coordinatorAccepted: true });
  assert.equal(again.details.status, "duplicate");
  const refused = await h.propose({
    ...proposal,
    summary: "x".repeat(400_001),
  });
  assert.equal(refused.isError, true);
  assert.match(
    refused.content[0].text,
    /this note has 4\d{5} bytes, and one note can have 400000\. Propose it as several notes/u,
  );
  assert.equal(await h.countSavedNotes(), 1);
});

test("half an emoji, left by a cut elsewhere, does not cost a proposed note", async (t) => {
  const h = await setupBookieProposalHarness(t, { daddyAutoEnabled: true });
  const saved = await h.propose({
    title: "Export \ud83c",
    summary: "The export writes each row twice. \ud83c",
    kind: "finding",
    verified: true,
    evidence: "npm test \ud83c",
  });
  assert.equal(saved.details.status, "saved");
  assert.equal(await h.countSavedNotes(), 1);
  assert.match(await readFile(h.savedNotes[0], "utf8"), /row twice\. \ufffd/u);
});

test("a note of the same title is found among many that mention it", async (t) => {
  const h = await setupBookieProposalHarness(t, { daddyAutoEnabled: true });
  const note = (title, summary) =>
    h.propose({ title, summary, kind: "finding", verified: true });
  // Every note names all of them, so each title is found in thirteen notes.
  const cranes = Array.from("ABCDEFGHIJKLM", (name) => `Crane ${name}`);
  for (const crane of cranes)
    await note(crane, `One of ${cranes.join(", ")}. It lifts forty tons.`);
  for (const crane of cranes) {
    const answer = await note(crane, "It lifts fifty tons.");
    assert.equal(answer.details.status, "conflict", crane);
  }
  assert.equal(await h.countSavedNotes(), cranes.length);
});

for (const [longer, title, first, second] of [
  [
    "デプロイの手順と担当者",
    "デプロイの手順",
    "担当はアナです。",
    "デプロイは月曜日の朝に行います。",
  ],
  [
    "Порядок выпуска и дежурные",
    "Порядок выпуска",
    "Дежурит Анна.",
    "Выпуск идёт утром в понедельник.",
  ],
])
  test(`a decision with the title ${title} is no duplicate of another note`, async (t) => {
    const h = await setupBookieProposalHarness(t, { daddyAutoEnabled: true });
    const note = (title, summary) =>
      h.propose({ title, summary, kind: "decision", verified: true });
    assert.equal((await note(longer, first)).details.status, "saved");
    assert.equal((await note(title, second)).details.status, "saved");
    assert.equal((await note(title, second)).details.status, "duplicate");
    assert.equal((await note(title, first)).details.status, "conflict");
    assert.equal(await h.countSavedNotes(), 2);
  });

test("a proposal with a key is refused and says what to do instead", async (t) => {
  const harness = await setupBookieProposalHarness(t, {
    daddyAutoEnabled: true,
  });
  const { content, details } = await harness.propose({
    title: "Registry",
    summary: `The build uses ${packageKeys.npm} for now.`,
    kind: "finding",
    verified: true,
  });
  assert.equal(details.status, "rejected");
  assert.match(content[0].text, /without the value.*where it is kept/u);
  assert.equal(content[0].text.includes(packageKeys.npm), false);
  assert.equal(await harness.countSavedNotes(), 0);
});

test("absent disclosure authority fails closed before reading or writing", async (t) => {
  const h = await setupBookieProposalHarness(t, {
    bookieOwnerActive: false,
    daddyAutoEnabled: true,
  });
  await assert.rejects(
    h.propose({
      title: "Should fail closed",
      summary: "No disclosure authority exists in this session.",
      kind: "finding",
      verified: true,
    }),
    /disclosure authority/,
  );
  assert.equal(await h.countSavedNotes(), 0);
});
