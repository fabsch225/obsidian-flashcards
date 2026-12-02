import { describe, expect, it } from "vitest";
import { parseCards } from "../src/parser";
import { buildQueue, counts, folderDefaultDeck, folderMatch, type IndexedCard, resolveDeck } from "../src/queue";
import { makeScheduler, previewAll, Rating, State, DEFAULT_SCHEDULER_SETTINGS } from "../src/scheduler";
import {
	applyReview,
	CURRENT_VERSION,
	emptyStore,
	FORMAT_ID,
	loadStore,
	MIGRATIONS,
	newCardsStudiedToday,
	orphanPath,
	pruneOrphans,
	renamePath,
	serializeStore,
	StoreFormatError,
	syncFiles,
	undoReview,
} from "../src/store";

const now = new Date("2026-11-30T10:00:00Z");
let n = 0;
const ids = () => `id${++n}`;

function file(path: string, src: string) {
	return { path, cards: parseCards(src).cards };
}
/** ids in note order */
function sync(d: ReturnType<typeof emptyStore>, files: ReturnType<typeof file>[]) {
	const r = syncFiles(d, files, now, ids);
	return { ...r, list: files.flatMap((f) => f.cards.map((c) => r.ids.get(c)!)) };
}
const card = (t: string, b: string, extra = "") =>
	`<div class="flashcard" title="${t}"${extra}></div>\n\n${b}\n\n<div class="flashcard-end"></div>`;

describe("load / versioning", () => {
	it("round-trips and rejects foreign files", () => {
		const d = emptyStore();
		expect(loadStore(serializeStore(d)).data).toEqual(d);
		expect(loadStore(null).data.version).toBe(CURRENT_VERSION);
		expect(() => loadStore("{}")).toThrow(StoreFormatError);
		expect(() => loadStore("not json")).toThrow(StoreFormatError);
	});

	it("opens newer versions read-only", () => {
		const r = loadStore(JSON.stringify({ format: FORMAT_ID, version: CURRENT_VERSION + 1, cards: {}, reviews: [] }));
		expect(r.readOnly).toBe(true);
	});

	it("rejects invalid versions and runs registered migrations", () => {
		expect(() => loadStore(JSON.stringify({ format: FORMAT_ID, version: 0 }))).toThrow(StoreFormatError);
		const target = CURRENT_VERSION;
		const from = target - 1;
		if (from >= 1) {
			const r = loadStore(JSON.stringify({ format: FORMAT_ID, version: from, cards: {}, reviews: [] }));
			expect(r.migrated).toBe(true);
			expect(r.data.version).toBe(target);
		} else {
			expect(Object.keys(MIGRATIONS)).toHaveLength(0);
		}
	});
});

describe("syncFiles", () => {
	it("creates, keeps, relinks edited titles and moved cards", () => {
		const d = emptyStore();
		const r1 = sync(d, [file("a.md", card("Q1", "A1") + "\n" + card("Q2", "A2"))]);
		expect(r1.added).toBe(2);
		const [id1, id2] = r1.list;

		// unchanged rescan keeps ids
		const r2 = sync(d, [file("a.md", card("Q1", "A1") + "\n" + card("Q2", "A2"))]);
		expect(r2.list).toEqual([id1, id2]);
		expect(r2.added).toBe(0);

		// title of Q1 edited -> relinked via body hash
		const r3 = sync(d, [file("a.md", card("Q1 (edited)", "A1") + "\n" + card("Q2", "A2"))]);
		expect(r3.list).toEqual([id1, id2]);
		expect(r3.relinked).toBe(1);

		// Q2 cut from a.md ...
		const r4 = sync(d, [file("a.md", card("Q1 (edited)", "A1"))]);
		expect(r4.orphaned).toBe(1);
		expect(d.cards[id2].orphanedSince).toBeDefined();
		// ... and pasted into b.md -> re-adopted
		const r5 = sync(d, [file("b.md", card("Q2", "A2"))]);
		expect(r5.list).toEqual([id2]);
		expect(d.cards[id2].path).toBe("b.md");
		expect(d.cards[id2].orphanedSince).toBeUndefined();
	});

	it("explicit ids survive title + body edits and adopt existing cards", () => {
		const d = emptyStore();
		const [id] = sync(d, [file("a.md", card("Q", "A"))]).list;
		const r = sync(d, [file("a.md", card("Q", "A", ' id="x"'))]);
		expect(r.list).toEqual([id]);
		const r2 = sync(d, [file("c.md", card("New title", "New body", ' id="x"'))]);
		expect(r2.list).toEqual([id]);
	});

	it("handles rename, delete and prune", () => {
		const d = emptyStore();
		sync(d, [file("dir/a.md", card("Q", "A"))]);
		expect(renamePath(d, "dir", "new")).toBe(1);
		expect(Object.values(d.cards)[0].path).toBe("new/a.md");
		expect(orphanPath(d, "new/a.md", now)).toBe(1);
		expect(pruneOrphans(d, now, 30)).toBe(0);
		expect(pruneOrphans(d, new Date(now.getTime() + 31 * 86400000), 30)).toBe(1);
		expect(Object.keys(d.cards)).toHaveLength(0);
	});
});

