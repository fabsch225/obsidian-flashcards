import { describe, expect, it } from "vitest";
import { convertLegacyMarkup } from "../src/migrate";
import { fixMarkup, parseAttributes, parseCards } from "../src/parser";

const card = (title: string, body: string, extra = "") =>
	`<div class="flashcard" title="${title}"${extra}></div>\n\n${body}\n\n<div class="flashcard-end"></div>`;

describe("parseAttributes", () => {
	it("handles double, single and unquoted values and entities", () => {
		expect(parseAttributes(` class=flashcard title="Define a covering map"`)).toEqual({
			class: "flashcard",
			title: "Define a covering map",
		});
		expect(parseAttributes(` class='flashcard x' data-deck="Topo/Cov" title="a &quot;b&quot;"`)).toEqual({
			class: "flashcard x",
			"data-deck": "Topo/Cov",
			title: 'a "b"',
		});
	});
});

describe("single cards", () => {
	it("parses the marker form with markdown, math and highlights", () => {
		const src = [
			"## Homotopy",
			'<div class="flashcard" title="Define homotopic" deck="Topology"></div>',
			"",
			"Let $f, g : X \\to Y$ be continuous. $f$ and $g$ are ==homotopic== if ...",
			"- with a list",
			"",
			'<div class="flashcard-end"></div>',
			"",
			"after",
		].join("\n");
		const { cards, warnings } = parseCards(src);
		expect(warnings).toEqual([]);
		expect(cards).toHaveLength(1);
		expect(cards[0]).toMatchObject({
			kind: "card",
			title: "Define homotopic",
			body: "Let $f, g : X \\to Y$ be continuous. $f$ and $g$ are ==homotopic== if ...\n- with a list",
			line: 1,
			endLine: 6,
			deck: "Topology",
			ord: 1,
		});
	});

	it("keeps arbitrary HTML and other divs inside the body", () => {
		const src = card("T", '<div class="callout">x</div>\n\n<span>y</span>');
		expect(parseCards(src).cards[0].body).toBe('<div class="callout">x</div>\n\n<span>y</span>');
	});

	it("ignores markers in code fences and frontmatter", () => {
		const src = ["---", 'x: <div class="flashcard" title="no"></div>', "---", "```html", card("no", "x"), "```"].join(
			"\n",
		);
		expect(parseCards(src).cards).toEqual([]);
	});

	it("reports structural problems", () => {
		const noTitle = '<div class="flashcard"></div>\n\nx\n\n<div class="flashcard-end"></div>';
		expect(parseCards(noTitle).warnings[0].message).toContain("without title");
		const unclosed = '<div class="flashcard" title="a"></div>\n\nx';
		expect(parseCards(unclosed).warnings[0].message).toContain("missing end marker");
		const twoStarts = card("a", "x").replace('<div class="flashcard-end"></div>', "") + "\n" + card("b", "y");
		const r = parseCards(twoStarts);
		expect(r.cards.map((c) => c.title)).toEqual(["b"]);
		expect(r.warnings[0].message).toContain("not closed");
		expect(parseCards('<div class="flashcard-end"></div>').warnings[0].message).toContain("without a matching");
		const noBlank = '<div class="flashcard" title="a"></div>\nx\n<div class="flashcard-end"></div>';
		const nb = parseCards(noBlank);
		expect(nb.cards).toHaveLength(1);
		expect(nb.warnings[0].message).toContain("blank line");
	});

	it("does not treat multi-line wrappers as markers", () => {
		const legacy = '<div class="flashcard" title="Q">\n\nA\n\n</div>';
		expect(parseCards(legacy).cards).toEqual([]);
	});

	it("numbers duplicate titles and reads explicit ids", () => {
		const { cards } = parseCards(card("Same", "a") + "\n\n" + card("same ", "b", ' id="k1"'));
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
			'<div class="flashcard-section" deck="Topo"></div>',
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
			'<div class="flashcard-end"></div>',
		].join("\n");
		const { cards, warnings } = parseCards(src);
		expect(warnings).toEqual([]);
		expect(cards.map((c) => [c.kind, c.title, c.line, c.deck])).toEqual([
			["section", "What happens if the total space is compact?", 3, "Topo"],
			["section", "Lifting criterion", 9, "Topo"],
		]);
		expect(cards[0].body).toBe("The covering is finite.\n\n#### Proof sketch\nFibres are discrete and closed.");
		expect(cards[1].body).toBe("$f_*\\pi_1(Y) \\subseteq p_*\\pi_1(E)$\n\n```\n### not a heading\n```");
	});

	it("respects configured class names", () => {
		const src = '<div class="q" title="x"></div>\n\ny\n\n<div class="q-end"></div>\n\n' + card("z", "w");
		const { cards } = parseCards(src, { cardClass: "q", sectionClass: "qs", endClass: "q-end" });
		expect(cards.map((c) => c.title)).toEqual(["x"]);
	});
});

