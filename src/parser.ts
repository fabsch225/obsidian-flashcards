/**
 * Pure (Obsidian-free) parser that extracts flashcards from markdown source.
 *
 * Syntax
 * ------
 * 1. Single card ("implicit card"): the title is the front, the content the back.
 *
 *        <div class="card" title="Define a covering map">
 *
 *        A continuous surjection $p: E \to X$ such that ...
 *
 *        </div>
 *
 * 2. Card section: every heading of the shallowest level inside the block is a
 *    card front, the content up to the next heading of that level (or a
 *    shallower one) is its back. Heading level is free (h1..h6).
 *
 *        <div class="card-section">
 *
 *        ### What happens if the total space is compact?
 *        The covering is finite.
 *
 *        ### ...
 *
 *        </div>
 *
 * Optional attributes (both forms): `deck="..."`, `id="..."` (card only,
 * stable identity that survives title changes and file moves).
 * Blank lines after the opening and before the closing tag are needed so that
 * Obsidian renders the markdown in between; the parser tolerates their absence
 * but reports a warning.
 */

export interface ParserOptions {
	/** class token that marks a single card */
	cardClass: string;
	/** class token that marks a section of question/answer cards */
	sectionClass: string;
	/**
	 * If the whole answer is one callout, drop the callout syntax:
	 * "> [!theorem] Title\n> text" -> "text". The callout title becomes the
	 * question if the card has no title attribute.
	 */
	unwrapCallouts: boolean;
}

export const DEFAULT_PARSER_OPTIONS: ParserOptions = {
	cardClass: "card",
	sectionClass: "card-section",
	unwrapCallouts: true,
};

export type CardKind = "card" | "section";

