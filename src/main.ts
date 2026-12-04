import {
	debounce,
	Editor,
	MarkdownView,
	Modal,
	normalizePath,
	Notice,
	Platform,
	Plugin,
	TAbstractFile,
	TFile,
	type WorkspaceLeaf,
} from "obsidian";
import { BASES_VIEW_ID, FlashcardsBaseView } from "./base-view";
import { randomId } from "./hash";
import { markerTitles } from "./marker-titles";
import { DEFAULT_PARSER_OPTIONS, fixMarkup, parseCards, type ParsedCard, type ParserOptions } from "./parser";
import { counts, type IndexedCard, resolveDeck, type Scope } from "./queue";
import { makeScheduler } from "./scheduler";
import { DEFAULT_SETTINGS, type Settings, SettingsTab } from "./settings";
import {
	emptyStore,
	loadStore,
	orphanPath,
	pruneOrphans,
	renamePath,
	serializeStore,
	type StoreData,
	StoreFormatError,
	syncFiles,
} from "./store";
import { REVIEW_VIEW, ReviewView } from "./review-view";

export default class HtmlFlashcardsPlugin extends Plugin {
	settings!: Settings;
	data: StoreData = emptyStore();
	/** true if the data file must not be written (newer format or unreadable) */
	readOnly = false;
	scheduler = makeScheduler(DEFAULT_SETTINGS);

	/** path -> cards of that note */
	private index = new Map<string, IndexedCard[]>();
	private byId = new Map<string, IndexedCard>();
	private warnings = new Map<string, { line: number; message: string }[]>();
	private backupDone = false;
	private statusEl: HTMLElement | null = null;
	private pendingScans = new Map<string, number>();
	private ready = false;

	async onload() {
		await this.loadSettings();
		await this.loadReviewData();

		this.registerView(REVIEW_VIEW, (leaf) => new ReviewView(leaf, this));
		// Anki-like card browser as a view type of Obsidian Bases (returns false if Bases is off)
		this.registerBasesView(BASES_VIEW_ID, {
			name: "Flashcards",
			icon: "layers",
			factory: (controller, containerEl) => new FlashcardsBaseView(controller, containerEl, this),
		});
		// Live Preview: question on each card's start marker
		this.registerEditorExtension(markerTitles);
		this.addSettingTab(new SettingsTab(this.app, this));

		// Reading-view marker labels: a body class, applied to popout windows as well
		this.applyMarkerVisibility();
		this.registerEvent(this.app.workspace.on("window-open", () => this.applyMarkerVisibility()));

		this.addRibbonIcon("layers", "Flashcards", () => this.openView({ kind: "home" }));
		if (!Platform.isMobile) {
			this.statusEl = this.addStatusBarItem();
			this.statusEl.addClass("hfc-status", "mod-clickable");
			this.statusEl.onClickEvent(() => this.openView({ kind: "home" }));
		}

		this.addCommands();

		this.app.workspace.onLayoutReady(async () => {
			await this.fullScan();
			this.ready = true;
			this.registerEvent(this.app.vault.on("modify", (f) => this.queueScan(f)));
			this.registerEvent(this.app.vault.on("create", (f) => this.queueScan(f)));
			this.registerEvent(this.app.metadataCache.on("changed", (f) => this.queueScan(f)));
			this.registerEvent(this.app.vault.on("delete", (f) => this.onDelete(f)));
			this.registerEvent(this.app.vault.on("rename", (f, old) => this.onRename(f, old)));
		});
		// refresh the due counter once a minute
		this.registerInterval(window.setInterval(() => this.refreshStatus(), 60_000));
	}

	onunload() {
		for (const t of this.pendingScans.values()) window.clearTimeout(t);
		this.forEachDocument((doc) => doc.body.removeClass("hfc-hide-markers"));
	}

