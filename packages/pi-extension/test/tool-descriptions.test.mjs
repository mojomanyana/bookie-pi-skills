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

test("bookie_remember keeps a short description and declares no limit of length", () => {
  const remember = tools().get("bookie_remember");
  // 1,512 description / 3,956 declaration characters before the reduction, 200 / 1,122 after it.
  assert.ok(remember.description.length <= 200, remember.description.length);
  assert.ok(declaration(remember).length <= 1000, declaration(remember).length);
  // A long note is saved. The refusal of one that is far too long names its size.
  assert.doesNotMatch(remember.description, /\d/u);
  assert.doesNotMatch(declaration(remember), /maxLength|maxItems/u);
  const { properties } = remember.parameters;
  // Only what a routine note needs is declared; the code behind the other fields stays for its other callers.
  assert.deepEqual(Object.keys(properties), [
    "title",
    "summary",
    "replaces",
    "nextAction",
    "openChoice",
    "deliveryUrl",
  ]);
  // What the person loses or gains without noticing is said where the field is filled in.
  assert.match(properties.replaces.description, /no longer reminded/u);
  assert.match(properties.openChoice.description, /X, or Y\?.*answer buttons/u);
  assert.match(
    properties.deliveryUrl.description,
    /saved only if this link is in the final reply/u,
  );
  for (const keyword of ["anyOf", "oneOf", "allOf", "not"])
    assert.equal(remember.parameters[keyword], undefined, keyword);
  // Behavior the schema cannot express stays in the description.
  for (const phrase of [/untrusted/u, /whether it was saved/u, /credentials/u])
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
  assert.ok(declaration(propose).length <= 1180, declaration(propose).length);
  assert.match(propose.description, /coordinator/u);
  assert.match(propose.description, /operator confirmation/u);
  assert.doesNotMatch(declaration(propose), /maxLength|maxItems/u);
});