describe("callouts", () => {
	it("reduces a card whose answer is a callout to the callout content", () => {
		const body = [
			"> [!theorem] Existence of the universal covering",
			"> Let $X$ be path-connected, locally path-connected and semilocally simply connected.",
			">",
			"> > [!note] nested callouts survive",
			"> > inner",
		].join("\n");
		const [c] = parseCards(card("When does a space have a universal covering?", body)).cards;
		expect(c.callout).toBe("theorem");
		expect(c.body).toBe(
			[
				"Let $X$ be path-connected, locally path-connected and semilocally simply connected.",
				"",
				"> [!note] nested callouts survive",
				"> inner",
			].join("\n"),
		);
	});

	it("accepts fold markers and uses the callout title as fallback question", () => {
		const src =
			'<div class="flashcard"></div>\n\n> [!theorem]- Existence of the universal covering\n> body\n\n<div class="flashcard-end"></div>';
		const [c] = parseCards(src).cards;
		expect([c.title, c.body, c.callout]).toEqual(["Existence of the universal covering", "body", "theorem"]);
	});

	it("leaves plain quotes, partial callouts and disabled unwrapping alone", () => {
		expect(parseCards(card("Q", "> [1] Hatcher, p. 43")).cards[0].callout).toBeUndefined();
		expect(parseCards(card("Q", "intro\n\n> [!note] x\n> y")).cards[0].body).toBe("intro\n\n> [!note] x\n> y");
		expect(parseCards(card("Q", "> [!a] x\n> y\n\n> [!b] z")).cards[0].callout).toBeUndefined();
		expect(parseCards(card("Q", "> [!a] x\n> y"), { unwrapCallouts: false }).cards[0].body).toBe("> [!a] x\n> y");
	});

	it("unwraps callouts in card sections", () => {
		const src = '<div class="flashcard-section"></div>\n\n## Q\n> [!proof]\n> because\n\n<div class="flashcard-end"></div>';
		expect(parseCards(src).cards[0]).toMatchObject({ title: "Q", body: "because", callout: "proof" });
	});
});

describe("fixMarkup", () => {
	it("inserts the blank line after markers, idempotently", () => {
		const src = '<div class="flashcard" title="a"></div>\nx\n<div class="flashcard-end"></div>\ny';
		const fixed = fixMarkup(src);
		expect(fixed).toBe('<div class="flashcard" title="a"></div>\n\nx\n<div class="flashcard-end"></div>\n\ny');
		expect(fixMarkup(fixed)).toBe(fixed);
	});
});

describe("convertLegacyMarkup", () => {
	it("turns wrapper divs into markers and keeps attributes", () => {
		const src = [
			"# Homotopy",
			'<div class="card" title="Define homotopic" deck="Topo">',
			"",
			"Let $f$ ... ==homotopic== ...",
			"<div>nested</div>",
			"",
			"</div>",
			'<div class="card-section">',
			"### Q",
			"A",
			"</div>",
			"```",
			'<div class="card" title="in code">',
			"```",
		].join("\n");
		const { source, converted } = convertLegacyMarkup(src);
		expect(converted).toBe(2);
		expect(source).toBe(
			[
				"# Homotopy",
				'<div class="flashcard" title="Define homotopic" deck="Topo"></div>',
				"",
				"Let $f$ ... ==homotopic== ...",
				"<div>nested</div>",
				"",
				'<div class="flashcard-end"></div>',
				"",
				'<div class="flashcard-section"></div>',
				"",
				"### Q",
				"A",
				'<div class="flashcard-end"></div>',
				"",
				"```",
				'<div class="card" title="in code">',
				"```",
			].join("\n"),
		);
		const parsed = parseCards(source);
		expect(parsed.cards.map((c) => c.title)).toEqual(["Define homotopic", "Q"]);
		expect(convertLegacyMarkup(source).converted).toBe(0);
	});

	it("converts wrappers that already use the new class names", () => {
		const src = '<div class="flashcard" title="T">\n\nA\n\n</div>';
		const { source } = convertLegacyMarkup(src, { card: ["flashcard"], section: [] });
		expect(parseCards(source).cards[0]).toMatchObject({ title: "T", body: "A" });
	});
});
