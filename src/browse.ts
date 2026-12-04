/**
 * Rows of the card browser (the Bases "Flashcards" view): one row per card,
 * with filtering and sorting like Anki's browser. Pure, no Obsidian imports.
 */
import type { IndexedCard } from "./queue";
import { State } from "./scheduler";
import type { StoreData } from "./store";

export type CardFilter = "all" | "due" | "new" | "learning" | "review" | "suspended";
export const CARD_FILTERS: CardFilter[] = ["all", "due", "new", "learning", "review", "suspended"];

export type SortKey = "question" | "deck" | "note" | "state" | "due" | "interval" | "difficulty" | "reps" | "lapses";
export const SORT_KEYS: SortKey[] = ["question", "deck", "note", "state", "due", "interval", "difficulty", "reps", "lapses"];

export interface BrowseRow {
	id: string;
	card: IndexedCard;
	/** front as plain text (markdown left as typed, whitespace collapsed) */
	question: string;
	deck: string;
	/** note name without folder and extension */
	note: string;
	state: State;
	suspended: boolean;
	/** due time in ms; null for new cards */
	due: number | null;
	/** due now (learning/review cards whose due time has passed) */
	isDue: boolean;
	/** current interval in days (0 for new and learning cards) */
	interval: number;
	/** FSRS difficulty 1–10; null for new cards */
	difficulty: number | null;
	reps: number;
	lapses: number;
}

export function browseRows(cards: IndexedCard[], data: StoreData, now: Date): BrowseRow[] {
	const rows: BrowseRow[] = [];
	for (const c of cards) {
		const r = data.cards[c.id];
		if (!r) continue;
		const f = r.fsrs;
		const isNew = f.state === State.New;
		const due = isNew ? null : new Date(f.due).getTime();
		rows.push({
			id: c.id,
			card: c,
			question: c.card.title.replace(/\s+/g, " ").trim(),
			deck: c.deck,
			note: c.path.split("/").pop()!.replace(/\.md$/, ""),
			state: f.state,
			suspended: !!r.suspended,
			due,
			isDue: !r.suspended && due !== null && due <= now.getTime(),
			interval: isNew ? 0 : f.scheduled_days,
			difficulty: isNew ? null : f.difficulty,
			reps: f.reps,
			lapses: f.lapses,
		});
	}
	return rows;
}

export function matchesFilter(r: BrowseRow, filter: CardFilter): boolean {
	switch (filter) {
		case "all":
			return true;
		case "suspended":
			return r.suspended;
		case "due":
			return r.isDue;
		case "new":
			return !r.suspended && r.state === State.New;
		case "learning":
			return !r.suspended && (r.state === State.Learning || r.state === State.Relearning);
		case "review":
			return !r.suspended && r.state === State.Review;
	}
}

export function filterCounts(rows: BrowseRow[]): Record<CardFilter, number> {
	const out = Object.fromEntries(CARD_FILTERS.map((f) => [f, 0])) as Record<CardFilter, number>;
	for (const r of rows) for (const f of CARD_FILTERS) if (matchesFilter(r, f)) out[f]++;
	return out;
}

/** Filter by state and by a search query matched against question, deck and note (case-insensitive, all words). */
export function filterRows(rows: BrowseRow[], filter: CardFilter, query: string): BrowseRow[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	return rows.filter((r) => {
		if (!matchesFilter(r, filter)) return false;
		if (words.length === 0) return true;
		const hay = `${r.question} ${r.deck} ${r.note}`.toLowerCase();
		return words.every((w) => hay.includes(w));
	});
}

const STATE_ORDER: Record<number, number> = {
	[State.New]: 0,
	[State.Learning]: 1,
	[State.Relearning]: 2,
	[State.Review]: 3,
};

/** Stable sort; empty values (new cards' due/difficulty) always last. */
export function sortRows(rows: BrowseRow[], key: SortKey, dir: 1 | -1): BrowseRow[] {
	const value = (r: BrowseRow): string | number | null => {
		switch (key) {
			case "question":
				return r.question.toLowerCase();
			case "deck":
				return r.deck.toLowerCase();
			case "note":
				return r.note.toLowerCase();
			case "state":
				return r.suspended ? 9 : STATE_ORDER[r.state];
			case "due":
				return r.due;
			case "interval":
				return r.interval;
			case "difficulty":
				return r.difficulty;
			case "reps":
				return r.reps;
			case "lapses":
				return r.lapses;
		}
	};
	return rows
		.map((r, i) => ({ r, i, v: value(r) }))
		.sort((a, b) => {
			if (a.v === null || b.v === null) return a.v === b.v ? a.i - b.i : a.v === null ? 1 : -1;
			const c = typeof a.v === "string" ? a.v.localeCompare(b.v as string) : a.v - (b.v as number);
			return c !== 0 ? c * dir : a.i - b.i;
		})
		.map((x) => x.r);
}

export function stateLabel(r: BrowseRow): string {
	if (r.suspended) return "Suspended";
	switch (r.state) {
		case State.New:
			return "New";
		case State.Learning:
			return "Learning";
		case State.Relearning:
			return "Relearning";
		default:
			return "Review";
	}
}

/** "new", "now", "in 3 d", "2 d ago" … */
export function relativeDue(due: number | null, now: Date): string {
	if (due === null) return "new";
	const diff = due - now.getTime();
	const abs = Math.abs(diff);
	const fmt = (n: number, unit: string) => (diff >= 0 ? `in ${n} ${unit}` : `${n} ${unit} ago`);
	if (abs < 60_000) return "now";
	if (abs < 3_600_000) return fmt(Math.round(abs / 60_000), "min");
	if (abs < 86_400_000) return fmt(Math.round(abs / 3_600_000), "h");
	if (abs < 30 * 86_400_000) return fmt(Math.round(abs / 86_400_000), "d");
	if (abs < 365 * 86_400_000) return fmt(Math.round(abs / (30 * 86_400_000)), "mo");
	return fmt(Math.round((abs / (365 * 86_400_000)) * 10) / 10, "y");
}

export function intervalLabel(days: number): string {
	if (days <= 0) return "–";
	if (days < 30) return `${days} d`;
	if (days < 365) return `${Math.round(days / 30)} mo`;
	return `${Math.round((days / 365) * 10) / 10} y`;
}
