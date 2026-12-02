/**
 * Versioned JSON review database + reconciliation of parsed cards with stored
 * records. Pure module (no Obsidian imports) so that it is unit-testable.
 *
 * File format (version 1):
 * {
 *   "format": "html-flashcards/review-data",
 *   "version": 1,
 *   "cards":   { "<uuid>": CardRecord },
 *   "reviews": [ ReviewEntry ]
 * }
 */
import { normalizeTitle, type ParsedCard } from "./parser";
import { newStoredCard, State, type StoredCard, type StoredReviewLog } from "./scheduler";
import { cyrb53 } from "./hash";

export const FORMAT_ID = "html-flashcards/review-data";
/** format id written by 0.2.0 (temporary plugin id); identical structure */
const LEGACY_FORMAT_IDS = ["obsidian-flashcards/review-data"];
export const CURRENT_VERSION = 1;

export interface CardRecord {
	/** vault-relative path of the note the card currently lives in */
	path: string;
	/** card front as last seen (used for identity, not for display) */
	title: string;
	/** occurrence among equal titles in the same note */
	ord: number;
	/** value of the `id` attribute, if any */
	explicitId?: string;
	/** hash of the back side, used to follow renamed titles / moved cards */
	hash: string;
	added: string;
	/** set when the card disappeared from the vault; history is kept until pruned */
	orphanedSince?: string;
	suspended?: boolean;
	fsrs: StoredCard;
}

export interface ReviewEntry extends StoredReviewLog {
	card: string;
}

export interface StoreData {
	format: typeof FORMAT_ID;
	version: number;
	cards: Record<string, CardRecord>;
	reviews: ReviewEntry[];
}

export function emptyStore(): StoreData {
	return { format: FORMAT_ID, version: CURRENT_VERSION, cards: {}, reviews: [] };
}

// ---------------------------------------------------------------- migrations

/** MIGRATIONS[n] upgrades a version-n document to version n+1. */
type Migration = (d: Record<string, unknown>) => Record<string, unknown>;
export const MIGRATIONS: Record<number, Migration> = {
	// 1: (d) => ({ ...d, version: 2, ... }),
};

export class StoreFormatError extends Error {}

export interface LoadResult {
	data: StoreData;
	/** the file was written by a newer plugin version: do not overwrite it */
	readOnly: boolean;
	/** version found on disk (before migration) */
	diskVersion: number;
	migrated: boolean;
}

export function loadStore(raw: string | null): LoadResult {
	if (raw === null || raw.trim() === "") {
		return { data: emptyStore(), readOnly: false, diskVersion: CURRENT_VERSION, migrated: false };
	}
	let d: Record<string, unknown>;
	try {
		d = JSON.parse(raw) as Record<string, unknown>;
	} catch (e) {
		throw new StoreFormatError("Review data is not valid JSON: " + (e as Error).message);
	}
	if (typeof d === "object" && d !== null && LEGACY_FORMAT_IDS.includes(d.format as string)) d.format = FORMAT_ID;
	if (typeof d !== "object" || d === null || d.format !== FORMAT_ID) {
		throw new StoreFormatError(`Unknown file format (expected "format": "${FORMAT_ID}").`);
	}
	const diskVersion = d.version;
	if (typeof diskVersion !== "number" || !Number.isInteger(diskVersion) || diskVersion < 1) {
		throw new StoreFormatError("Missing or invalid \"version\" field.");
	}
	if (diskVersion > CURRENT_VERSION) {
		// Newer format: use what is understood, never write back.
		return { data: d as unknown as StoreData, readOnly: true, diskVersion, migrated: false };
	}
	let v = diskVersion;
	while (v < CURRENT_VERSION) {
		const m = MIGRATIONS[v];
		if (!m) throw new StoreFormatError(`No migration from version ${v}.`);
		d = m(d);
		v++;
		d.version = v;
	}
	const data = d as unknown as StoreData;
	data.cards ??= {};
	data.reviews ??= [];
	return { data, readOnly: false, diskVersion, migrated: diskVersion !== CURRENT_VERSION };
}

export function serializeStore(d: StoreData): string {
	return JSON.stringify(d, null, "\t");
}

// ------------------------------------------------------------ reconciliation

export interface FileCards {
	path: string;
	cards: ParsedCard[];
}

export function bodyHash(c: ParsedCard): string {
	return cyrb53(c.body.replace(/\s+/g, " ").trim());
}

function locKey(path: string, title: string, ord: number): string {
	return `${path}\u0000${normalizeTitle(title)}\u0000${ord}`;
}

export type IdFactory = () => string;

export interface SyncResult {
	/** parsed card (by file path + index) -> record id */
	ids: Map<ParsedCard, string>;
	added: number;
	relinked: number;
	orphaned: number;
}

/**
 * Brings the store in line with freshly parsed files.
 * `files` must contain *every* card of each listed path; records of other
 * paths are left alone (except that orphans anywhere may be re-adopted).
 * Matching order per parsed card:
 *   1. explicit id
 *   2. same path + title + occurrence
 *   3. orphan (or vanished card) in the same file with equal body hash   -> title was edited
 *   4. orphan anywhere with equal title and body hash                   -> card was moved
 */
