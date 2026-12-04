/**
 * "Flashcards" view for Obsidian Bases: an Anki-like card browser over the
 * notes a base matches. The base's filters choose the notes; this view lists
 * their cards with search, state filters, sortable columns, a preview of each
 * card, suspend/unsuspend, and a button that studies exactly these cards.
 */
import { BasesView, Component, MarkdownRenderer, type QueryController, setIcon } from "obsidian";
import {
	type BrowseRow,
	browseRows,
	CARD_FILTERS,
	type CardFilter,
	filterCounts,
	filterRows,
	intervalLabel,
	relativeDue,
	SORT_KEYS,
	type SortKey,
	sortRows,
	stateLabel,
} from "./browse";
import type HtmlFlashcardsPlugin from "./main";
import { buildQueue, type Scope } from "./queue";
import { newCardsStudiedToday } from "./store";

export const BASES_VIEW_ID = "flashcards";

const FILTER_LABEL: Record<CardFilter, string> = {
	all: "All",
	due: "Due",
	new: "New",
	learning: "Learning",
	review: "Review",
	suspended: "Suspended",
};

const COLUMNS: { key: SortKey; label: string; cls?: string }[] = [
	{ key: "question", label: "Question", cls: "hfc-col-q" },
	{ key: "deck", label: "Deck" },
	{ key: "note", label: "Note" },
	{ key: "state", label: "State" },
	{ key: "due", label: "Due" },
	{ key: "interval", label: "Interval", cls: "hfc-num" },
	{ key: "difficulty", label: "Difficulty", cls: "hfc-num" },
	{ key: "reps", label: "Reviews", cls: "hfc-num" },
	{ key: "lapses", label: "Lapses", cls: "hfc-num" },
];

/** Rows rendered at once; more on request (large bases). */
const PAGE = 200;

export class FlashcardsBaseView extends BasesView {
	readonly type = BASES_VIEW_ID;

	private rootEl: HTMLElement;
	private query = "";
	private expanded: string | null = null;
	private limit = PAGE;
	private previewComp: Component | null = null;
	private searchFocused = false;

	constructor(
		controller: QueryController,
		containerEl: HTMLElement,
		private plugin: HtmlFlashcardsPlugin,
	) {
		super(controller);
		this.rootEl = containerEl.createDiv({ cls: "hfc-browser" });
	}

	onload(): void {
		this.plugin.baseViews.add(this);
	}

	onunload(): void {
		this.plugin.baseViews.delete(this);
		this.rootEl.remove();
	}

	onDataUpdated(): void {
		this.render();
	}

	/** Called by the plugin when cards or review data change. */
	refresh(): void {
		this.render();
	}

	// ------------------------------------------------------------ config (saved in the .base file)

	private get filter(): CardFilter {
		const v = this.config.get("hfcFilter");
		return CARD_FILTERS.includes(v as CardFilter) ? (v as CardFilter) : "all";
	}

	private get sortKey(): SortKey {
		const v = this.config.get("hfcSort");
		return SORT_KEYS.includes(v as SortKey) ? (v as SortKey) : "due";
	}

	private get sortDir(): 1 | -1 {
		return this.config.get("hfcSortDir") === -1 ? -1 : 1;
	}

	// ------------------------------------------------------------------ data

	private notePaths(): Set<string> {
		return new Set(this.data.data.map((e) => e.file.path));
	}

	private scope(): Extract<Scope, { kind: "files" }> {
		return { kind: "files", paths: this.notePaths(), title: this.config.name || "Base" };
	}

	// ---------------------------------------------------------------- render

