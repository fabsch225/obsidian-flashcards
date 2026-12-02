/** Deck resolution, due counts and study queue construction (pure). */
import type { ParsedCard } from "./parser";
import { State } from "./scheduler";
import type { StoreData } from "./store";

export interface IndexedCard {
	id: string;
	path: string;
	deck: string;
	card: ParsedCard;
}

export const ROOT_DECK = "Default";

export interface FolderDeck {
	folder: string;
	deck: string;
}

/** Deepest configured folder containing `path`, or undefined. */
export function folderDefaultDeck(path: string, folderDecks: FolderDeck[]): string | undefined {
	let best: FolderDeck | undefined;
	let bestLen = -1;
	for (const fd of folderDecks) {
		const f = fd.folder.trim().replace(/^\/+|\/+$/g, "");
		if (!fd.deck.trim()) continue;
		const inside = f === "" || path.startsWith(f + "/");
		if (inside && f.length > bestLen) {
			best = fd;
			bestLen = f.length;
		}
	}
	return best?.deck;
}

/** Deck from card/section attribute > note frontmatter > folder default (settings) > folder path. */
export function resolveDeck(
	card: ParsedCard,
	noteDeck: string | undefined,
	path: string,
	folderDecks: FolderDeck[] = [],
): string {
	const d = card.deck ?? noteDeck ?? folderDefaultDeck(path, folderDecks);
	if (d) return normalizeDeck(d);
	const slash = path.lastIndexOf("/");
	return slash > 0 ? path.slice(0, slash) : ROOT_DECK;
}

export function normalizeDeck(d: string): string {
	return d
		.split(/[/:]+/)
		.map((s) => s.trim())
		.filter(Boolean)
		.join("/") || ROOT_DECK;
}

export function inDeck(cardDeck: string, deck: string | null): boolean {
	return deck === null || cardDeck === deck || cardDeck.startsWith(deck + "/");
}

export interface Counts {
	new: number;
	learning: number;
	review: number;
}

export type Scope = { kind: "all" } | { kind: "deck"; deck: string } | { kind: "file"; path: string };

export function inScope(c: IndexedCard, s: Scope): boolean {
	if (s.kind === "all") return true;
	if (s.kind === "deck") return inDeck(c.deck, s.deck);
	return c.path === s.path;
}

export function counts(cards: IndexedCard[], data: StoreData, now: Date, scope: Scope): Counts {
	const out: Counts = { new: 0, learning: 0, review: 0 };
	for (const c of cards) {
		if (!inScope(c, scope)) continue;
		const r = data.cards[c.id];
		if (!r || r.suspended) continue;
		const st = r.fsrs.state;
		if (st === State.New) out.new++;
		else if (new Date(r.fsrs.due) <= now) {
			if (st === State.Review) out.review++;
			else out.learning++;
		}
	}
	return out;
}

/**
 * Cards to study now: due (re)learning cards, then due reviews (most overdue
 * first), then new cards in note order, limited by `newLimit`.
 */
export function buildQueue(
	cards: IndexedCard[],
	data: StoreData,
	now: Date,
	scope: Scope,
	newLimit: number,
): string[] {
	const learning: [number, string][] = [];
	const review: [number, string][] = [];
	const fresh: IndexedCard[] = [];
	for (const c of cards) {
		if (!inScope(c, scope)) continue;
		const r = data.cards[c.id];
		if (!r || r.suspended || r.orphanedSince) continue;
		const due = new Date(r.fsrs.due).getTime();
		if (r.fsrs.state === State.New) fresh.push(c);
		else if (due <= now.getTime()) (r.fsrs.state === State.Review ? review : learning).push([due, c.id]);
	}
	learning.sort((a, b) => a[0] - b[0]);
	review.sort((a, b) => a[0] - b[0]);
	fresh.sort((a, b) => (a.path === b.path ? a.card.line - b.card.line : a.path < b.path ? -1 : 1));
	return [
		...learning.map((x) => x[1]),
		...review.map((x) => x[1]),
		...fresh.slice(0, Math.max(0, newLimit)).map((c) => c.id),
	];
}

/** All decks including implicit parents, sorted. */
export function deckTree(cards: IndexedCard[]): string[] {
	const s = new Set<string>();
	for (const c of cards) {
		const parts = c.deck.split("/");
		for (let i = 1; i <= parts.length; i++) s.add(parts.slice(0, i).join("/"));
	}
	return [...s].sort((a, b) => a.localeCompare(b));
}
