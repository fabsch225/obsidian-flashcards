// Fails early with a readable message if the ts-fsrs submodule was not checked out.
import { existsSync } from "node:fs";

const entry = "lib/ts-fsrs/packages/fsrs/src/index.ts";
if (!existsSync(entry)) {
	console.error(
		`\n[obsidian-flashcards] Missing ${entry}.\n` +
			"Run:  git submodule update --init --recursive\n",
	);
	process.exit(1);
}
