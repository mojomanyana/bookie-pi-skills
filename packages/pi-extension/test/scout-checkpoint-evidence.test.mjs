import assert from "node:assert/strict";
import test from "node:test";
import {
  isScoutCheckpointEvidence,
  selectCheckpointEvidence,
} from "../dist/checkpoint-evidence.js";

const reference = {
  version: 1,
  producer: "pi-scout-research",
  kind: "research-brief",
  session: "a".repeat(64),
  sha256: "b".repeat(64),
  bytes: 720,
};
const user = { type: "message", message: { role: "user" } };
function owner(ref = reference) {
  return {
    type: "custom",
    customType: "scout-worker-brief-v2",
    data: { reference: ref },
  };
}

function select(branch) {
  return selectCheckpointEvidence(
    {
      model: { provider: "local", id: "fixture" },
      sessionManager: {
        getSessionId: () => "session-001",
        // A restored Pi branch has separate objects for the two references.
        getBranch: () => JSON.parse(JSON.stringify(branch)),
      },
    },
    { includeEvidence: ["research"] },
  );
}

function research(id, details) {
  return [
    {
      type: "message",
      message: {
        role: "assistant",
        provider: "local",
        model: "fixture",
        content: [
          { type: "toolCall", name: "scout_research", id, arguments: {} },
        ],
      },
    },
    owner(),
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "scout_research",
        toolCallId: id,
        isError: false,
        details: { briefReference: reference, ...details },
      },
    },
  ];
}

test("restored Scout checkpoints distinguish incomplete research from a completed tool call", () => {
  for (const [details, status] of [
    [{ researchStatus: "complete" }, "tool-returned"],
    [{ researchStatus: "incomplete" }, "partial"],
    [{ partialAvailable: true }, "partial"],
  ]) {
    const result = select([user, ...research("lookup", details)]);
    assert.equal(result.status, "selected");
    assert.deepEqual(result.missing, []);
    assert.equal(result.sources.length, 1);
    const [source] = result.sources;
    assert.ok(isScoutCheckpointEvidence(source));
    assert.equal(source.status, status);
    assert.deepEqual(source.reference, reference);
  }
});

test("a previous request or a different brief cannot supply the owner record for a new Scout result", () => {
  const [call, entry, result] = research("lookup", {
    researchStatus: "complete",
  });
  for (const branch of [
    [user, entry, user, call, result],
    [user, call, owner({ ...reference, sha256: "c".repeat(64) }), result],
    [user, call, owner({ ...reference, bytes: reference.bytes + 1 }), result],
  ]) {
    const selected = select(branch);
    assert.equal(selected.status, "selected");
    assert.equal(selected.sources.length, 1);
    const [source] = selected.sources;
    assert.equal(source.callId, "lookup");
    assert.equal(isScoutCheckpointEvidence(source), false);
    assert.equal(Object.hasOwn(source, "reference"), false);
  }
});

test("ambiguous Scout results offer call IDs without exposing brief references", () => {
  const result = select([
    user,
    ...research("first", { researchStatus: "complete" }),
    ...research("second", { researchStatus: "incomplete" }),
  ]);
  assert.equal(result.status, "evidence-selection-needed");
  assert.deepEqual(
    result.candidates.map(({ callId, status }) => [callId, status]),
    [
      ["first", "tool-returned"],
      ["second", "partial"],
    ],
  );
  for (const candidate of result.candidates) {
    assert.equal(Object.hasOwn(candidate, "reference"), false);
  }
});
