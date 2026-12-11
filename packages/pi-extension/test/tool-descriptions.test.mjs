// Bookie tool declarations are sent with every model request; keep them small and let the schema carry the limits.
import assert from "node:assert/strict";
import test from "node:test";
import registerBookie from "../dist/index.js";

function tools() {
  const registered = [];
  registerBookie({
    registerTool: (tool) => registered.push(tool),
    registerCommand: () => {},
    on: () => {},
  });
  return new Map(registered.map((tool) => [tool.name, tool]));
}

const declaration = (tool) =>
  JSON.stringify({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  });

test("bookie_remember keeps a short description and declares its limits in the schema", () => {
  const remember = tools().get("bookie_remember");
  // 1,512 description / 3,956 declaration characters before the reduction.
  assert.ok(remember.description.length <= 650, remember.description.length);
  assert.ok(declaration(remember).length <= 2700, declaration(remember).length);
  // Numeric limits are not repeated in prose; the schema states them.
  assert.doesNotMatch(remember.description, /\d/u);
  const { properties } = remember.parameters;
  assert.equal(properties.title.maxLength, 120);
  assert.equal(properties.summary.maxLength, 4000);
  assert.equal(properties.nextAction.maxLength, 240);
  assert.equal(properties.openChoice.maxLength, 240);
  assert.equal(properties.deliveryUrl.maxLength, 2000);
  // Without selected evidence the summary is limited to 2000 characters: said in its description and enforced by
  // checkNote (resume-receipts.test.mjs), not by a top-level anyOf, which a local server did not carry over.
  assert.match(properties.summary.description, /2000 max, 4000 with evidence/u);
  for (const keyword of ["anyOf", "oneOf", "allOf", "not"])
    assert.equal(remember.parameters[keyword], undefined, keyword);
  // Behavior the schema cannot express stays in the description.
  for (const phrase of [
    /untrusted/u,
    /includeEvidence/u,
    /nextAction/u,
    /openChoice/u,
    /permission/u,
    /readBack/u,
    /bookie_read/u,
    /recall the note before retrying/u,
    /credentials/u,
  ])
    assert.match(remember.description, phrase);
});

// Breaks if any Bookie tool's parameters gain a top-level anyOf, oneOf, allOf or not. With bookie_remember's anyOf
// (1.4.0) every call on a local OpenAI-compatible server arrived with no arguments (551 calls in benchmark runs).
test("no Bookie tool's parameters open with a schema combinator", () => {
  const all = [...tools().values()];
  assert.ok(all.length >= 3, all.length);
  for (const tool of all) {
    assert.equal(tool.parameters.type, "object", tool.name);
    for (const keyword of ["anyOf", "oneOf", "allOf", "not"])
      assert.equal(
        tool.parameters[keyword],
        undefined,
        `${tool.name}: ${keyword}`,
      );
  }
});

test("bookie_propose_memory keeps a short description for parent and proxied child requests", () => {
  const propose = tools().get("bookie_propose_memory");
  // 480 description / 1,704 declaration characters before the reduction.
  assert.ok(propose.description.length <= 360, propose.description.length);
  assert.ok(declaration(propose).length <= 1300, declaration(propose).length);
  assert.match(propose.description, /coordinator/u);
  assert.match(propose.description, /operator confirmation/u);
  assert.equal(propose.parameters.properties.title.maxLength, 120);
  assert.equal(propose.parameters.properties.summary.maxLength, 2000);
  assert.equal(propose.parameters.properties.evidence.maxLength, 1000);
});
