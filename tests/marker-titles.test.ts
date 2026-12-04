import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { titlesByLine } from "../src/marker-titles";

describe("marker titles", () => {
	it("maps each start marker line to its question, including callout titles", () => {
		const doc = Text.of([
			"# Schemata",
			'<div class="flashcard"></div>',
			"",
			"> [!definition] Functorial characterization of Spec.",
			"> For any ring $A$ the functor ...",
			"",
			'<div class="flashcard-end"></div>',
			"",
			'<div class="flashcard" title="Define an affine scheme"></div>',
			"",
			"A locally ringed space isomorphic to $\\operatorname{Spec} A$.",
			"",
			'<div class="flashcard-end"></div>',
		]);
		expect([...titlesByLine(doc)]).toEqual([
			[2, "Functorial characterization of Spec."],
			[9, "Define an affine scheme"],
		]);
	});
});