export interface ParsedCard {
	kind: CardKind;
	/** front side (markdown) */
	title: string;
	/** back side (markdown) */
	body: string;
	/** 0-based line of the opening tag / heading */
	line: number;
	/** 0-based line of the last body line (inclusive) */
	endLine: number;
	/** explicit `id` attribute, if present */
	explicitId?: string;
	/** explicit `deck` attribute (card overrides section) */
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

const OPEN_DIV = /<div\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i;
const ANY_OPEN_DIV = /<div\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const ANY_CLOSE_DIV = /<\/div\s*>/gi;
const ATTR = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`,]+)))?/g;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** "> [!type]+ Title" (Obsidian) — "[type]" without "!" is accepted as well */
const CALLOUT_HEAD = /^ {0,3}>[ \t]*\[!?([A-Za-z][\w-]*)\][+-]?(?:[ \t]+(.*?))?[ \t]*$/;
const QUOTE_LINE = /^ {0,3}>/;

export interface UnwrappedCallout {
	type: string;
	title?: string;
	body: string;
}

/**
 * Returns the content of `md` if it consists of exactly one callout, else null.
 * One level of "> " is removed, so nested callouts inside are kept intact.
 */
export function unwrapCallout(md: string): UnwrappedCallout | null {
	const lines = trimBlankLines(md.split("\n"));
	if (lines.length === 0) return null;
	const head = CALLOUT_HEAD.exec(lines[0]);
	if (!head) return null;
	// a blank (non-quoted) line would end the callout -> more than one block
	if (!lines.every((l) => QUOTE_LINE.test(l))) return null;
	const inner = lines.slice(1).map((l) => l.replace(/^ {0,3}> ?/, ""));
	return {
		type: head[1].toLowerCase(),
		title: head[2]?.trim() || undefined,
		body: trimBlankLines(inner).join("\n"),
	};
}

export function parseAttributes(src: string): Record<string, string> {
	const out: Record<string, string> = {};
	// tolerate comma separated attributes:  class=card, title="..."
	const cleaned = src.replace(/,(?=\s*[a-zA-Z_:])/g, " ");
	for (const m of cleaned.matchAll(ATTR)) {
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

function classTokens(a: Record<string, string>): string[] {
	return (a["class"] ?? "").split(/\s+/).filter(Boolean);
}

function countDivDelta(line: string): number {
	const opens = line.match(ANY_OPEN_DIV)?.length ?? 0;
	const closes = line.match(ANY_CLOSE_DIV)?.length ?? 0;
	return opens - closes;
}

/** Returns, for each line, whether it lies inside (or on the fence of) a fenced code block or the frontmatter. */
function maskedLines(lines: string[]): boolean[] {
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

interface Block {
	kind: CardKind;
	attrs: Record<string, string>;
	openLine: number;
	closeLine: number; // line containing the matching </div>, -1 if unclosed
	/** inner lines with their absolute line numbers */
	inner: { text: string; line: number }[];
}

export function parseCards(source: string, options: Partial<ParserOptions> = {}): ParseResult {
	const opts: ParserOptions = { ...DEFAULT_PARSER_OPTIONS, ...options };
	const lines = source.split(/\r?\n/);
	const mask = maskedLines(lines);
	const warnings: ParseWarning[] = [];
	const blocks: Block[] = [];

	let i = 0;
	while (i < lines.length) {
		if (mask[i]) {
			i++;
			continue;
		}
		const m = OPEN_DIV.exec(lines[i]);
		if (!m) {
			i++;
			continue;
		}
		const attrs = parseAttributes(m[1]);
		const cls = classTokens(attrs);
		const kind: CardKind | null = cls.includes(opts.cardClass)
			? "card"
			: cls.includes(opts.sectionClass)
				? "section"
				: null;
		if (!kind) {
			i++;
			continue;
		}
		if (m.index > 0 && lines[i].slice(0, m.index).trim() !== "") {
			warnings.push({ line: i, message: "Card tag must start its own line; ignored." });
			i++;
			continue;
		}

		const block: Block = { kind, attrs, openLine: i, closeLine: -1, inner: [] };
		// text after the opening tag on the same line
		const afterOpen = lines[i].slice(m.index + m[0].length);
		let depth = 1 + countDivDelta(afterOpen);
		if (depth <= 0) {
			// single-line form: <div class="card" title="x">body</div>
			const closeAt = afterOpen.search(/<\/div\s*>\s*$/i);
			const text = closeAt >= 0 ? afterOpen.slice(0, closeAt) : afterOpen;
			if (text.trim()) block.inner.push({ text, line: i });
			block.closeLine = i;
			blocks.push(block);
			i++;
			continue;
		}
		if (afterOpen.trim()) block.inner.push({ text: afterOpen, line: i });

		let j = i + 1;
		for (; j < lines.length; j++) {
			if (mask[j]) {
				block.inner.push({ text: lines[j], line: j });
				continue;
			}
			const nested = OPEN_DIV.exec(lines[j]);
			if (nested) {
				const nc = classTokens(parseAttributes(nested[1]));
				if (nc.includes(opts.cardClass) || nc.includes(opts.sectionClass)) {
					warnings.push({ line: j, message: "Nested card markup is not supported; treated as body text." });
				}
			}
			const delta = countDivDelta(lines[j]);
			if (depth + delta <= 0) {
				const closeIdx = lines[j].search(/<\/div\s*>\s*$/i);
				const before = closeIdx >= 0 ? lines[j].slice(0, closeIdx) : "";
				if (before.trim()) block.inner.push({ text: before, line: j });
				block.closeLine = j;
				break;
			}
			depth += delta;
			block.inner.push({ text: lines[j], line: j });
		}
		if (block.closeLine < 0) {
			const bare = lines.findIndex((l, k) => k > i && !mask[k] && /^\s*<div\s*>\s*$/i.test(l));
			warnings.push({
				line: i,
				message:
					"Unclosed card tag: missing </div>. Block ignored." +
					(bare >= 0 ? ` Line ${bare + 1} has "<div>" – did you mean "</div>"?` : ""),
			});
			i++;
			continue;
		}
		if (block.closeLine > i) {
			if (lines[i + 1] !== undefined && lines[i + 1].trim() !== "" && i + 1 < block.closeLine) {
				warnings.push({
					line: i,
					message: "Missing blank line after opening tag: Obsidian will not render the markdown inside.",
				});
			}
			const prev = lines[block.closeLine - 1];
			if (block.closeLine - 1 > i && prev !== undefined && prev.trim() !== "") {
				warnings.push({ line: block.closeLine, message: "Missing blank line before closing </div>." });
			}
		}
		blocks.push(block);
		i = block.closeLine + 1;
	}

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
	const starts = headings.filter((h) => h.level === level);
	const deck = attr(b.attrs, "deck");
	const out: ParsedCard[] = [];
	starts.forEach((h) => {
		// card ends at the next heading with level <= card level
		const next = headings.find((o) => o.idx > h.idx && o.level <= level);
		const endIdx = next ? next.idx : b.inner.length;
		const bodyLines = b.inner.slice(h.idx + 1, endIdx);
		let body = trimBlankLines(bodyLines.map((l) => l.text)).join("\n");
		let callout: string | undefined;
		const u = opts.unwrapCallouts ? unwrapCallout(body) : null;
		if (u) {
			body = u.body;
			callout = u.type;
		}
		if (!h.title) {
			warnings.push({ line: b.inner[h.idx].line, message: "Empty heading in card section; ignored." });
			return;
		}
		const last = endIdx - 1 >= h.idx + 1 ? b.inner[endIdx - 1].line : b.inner[h.idx].line;
		out.push({
			kind: "section",
			title: h.title,
			body,
			line: b.inner[h.idx].line,
			endLine: last,
			deck,
			ord: 0,
			callout,
		});
	});
	return out;
}

export function normalizeTitle(t: string): string {
	return t.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Rewrites card markup so that Obsidian renders it correctly:
 * ensures a blank line after every opening card tag and before every closing tag.
 * Returns the new source (unchanged if nothing to fix).
 */
export function normalizeMarkup(source: string, options: Partial<ParserOptions> = {}): string {
	const opts: ParserOptions = { ...DEFAULT_PARSER_OPTIONS, ...options };
	const nl = source.includes("\r\n") ? "\r\n" : "\n";
	const lines = source.split(/\r?\n/);
	const mask = maskedLines(lines);
	const insertAfter = new Set<number>();
	const insertBefore = new Set<number>();
	let i = 0;
	while (i < lines.length) {
		const m = mask[i] ? null : OPEN_DIV.exec(lines[i]);
		if (!m || lines[i].slice(0, m.index).trim() !== "") {
			i++;
			continue;
		}
		const cls = classTokens(parseAttributes(m[1]));
		if (!cls.includes(opts.cardClass) && !cls.includes(opts.sectionClass)) {
			i++;
			continue;
		}
		const afterOpen = lines[i].slice(m.index + m[0].length);
		let depth = 1 + countDivDelta(afterOpen);
		if (depth <= 0 || afterOpen.trim() !== "") {
			i++;
			continue; // single-line or inline content: leave untouched
		}
		let j = i + 1;
		let close = -1;
		for (; j < lines.length; j++) {
			if (mask[j]) continue;
			const d = countDivDelta(lines[j]);
			if (depth + d <= 0) {
				if (/^\s*<\/div\s*>\s*$/i.test(lines[j])) close = j;
				break;
			}
			depth += d;
		}
		if (close < 0) {
			i++;
			continue;
		}
		if (close > i + 1 && lines[i + 1].trim() !== "") insertAfter.add(i);
		if (close - 1 > i && lines[close - 1].trim() !== "") insertBefore.add(close);
		i = close + 1;
	}
	if (insertAfter.size === 0 && insertBefore.size === 0) return source;
	const out: string[] = [];
	lines.forEach((l, k) => {
		if (insertBefore.has(k)) out.push("");
		out.push(l);
		if (insertAfter.has(k)) out.push("");
	});
	return out.join(nl);
}
