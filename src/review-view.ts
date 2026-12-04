import {
	Component,
	finishRenderMath,
	ItemView,
	Keymap,
	MarkdownRenderer,
	Platform,
	setIcon,
	TFile,
	type WorkspaceLeaf,
} from "obsidian";
import type HtmlFlashcardsPlugin from "./main";
import { buildQueue, counts, deckTree, type IndexedCard, inScope, type Scope } from "./queue";
import { type Grade, type Preview, previewAll, Rating, State } from "./scheduler";
import { applyReview, newCardsStudiedToday, undoReview, type UndoEntry } from "./store";

export const REVIEW_VIEW = "html-flashcards-review";

const GRADE_LABEL: Record<number, string> = {
	[Rating.Again]: "Again",
	[Rating.Hard]: "Hard",
	[Rating.Good]: "Good",
	[Rating.Easy]: "Easy",
};

interface Session {
	scope: Scope;
	title: string;
	queue: string[];
	/** cards in (re)learning that come back later in this session */
	learn: { id: string; due: number }[];
	current: string | null;
	revealed: boolean;
	previews: Preview[] | null;
	undo: { entry: UndoEntry; queue: string[]; learn: { id: string; due: number }[] }[];
	reviewed: number;
}

export class ReviewView extends ItemView {
	private mode: "home" | "study" = "home";
	private session: Session | null = null;
	private renderComp: Component | null = null;
	private lastNote: string | null = null;
	private cardEl: HTMLElement | null = null;
	private footEl: HTMLElement | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: HtmlFlashcardsPlugin,
	) {
		super(leaf);
		this.navigation = true;
	}

	getViewType() {
		return REVIEW_VIEW;
	}
	getDisplayText() {
		return "Flashcards";
	}
	getIcon() {
		return "layers";
	}

	async onOpen() {
		this.contentEl.addClass("hfc-view");
		this.contentEl.toggleClass("hfc-mobile", Platform.isMobile);
		this.contentEl.toggleClass("hfc-phone", Platform.isPhone);
		this.lastNote = this.app.workspace.getActiveFile()?.path ?? null;
		this.registerEvent(
			this.app.workspace.on("file-open", (f: TFile | null) => {
				if (f && f.extension === "md") {
					this.lastNote = f.path;
					if (this.mode === "home") this.renderHome();
				}
			}),
		);
		this.registerDomEvent(window, "keydown", (e) => this.onKey(e));
		// internal links inside rendered cards: open in a new tab, keep the session
		this.registerDomEvent(this.contentEl, "click", (e) => {
			const a = (e.target as HTMLElement).closest?.<HTMLAnchorElement>("a.internal-link");
			if (!a) return;
			e.preventDefault();
			const href = a.getAttribute("data-href") ?? a.getAttribute("href") ?? "";
			void this.app.workspace.openLinkText(href, this.currentPath(), Keymap.isModEvent(e) || "tab");
		});
		this.registerDomEvent(this.contentEl, "mouseover", (e) => {
			const a = (e.target as HTMLElement).closest?.<HTMLAnchorElement>("a.internal-link");
			if (!a) return;
			this.app.workspace.trigger("hover-link", {
				event: e,
				source: REVIEW_VIEW,
				hoverParent: this,
				targetEl: a,
				linktext: a.getAttribute("data-href") ?? a.getAttribute("href") ?? "",
				sourcePath: this.currentPath(),
			});
		});
		this.showHome();
	}

	private currentPath(): string {
		const id = this.session?.current;
		return (id && this.plugin.getCard(id)?.path) || "";
	}

	/** Renders markdown exactly like a note (math, code highlighting, callouts, mermaid, plugin code blocks). */
	private async renderMarkdown(md: string, el: HTMLElement, sourcePath: string) {
		if (!this.renderComp) return;
		await MarkdownRenderer.render(this.app, md, el, sourcePath, this.renderComp);
		await finishRenderMath();
	}

	async onClose() {
		this.clearRender();
	}

	onIndexChanged() {
		if (this.mode === "home") this.renderHome();
		else if (this.session?.current && !this.plugin.getCard(this.session.current)) this.next();
	}

	// ------------------------------------------------------------------ home

	showHome() {
		this.mode = "home";
		this.session = null;
		this.renderHome();
	}

	private renderHome() {
		this.clearRender();
		const el = this.contentEl;
		el.empty();
		const wrap = el.createDiv({ cls: "hfc-home" });
		const now = new Date();
		const cards = this.plugin.allCards();
		const data = this.plugin.data;

		const head = wrap.createDiv({ cls: "hfc-home-head" });
		head.createEl("h2", { text: "Flashcards" });
		const actions = head.createDiv({ cls: "hfc-home-actions" });
		const refresh = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Rescan vault" } });
		setIcon(refresh, "refresh-cw");
		refresh.onclick = () => this.plugin.fullScan();

		if (this.plugin.readOnly) {
			wrap.createDiv({ cls: "hfc-banner", text: "Review data is read-only (see notice). Ratings will not be saved." });
		}

		if (cards.length === 0) {
			const empty = wrap.createDiv({ cls: "hfc-empty" });
			empty.createEl("p", { text: "No cards found yet." });
			const o = this.plugin.parserOptions();
			empty.createEl("pre", {
				text: `<div class="${o.cardClass}" title="Question"></div>\n\nAnswer\n\n<div class="${o.endClass}"></div>\n\n<div class="${o.sectionClass}"></div>\n\n### Question\nAnswer\n\n<div class="${o.endClass}"></div>`,
			});
			return;
		}

		const all = counts(cards, data, now, { kind: "all" });
		const newLeft = Math.max(0, this.plugin.settings.newPerDay - newCardsStudiedToday(data, now));
		const studyAll = wrap.createEl("button", { cls: "hfc-primary hfc-study-all" });
		studyAll.createSpan({ text: "Study all" });
		this.countPills(studyAll, { ...all, new: Math.min(all.new, newLeft) });
		studyAll.onclick = () => this.startSession({ kind: "all" });

		// current note shortcut
		if (this.lastNote) {
			const inNote = this.plugin.cardsInFile(this.lastNote);
			if (inNote.length) {
				const c = counts(inNote, data, now, { kind: "file", path: this.lastNote });
				const row = wrap.createDiv({ cls: "hfc-note-row" });
				const label = row.createDiv({ cls: "hfc-row-label" });
				setIcon(label.createSpan({ cls: "hfc-row-icon" }), "file-text");
				label.createSpan({ text: this.lastNote.split("/").pop()!.replace(/\.md$/, "") });
				this.countPills(row, c);
				row.onclick = () => this.startSession({ kind: "file", path: this.lastNote! });
			}
		}

		const st = wrap.createDiv({ cls: "hfc-section-title" });
		st.createSpan({ text: "Decks" });
		const legend = st.createDiv({ cls: "hfc-counts hfc-legend" });
		legend.createSpan({ cls: "hfc-c-new", text: "new" });
		legend.createSpan({ cls: "hfc-c-learn", text: "learn" });
		legend.createSpan({ cls: "hfc-c-review", text: "due" });
		const list = wrap.createDiv({ cls: "hfc-decks" });
		for (const deck of deckTree(cards)) {
			const depth = deck.split("/").length - 1;
			const c = counts(cards, data, now, { kind: "deck", deck });
			const row = list.createDiv({ cls: "hfc-deck-row" });
			row.style.setProperty("--hfc-depth", String(depth));
			const label = row.createDiv({ cls: "hfc-row-label" });
			label.createSpan({ text: deck.split("/").pop()! });
			this.countPills(row, { ...c, new: Math.min(c.new, newLeft) });
			row.setAttr("role", "button");
			row.setAttr("tabindex", "0");
			row.onclick = () => this.startSession({ kind: "deck", deck });
		}

		const total = wrap.createDiv({ cls: "hfc-footnote" });
		total.setText(`${cards.length} cards · ${newLeft} new left today`);
	}

	private countPills(parent: HTMLElement, c: { new: number; learning: number; review: number }) {
		const box = parent.createDiv({ cls: "hfc-counts" });
		box.createSpan({ cls: "hfc-c-new", text: String(c.new), attr: { "aria-label": "new" } });
		box.createSpan({ cls: "hfc-c-learn", text: String(c.learning), attr: { "aria-label": "learning" } });
		box.createSpan({ cls: "hfc-c-review", text: String(c.review), attr: { "aria-label": "due" } });
	}

	// ----------------------------------------------------------------- study

	startSession(scope: Scope) {
		const now = new Date();
		const data = this.plugin.data;
		// an explicitly chosen note ignores the daily new-card limit
		const newLimit =
			scope.kind === "file"
				? Number.MAX_SAFE_INTEGER
				: Math.max(0, this.plugin.settings.newPerDay - newCardsStudiedToday(data, now));
		const queue = buildQueue(this.plugin.allCards(), data, now, scope, newLimit);
		const title =
			scope.kind === "all"
				? "All decks"
				: scope.kind === "deck"
					? scope.deck
					: scope.kind === "files"
						? scope.title
						: scope.path.split("/").pop()!.replace(/\.md$/, "");
		this.session = { scope, title, queue, learn: [], current: null, revealed: false, previews: null, undo: [], reviewed: 0 };
		this.mode = "study";
		this.next();
	}

	private next() {
		const s = this.session;
		if (!s) return;
		const now = Date.now();
		const aheadMs = this.plugin.settings.learnAheadMinutes * 60_000;
		s.learn.sort((a, b) => a.due - b.due);
		let id: string | undefined;
		if (s.learn.length && s.learn[0].due <= now) id = s.learn.shift()!.id;
		else if (s.queue.length) id = s.queue.shift();
		else if (s.learn.length && s.learn[0].due <= now + aheadMs) id = s.learn.shift()!.id;
		// skip cards that vanished while studying
		while (id && !this.plugin.getCard(id)) id = s.queue.shift();
		s.current = id ?? null;
		s.revealed = false;
		s.previews = null;
		this.renderStudy();
	}

	private reveal() {
		const s = this.session;
		if (!s?.current || s.revealed) return;
		const rec = this.plugin.data.cards[s.current];
		s.previews = previewAll(this.plugin.scheduler, rec.fsrs, new Date());
		s.revealed = true;
		// only append the answer: the question (and e.g. a mermaid diagram in it) is not re-rendered
		const ic = this.plugin.getCard(s.current);
		if (this.cardEl && ic) this.renderBack(this.cardEl, ic);
		this.renderFoot();
	}

	private async grade(g: Grade) {
		const s = this.session;
		if (!s?.current || !s.revealed || !s.previews) return;
		if (this.plugin.readOnly) {
			// still allow practising, without recording anything
			s.reviewed++;
			this.next();
			return;
		}
		const p = s.previews.find((x) => x.grade === g)!;
		const snapshot = { queue: [...s.queue], learn: s.learn.map((x) => ({ ...x })) };
		const entry = applyReview(this.plugin.data, s.current, p.card, p.log);
		s.undo.push({ entry, ...snapshot });
		if (s.undo.length > 50) s.undo.shift();
		s.reviewed++;
		const due = new Date(p.card.due).getTime();
		// comes back within the learn-ahead window -> keep it in this session
		if (due - Date.now() <= this.plugin.settings.learnAheadMinutes * 60_000) s.learn.push({ id: s.current, due });
		this.next();
		await this.plugin.saveNow();
		this.plugin.refreshStatus();
	}

	private async undo() {
		const s = this.session;
		const u = s?.undo.pop();
		if (!s || !u) return;
		undoReview(this.plugin.data, u.entry);
		s.queue = u.queue;
		s.learn = u.learn;
		s.current = u.entry.id;
		s.revealed = false;
		s.previews = null;
		s.reviewed = Math.max(0, s.reviewed - 1);
		this.renderStudy();
		await this.plugin.saveNow();
		this.plugin.refreshStatus();
	}

	private remaining(): { new: number; learning: number; review: number } {
		const s = this.session!;
		const out = { new: 0, learning: 0, review: 0 };
		const ids = [...s.queue, ...s.learn.map((l) => l.id)];
		if (s.current) ids.push(s.current);
		for (const id of ids) {
			const st = this.plugin.data.cards[id]?.fsrs.state;
			if (st === State.New) out.new++;
			else if (st === State.Review) out.review++;
			else out.learning++;
		}
		return out;
	}

	private renderStudy() {
		const s = this.session;
		if (!s) return;
		this.clearRender();
		const el = this.contentEl;
		el.empty();
		const root = el.createDiv({ cls: "hfc-study" });

		// top bar
		const bar = root.createDiv({ cls: "hfc-bar" });
		const back = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Back to decks" } });
		setIcon(back, "chevron-left");
		back.onclick = () => this.showHome();
		bar.createDiv({ cls: "hfc-bar-title", text: s.title });
		this.countPills(bar, this.remaining());
		const undo = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Undo last rating (U)" } });
		setIcon(undo, "undo-2");
		undo.toggleClass("is-disabled", s.undo.length === 0);
		undo.onclick = () => this.undo();

		if (!s.current) {
			this.renderDone(root);
			return;
		}
		const ic = this.plugin.getCard(s.current)!;
		this.renderComp = new Component();
		this.addChild(this.renderComp);

		const scroller = root.createDiv({ cls: "hfc-scroll" });
		const cardEl = scroller.createDiv({ cls: "hfc-card" });
		this.cardEl = cardEl;
		this.renderSource(cardEl, ic);
		const front = cardEl.createDiv({ cls: "hfc-front markdown-rendered" });
		void this.renderMarkdown(ic.card.title, front, ic.path);
		if (s.revealed) this.renderBack(cardEl, ic);

		// bottom controls (thumb reach on phones)
		this.footEl = root.createDiv({ cls: "hfc-foot" });
		this.renderFoot();
	}

	private renderBack(cardEl: HTMLElement, ic: IndexedCard) {
		cardEl.createEl("hr", { cls: "hfc-divider" });
		const backEl = cardEl.createDiv({ cls: "hfc-back markdown-rendered" });
		if (ic.card.body.trim()) void this.renderMarkdown(ic.card.body, backEl, ic.path);
		else backEl.createEl("p", { cls: "hfc-muted", text: "(empty answer)" });
		window.requestAnimationFrame(() => backEl.scrollIntoView({ block: "nearest", behavior: "smooth" }));
	}

	private renderFoot() {
		const s = this.session;
		const foot = this.footEl;
		if (!s || !foot) return;
		foot.empty();
		if (!s.revealed) {
			const btn = foot.createEl("button", { cls: "hfc-primary hfc-reveal", text: "Show answer" });
			if (!Platform.isMobile) btn.createSpan({ cls: "hfc-kbd", text: "Space" });
			btn.onclick = () => this.reveal();
		} else {
			const grid = foot.createDiv({ cls: "hfc-grades" });
			for (const p of s.previews!) {
				const b = grid.createEl("button", { cls: `hfc-grade hfc-grade-${p.grade}` });
				b.createSpan({ cls: "hfc-grade-label", text: GRADE_LABEL[p.grade] });
				b.createSpan({ cls: "hfc-grade-ivl", text: p.interval });
				if (!Platform.isMobile) b.createSpan({ cls: "hfc-kbd", text: String(p.grade) });
				b.onclick = () => this.grade(p.grade);
			}
		}
	}

	private renderSource(parent: HTMLElement, ic: IndexedCard) {
		const src = parent.createDiv({ cls: "hfc-source" });
		const link = src.createEl("a", { cls: "hfc-source-link", attr: { "aria-label": "Open in note" } });
		setIcon(link.createSpan({ cls: "hfc-row-icon" }), "file-text");
		link.createSpan({ text: ic.path.split("/").pop()!.replace(/\.md$/, "") });
		link.onclick = (e) => {
			e.preventDefault();
			void this.plugin.openCardSource(ic);
		};
		src.createSpan({ cls: "hfc-deck-tag", text: ic.deck });
		if (ic.card.callout) src.createSpan({ cls: "hfc-deck-tag hfc-callout-tag", text: ic.card.callout });
		const st = this.plugin.data.cards[ic.id]?.fsrs.state;
		if (st === State.New) src.createSpan({ cls: "hfc-state hfc-c-new", text: "new" });
	}

	private renderDone(root: HTMLElement) {
		const s = this.session!;
		const done = root.createDiv({ cls: "hfc-done" });
		setIcon(done.createDiv({ cls: "hfc-done-icon" }), "check-circle-2");
		done.createEl("h3", { text: s.reviewed ? `Done – ${s.reviewed} reviewed` : "Nothing due" });
		// next due card in scope
		let next = Infinity;
		for (const c of this.plugin.allCards()) {
			if (!inScope(c, s.scope)) continue;
			const r = this.plugin.data.cards[c.id];
			if (r && !r.suspended && r.fsrs.state !== State.New) next = Math.min(next, new Date(r.fsrs.due).getTime());
		}
		if (Number.isFinite(next)) {
			done.createEl("p", { cls: "hfc-muted", text: `Next card due ${new Date(next).toLocaleString()}` });
		}
		const b = done.createEl("button", { cls: "hfc-primary", text: "Back to decks" });
		b.onclick = () => this.showHome();
	}

	private clearRender() {
		this.cardEl = null;
		this.footEl = null;
		if (this.renderComp) {
			this.removeChild(this.renderComp);
			this.renderComp = null;
		}
	}

	// -------------------------------------------------------------- keyboard

	private onKey(e: KeyboardEvent) {
		if (this.mode !== "study" || !this.session) return;
		if (this.app.workspace.getActiveViewOfType(ReviewView) !== this) return;
		const t = e.target as HTMLElement | null;
		if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
		if (e.metaKey || e.ctrlKey || e.altKey) {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
				e.preventDefault();
				void this.undo();
			}
			return;
		}
		const s = this.session;
		if (e.key === " " || e.key === "Enter") {
			e.preventDefault();
			if (!s.revealed) this.reveal();
			else void this.grade(Rating.Good);
		} else if (["1", "2", "3", "4"].includes(e.key) && s.revealed) {
			e.preventDefault();
			void this.grade(Number(e.key));
		} else if (e.key.toLowerCase() === "u") {
			e.preventDefault();
			void this.undo();
		} else if (e.key === "Escape") {
			e.preventDefault();
			this.showHome();
		}
	}
}
