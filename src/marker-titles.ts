/**
 * Live Preview: shows each card's question on its start marker ("🗂 …").
 * A stylesheet alone can only show the `title` attribute; a card that takes
 * its question from a callout title has none. This editor extension parses the
 * note and puts the question into a data-hfc-title attribute on the marker
 * element, which styles.css displays.
 */
import type { Text } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { DEFAULT_PARSER_OPTIONS, parseCards } from "./parser";

const MARKER_SELECTOR = `div.${DEFAULT_PARSER_OPTIONS.cardClass}:empty`;

/** 1-based line of each card's start marker → its question. */
export function titlesByLine(doc: Text): Map<number, string> {
	const out = new Map<number, string>();
	for (const c of parseCards(doc.toString()).cards) if (c.kind === "card") out.set(c.line + 1, c.title);
	return out;
}

export const markerTitles = ViewPlugin.fromClass(
	class {
		private doc: Text | null = null;
		private titles = new Map<number, string>();
		private frame = 0;

		constructor(private view: EditorView) {
			this.schedule();
		}

		update(u: ViewUpdate) {
			if (u.docChanged || u.viewportChanged || u.geometryChanged) this.schedule();
		}

		destroy() {
			if (this.frame) window.cancelAnimationFrame(this.frame);
		}

		/** after CodeMirror has drawn the HTML widgets */
		private schedule() {
			if (this.frame) return;
			this.frame = window.requestAnimationFrame(() => {
				this.frame = 0;
				this.apply();
			});
		}

		private apply() {
			const { view } = this;
			if (this.doc !== view.state.doc) {
				this.doc = view.state.doc;
				this.titles = titlesByLine(this.doc);
			}
			for (const el of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(MARKER_SELECTOR))) {
				let pos: number;
				try {
					pos = view.posAtDOM(el);
				} catch {
					continue;
				}
				const title = this.titles.get(view.state.doc.lineAt(pos).number);
				if (title === undefined) el.removeAttribute("data-hfc-title");
				else if (el.getAttribute("data-hfc-title") !== title) el.setAttribute("data-hfc-title", title);
			}
		}
	},
);
