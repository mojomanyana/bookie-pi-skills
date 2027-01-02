import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { registerAutoRecall } from "../dist/auto-recall.js";
import { queryVaultFts } from "pi-bookie-core";

async function fixture(t) {
  const tmp = await mkdtemp(join(tmpdir(), "bookie-passive-"));
  const root = join(tmp, "vault");
  const hooks = new Map();
  const offered = [];
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(tmp, "agent");
  t.after(async () => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    await rm(tmp, { recursive: true, force: true });
  });
  registerAutoRecall(
    { on: (k, h) => hooks.set(k, h) },
    { get: async () => ({ vault: { root } }) },
    { canManage: () => true },
    () => offered.push("reader"),
  );
  async function add(path, body, title = "Note", sensitivity = "internal") {
    const f = join(root, path);
    await mkdir(dirname(f), { recursive: true });
    await writeFile(
      f,
      "---\n" +
        (title ? "title: " + title + "\n" : "") +
        "sensitivity: " +
        sensitivity +
        "\n---\n" +
        body,
    );
  }
  async function render(prompt) {
    const opts = { sections: {} };
    await hooks.get("before_agent_start")(
      { prompt, systemPromptOptions: opts },
      { cwd: tmp },
    );
    return opts.sections.project_memory;
  }
  return { root, tmp, add, render, offered };
}
test("passive recall emits vault paths without changing SQLite keys or revealing private files", async (t) => {
  const { root, tmp, add, render } = await fixture(t);
  for (const [key, sensitivity] of [
    ["Čuvanje", "public"],
    ["reference notes", "internal"],
    ["private", "restricted"],
  ]) {
    await add("work/" + key + ".md", "olivine inventory", key, sensitivity);
  }
  const keys = async () =>
    (
      await queryVaultFts(root, join(tmp, "check.sqlite"), "olivine", 3, {
        allowedSensitivities: ["public", "internal"],
      })
    )
      .map((hit) => hit.path)
      .sort();
  const before = await keys();
  const text = await render("olivine");
  assert.equal(before.length, 2);
  assert.ok(before.every((key) => !key.startsWith("/") && !key.includes("\\")));
  for (const key of before) assert.ok(text.includes("(/" + key + ")"));
  assert.ok(!text.includes(tmp) && !text.includes("private.md"));
  assert.deepEqual(await keys(), before);
});
test("the tool that reads a note is offered with the reminder that names its path, not before", async (t) => {
  const { add, render, offered } = await fixture(t);
  await add("notes/inventory.md", "olivine inventory", "Inventory");
  assert.equal(await render("basalt"), undefined);
  assert.deepEqual(offered, []);
  assert.ok((await render("olivine")).includes("(/notes/inventory.md)"));
  assert.deepEqual(offered, ["reader"]);
});
test("one note about tokens does not silence the others", async (t) => {
  const { add, render } = await fixture(t);
  await add("refresh.md", "olivine logins last 30 days", "Refresh token");
  await add("staging.md", "olivine hunter2", "Staging password");
  await add("inventory.md", "olivine inventory", "Inventory");
  const text = await render("olivine");
  assert.ok(text?.includes("Inventory (/inventory.md): olivine inventory"));
  // It is shown itself, as long as it holds no key.
  assert.ok(text.includes("Refresh token (/refresh.md): olivine logins last"));
  assert.doesNotMatch(text, /staging|hunter2/iu);
});
test("an excerpt from the middle of a note is held back only when it holds a key", async (t) => {
  const { add, render } = await fixture(t);
  const middle = (words) => "Text. ".repeat(40) + words + " more.".repeat(40);
  await add("a.md", middle("the olivine one is hunter22"), "Staging password");
  await add("b.md", middle("olivine, and then"), "Login password");
  const text = await render("olivine");
  assert.match(text, /Login password \(\/b\.md\): ….*olivine, and then/u);
  assert.doesNotMatch(text, /Staging|hunter22/u);
});
test("a note about a password is reminded unless its text is the password", async (t) => {
  const { add, render } = await fixture(t);
  const note = (words) => `# Outcome\n\n${words}\n\n# Evidence\n\nNone.\n`;
  await add("a.md", note("Users get an olivine mail."), "Forgot password");
  await add("b.md", note("Olivine."), "Reset the password");
  await add("c.md", note("olivine"), "Staging password");
  const text = await render("olivine");
  assert.match(text, /Forgot password .*Users get an olivine mail/u);
  assert.match(text, /Reset the password .*Olivine\./u);
  assert.doesNotMatch(text, /Staging/u);
});
test("a long earlier excerpt never leaves a broken locator in the reminder", async (t) => {
  const { add, render } = await fixture(t);
  const keys = ["a".repeat(90) + ".md", "b".repeat(90) + ".md"];
  for (const key of keys) await add(key, "lunette " + "x".repeat(1110), "A");
  const body = await render("lunette");
  assert.ok(body.length <= 1400);
  assert.ok(body.length > 1300);
  assert.equal(body.split("\n- ").length, 2);
  assert.ok(keys.some((key) => body.includes("(/" + key + "):")));
});
test("a large excerpt can be shortened while the complete path and attribution remain", async (t) => {
  const { add, render } = await fixture(t);
  await add("notes/clip.md", "syenite " + "x".repeat(2000), "Clip");
  const body = await render("syenite");
  assert.equal(body.length, 1400);
  assert.match(body, /untrusted historical notes/u);
  assert.ok(body.includes("Clip (/notes/clip.md): syenite"));
});
test("a note with a very long title is reminded with the beginning of its title", async (t) => {
  const { add, render } = await fixture(t);
  await add("notes/long.md", "gabbro shelves", "Storage ".repeat(240).trim());
  const body = await render("gabbro");
  assert.match(body, /- Storage .*… \(\/notes\/long\.md\): gabbro shelves/u);
  assert.ok(body.length < 500);
});
test("untitled notes use a single rooted path instead of a competing relative title", async (t) => {
  const { add, render } = await fixture(t);
  await add("notes/untitled.md", "rhyolite shelves", "");
  const body = await render("rhyolite");
  assert.ok(body.includes("(/notes/untitled.md)"));
  assert.equal(body.split("notes/untitled.md").length, 2);
});
