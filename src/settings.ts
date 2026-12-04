import { AbstractInputSuggest, App, PluginSettingTab, Setting, TFolder } from "obsidian";
import type HtmlFlashcardsPlugin from "./main";
import { type FolderDeck, folderMatch } from "./queue";
import { DEFAULT_SCHEDULER_SETTINGS, type SchedulerSettings } from "./scheduler";

export interface Settings extends SchedulerSettings {
	unwrapCallouts: boolean;
	/** frontmatter key that sets the deck of all cards of a note */
	deckProperty: string;
	/** default deck for all cards below a folder (deepest match wins) */
	folderDecks: FolderDeck[];
	/** hide the card markers in Live Preview (Reading view always hides them) */
	hideMarkersInEditor: boolean;
	/** hide the "🗂 n due" item in the status bar (desktop) */
	hideStatusBar: boolean;
	newPerDay: number;
	/** learning cards due within this many minutes are shown again in the same session */
	learnAheadMinutes: number;
	/** vault-relative path of the review database; empty = inside the plugin folder */
	dataPath: string;
	/** one folder per line */
	excludeFolders: string;
	/** orphaned cards (deleted from notes) are pruned after this many days; 0 = never */
	orphanRetentionDays: number;
}

export const DEFAULT_SETTINGS: Settings = {
	...DEFAULT_SCHEDULER_SETTINGS,
	unwrapCallouts: true,
	deckProperty: "flashcards-deck",
	folderDecks: [],
	hideMarkersInEditor: false,
	hideStatusBar: false,
	newPerDay: 20,
	learnAheadMinutes: 20,
	dataPath: "",
	excludeFolders: "",
	orphanRetentionDays: 90,
};

