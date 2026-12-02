/**
 * Converts the old wrapper markup (<div class="card" …> … </div>, which Live
 * Preview shows as raw HTML) into the marker markup of the current parser.
 */
import { DEFAULT_PARSER_OPTIONS, fixMarkup, maskedLines, parseAttributes, type ParserOptions } from "./parser";

const OPEN = /^( {0,3})<div\b((?:[^>"']|"[^"]*"|'[^']*')*)>\s*$/i;
const OPEN_ANY = /<div\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const CLOSE_ANY = /<\/div\s*>/gi;
const CLOSE_LINE = /^\s*<\/div\s*>\s*$/i;

export interface LegacyClasses {
	card: string[];
	section: string[];
}

export const DEFAULT_LEGACY: LegacyClasses = { card: ["card"], section: ["card-section"] };

function depthDelta(line: string): number {
	return (line.match(OPEN_ANY)?.length ?? 0) - (line.match(CLOSE_ANY)?.length ?? 0);
}

function escapeAttr(v: string): string {
	return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** Returns the converted source and the number of converted blocks. */
export function convertLegacyMarkup(
	source: string,
	legacy: LegacyClasses = DEFAULT_LEGACY,
	options: Partial<ParserOptions> = {},
): { source: string; converted: number } {
	const opts: ParserOptions = { ...DEFAULT_PARSER_OPTIONS, ...options };
	const nl = source.includes("\r\n") ? "\r\n" : "\n";
	const lines = source.split(/\r?\n/);
	const mask = maskedLines(lines);
	let converted = 0;

	for (let i = 0; i < lines.length; i++) {
		if (mask[i]) continue;
		const m = OPEN.exec(lines[i]);
		if (!m) continue;
		const attrs = parseAttributes(m[2]);
		const cls = (attrs["class"] ?? "").split(/\s+/).filter(Boolean);
		const kind = cls.some((c) => legacy.card.includes(c))
			? "card"
			: cls.some((c) => legacy.section.includes(c))
				? "section"
				: null;
		if (!kind) continue;
		// matching </div> on its own line
		let depth = 1;
		let close = -1;
		for (let j = i + 1; j < lines.length; j++) {
			if (mask[j]) continue;
			const d = depthDelta(lines[j]);
			if (depth + d <= 0) {
				if (CLOSE_LINE.test(lines[j])) close = j;
				break;
			}
			depth += d;
		}
		if (close < 0) continue;

		const others = cls.filter((c) => !legacy.card.includes(c) && !legacy.section.includes(c));
		const newCls = [kind === "card" ? opts.cardClass : opts.sectionClass, ...others].join(" ");
		const rest = Object.entries(attrs)
			.filter(([k]) => k !== "class")
			.map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
			.join("");
		lines[i] = `${m[1]}<div class="${newCls}"${rest}></div>`;
		lines[close] = `<div class="${opts.endClass}"></div>`;
		converted++;
		i = close;
	}
	return { source: fixMarkup(lines.join(nl), opts), converted };
}
