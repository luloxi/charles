import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("page template closes the script tag without escaping", () => {
  const html = fs.readFileSync(new URL("../src/page.html", import.meta.url), "utf8");
  assert.ok(html.includes("<\/script>"));
  assert.ok(!html.includes("<\\/script>"));
  assert.ok(!/<\\\//.test(html));
});
