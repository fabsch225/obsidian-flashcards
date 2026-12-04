/**
 * Pure (Obsidian-free) parser that extracts flashcards from markdown source.
 *
 * Syntax: cards are delimited by *empty* marker divs, each on its own line and
 * followed by a blank line. Everything between two markers is ordinary
 * markdown, so Obsidian renders it normally in Reading view and Live Preview
 * (a multi-line <div>…</div> would be rendered as raw HTML in Live Preview).
 *
 * 1. Single card: the title is the front, the content the back.
 *
 *        <div class="flashcard" title="Define homotopic"></div>
 *
 *        Let $f, g\colon X \to Y$ be continuous ...
 *
 *        <div class="flashcard-end"></div>
 *
 * 2. Card section: every heading of the shallowest level inside the section is
 *    a front, the content up to the next heading of that level (or a shallower
 *    one) is its back. Heading level is free (h1..h6).
 *
 *        <div class="flashcard-section"></div>
 *
 *        ### What happens if the total space is compact?
 *        The covering is finite.
 *
 *        <div class="flashcard-end"></div>
 *
 * Optional attributes: `deck="..."` (both), `id="..."` (single card; stable
 * identity that survives title changes and file moves).
 */

export interface ParserOptions {
	/** class token of the marker that starts a single card */
	cardClass: string;
	/** class token of the marker that starts a question/answer section */
	sectionClass: string;
	/** class token of the marker that ends a card or section */
	endClass: string;
	/**
	 * If the whole answer is one callout, drop the callout syntax:
	 * "> [!theorem] Title\n> text" -> "text". The callout title becomes the
	 * question if the card has no title attribute.
	 */
	unwrapCallouts: boolean;
}

export const DEFAULT_PARSER_OPTIONS: ParserOptions = {
	cardClass: "flashcard",
	sectionClass: "flashcard-section",
	endClass: "flashcard-end",
	unwrapCallouts: true,
};

export type CardKind = "card" | "section";

export interface ParsedCard {
	kind: CardKind;
	/** front side (markdown) */
	title: string;
	/** back side (markdown) */
	body: string;
	/** 0-based line of the start marker / heading */
	line: number;
	/** 0-based line of the end marker / last body line (inclusive) */
	endLine: number;
	/** explicit `id` attribute, if present */
	explicitId?: string;
	/** explicit `deck` attribute */
	deck?: string;
	/** 1-based index among cards with identical title in this file */
	ord: number;
	/** callout type if the answer was an unwrapped callout (e.g. "theorem") */
	callout?: string;
}

export interface ParseWarning {
	line: number;
	message: string;
}

export interface ParseResult {
	cards: ParsedCard[];
	warnings: ParseWarning[];
}

