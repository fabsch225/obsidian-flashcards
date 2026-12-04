import { describe, expect, it } from "vitest";
import {
	browseRows,
	filterCounts,
	filterRows,
	intervalLabel,
	relativeDue,
	sortRows,
	stateLabel,
} from "../src/browse";
import { parseCards } from "../src/parser";
import { buildQueue, type IndexedCard, inScope, resolveDeck } from "../src/queue";
import { State } from "../src/scheduler";
import { emptyStore, syncFiles } from "../src/store";

const now = new Date("2026-12-04T10:00:00Z");
const day = 86_400_000;
const card = (t: string, b: string) => `<div class="flashcard" title="${t}"></div>\n\n${b}\n\n<div class="flashcard-end"></div>`;

function setup() {
	const data = emptyStore();
	let n = 0;
	const files = [
		{ path: "Topo/Coverings.md", src: [card("Define a covering map", "A"), card("Lifting criterion", "B")].join("\n\n") },
		{ path: "Algebra/Groups.md", src: [card("Sylow I", "C"), card("Define a  normal   subgroup", "D")].join("\n\n") },
	].map((f) => ({ path: f.path, cards: parseCards(f.src).cards }));
	const res = syncFiles(data, files, now, () => "c" + ++n);
	const index: IndexedCard[] = files.flatMap((f) =>
		f.cards.map((c) => ({ id: res.ids.get(c)!, path: f.path, deck: resolveDeck(c, undefined, f.path), card: c })),
	);
	const set = (id: string, patch: Partial<(typeof data.cards)[string]["fsrs"]>, suspended = false) => {
		Object.assign(data.cards[id].fsrs, patch);
		if (suspended) data.cards[id].suspended = true;
	};
	// c1 review overdue, c2 review due later, c3 learning due, c4 new suspended
	set("c1", { state: State.Review, due: new Date(now.getTime() - 2 * day).toISOString(), scheduled_days: 12, difficulty: 6.2, reps: 5, lapses: 1 });
	set("c2", { state: State.Review, due: new Date(now.getTime() + 3 * day).toISOString(), scheduled_days: 40, difficulty: 3.1, reps: 3 });
	set("c3", { state: State.Learning, due: new Date(now.getTime() - 60_000 * 5).toISOString(), scheduled_days: 0, difficulty: 7, reps: 1 });
	set("c4", {}, true);
	return { data, index };
}

describe("card browser rows", () => {
	it("builds rows with plain questions, note names and due flags", () => {
		const { data, index } = setup();
		const rows = browseRows(index, data, now);
		expect(rows.map((r) => [r.id, r.question, r.note, r.deck, r.isDue])).toEqual([
			["c1", "Define a covering map", "Coverings", "Topo", true],
			["c2", "Lifting criterion", "Coverings", "Topo", false],
			["c3", "Sylow I", "Groups", "Algebra", true],
			["c4", "Define a normal subgroup", "Groups", "Algebra", false],
		]);
		expect(rows.map(stateLabel)).toEqual(["Review", "Review", "Learning", "Suspended"]);
		expect(rows[3].due).toBeNull();
	});

	it("filters by state and search words, and counts per filter", () => {
		const { data, index } = setup();
		const rows = browseRows(index, data, now);
		expect(filterCounts(rows)).toEqual({ all: 4, due: 2, new: 0, learning: 1, review: 2, suspended: 1 });
		expect(filterRows(rows, "due", "").map((r) => r.id)).toEqual(["c1", "c3"]);
		expect(filterRows(rows, "all", "define").map((r) => r.id)).toEqual(["c1", "c4"]);
		expect(filterRows(rows, "all", "define groups").map((r) => r.id)).toEqual(["c4"]);
		expect(filterRows(rows, "all", "TOPO").map((r) => r.id)).toEqual(["c1", "c2"]);
	});

	it("sorts both ways and keeps empty values last", () => {
		const { data, index } = setup();
		const rows = browseRows(index, data, now);
		expect(sortRows(rows, "due", 1).map((r) => r.id)).toEqual(["c1", "c3", "c2", "c4"]);
		expect(sortRows(rows, "due", -1).map((r) => r.id)).toEqual(["c2", "c3", "c1", "c4"]);
		expect(sortRows(rows, "difficulty", -1).map((r) => r.id)).toEqual(["c3", "c1", "c2", "c4"]);
		expect(sortRows(rows, "question", 1).map((r) => r.id)).toEqual(["c1", "c4", "c2", "c3"]);
		expect(sortRows(rows, "state", 1).map((r) => r.id)).toEqual(["c3", "c1", "c2", "c4"]);
	});

	it("formats due times and intervals", () => {
		expect(relativeDue(null, now)).toBe("new");
		expect(relativeDue(now.getTime() + 20_000, now)).toBe("now");
		expect(relativeDue(now.getTime() + 10 * 60_000, now)).toBe("in 10 min");
		expect(relativeDue(now.getTime() - 2 * day, now)).toBe("2 d ago");
		expect(relativeDue(now.getTime() + 90 * day, now)).toBe("in 3 mo");
		expect(intervalLabel(0)).toBe("–");
		expect(intervalLabel(12)).toBe("12 d");
		expect(intervalLabel(400)).toBe("1.1 y");
	});

	it("studies exactly the notes of a base", () => {
		const { data, index } = setup();
		const scope = { kind: "files" as const, paths: new Set(["Algebra/Groups.md"]), title: "My base" };
		expect(index.filter((c) => inScope(c, scope)).map((c) => c.id)).toEqual(["c3", "c4"]);
		// c4 is suspended -> only the due learning card
		expect(buildQueue(index, data, now, scope, 20)).toEqual(["c3"]);
	});
});
