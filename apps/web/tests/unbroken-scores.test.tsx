import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { unbrokenScores, unbrokenScoresHtml } from "@byline/ui";

const render = (title: string) => renderToStaticMarkup(<h2>{unbrokenScores(title)}</h2>);

describe("scores in headlines", () => {
  it("keeps hyphen and en dash scores on one line", () => {
    expect(render("Ninety Six goes 2-3 in tournaments")).toBe('<h2>Ninety Six goes <span class="unbroken-score">2-3</span> in tournaments</h2>');
    expect(render("Wildcats win 28–26")).toContain('<span class="unbroken-score">28–26</span>');
  });

  it("leaves other hyphens and plain headlines alone", () => {
    expect(render("After two-competition day")).toBe("<h2>After two-competition day</h2>");
  });

  it("wraps scores in HTML headlines without touching tags", () => {
    expect(unbrokenScoresHtml('A <em data-id="4-5">63-0</em> win')).toBe('A <em data-id="4-5"><span class="unbroken-score">63-0</span></em> win');
  });
});
