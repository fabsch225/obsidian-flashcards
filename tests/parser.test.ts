import { describe, expect, it } from "vitest";
import { normalizeMarkup, parseAttributes, parseCards } from "../src/parser";

describe("parseAttributes", () => {
	it("handles quotes, unquoted and comma separated attributes", () => {
		expect(parseAttributes(` class=implicit-card, title="Define a Covering map"`)).toEqual({
			class: "implicit-card",
			title: "Define a Covering map",
		});
		expect(parseAttributes(` class='card x' data-deck="Topo/Cov" title="a &quot;b&quot;"`)).toEqual({
			class: "card x",
			"data-deck": "Topo/Cov",
			title: 'a "b"',
		});
	});
});

describe("single cards", () => {
	it("parses a card with markdown body", () => {
		const src = [
			"# Note",
			'<div class="card" title="Define a covering map" deck="Topology">',
			"",
			"A map $p: E \\to X$ such that",
			"- every point has an evenly covered neighbourhood",
			"",
			"</div>",
			"after",
		].join("\n");
		const { cards, warnings } = parseCards(src);
		expect(warnings).toEqual([]);
		expect(cards).toHaveLength(1);
		expect(cards[0]).toMatchObject({
			kind: "card",
			title: "Define a covering map",
			body: "A map $p: E \\to X$ such that\n- every point has an evenly covered neighbourhood",
			line: 1,
			endLine: 6,
			deck: "Topology",
			ord: 1,
		});
	});

	it("supports nested plain divs and single-line cards", () => {
		const src = [
			'<div class="card" title="T1">',
			"",
			"<div>inner</div>",
			'<div class="callout">',
			"x",
			"</div>",
			"",
			"</div>",
			'<div class="card" title="T2">short answer</div>',
		].join("\n");
		const { cards } = parseCards(src);
		expect(cards.map((c) => [c.title, c.body])).toEqual([
			["T1", '<div>inner</div>\n<div class="callout">\nx\n</div>'],
			["T2", "short answer"],
		]);
	});

	it("ignores markup in code fences and frontmatter, warns on problems", () => {
		const src = [
			"---",
			'x: <div class="card" title="no">',
			"---",
			"```html",
			'<div class="card" title="no">',
			"```",
			'<div class="card">',
			"",
			"no title",
			"",
			"</div>",
			'<div class="card" title="unclosed">',
		].join("\n");
		const { cards, warnings } = parseCards(src);
		expect(cards).toEqual([]);
		expect(warnings.map((w) => w.line)).toEqual([11, 6]);
	});

	it("numbers duplicate titles and reads explicit ids", () => {
		const src = [
			'<div class="card" title="Same">a</div>',
			'<div class="card" title="same " id="k1">b</div>',
		].join("\n");
		const { cards } = parseCards(src);
		expect(cards.map((c) => [c.ord, c.explicitId])).toEqual([
			[1, undefined],
			[2, "k1"],
		]);
	});
});

describe("card sections", () => {
	it("uses the shallowest heading level inside the section", () => {
		const src = [
			"## Coverings",
			"intro",
			'<div class="card-section" deck="Topo">',
			"",
			"### What happens if the total space is compact?",
			"The covering is finite.",
			"",
			"#### Proof sketch",
			"Fibres are discrete and closed.",
			"",
			"### Lifting criterion ^abc",
			"$f_*\\pi_1(Y) \\subseteq p_*\\pi_1(E)$",
			"",
			"```",
			"### not a heading",
			"```",
			"",
			"</div>",
		].join("\n");
		const { cards, warnings } = parseCards(src);
		expect(warnings).toEqual([]);
		expect(cards.map((c) => [c.kind, c.title, c.line, c.deck])).toEqual([
			["section", "What happens if the total space is compact?", 4, "Topo"],
			["section", "Lifting criterion", 10, "Topo"],
		]);
		expect(cards[0].body).toBe("The covering is finite.\n\n#### Proof sketch\nFibres are discrete and closed.");
		expect(cards[1].body).toBe("$f_*\\pi_1(Y) \\subseteq p_*\\pi_1(E)$\n\n```\n### not a heading\n```");
	});

	it("accepts the user's compact form without blank lines but warns", () => {
		const src = [
			'<div class="card-section">',
			"### What happens if the total space is compact",
			"The covering is finite",
			"</div>",
		].join("\n");
		const { cards, warnings } = parseCards(src);
		expect(cards).toHaveLength(1);
		expect(cards[0].body).toBe("The covering is finite");
		expect(warnings).toHaveLength(2);
	});

	it("respects configured class names", () => {
		const src = '<div class="q" title="x">y</div>\n<div class="card" title="z">w</div>';
		const { cards } = parseCards(src, { cardClass: "q", sectionClass: "qs" });
		expect(cards.map((c) => c.title)).toEqual(["x"]);
	});
});

describe("normalizeMarkup", () => {
	it("inserts the blank lines Obsidian needs", () => {
		const src = '<div class="card-section">\n### Q\nA\n</div>\n<div class="other">\nx\n</div>';
		expect(normalizeMarkup(src)).toBe(
			'<div class="card-section">\n\n### Q\nA\n\n</div>\n<div class="other">\nx\n</div>',
		);
		expect(normalizeMarkup(normalizeMarkup(src))).toBe(normalizeMarkup(src));
	});
});
