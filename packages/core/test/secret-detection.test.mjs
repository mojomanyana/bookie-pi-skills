import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { createConceptWithPolicy } from "../dist/index.js";
import {
  containsDetectedSecret,
  createSecretByteScanner,
} from "../dist/vault-secret-detection.js";
import {
  describedKeys,
  knownKeys,
  ordinaryNotes,
  packageKeys,
} from "./fixtures/secret-notes.mjs";

const validVault = resolve(
  import.meta.dirname,
  "../../../fixtures/valid-vault",
);
const notePath = "projects/fixture/tasks/note.md";

async function temporaryVault(t) {
  const parent = await mkdtemp(join(tmpdir(), "bookie-secret-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const vault = join(parent, "vault");
  await cp(validVault, vault, { recursive: true });
  return vault;
}

const save = (vault, bodyText, title = "New note") =>
  createConceptWithPolicy(vault, {
    path: notePath,
    frontmatter: {
      type: "Task",
      title,
      status: "draft",
      generated: { by: "human:secret-test", at: "2026-12-29T20:00:00Z" },
      bookie: {
        profile: "1.0",
        uid: "TSK-0000000000000000000000000A",
        project: "/projects/fixture/project.md",
        state: "ready",
        created_at: "2026-12-29T20:00:00Z",
      },
    },
    bodyText,
  });

async function assertRefused(vault, result, secret) {
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.diagnostics.map(({ code }) => code),
    ["WRITE-SECRET"],
  );
  assert.equal(JSON.stringify(result).includes(secret), false);
  await assert.rejects(readFile(join(vault, notePath)), { code: "ENOENT" });
}

/** The same answer as a file gets that is read in two pieces. */
function scanned(text, split) {
  const bytes = Buffer.from(text);
  const scanner = createSecretByteScanner();
  return (
    scanner.push(bytes.subarray(0, split)) ||
    scanner.push(bytes.subarray(split)) ||
    scanner.finish()
  );
}

for (const [kind, key] of Object.entries(packageKeys)) {
  test(`the core refuses a note with a key of this kind: ${kind}`, async (t) => {
    const vault = await temporaryVault(t);
    const refused = await save(vault, `The build uses ${key} for now.\n`);
    await assertRefused(vault, refused, key);
    await assertRefused(vault, await save(vault, "Text.\n", key), key);
  });
}

test("max_tokens alone is saved, with a key it is not", async (t) => {
  const vault = await temporaryVault(t);
  const settings = "The model runs with max_tokens: 4096, temperature: 0.2.\n";
  for (const [kind, key] of Object.entries(packageKeys))
    await assertRefused(
      vault,
      await save(vault, `${settings}The key for ${kind} is ${key}.\n`),
      key,
    );
  const saved = await save(vault, settings, "max_tokens: 4096");
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.match(await readFile(join(vault, notePath), "utf8"), /temperature/u);
  // A field may hold the number as a text.
  assert.equal(containsDetectedSecret({ max_tokens: "4096" }), false);
  assert.equal(containsDetectedSecret({ max_tokens: packageKeys.npm }), true);
  assert.equal(containsDetectedSecret({ max_tokens: "pineapple" }), true);
});

test("a text that holds a key is refused, whatever the kind and wherever it stands", () => {
  for (const [kind, key] of Object.entries(knownKeys))
    for (const text of [
      key,
      `The build uses ${key} for the registry.`,
      `max_tokens: 4096, temperature: 0.2\nThe build uses ${key}.`,
      `"${key}"`,
      `The key: \`${key}\`, for the registry.`,
      `<${key}>`,
      `(${key})`,
    ])
      assert.equal(containsDetectedSecret(text), true, `${kind}: ${text}`);
  for (const text of describedKeys)
    for (const note of [
      text,
      `max_tokens: 4096\n${text}`,
      `${text}\nThe rest is open.`,
      `- Setup\n- ${text}\n- Tests`,
    ])
      assert.equal(containsDetectedSecret(note), true, note);
});

test("ordinary notes about passwords, tokens and limits are not refused", () => {
  assert.ok(ordinaryNotes.length >= 40);
  assert.deepEqual(ordinaryNotes.filter(containsDetectedSecret), []);
  assert.equal(containsDetectedSecret(ordinaryNotes.join("\n")), false);
  for (const note of ordinaryNotes)
    assert.equal(containsDetectedSecret(`- Setup\n- ${note}\n`), false, note);
});

test("a file gets the same answer as a text, wherever it is split", () => {
  for (const text of [...Object.values(knownKeys), ...describedKeys]) {
    // A file is read as bytes, so only labels in plain ASCII letters are known there.
    if (/[^\p{ASCII}]/u.test(text)) continue;
    const line = `First line.\n${text}`;
    for (let split = 0; split <= line.length; split += 1)
      assert.equal(scanned(line, split), true, `${text} split ${split}`);
  }
  for (const text of ordinaryNotes) {
    const file = `${"x".repeat(1_100)}\n${text}\n${"y".repeat(1_100)}`;
    for (let split = 1_090; split <= 1_110 + text.length; split += 1)
      assert.equal(scanned(file, split), false, `${text} split ${split}`);
  }
});

test("a file without line breaks gets the same answer as a text, too", () => {
  for (const note of [...describedKeys, ...ordinaryNotes]) {
    if (/[^\p{ASCII}]/u.test(note)) continue;
    const text = `${"lorem ipsum ".repeat(60)}${note.replaceAll("\n", " ")} ${"lorem ipsum ".repeat(120)}`;
    const expected = containsDetectedSecret(text);
    // From here on the part that is read again begins inside of the note.
    for (let split = 1_730; split <= text.length; split += 7)
      assert.equal(scanned(text, split), expected, `${note} split ${split}`);
  }
});

test("a long text is judged quickly, however often it names a token or a password", () => {
  for (const part of [
    "password: required ",
    "token: rotated every day ",
    "the password for staging ",
    "curl mysql sshpass --token ",
    "key-",
    "Bearer eyJ-SG.-npm_-pypi- ",
    "tokens (",
    "-eyJ",
    "?token=a&",
    "token: [x y ",
    "password: is a ",
    "token Ab1Cd2Ef3Gh4Ij5Kl6Mn7 ",
  ]) {
    const text = part.repeat(Math.ceil(200_000 / part.length));
    const started = performance.now();
    containsDetectedSecret(text);
    const taken = performance.now() - started;
    assert.ok(taken < 2_000, `${part}: ${Math.round(taken)} ms`);
  }
});
