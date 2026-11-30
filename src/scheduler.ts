/**
 * Thin adapter around ts-fsrs (git submodule lib/ts-fsrs). No scheduling maths
 * lives here: this file only (de)serialises cards and forwards to ts-fsrs.
 */
import {
	type Card,
	createEmptyCard,
	fsrs,
	type FSRS,
	generatorParameters,
	type Grade,
	Rating,
	type ReviewLog,
	show_diff_message,
	State,
} from "ts-fsrs";

export { Rating, State };
export type { Card, Grade, ReviewLog };

export interface SchedulerSettings {
	requestRetention: number;
	maximumInterval: number;
	enableFuzz: boolean;
	/** comma separated, e.g. "1m, 10m" */
	learningSteps: string;
	relearningSteps: string;
}

export const DEFAULT_SCHEDULER_SETTINGS: SchedulerSettings = {
	requestRetention: 0.9,
	maximumInterval: 36500,
	enableFuzz: true,
	learningSteps: "1m, 10m",
	relearningSteps: "10m",
};

/** JSON representation of a ts-fsrs Card (dates as ISO strings). */
export interface StoredCard {
	due: string;
	stability: number;
	difficulty: number;
	elapsed_days: number;
	scheduled_days: number;
	learning_steps: number;
	reps: number;
	lapses: number;
	state: State;
	last_review?: string;
}

export interface StoredReviewLog {
	rating: Rating;
	state: State;
	due: string;
	stability: number;
	difficulty: number;
	elapsed_days: number;
	last_elapsed_days: number;
	scheduled_days: number;
	learning_steps: number;
	review: string;
}

function parseSteps(s: string): `${number}${"m" | "h" | "d"}`[] {
	return s
		.split(/[,\s]+/)
		.map((x) => x.trim())
		.filter((x) => /^\d+(\.\d+)?[mhd]$/.test(x)) as `${number}${"m" | "h" | "d"}`[];
}

export function makeScheduler(s: SchedulerSettings): FSRS {
	return fsrs(
		generatorParameters({
			request_retention: s.requestRetention,
			maximum_interval: s.maximumInterval,
			enable_fuzz: s.enableFuzz,
			enable_short_term: true,
			learning_steps: parseSteps(s.learningSteps),
			relearning_steps: parseSteps(s.relearningSteps),
		}),
	);
}

export function newStoredCard(now: Date): StoredCard {
	return serializeCard(createEmptyCard(now));
}

export function serializeCard(c: Card): StoredCard {
	const out: StoredCard = {
		due: c.due.toISOString(),
		stability: c.stability,
		difficulty: c.difficulty,
		elapsed_days: c.elapsed_days,
		scheduled_days: c.scheduled_days,
		learning_steps: c.learning_steps,
		reps: c.reps,
		lapses: c.lapses,
		state: c.state,
	};
	if (c.last_review) out.last_review = c.last_review.toISOString();
	return out;
}

export function deserializeCard(s: StoredCard): Card {
	return {
		due: new Date(s.due),
		stability: s.stability,
		difficulty: s.difficulty,
		elapsed_days: s.elapsed_days,
		scheduled_days: s.scheduled_days,
		learning_steps: s.learning_steps ?? 0,
		reps: s.reps,
		lapses: s.lapses,
		state: s.state,
		last_review: s.last_review ? new Date(s.last_review) : undefined,
	};
}

export function serializeLog(l: ReviewLog): StoredReviewLog {
	return {
		rating: l.rating,
		state: l.state,
		due: l.due.toISOString(),
		stability: l.stability,
		difficulty: l.difficulty,
		elapsed_days: l.elapsed_days,
		last_elapsed_days: l.last_elapsed_days,
		scheduled_days: l.scheduled_days,
		learning_steps: l.learning_steps,
		review: l.review.toISOString(),
	};
}

export const GRADES: Grade[] = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy];

export interface Preview {
	grade: Grade;
	card: StoredCard;
	log: StoredReviewLog;
	/** human readable interval, e.g. "10min", "3days" (from ts-fsrs) */
	interval: string;
}

/** All four possible outcomes of reviewing `card` now. */
export function previewAll(f: FSRS, card: StoredCard, now: Date): Preview[] {
	const rec = f.repeat(deserializeCard(card), now);
	return GRADES.map((g) => {
		const item = rec[g];
		return {
			grade: g,
			card: serializeCard(item.card),
			log: serializeLog(item.log),
			interval: show_diff_message(item.card.due, now, true),
		};
	});
}

export function retrievability(f: FSRS, card: StoredCard, now: Date): number {
	return f.get_retrievability(deserializeCard(card), now, false);
}