export class SettingsTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: HtmlFlashcardsPlugin,
	) {
		super(app, plugin);
	}

	/** Whether `folder` (path or bare name) names an existing vault folder. */
	private folderExists(folder: string): boolean {
		if (!folder.trim()) return false;
		return this.app.vault
			.getAllLoadedFiles()
			.some((f) => f instanceof TFolder && !f.isRoot() && folderMatch(f.path + "/", folder) === f.path.normalize("NFC").length);
	}

	display(): void {
		const { containerEl } = this;
		const p = this.plugin;
		containerEl.empty();

		const text = (
			name: string,
			desc: string,
			key: "deckProperty" | "dataPath" | "learningSteps" | "relearningSteps",
			rescan = false,
		) =>
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addText((t) =>
					t.setValue(p.settings[key]).onChange(async (v) => {
						p.settings[key] = v.trim();
						await p.saveSettings(rescan);
					}),
				);
		const num = (
			name: string,
			desc: string,
			key: "newPerDay" | "learnAheadMinutes" | "maximumInterval" | "orphanRetentionDays",
		) =>
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addText((t) => {
					t.inputEl.type = "number";
					t.inputEl.inputMode = "numeric";
					t.setValue(String(p.settings[key])).onChange(async (v) => {
						const n = Number(v);
						if (Number.isFinite(n) && n >= 0) {
							p.settings[key] = Math.floor(n);
							await p.saveSettings();
						}
					});
				});

		new Setting(containerEl).setName("Markup").setHeading();
		new Setting(containerEl)
			.setName("Unwrap callouts")
			.setDesc("if an answer is a single callout (> [!theorem] …), show only its content; the callout title is used as question when the card has no title")
			.addToggle((t) =>
				t.setValue(p.settings.unwrapCallouts).onChange(async (v) => {
					p.settings.unwrapCallouts = v;
					await p.saveSettings(true);
				}),
			);
		text("Deck property", "frontmatter key that sets the deck for every card of a note", "deckProperty", true);
		new Setting(containerEl)
			.setName("Excluded folders")
			.setDesc("one folder per line; cards inside are ignored")
			.addTextArea((t) =>
				t.setValue(p.settings.excludeFolders).onChange(async (v) => {
					p.settings.excludeFolders = v;
					await p.saveSettings(true);
				}),
			);

		new Setting(containerEl)
			.setName("Hide markers in editing view")
			.setDesc("hide the small card start/end labels in Live Preview (Reading view never shows them)")
			.addToggle((t) =>
				t.setValue(p.settings.hideMarkersInEditor).onChange(async (v) => {
					p.settings.hideMarkersInEditor = v;
					await p.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Hide due count in status bar")
			.setDesc("hide the \"🗂 n due\" item at the bottom of the window (desktop)")
			.addToggle((t) =>
				t.setValue(p.settings.hideStatusBar).onChange(async (v) => {
					p.settings.hideStatusBar = v;
					await p.saveSettings();
				}),
			);

		new Setting(containerEl).setName("Decks").setHeading();
		new Setting(containerEl).setDesc(
			"Default deck for every card in a folder and all its subfolders. Enter a path from the vault root " +
				"or just a folder name (matched at any depth); the deepest matching folder wins. " +
				"A deck attribute on the card or the frontmatter property overrides it. Without any, the folder path is the deck.",
		);
		p.settings.folderDecks.forEach((fd, i) => {
			const row = new Setting(containerEl).setClass("hfc-folder-deck");
			const hint = () => row.setDesc(this.folderExists(fd.folder) ? "" : "No folder with this path or name in the vault.");
			row.addText((t) => {
				t.setPlaceholder("Folder").setValue(fd.folder);
				new FolderSuggest(this.app, t.inputEl, async (v) => {
					fd.folder = v;
					hint();
					await p.saveSettings(true);
				});
				t.onChange(async (v) => {
					fd.folder = v.trim();
					hint();
					await p.saveSettings(true);
				});
			});
			if (fd.folder) hint();
			row.addText((t) =>
				t
					.setPlaceholder("Deck, e.g. Math/Topology")
					.setValue(fd.deck)
					.onChange(async (v) => {
						fd.deck = v.trim();
						await p.saveSettings(true);
					}),
			);
			row.addExtraButton((b) =>
				b
					.setIcon("trash-2")
					.setTooltip("Remove")
					.onClick(async () => {
						p.settings.folderDecks.splice(i, 1);
						await p.saveSettings(true);
						this.display();
					}),
			);
		});
		new Setting(containerEl).addButton((b) =>
			b.setButtonText("Add folder deck").onClick(async () => {
				p.settings.folderDecks.push({ folder: "", deck: "" });
				await p.saveSettings();
				this.display();
			}),
		);

		new Setting(containerEl).setName("Study").setHeading();
		num("New cards per day", "", "newPerDay");
		num("Learn-ahead (minutes)", "learning cards due within this window are shown again in the same session", "learnAheadMinutes");

		new Setting(containerEl).setName("Scheduling (FSRS)").setHeading();
		new Setting(containerEl)
			.setName("Desired retention")
			.setDesc("probability of recall at the moment a card becomes due (0.70 – 0.97)")
			.addSlider((s) =>
				s
					.setLimits(0.7, 0.97, 0.01)
					.setValue(p.settings.requestRetention)
					.setDynamicTooltip()
					.onChange(async (v) => {
						p.settings.requestRetention = v;
						await p.saveSettings();
					}),
			);
		num("Maximum interval (days)", "", "maximumInterval");
		text("Learning steps", "e.g. 1m, 10m", "learningSteps");
		text("Relearning steps", "e.g. 10m", "relearningSteps");
		new Setting(containerEl)
			.setName("Interval fuzz")
			.setDesc("randomise intervals slightly so cards added together do not stay clustered")
			.addToggle((t) =>
				t.setValue(p.settings.enableFuzz).onChange(async (v) => {
					p.settings.enableFuzz = v;
					await p.saveSettings();
				}),
			);

		new Setting(containerEl).setName("Storage").setHeading();
		text(
			"Review data file",
			`vault-relative JSON path; empty = ${p.defaultDataPath()}. Changes apply after reloading the plugin; the file is not moved automatically.`,
			"dataPath",
		);
		num("Keep deleted cards (days)", "review history of cards removed from notes is kept this long; 0 = forever", "orphanRetentionDays");
		new Setting(containerEl)
			.setName("Prune deleted cards now")
			.setDesc("removes the history of every card that no longer exists in the vault")
			.addButton((b) =>
				b
					.setButtonText("Prune")
					.setWarning()
					.onClick(() => p.pruneNow()),
			);
	}
}

/** Suggests existing vault folders while typing. */
class FolderSuggest extends AbstractInputSuggest<TFolder> {
	constructor(
		app: App,
		input: HTMLInputElement,
		private onPick: (path: string) => void | Promise<void>,
	) {
		super(app, input);
	}

	getSuggestions(query: string): TFolder[] {
		const q = query.toLowerCase();
		return this.app.vault
			.getAllLoadedFiles()
			.filter((f): f is TFolder => f instanceof TFolder && !f.isRoot() && f.path.toLowerCase().includes(q))
			.slice(0, 50);
	}

	renderSuggestion(folder: TFolder, el: HTMLElement): void {
		el.setText(folder.path);
	}

	selectSuggestion(folder: TFolder): void {
		this.setValue(folder.path);
		void this.onPick(folder.path);
		this.close();
	}
}
