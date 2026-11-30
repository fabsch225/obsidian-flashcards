import { describe, expect, it } from "vitest";
import { normalizeMarkup, parseAttributes, parseCards } from "../src/parser";

describe("parseAttributes", () => {
	it("handles double, single and unquoted values", () => {
		expect(parseAttributes(` class=card title="Define a Covering map"`)).toEqual({
			class: "card",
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

describe("callouts", () => {
	it("reduces a card whose answer is a callout to the callout content", () => {
		const src = [
			'<div class="card" title="State Seifert and Van Kampen">',
			"",
			"> [!theorem] Seifert and Van Kampen",
			"> Let $X = U \\cup V$ with $U, V, U \\cap V$ open and path-connected. Then",
			"> $$\\pi_1(X) \\cong \\pi_1(U) *_{\\pi_1(U \\cap V)} \\pi_1(V)$$",
			">",
			"> > [!note] nested callouts survive",
			"> > inner",
			"",
			"</div>",
		].join("\n");
		const [c] = parseCards(src).cards;
		expect(c.title).toBe("State Seifert and Van Kampen");
		expect(c.callout).toBe("theorem");
		expect(c.body).toBe(
			[
				"Let $X = U \\cup V$ with $U, V, U \\cap V$ open and path-connected. Then",
				"$$\\pi_1(X) \\cong \\pi_1(U) *_{\\pi_1(U \\cap V)} \\pi_1(V)$$",
				"",
				"> [!note] nested callouts survive",
				"> inner",
			].join("\n"),
		);
	});

	it("accepts fold markers and uses the callout title as fallback question", () => {
		const src = '<div class="card">\n\n> [!theorem]- Seifert and Van Kampen\n> body\n\n</div>';
		const [c] = parseCards(src).cards;
		expect([c.title, c.body, c.callout]).toEqual(["Seifert and Van Kampen", "body", "theorem"]);
	});

	it("treats a plain quote starting with [x] as a quote, not a callout", () => {
		const src = '<div class="card" title="Q">\n\n> [1] Hatcher, p. 43\n\n</div>';
		const [c] = parseCards(src).cards;
		expect([c.body, c.callout]).toEqual(["> [1] Hatcher, p. 43", undefined]);
	});

	it("keeps callouts that are only part of the answer, and can be disabled", () => {
		const mixed = '<div class="card" title="Q">\n\nintro\n\n> [!note] x\n> y\n\n</div>';
		expect(parseCards(mixed).cards[0].body).toBe("intro\n\n> [!note] x\n> y");
		const two = '<div class="card" title="Q">\n\n> [!a] x\n> y\n\n> [!b] z\n\n</div>';
		expect(parseCards(two).cards[0].callout).toBeUndefined();
		const one = '<div class="card" title="Q">\n\n> [!a] x\n> y\n\n</div>';
		expect(parseCards(one, { unwrapCallouts: false }).cards[0].body).toBe("> [!a] x\n> y");
	});

	it("unwraps callouts in card sections", () => {
		const src = '<div class="card-section">\n\n## Q\n> [!proof]\n> because\n\n</div>';
		expect(parseCards(src).cards[0]).toMatchObject({ title: "Q", body: "because", callout: "proof" });
	});

	it("hints at '<div>' used as closing tag", () => {
		const src = '<div class="card" title="Q">\n> [!theorem] T\n> body\n<div>';
		const { cards, warnings } = parseCards(src);
		expect(cards).toEqual([]);
		expect(warnings[0].message).toContain('Line 4 has "<div>"');
	});
});