export function syncFiles(data: StoreData, files: FileCards[], now: Date, newId: IdFactory): SyncResult {
	const res: SyncResult = { ids: new Map(), added: 0, relinked: 0, orphaned: 0 };
	const paths = new Set(files.map((f) => f.path));

	const byExplicit = new Map<string, string>();
	const byLoc = new Map<string, string>();
	for (const [id, r] of Object.entries(data.cards)) {
		if (r.explicitId) byExplicit.set(r.explicitId, id);
		if (!r.orphanedSince) byLoc.set(locKey(r.path, r.title, r.ord), id);
	}

	const claimed = new Set<string>();
	const pending: { c: ParsedCard; path: string }[] = [];

	const claim = (c: ParsedCard, path: string, id: string) => {
		const r = data.cards[id];
		r.path = path;
		r.title = c.title;
		r.ord = c.ord;
		r.hash = bodyHash(c);
		if (c.explicitId) r.explicitId = c.explicitId;
		delete r.orphanedSince;
		claimed.add(id);
		res.ids.set(c, id);
	};

	// pass 1: exact matches
	for (const f of files) {
		for (const c of f.cards) {
			let id: string | undefined;
			if (c.explicitId) id = byExplicit.get(c.explicitId);
			if (!id) {
				// (an id attribute added to an existing card adopts that card)
				const cand = byLoc.get(locKey(f.path, c.title, c.ord));
				if (cand && !data.cards[cand].explicitId) id = cand;
			}
			if (id && !claimed.has(id)) claim(c, f.path, id);
			else pending.push({ c, path: f.path });
		}
	}

	// records that are now unaccounted for in the scanned files
	const vanished = (id: string, r: CardRecord) => !claimed.has(id) && (paths.has(r.path) || !!r.orphanedSince);

	// pass 2 & 3: fuzzy re-linking
	const stillPending: typeof pending = [];
	for (const p of pending) {
		const h = bodyHash(p.c);
		let match: string | undefined;
		// same file, same body
		for (const [id, r] of Object.entries(data.cards)) {
			if (vanished(id, r) && r.path === p.path && r.hash === h && !(p.c.explicitId && r.explicitId)) {
				match = id;
				break;
			}
		}
		if (!match) {
			const nt = normalizeTitle(p.c.title);
			const cands = Object.entries(data.cards).filter(
				([id, r]) => vanished(id, r) && r.hash === h && normalizeTitle(r.title) === nt,
			);
			if (cands.length === 1) match = cands[0][0];
		}
		if (match) {
			claim(p.c, p.path, match);
			res.relinked++;
		} else stillPending.push(p);
	}

	// new cards
	for (const p of stillPending) {
		const id = newId();
		data.cards[id] = {
			path: p.path,
			title: p.c.title,
			ord: p.c.ord,
			hash: bodyHash(p.c),
			added: now.toISOString(),
			fsrs: newStoredCard(now),
		};
		if (p.c.explicitId) data.cards[id].explicitId = p.c.explicitId;
		claimed.add(id);
		res.ids.set(p.c, id);
		res.added++;
	}

	// orphan whatever in the scanned files was not claimed
	for (const [id, r] of Object.entries(data.cards)) {
		if (paths.has(r.path) && !claimed.has(id) && !r.orphanedSince) {
			r.orphanedSince = now.toISOString();
			res.orphaned++;
		}
	}
	return res;
}

/** A note was deleted: all its cards become orphans. */
export function orphanPath(data: StoreData, path: string, now: Date): number {
	let n = 0;
	for (const r of Object.values(data.cards)) {
		if (r.path === path && !r.orphanedSince) {
			r.orphanedSince = now.toISOString();
			n++;
		}
	}
	return n;
}

/** A note (or folder) was renamed / moved. */
export function renamePath(data: StoreData, oldPath: string, newPath: string): number {
	let n = 0;
	for (const r of Object.values(data.cards)) {
		if (r.path === oldPath) {
			r.path = newPath;
			n++;
		} else if (r.path.startsWith(oldPath + "/")) {
			r.path = newPath + r.path.slice(oldPath.length);
			n++;
		}
	}
	return n;
}

/** Deletes orphans older than `days` (0 = all orphans) together with their review history. */
export function pruneOrphans(data: StoreData, now: Date, days: number): number {
	const limit = now.getTime() - days * 86400000;
	const gone = new Set<string>();
	for (const [id, r] of Object.entries(data.cards)) {
		if (r.orphanedSince && new Date(r.orphanedSince).getTime() <= limit) gone.add(id);
	}
	for (const id of gone) delete data.cards[id];
	if (gone.size) data.reviews = data.reviews.filter((e) => !gone.has(e.card));
	return gone.size;
}

// ----------------------------------------------------------------- reviewing

export interface UndoEntry {
	id: string;
	before: StoredCard;
	reviewIndex: number;
}

export function applyReview(data: StoreData, id: string, card: StoredCard, log: StoredReviewLog): UndoEntry {
	const r = data.cards[id];
	const undo: UndoEntry = { id, before: r.fsrs, reviewIndex: data.reviews.length };
	r.fsrs = card;
	data.reviews.push({ card: id, ...log });
	return undo;
}

export function undoReview(data: StoreData, u: UndoEntry): void {
	const r = data.cards[u.id];
	if (r) r.fsrs = u.before;
	const e = data.reviews[u.reviewIndex];
	if (e && e.card === u.id) data.reviews.splice(u.reviewIndex, 1);
}

/** Number of cards first reviewed on the local calendar day of `now`. */
export function newCardsStudiedToday(data: StoreData, now: Date): number {
	const start = new Date(now);
	start.setHours(0, 0, 0, 0);
	let n = 0;
	for (const e of data.reviews) {
		if (e.state === State.New && new Date(e.review) >= start) n++;
	}
	return n;
}
