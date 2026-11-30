import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"ts-fsrs": path.resolve(import.meta.dirname, "lib/ts-fsrs/packages/fsrs/src/index.ts"),
		},
	},
	test: { include: ["tests/**/*.test.ts"] },
});