describe("reviewing with ts-fsrs", () => {
	it("schedules, counts, queues and undoes", () => {
		const d = emptyStore();
		const f = file("deck/a.md", card("Q1", "A1") + "\n" + card("Q2", "A2"));
		const res = syncFiles(d, [f], now, ids);
		const index: IndexedCard[] = f.cards.map((c) => ({
			id: res.ids.get(c)!,
			path: f.path,
			deck: resolveDeck(c, undefined, f.path),
			card: c,
		}));
		expect(index[0].deck).toBe("deck");
		expect(counts(index, d, now, { kind: "all" })).toEqual({ new: 2, learning: 0, review: 0 });
		expect(buildQueue(index, d, now, { kind: "deck", deck: "deck" }, 1)).toEqual([index[0].id]);

		const sched = makeScheduler({ ...DEFAULT_SCHEDULER_SETTINGS, enableFuzz: false });
		const pv = previewAll(sched, d.cards[index[0].id].fsrs, now);
		expect(pv.map((p) => p.grade)).toEqual([Rating.Again, Rating.Hard, Rating.Good, Rating.Easy]);
		const easy = pv[3];
		expect(easy.card.state).toBe(State.Review);
		expect(new Date(easy.card.due).getTime()).toBeGreaterThan(now.getTime());

		const u = applyReview(d, index[0].id, easy.card, easy.log);
		expect(newCardsStudiedToday(d, now)).toBe(1);
		expect(counts(index, d, now, { kind: "all" })).toEqual({ new: 1, learning: 0, review: 0 });
		undoReview(d, u);
		expect(d.reviews).toHaveLength(0);
		expect(d.cards[index[0].id].fsrs.state).toBe(State.New);
	});
});

describe("format rename", () => {
	it("reads files written by 0.2.0 (temporary id)", () => {
		const r = loadStore(JSON.stringify({ format: "obsidian-flashcards/review-data", version: 1, cards: {}, reviews: [] }));
		expect(r.data.format).toBe(FORMAT_ID);
		expect(r.readOnly).toBe(false);
	});
});

describe("deck resolution", () => {
	const folderDecks = [
		{ folder: "Uni", deck: "Study" },
		{ folder: "Uni/Topology/", deck: "Math/Topology" },
		{ folder: "Empty", deck: "" },
	];
	const parsed = (deck?: string) => ({ ...parseCards(card("Q", "A")).cards[0], deck });

	it("uses the deepest configured folder", () => {
		expect(folderDefaultDeck("Uni/Topology/Coverings.md", folderDecks)).toBe("Math/Topology");
		expect(folderDefaultDeck("Uni/Algebra/Groups.md", folderDecks)).toBe("Study");
		expect(folderDefaultDeck("University/x.md", folderDecks)).toBeUndefined();
		expect(folderDefaultDeck("Empty/x.md", folderDecks)).toBeUndefined();
	});

	it("matches subfolders, bare folder names at any depth, case and NFD", () => {
		const decks = [{ folder: "Algebraische Geometrie", deck: "Algebraische Topologie" }];
		for (const p of [
			"Algebraische Geometrie/a.md",
			"Algebraische Geometrie/Kapitel 1/Schemata/b.md",
			"Uni/WS 26/Algebraische Geometrie/c.md",
			"Uni/algebraische geometrie/Sub/d.md",
		])
			expect(folderDefaultDeck(p, decks)).toBe("Algebraische Topologie");
		expect(folderDefaultDeck("Uni/Algebraische Geometrie.md", decks)).toBeUndefined();
		expect(folderDefaultDeck("Uni/Algebraische Geometrie II/x.md", decks)).toBeUndefined();
		// macOS may hand out decomposed umlauts
		expect(folderMatch("Übungen/x.md".normalize("NFD"), "Übungen")).toBe(7);
		// a full path does not match the same name elsewhere
		expect(folderMatch("Other/Uni/Topo/x.md", "Uni/Topo")).toBe(-1);
		// the deeper configured folder wins
		const nested = [
			{ folder: "Uni", deck: "Study" },
			{ folder: "Algebraische Geometrie", deck: "AG" },
		];
		expect(folderDefaultDeck("Uni/Algebraische Geometrie/x.md", nested)).toBe("AG");
	});

	it("ranks attribute > frontmatter > folder default > folder path", () => {
		const p = "Uni/Topology/Coverings.md";
		expect(resolveDeck(parsed("Card/Deck"), "Note deck", p, folderDecks)).toBe("Card/Deck");
		expect(resolveDeck(parsed(), "Note deck", p, folderDecks)).toBe("Note deck");
		expect(resolveDeck(parsed(), undefined, p, folderDecks)).toBe("Math/Topology");
		expect(resolveDeck(parsed(), undefined, "Other/x.md", folderDecks)).toBe("Other");
		expect(resolveDeck(parsed(), undefined, "x.md", [])).toBe("Default");
	});
});