	private forEachDocument(fn: (doc: Document) => void) {
		const docs = new Set<Document>([activeDocument]);
		this.app.workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.doc));
		docs.forEach(fn);
	}

	applyMarkerVisibility() {
		const hide = this.settings.hideMarkersInEditor;
		this.forEachDocument((doc) => doc.body.toggleClass("hfc-hide-markers", hide));
	}

	// ------------------------------------------------------------- settings

	async loadSettings() {
		const saved = (await this.loadData()) as Partial<Settings> | null;
		this.settings = { ...DEFAULT_SETTINGS, ...saved };
		// own copy: never mutate the default array
		this.settings.folderDecks = (saved?.folderDecks ?? []).map((fd) => ({ ...fd }));
		this.scheduler = makeScheduler(this.settings);
	}

	async saveSettings(rescan = false) {
		await this.saveData(this.settings);
		this.scheduler = makeScheduler(this.settings);
		this.applyMarkerVisibility();
		this.refreshStatus();
		if (rescan) this.debouncedFullScan();
		else this.notifyViews();
	}

	private debouncedFullScan = debounce(() => void this.fullScan(), 800, true);

	parserOptions(): ParserOptions {
		return {
			...DEFAULT_PARSER_OPTIONS,
			unwrapCallouts: this.settings.unwrapCallouts,
		};
	}

	// ----------------------------------------------------------- review data

	defaultDataPath(): string {
		return normalizePath(`${this.manifest.dir ?? this.app.vault.configDir + "/plugins/" + this.manifest.id}/review-data.json`);
	}

	dataPath(): string {
		return this.settings.dataPath ? normalizePath(this.settings.dataPath) : this.defaultDataPath();
	}

	private async loadReviewData() {
		const path = this.dataPath();
		const adapter = this.app.vault.adapter;
		let raw: string | null = null;
		try {
			if (await adapter.exists(path)) raw = await adapter.read(path);
		} catch (e) {
			console.error("[flashcards] reading review data failed", e);
		}
		try {
			const r = loadStore(raw);
			this.data = r.data;
			this.readOnly = r.readOnly;
			if (r.readOnly) {
				new Notice(
					`Flashcards: ${path} was written by a newer plugin version (format v${r.diskVersion}). ` +
						"Reviews will NOT be saved until the plugin is updated.",
					0,
				);
			}
			if (r.migrated) {
				await this.backup(raw, `.v${r.diskVersion}.bak`);
				await this.persist();
			}
		} catch (e) {
			this.data = emptyStore();
			this.readOnly = true;
			const msg = e instanceof StoreFormatError ? e.message : String(e);
			new Notice(`Flashcards: cannot read ${path} (${msg}). Nothing will be written to protect the file.`, 0);
		}
		if (!this.readOnly && this.settings.orphanRetentionDays > 0) {
			if (pruneOrphans(this.data, new Date(), this.settings.orphanRetentionDays) > 0) await this.persist();
		}
	}

	private async backup(raw: string | null, suffix: string) {
		if (raw === null) return;
		try {
			await this.app.vault.adapter.write(this.dataPath() + suffix, raw);
		} catch (e) {
			console.error("[flashcards] backup failed", e);
		}
	}

	private async persist() {
		if (this.readOnly) return;
		const path = this.dataPath();
		const adapter = this.app.vault.adapter;
		try {
			const dir = path.split("/").slice(0, -1).join("/");
			if (dir && !(await adapter.exists(dir))) await adapter.mkdir(dir);
			if (!this.backupDone) {
				this.backupDone = true;
				if (await adapter.exists(path)) await this.backup(await adapter.read(path), ".bak");
			}
			await adapter.write(path, serializeStore(this.data));
		} catch (e) {
			console.error("[flashcards] saving review data failed", e);
			new Notice("Flashcards: saving review data failed – see console.");
		}
	}

	requestSave = debounce(() => void this.persist(), 1000, true);

	/** Save immediately (after a rating, so nothing is lost when the app is killed on mobile). */
	async saveNow() {
		this.requestSave.cancel();
		await this.persist();
	}

	// ---------------------------------------------------------------- index

	allCards(): IndexedCard[] {
		const out: IndexedCard[] = [];
		for (const l of this.index.values()) out.push(...l);
		return out;
	}

	getCard(id: string): IndexedCard | undefined {
		return this.byId.get(id);
	}

	cardsInFile(path: string): IndexedCard[] {
		return this.index.get(path) ?? [];
	}

	private isExcluded(path: string): boolean {
		return this.settings.excludeFolders
			.split("\n")
			.map((s) => s.trim().replace(/^\/+|\/+$/g, ""))
			.filter(Boolean)
			.some((f) => path === f || path.startsWith(f + "/"));
	}

	private noteDeck(file: TFile): string | undefined {
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const v: unknown = fm?.[this.settings.deckProperty];
		return typeof v === "string" && v.trim() ? v : undefined;
	}

	private async parseFile(file: TFile): Promise<ParsedCard[]> {
		const src = await this.app.vault.cachedRead(file);
		const { cards, warnings } = parseCards(src, this.parserOptions());
		if (warnings.length) this.warnings.set(file.path, warnings);
		else this.warnings.delete(file.path);
		return cards;
	}

	private setFileIndex(file: TFile, cards: ParsedCard[], ids: Map<ParsedCard, string>) {
		for (const old of this.index.get(file.path) ?? []) this.byId.delete(old.id);
		if (cards.length === 0) {
			this.index.delete(file.path);
			return;
		}
		const nd = this.noteDeck(file);
		const list = cards.map((c) => ({ id: ids.get(c)!, path: file.path, deck: resolveDeck(c, nd, file.path, this.settings.folderDecks), card: c }));
		this.index.set(file.path, list);
		for (const c of list) this.byId.set(c.id, c);
	}

	async fullScan() {
		const files = this.app.vault.getMarkdownFiles().filter((f) => !this.isExcluded(f.path));
		const parsed: { file: TFile; cards: ParsedCard[] }[] = [];
		const unreadable = new Set<string>();
		// read in chunks to keep mobile responsive
		const CHUNK = 50;
		for (let i = 0; i < files.length; i += CHUNK) {
			const chunk = files.slice(i, i + CHUNK);
			const res = await Promise.all(
				chunk.map(async (file) => {
					try {
						return { file, cards: await this.parseFile(file) };
					} catch (e) {
						console.warn("[flashcards] could not read", file.path, e);
						unreadable.add(file.path);
						return null;
					}
				}),
			);
			for (const r of res) if (r) parsed.push(r);
			await new Promise((r) => window.setTimeout(r, 0));
		}
		this.index.clear();
		this.byId.clear();
		// every note (also those without cards) takes part, so deleted cards are detected
		const res = syncFiles(
			this.data,
			parsed.map((p) => ({ path: p.file.path, cards: p.cards })),
			new Date(),
			randomId,
		);
		// cards in notes that no longer exist or are now excluded
		const present = new Set([...parsed.map((p) => p.file.path), ...unreadable]);
		for (const r of Object.values(this.data.cards)) {
			if (!present.has(r.path) && !r.orphanedSince) r.orphanedSince = new Date().toISOString();
		}
		for (const p of parsed) this.setFileIndex(p.file, p.cards, res.ids);
		this.requestSave();
		this.notifyViews();
	}

	private queueScan(f: TAbstractFile) {
		if (!this.ready || !(f instanceof TFile) || f.extension !== "md") return;
		const prev = this.pendingScans.get(f.path);
		if (prev) window.clearTimeout(prev);
		this.pendingScans.set(
			f.path,
			window.setTimeout(() => {
				this.pendingScans.delete(f.path);
				void this.scanFile(f);
			}, 600),
		);
	}

	async scanFile(file: TFile) {
		// the note may have been deleted/renamed while the scan was queued
		const live = this.app.vault.getAbstractFileByPath(file.path);
		if (!(live instanceof TFile)) return;
		file = live;
		if (this.isExcluded(file.path)) {
			if (this.index.has(file.path)) {
				orphanPath(this.data, file.path, new Date());
				this.setFileIndex(file, [], new Map());
				this.requestSave();
				this.notifyViews();
			}
			return;
		}
		let cards: ParsedCard[];
		try {
			cards = await this.parseFile(file);
		} catch (e) {
			console.warn("[flashcards] could not read", file.path, e);
			return;
		}
		const hadCards = this.index.has(file.path);
		if (!cards.length && !hadCards) return;
		const res = syncFiles(this.data, [{ path: file.path, cards }], new Date(), randomId);
		this.setFileIndex(file, cards, res.ids);
		this.requestSave();
		this.notifyViews();
	}

	private onDelete(f: TAbstractFile) {
		if (!(f instanceof TFile)) return;
		const pending = this.pendingScans.get(f.path);
		if (pending) {
			window.clearTimeout(pending);
			this.pendingScans.delete(f.path);
		}
		if (orphanPath(this.data, f.path, new Date()) > 0) this.requestSave();
		for (const c of this.index.get(f.path) ?? []) this.byId.delete(c.id);
		this.index.delete(f.path);
		this.warnings.delete(f.path);
		this.notifyViews();
	}

	private onRename(f: TAbstractFile, oldPath: string) {
		if (renamePath(this.data, oldPath, f.path) > 0) this.requestSave();
		// re-key index entries (file or whole folder)
		for (const [p, list] of [...this.index.entries()]) {
			if (p === oldPath || p.startsWith(oldPath + "/")) {
				const np = f.path + p.slice(oldPath.length);
				this.index.delete(p);
				list.forEach((c) => (c.path = np));
				this.index.set(np, list);
			}
		}
		if (f instanceof TFile) this.queueScan(f); // folder-based deck may have changed
		else void this.fullScan();
	}

	// ------------------------------------------------------------------- UI

	/** Open "Flashcards" views of Bases, refreshed when cards or reviews change. */
	readonly baseViews = new Set<FlashcardsBaseView>();

	notifyViews() {
		this.refreshStatus();
		for (const leaf of this.app.workspace.getLeavesOfType(REVIEW_VIEW)) {
			if (leaf.view instanceof ReviewView) leaf.view.onIndexChanged();
		}
		for (const v of this.baseViews) v.refresh();
	}

	/** Suspended cards stay out of reviews and counts until unsuspended. */
	async setSuspended(id: string, suspended: boolean) {
		const r = this.data.cards[id];
		if (!r || this.readOnly) return;
		if (suspended) r.suspended = true;
		else delete r.suspended;
		await this.saveNow();
		this.notifyViews();
	}

	refreshStatus() {
		if (!this.statusEl) return;
		this.statusEl.toggleClass("hfc-hidden", this.settings.hideStatusBar);
		if (this.settings.hideStatusBar) return;
		const c = counts(this.allCards(), this.data, new Date(), { kind: "all" });
		const due = c.learning + c.review;
		this.statusEl.setText(`🗂 ${due} due`);
		this.statusEl.setAttr("aria-label", `Flashcards: ${due} due, ${c.new} new`);
	}

	async openView(state: { kind: "home" } | { kind: "study"; scope: Scope }) {
		const ws = this.app.workspace;
		let leaf: WorkspaceLeaf | null = ws.getLeavesOfType(REVIEW_VIEW)[0] ?? null;
		if (!leaf) {
			leaf = ws.getLeaf("tab");
			await leaf.setViewState({ type: REVIEW_VIEW, active: true });
		}
		await ws.revealLeaf(leaf);
		const view = leaf.view;
		if (view instanceof ReviewView) {
			if (state.kind === "home") view.showHome();
			else view.startSession(state.scope);
		}
	}

	async openCardSource(c: IndexedCard) {
		const file = this.app.vault.getAbstractFileByPath(c.path);
		if (!(file instanceof TFile)) return;
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.openFile(file, { eState: { line: c.card.line }, active: true });
		const view = leaf.view;
		if (view instanceof MarkdownView) {
			view.editor.setCursor({ line: c.card.line, ch: 0 });
			view.editor.scrollIntoView({ from: { line: c.card.line, ch: 0 }, to: { line: c.card.endLine, ch: 0 } }, true);
		}
	}

	pruneNow() {
		new ConfirmModal(
			this,
			"Delete review history of removed cards?",
			"Cards that no longer exist in any note lose their scheduling history permanently. A backup (.bak) of the data file is kept for this session.",
			async () => {
				const n = pruneOrphans(this.data, new Date(), 0);
				await this.saveNow();
				new Notice(`Flashcards: pruned ${n} card${n === 1 ? "" : "s"}.`);
			},
		).open();
	}

	// ------------------------------------------------------------- commands

	private addCommands() {
		this.addCommand({ id: "open", name: "Open decks", callback: () => this.openView({ kind: "home" }) });
		this.addCommand({
			id: "review-all",
			name: "Review all due cards",
			callback: () => this.openView({ kind: "study", scope: { kind: "all" } }),
		});
		this.addCommand({
			id: "review-note",
			name: "Review cards in current note",
			checkCallback: (checking) => {
				const f = this.app.workspace.getActiveFile();
				if (!f || !this.index.has(f.path)) return false;
				if (!checking) void this.openView({ kind: "study", scope: { kind: "file", path: f.path } });
				return true;
			},
		});
		this.addCommand({
			id: "insert-card",
			name: "Insert card (wraps selection)",
			icon: "square-plus",
			editorCallback: (editor) => this.wrap(editor, "card"),
		});
		this.addCommand({
			id: "insert-section",
			name: "Insert card section (wraps selection)",
			icon: "rows-3",
			editorCallback: (editor) => this.wrap(editor, "section"),
		});
		this.addCommand({
			id: "fix-markup",
			name: "Fix card markup in current note (blank lines after markers)",
			editorCallback: (editor) => {
				const src = editor.getValue();
				const out = fixMarkup(src, this.parserOptions());
				if (out === src) new Notice("Flashcards: markup already fine.");
				else {
					editor.setValue(out);
					new Notice("Flashcards: blank lines inserted.");
				}
			},
		});
		this.addCommand({
			id: "show-problems",
			name: "Show card markup problems in current note",
			checkCallback: (checking) => {
				const f = this.app.workspace.getActiveFile();
				if (!f) return false;
				if (!checking) {
					const w = this.warnings.get(f.path) ?? [];
					new Notice(
						w.length
							? w.map((x) => `Line ${x.line + 1}: ${x.message}`).join("\n")
							: `Flashcards: no problems, ${this.cardsInFile(f.path).length} card(s).`,
						10000,
					);
				}
				return true;
			},
		});
		this.addCommand({ id: "rescan", name: "Rescan vault", callback: () => this.fullScan() });
		this.addCommand({
			id: "toggle-editor-markers",
			name: "Toggle card markers in editing view",
			callback: async () => {
				this.settings.hideMarkersInEditor = !this.settings.hideMarkersInEditor;
				await this.saveSettings();
			},
		});
	}

	private wrap(editor: Editor, kind: "card" | "section") {
		const sel = editor.getSelection();
		const o = this.parserOptions();
		const from = editor.getCursor("from");
		const end = `<div class="${o.endClass}"></div>`;
		if (kind === "card") {
			const open = `<div class="${o.cardClass}" title="`;
			editor.replaceSelection(`${open}"></div>\n\n${sel}\n\n${end}\n`);
			// cursor into the title attribute
			editor.setCursor({ line: from.line, ch: from.ch + open.length });
		} else {
			const body = sel || "### Question\nAnswer";
			editor.replaceSelection(`<div class="${o.sectionClass}"></div>\n\n${body}\n\n${end}\n`);
			editor.setCursor({ line: from.line + 2, ch: 0 });
		}
	}
}

class ConfirmModal extends Modal {
	constructor(
		plugin: Plugin,
		private titleText: string,
		private body: string,
		private onConfirm: () => void | Promise<void>,
	) {
		super(plugin.app);
	}
	onOpen() {
		this.titleEl.setText(this.titleText);
		this.contentEl.createEl("p", { text: this.body });
		const row = this.contentEl.createDiv({ cls: "modal-button-container" });
		row.createEl("button", { text: "Cancel" }).onclick = () => this.close();
		const ok = row.createEl("button", { text: "Delete", cls: "mod-warning" });
		ok.onclick = async () => {
			this.close();
			await this.onConfirm();
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}