	private render(): void {
		if (!this.data) return;
		const now = new Date();
		const paths = this.notePaths();
		const cards = this.plugin.allCards().filter((c) => paths.has(c.path));
		const all = browseRows(cards, this.plugin.data, now);
		const counts = filterCounts(all);
		const rows = sortRows(filterRows(all, this.filter, this.query), this.sortKey, this.sortDir);

		this.clearPreview();
		const root = this.rootEl;
		root.empty();

		// toolbar
		const bar = root.createDiv({ cls: "hfc-br-bar" });
		const search = bar.createEl("input", {
			cls: "hfc-br-search",
			attr: { type: "search", placeholder: "Search cards", "aria-label": "Search cards" },
		});
		search.value = this.query;
		search.addEventListener("input", () => {
			this.query = search.value;
			this.limit = PAGE;
			this.searchFocused = true;
			this.render();
		});
		if (this.searchFocused) {
			search.focus();
			search.setSelectionRange(search.value.length, search.value.length);
		}
		search.addEventListener("blur", () => (this.searchFocused = false));

		const chips = bar.createDiv({ cls: "hfc-br-chips", attr: { role: "tablist" } });
		for (const f of CARD_FILTERS) {
			const chip = chips.createEl("button", {
				cls: "hfc-br-chip" + (f === this.filter ? " is-active" : ""),
				attr: { role: "tab", "aria-selected": String(f === this.filter) },
			});
			chip.createSpan({ text: FILTER_LABEL[f] });
			chip.createSpan({ cls: "hfc-br-chip-n", text: String(counts[f]) });
			chip.onclick = () => {
				this.config.set("hfcFilter", f === "all" ? null : f);
				this.limit = PAGE;
				this.render();
			};
		}

		const newLimit = Math.max(0, this.plugin.settings.newPerDay - newCardsStudiedToday(this.plugin.data, now));
		const queued = buildQueue(cards, this.plugin.data, now, this.scope(), newLimit).length;
		const study = bar.createEl("button", { cls: "mod-cta hfc-br-study", attr: { "aria-label": "Study the cards of this base" } });
		setIcon(study.createSpan({ cls: "hfc-br-icon" }), "play");
		study.createSpan({ text: queued ? `Study ${queued}` : "Nothing due" });
		study.disabled = queued === 0;
		study.onclick = () => void this.plugin.openView({ kind: "study", scope: this.scope() });

		if (cards.length === 0) {
			const empty = root.createDiv({ cls: "hfc-br-empty" });
			empty.createEl("p", { text: "The notes in this base contain no flashcards." });
			return;
		}
		if (rows.length === 0) {
			root.createDiv({ cls: "hfc-br-empty", text: "No cards match." });
			return;
		}

		// table
		const scroller = root.createDiv({ cls: "hfc-br-scroll" });
		const table = scroller.createEl("table", { cls: "hfc-br-table" });
		const head = table.createEl("thead").createEl("tr");
		for (const col of COLUMNS) {
			const th = head.createEl("th", { cls: col.cls ?? "" });
			const btn = th.createEl("button", { cls: "hfc-br-sort", text: col.label });
			if (col.key === this.sortKey) {
				th.setAttr("aria-sort", this.sortDir === 1 ? "ascending" : "descending");
				btn.createSpan({ cls: "hfc-br-sort-dir", text: this.sortDir === 1 ? " ↑" : " ↓" });
			}
			btn.onclick = () => {
				if (col.key === this.sortKey) this.config.set("hfcSortDir", this.sortDir === 1 ? -1 : null);
				else {
					this.config.set("hfcSort", col.key);
					this.config.set("hfcSortDir", null);
				}
				this.render();
			};
		}
		const body = table.createEl("tbody");
		for (const r of rows.slice(0, this.limit)) this.renderRow(body, r, now);

		if (rows.length > this.limit) {
			const more = root.createEl("button", { cls: "hfc-br-more", text: `Show ${Math.min(PAGE, rows.length - this.limit)} more of ${rows.length - this.limit}` });
			more.onclick = () => {
				this.limit += PAGE;
				this.render();
			};
		}
	}

	private renderRow(body: HTMLElement, r: BrowseRow, now: Date): void {
		const open = this.expanded === r.id;
		const tr = body.createEl("tr", {
			cls: "hfc-br-row" + (open ? " is-open" : "") + (r.suspended ? " is-suspended" : "") + (r.isDue ? " is-due" : ""),
			attr: { tabindex: "0", "aria-expanded": String(open) },
		});
		const cell = (key: SortKey, text: string, cls = "") =>
			tr.createEl("td", { cls, text, attr: { "data-label": COLUMNS.find((c) => c.key === key)!.label } });
		cell("question", r.question, "hfc-col-q");
		cell("deck", r.deck);
		cell("note", r.note);
		const state = cell("state", "");
		state.createSpan({ cls: `hfc-br-state hfc-st-${stateLabel(r).toLowerCase()}`, text: stateLabel(r) });
		cell("due", r.suspended ? "–" : relativeDue(r.due, now), r.isDue ? "hfc-br-overdue" : "");
		cell("interval", intervalLabel(r.interval), "hfc-num");
		cell("difficulty", r.difficulty === null ? "–" : r.difficulty.toFixed(1), "hfc-num");
		cell("reps", String(r.reps), "hfc-num");
		cell("lapses", String(r.lapses), "hfc-num");

		const toggle = () => {
			this.expanded = open ? null : r.id;
			this.render();
		};
		tr.onclick = toggle;
		tr.onkeydown = (e) => {
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				toggle();
			}
		};
		if (open) this.renderPreview(body, r);
	}

	private renderPreview(body: HTMLElement, r: BrowseRow): void {
		const td = body.createEl("tr", { cls: "hfc-br-preview-row" }).createEl("td", { attr: { colspan: String(COLUMNS.length) } });
		const box = td.createDiv({ cls: "hfc-br-preview" });
		this.previewComp = new Component();
		this.addChild(this.previewComp);
		const front = box.createDiv({ cls: "hfc-front markdown-rendered" });
		void MarkdownRenderer.render(this.app, r.card.card.title, front, r.card.path, this.previewComp);
		box.createEl("hr", { cls: "hfc-divider" });
		const back = box.createDiv({ cls: "hfc-back markdown-rendered" });
		if (r.card.card.body.trim()) void MarkdownRenderer.render(this.app, r.card.card.body, back, r.card.path, this.previewComp);
		else back.createEl("p", { cls: "hfc-muted", text: "(empty answer)" });

		const actions = box.createDiv({ cls: "hfc-br-actions" });
		const openBtn = actions.createEl("button", { text: "Open note" });
		openBtn.onclick = () => void this.plugin.openCardSource(r.card);
		const susp = actions.createEl("button", { text: r.suspended ? "Unsuspend" : "Suspend" });
		susp.onclick = () => void this.plugin.setSuspended(r.id, !r.suspended);
	}

	private clearPreview(): void {
		if (this.previewComp) {
			this.removeChild(this.previewComp);
			this.previewComp = null;
		}
	}
}
