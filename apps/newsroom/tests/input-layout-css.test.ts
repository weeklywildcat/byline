import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const adaptTouchLayout = require("@byline/newsroom-ui/postcss-input-layout");
const newsroomCSS = require("../postcss/byline-ui.cjs");

describe("input layout CSS", () => {
  it("keeps native coarse rules off Chromebooks, and enables the same scoped rules with actual touch", () => {
    const root = postcss.parse(`@media (any-pointer: coarse), (max-width: 767px) {
      .byline-ui-root .toolbar, .byline-ui-root .hit::after { min-height: 44px; }
    }`);
    adaptTouchLayout(root);
    const css = root.toString();
    expect(css).toContain(":where(html:not(:has(#byline-chromebook-input))) .byline-ui-root .toolbar");
    expect(css).toContain(':where(html[data-byline-input-mode="touch"]) .byline-ui-root .hit::after');
    expect(css).toContain("@media (max-width: 767px) {\n      .byline-ui-root .toolbar");
  });

  it("covers the real compiled Tailwind touch utilities, editor canvas and raw poll/login rules", async () => {
    for (const [file, needle] of [
      ["newsroom.css", "any-pointer-coarse\\:min-h-11"],
      ["newsroom.css", "byline-gutter-inserter"],
      ["polls-logic.css", "poll-logic-touch"],
      ["login.css", "byline-login-remember"]
    ]) {
      const from = fileURLToPath(new URL(`../src/ui/${file}`, import.meta.url));
      const result = await postcss([newsroomCSS()]).process(readFileSync(from, "utf8"), { from });
      expect(result.css).toContain(`:where(html[data-byline-input-mode="touch"]) .byline-ui-root .${needle}`);
      expect(result.css).toContain(`:where(html:not(:has(#byline-chromebook-input))) .byline-ui-root .${needle}`);
    }
  }, 30_000);
});
