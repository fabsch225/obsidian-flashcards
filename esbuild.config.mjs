import esbuild from "esbuild";
import process from "node:process";
import path from "node:path";
import { builtinModules } from "node:module";

const prod = process.argv[2] === "production";

// ts-fsrs is consumed from source (git submodule), not from npm.
const tsFsrsEntry = path.resolve("lib/ts-fsrs/packages/fsrs/src/index.ts");

const context = await esbuild.context({
	entryPoints: ["src/main.ts"],
	bundle: true,
	external: [
		"obsidian",
		"electron",
		"@codemirror/*",
		"@lezer/*",
		...builtinModules,
		...builtinModules.map((m) => `node:${m}`),
	],
	alias: { "ts-fsrs": tsFsrsEntry },
	format: "cjs",
	target: "es2020",
	logLevel: "info",
	logOverride: { "package.json": "silent" },
	sourcemap: prod ? false : "inline",
	treeShaking: true,
	minify: prod,
	outfile: "main.js",
});

if (prod) {
	await context.rebuild();
	process.exit(0);
} else {
	await context.watch();
}
