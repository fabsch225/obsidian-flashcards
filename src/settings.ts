import { App, PluginSettingTab, Setting } from "obsidian";
import type HtmlFlashcardsPlugin from "./main";
import { DEFAULT_SCHEDULER_SETTINGS, type SchedulerSettings } from "./scheduler";

export interface Settings extends SchedulerSettings {
	cardClass: string;
	sectionClass: string;
	endClass: string;
	unwrapCallouts: boolean;
	/** frontmatter key that sets the deck of all cards of a note */
	deckProperty: string;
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
	cardClass: "flashcard",
	sectionClass: "flashcard-section",
	endClass: "flashcard-end",
	unwrapCallouts: true,
	deckProperty: "flashcards-deck",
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

	display(): void {
		const { containerEl } = this;
		const p = this.plugin;
		containerEl.empty();

		const text = (
			name: string,
			desc: string,
			key: "cardClass" | "sectionClass" | "endClass" | "deckProperty" | "dataPath" | "learningSteps" | "relearningSteps",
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
		text("Card marker class", 'starts a single card: <div class="flashcard" title="…"></div>', "cardClass", true);
		text("Section marker class", 'starts a question/answer section: <div class="flashcard-section"></div>', "sectionClass", true);
		text("End marker class", 'ends a card or section: <div class="flashcard-end"></div>', "endClass", true);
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