/** an empty div on its own line: <div ...></div> */
const MARKER = /^ {0,3}<div\b((?:[^>"']|"[^"]*"|'[^']*')*)>\s*<\/div\s*>\s*$/i;
const ATTR = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** Obsidian callout header: "> [!type]" with optional fold marker and title */
const CALLOUT_HEAD = /^ {0,3}>[ \t]*\[!([A-Za-z][\w-]*)\][+-]?(?:[ \t]+(.*?))?[ \t]*$/;
const QUOTE_LINE = /^ {0,3}>/;

export interface UnwrappedCallout {
	type: string;
	title?: string;
	body: string;
}

/** A line that starts a new block, so it cannot continue a quoted paragraph lazily. */
const BLOCK_START = /^ {0,3}(?:#{1,6}(?:\s|$)|`{3,}|~{3,}|<|(?:[-*_][ \t]*){3,}$|[-+*][ \t]|\d{1,9}[.)][ \t])/;

/**
 * Returns the content of `md` if it consists of exactly one callout, else null.
 * One level of "> " is removed, so nested callouts inside are kept intact.
 * Unquoted lines that continue a paragraph of the callout ("lazy continuation",
 * e.g. a `$$…$$` line without `>`) belong to it, as in Obsidian's rendering.
 */
export function unwrapCallout(md: string): UnwrappedCallout | null {
	const lines = trimBlankLines(md.split("\n"));
	if (lines.length === 0) return null;
	const head = CALLOUT_HEAD.exec(lines[0]);
	if (!head) return null;
	for (let i = 1; i < lines.length; i++) {
		const l = lines[i];
		if (QUOTE_LINE.test(l)) continue;
		// a blank line ends the callout: anything after it is a second block
		if (l.trim() === "") return null;
		// lazy continuation only follows a quoted (or lazy) line with text, and
		// a line that opens a new block (heading, list, fence, HTML) ends the callout
		const prev = lines[i - 1].replace(/^ {0,3}>[ \t]?/, "").trim();
		if (prev === "" || BLOCK_START.test(l)) return null;
	}
	const inner = lines.slice(1).map((l) => l.replace(/^ {0,3}> ?/, ""));
	return {
		type: head[1].toLowerCase(),
		title: head[2]?.trim() || undefined,
		body: trimBlankLines(inner).join("\n"),
	};
}

export function parseAttributes(src: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of src.matchAll(ATTR)) {
		const name = m[1].toLowerCase();
		const value = m[2] ?? m[3] ?? m[4] ?? "";
		if (!(name in out)) out[name] = decodeEntities(value);
	}
	return out;
}

function decodeEntities(s: string): string {
	return s
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

function attr(a: Record<string, string>, name: string): string | undefined {
	const v = a[name] ?? a["data-" + name];
	return v === undefined || v.trim() === "" ? undefined : v.trim();
}

/** Returns, for each line, whether it lies inside (or on the fence of) a fenced code block or the frontmatter. */
export function maskedLines(lines: string[]): boolean[] {
	const mask = new Array<boolean>(lines.length).fill(false);
	let i = 0;
	if (lines[0]?.trim() === "---") {
		for (let j = 1; j < lines.length; j++) {
			if (lines[j].trim() === "---" || lines[j].trim() === "...") {
				for (let k = 0; k <= j; k++) mask[k] = true;
				i = j + 1;
				break;
			}
		}
	}
	let fence: string | null = null;
	for (; i < lines.length; i++) {
		const m = FENCE.exec(lines[i]);
		if (fence === null) {
			if (m) {
				fence = m[1];
				mask[i] = true;
			}
		} else {
			mask[i] = true;
			const t = lines[i].trim();
			if (m && t[0] === fence[0] && /^(`+|~+)$/.test(t) && t.length >= fence.length) fence = null;
		}
	}
	return mask;
}

function trimBlankLines(lines: string[]): string[] {
	let a = 0;
	let b = lines.length;
	while (a < b && lines[a].trim() === "") a++;
	while (b > a && lines[b - 1].trim() === "") b--;
	return lines.slice(a, b);
}

function cleanHeadingTitle(t: string): string {
	return t.replace(/\s+\^[A-Za-z0-9-]+$/, "").trim();
}

export type MarkerKind = CardKind | "end";

export interface Marker {
	kind: MarkerKind;
	attrs: Record<string, string>;
	line: number;
}

/** Classifies a line as card marker, or returns null. */
export function markerAt(line: string, opts: ParserOptions): Omit<Marker, "line"> | null {
	const m = MARKER.exec(line);
	if (!m) return null;
	const attrs = parseAttributes(m[1]);
	const cls = (attrs["class"] ?? "").split(/\s+/);
	if (cls.includes(opts.endClass)) return { kind: "end", attrs };
	if (cls.includes(opts.cardClass)) return { kind: "card", attrs };
	if (cls.includes(opts.sectionClass)) return { kind: "section", attrs };
	return null;
}

interface Block {
	kind: CardKind;
	attrs: Record<string, string>;
	openLine: number;
	closeLine: number;
	/** inner lines with their absolute line numbers */
	inner: { text: string; line: number }[];
}

export function parseCards(source: string, options: Partial<ParserOptions> = {}): ParseResult {
	const opts: ParserOptions = { ...DEFAULT_PARSER_OPTIONS, ...options };
	const lines = source.split(/\r?\n/);
	const mask = maskedLines(lines);
	const warnings: ParseWarning[] = [];
	const blocks: Block[] = [];

	let open: Marker | null = null;
	for (let i = 0; i < lines.length; i++) {
		if (mask[i]) continue;
		const mk = markerAt(lines[i], opts);
		if (!mk) continue;
		if (i + 1 < lines.length && lines[i + 1].trim() !== "") {
			warnings.push({
				line: i,
				message: "Missing blank line after marker: Obsidian will show the next lines as raw HTML.",
			});
		}
		if (mk.kind === "end") {
			if (!open) {
				warnings.push({ line: i, message: "End marker without a matching start marker; ignored." });
				continue;
			}
			const inner = [];
			for (let k = open.line + 1; k < i; k++) inner.push({ text: lines[k], line: k });
			blocks.push({ kind: open.kind as CardKind, attrs: open.attrs, openLine: open.line, closeLine: i, inner });
			open = null;
		} else {
			if (open) {
				warnings.push({
					line: open.line,
					message: "Card not closed before the next start marker (missing end marker); ignored.",
				});
			}
			open = { ...mk, line: i };
		}
	}
	if (open) warnings.push({ line: open.line, message: "Card not closed: missing end marker; ignored." });

	const cards: ParsedCard[] = [];
	for (const b of blocks) {
		if (b.kind === "card") {
			let title = attr(b.attrs, "title");
			let body = trimBlankLines(b.inner.map((l) => l.text)).join("\n");
			let callout: string | undefined;
			const u = opts.unwrapCallouts ? unwrapCallout(body) : null;
			if (u) {
				body = u.body;
				callout = u.type;
				title ??= u.title;
			}
			if (!title) {
				warnings.push({
					line: b.openLine,
					message: 'Card without title: add title="..." (or start the answer with a titled callout); ignored.',
				});
				continue;
			}
			cards.push({
				kind: "card",
				title,
				body,
				callout,
				line: b.openLine,
				endLine: b.closeLine,
				explicitId: attr(b.attrs, "id"),
				deck: attr(b.attrs, "deck"),
				ord: 0,
			});
		} else {
			cards.push(...sectionCards(b, mask, warnings, opts));
		}
	}

	// occurrence index for duplicate titles
	const seen = new Map<string, number>();
	for (const c of cards) {
		const k = normalizeTitle(c.title);
		const n = (seen.get(k) ?? 0) + 1;
		seen.set(k, n);
		c.ord = n;
	}
	return { cards, warnings };
}

function sectionCards(b: Block, mask: boolean[], warnings: ParseWarning[], opts: ParserOptions): ParsedCard[] {
	const headings: { idx: number; level: number; title: string }[] = [];
	b.inner.forEach((l, idx) => {
		if (mask[l.line]) return;
		const h = HEADING.exec(l.text);
		if (h) headings.push({ idx, level: h[1].length, title: cleanHeadingTitle(h[2]) });
	});
	if (headings.length === 0) {
		warnings.push({ line: b.openLine, message: "Card section contains no headings; no cards created." });
		return [];
	}
	const level = Math.min(...headings.map((h) => h.level));
	const deck = attr(b.attrs, "deck");
	const out: ParsedCard[] = [];
	for (const h of headings.filter((x) => x.level === level)) {
		// card ends at the next heading with level <= card level
		const next = headings.find((o) => o.idx > h.idx && o.level <= level);
		const endIdx = next ? next.idx : b.inner.length;
		let body = trimBlankLines(b.inner.slice(h.idx + 1, endIdx).map((l) => l.text)).join("\n");
		let callout: string | undefined;
		const u = opts.unwrapCallouts ? unwrapCallout(body) : null;
		if (u) {
			body = u.body;
			callout = u.type;
		}
		if (!h.title) {
			warnings.push({ line: b.inner[h.idx].line, message: "Empty heading in card section; ignored." });
			continue;
		}
		const last = endIdx - 1 >= h.idx + 1 ? b.inner[endIdx - 1].line : b.inner[h.idx].line;
		out.push({ kind: "section", title: h.title, body, callout, line: b.inner[h.idx].line, endLine: last, deck, ord: 0 });
	}
	return out;
}

export function normalizeTitle(t: string): string {
	return t.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Inserts the blank line Obsidian needs after every marker. Returns the source unchanged if nothing to fix. */
export function fixMarkup(source: string, options: Partial<ParserOptions> = {}): string {
	const opts: ParserOptions = { ...DEFAULT_PARSER_OPTIONS, ...options };
	const nl = source.includes("\r\n") ? "\r\n" : "\n";
	const lines = source.split(/\r?\n/);
	const mask = maskedLines(lines);
	const out: string[] = [];
	lines.forEach((l, i) => {
		out.push(l);
		if (!mask[i] && markerAt(l, opts) && i + 1 < lines.length && lines[i + 1].trim() !== "") out.push("");
	});
	return out.length === lines.length ? source : out.join(nl);
}
