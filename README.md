# HTML Flashcards

Spaced-repetition flashcards that live **inside ordinary notes**. Cards are
delimited by empty HTML marker lines: they are hidden in Reading view, appear as a
small muted label in Live Preview (can be hidden: setting *Hide markers in editing
view* or command **Toggle card markers in editing view**), and show as source in
Source mode. The card
content itself is ordinary markdown, so math, highlights, links and code render
exactly as in the rest of the note. Scheduling uses **FSRS** (the algorithm in
current Anki), vendored as a git submodule
([ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) `v5.4.2`).
Works on desktop, tablet and phone.

## Syntax

### 1. Single card: the title is the front, the text between the markers is the back

```markdown
## Homotopy

<div class="flashcard" title="Define homotopic"></div>

Let $f, g\colon X \to Y$ be continuous maps. $f$ and $g$ are ==homotopic== if there
is a continuous $H\colon [0,1] \times X \to Y$ with $H_0 = g$ and $H_1 = f$.

<div class="flashcard-end"></div>
```

### 2. Card section: each heading is a front, the text under it is the back

```markdown
## Coverings
Some prose that is not a card ...

<div class="flashcard-section"></div>

### What happens if the total space is compact?
The covering is finite.

#### Proof sketch
Sub-headings deeper than the card level belong to the answer.

### Lifting criterion
$f_*\pi_1(Y) \subseteq p_*\pi_1(E)$

<div class="flashcard-end"></div>
```

The card level is the **shallowest heading level found inside the section**, so a
section works unchanged whether it sits under `#`, `##` or `###`. A card's answer
runs until the next heading of the same or a shallower level, or until the end
marker.

### Why markers instead of a wrapping `<div>…</div>`

Live Preview turns a `<div>` that spans several lines into a single raw-HTML
widget, and inside it math, highlights and links are **not** rendered (Reading
view handles it, Live Preview does not). A marker `<div …></div>` is closed on
its own line, so Obsidian sees two one-line HTML blocks with plain markdown in
between.

### Callouts

If an answer consists of exactly **one** callout, only the callout's content is
shown. The callout syntax is dropped, so theorem/definition callouts can stay in
the note:

```markdown
<div class="flashcard" title="When does a space have a universal covering?"></div>

> [!theorem] Existence of the universal covering
> Let $X$ be path-connected, locally path-connected and semilocally simply
> connected. Then there is a covering $p\colon \tilde X \to X$ with $\tilde X$
> simply connected; it is unique up to isomorphism of coverings.

<div class="flashcard-end"></div>
```

→ Q: *When does a space have a universal covering?*, A: *Let X be path-connected, … Then there is a covering p: X̃ → X with X̃ simply connected …*

- Without a `title` attribute, the callout title becomes the question
  (`<div class="flashcard"></div>` + `> [!theorem] Existence of the universal covering`).
- Only Obsidian's callout syntax `> [!type]` is recognised (fold markers `+`/`-`
  allowed). A quote like `> [1] …` stays a quote.
- Nested callouts inside the answer, and callouts that are only part of an
  answer, are kept and rendered as callouts.
- Works the same in card sections. It can be switched off in the settings.

### Rendering

Front and back go through Obsidian's own markdown renderer, the same pipeline as
Reading view. That covers MathJax (`$…$`, `$$…$$`, also in the `title`), code
blocks with syntax highlighting and copy button, callouts, embeds `![[…]]`,
mermaid, and the code blocks of other plugins (Dataview, TikZJax, …) that
register a markdown code-block processor. Internal links open in a new tab and
show hover previews. Revealing the answer leaves the already rendered question
untouched.

Inside the `title` attribute, write `"` as `&quot;` or use single quotes
`title='…'`.

### Rules

| Rule | Reason |
|---|---|
| Each marker is an **empty** `<div …></div>` on its own line | a marker with content, or one split over lines, is not a marker |
| Put a **blank line after every marker** | without it Obsidian shows the following lines as raw HTML. The parser warns; **Fix card markup in current note** inserts the lines |
| Every card or section ends with `<div class="flashcard-end"></div>` | an unclosed card is ignored with a warning |
| Attributes are separated by whitespace, values quoted with `"` or `'` | standard HTML |
| Optional attributes `deck="Math/Topology"` and `id="covering-def"` (the `data-` prefix also works) | `deck` overrides the deck; `id` gives the card a permanent identity (see below) |
| Markup inside code fences and frontmatter is ignored | lets you document the syntax inside your vault |

**Deck** = `deck` attribute → frontmatter `flashcards-deck: …` → the default
deck of the deepest folder configured under *Settings → Decks* (applies to the
folder and all its subfolders; enter a path from the vault root or just a folder
name) → the note's folder path. Decks nest with `/`.

### Card identity (how reviews stay attached when you edit)

Review history lives in a separate JSON file, so every card needs an identity that
survives edits. Without an `id`, a card is matched on each rescan in this order:

1. same note + same title (+ position among cards with the same title in that note)
2. **title edited**: same note + same answer text
3. **card moved** to another note: same title + same answer text, matched among
   cards that have disappeared

Editing the title **and** the answer in one step (or moving a card and also
editing it) counts as a new card. Give such cards an `id="…"`; then neither edit
nor move loses the history. Notes renamed or moved inside Obsidian are always
tracked. Cards that vanish keep their history for 90 days (configurable), so
undoing a deletion restores it.

## Usage

- Ribbon icon / command **Open decks**: deck list with new · learning · due
  counts, plus a shortcut for the note you were last in.
- Status bar (desktop): **🗂 n due**, click to open the decks; can be hidden
  with the setting *Hide due count in status bar*.
- **Review all due cards** / **Review cards in current note** (the latter ignores
  the daily new-card limit).
- **Insert card** / **Insert card section**: wrap the current selection in the
  correct markup. These commands can go in the mobile toolbar
  (Settings → Mobile → Toolbar).
- **Show card markup problems in current note**: lists parser warnings.
- Review keys (desktop): <kbd>Space</kbd>/<kbd>Enter</kbd> shows the answer
  (pressed again it rates Good), <kbd>1</kbd>–<kbd>4</kbd> rate
  Again/Hard/Good/Easy, <kbd>U</kbd> or <kbd>Ctrl/Cmd+Z</kbd> undoes the last
  rating, <kbd>Esc</kbd> goes back.
- Tap the note name above a card to open it at the card.

### Card browser in Bases

In any base (Obsidian's **Bases** core plugin), add a view and pick
**Flashcards**. It lists every card in the notes the base matches, like Anki's
browser:

- search, and filter chips with counts: All · Due · New · Learning · Review · Suspended
- sortable columns: question, deck, note, state, due, interval, FSRS difficulty, reviews, lapses
- click a row for the rendered question and answer, **Open note**, and
  **Suspend** / **Unsuspend** (suspended cards stay out of reviews)
- **Study** reviews exactly the cards of this base (daily new-card limit applies)

Filter and sort are saved in the `.base` file; the base's own filters decide
which notes are included. On narrow screens the table becomes a list.

In Live Preview, each start marker shows its card's question, also when the
question comes from a callout title instead of a `title` attribute.

## Storage format

Default location: `.obsidian/plugins/html-flashcards/review-data.json` (configurable).

```jsonc
{
  "format": "html-flashcards/review-data",
  "version": 1,
  "cards": {
    "<uuid>": {
      "path": "Math/Coverings.md", "title": "…", "ord": 1, "hash": "…",
      "explicitId": "covering-def",          // optional
      "added": "2026-11-30T10:00:00.000Z",
      "orphanedSince": "…",                  // optional, card no longer in vault
      "fsrs": { "due": "…", "stability": 3.2, "difficulty": 5.1, "state": 2, "reps": 4, "lapses": 0, … }
    }
  },
  "reviews": [ { "card": "<uuid>", "rating": 3, "review": "…", … } ]   // full ts-fsrs review log
}
```

- `version` is checked on load. Older versions run through the `MIGRATIONS` table
  in `src/store.ts` (the original is backed up as `review-data.json.v<N>.bak`
  first). A file from a **newer** plugin version is opened **read-only** and never
  overwritten. An unreadable file is never overwritten either.
- Before the first write of each session the previous file is copied to
  `review-data.json.bak`.
- Every rating is written immediately, so killing the app on mobile loses nothing.
- The review log has the shape ts-fsrs expects, so FSRS parameters can be
  optimised from it later.

## Build

```bash
git clone --recurse-submodules <repo>     # or: git submodule update --init
npm install
npm run build        # tsc + esbuild → main.js
npm test             # vitest: parser, storage, scheduling
```

Copy `main.js`, `manifest.json` and `styles.css` to
`<vault>/.obsidian/plugins/html-flashcards/`. Mobile picks the plugin up through
Obsidian Sync or any file sync of the `.obsidian` folder.

### Why ts-fsrs is compiled from the submodule

esbuild resolves `ts-fsrs` directly to `lib/ts-fsrs/packages/fsrs/src/index.ts`
(see `esbuild.config.mjs`, `tsconfig.json`, `vitest.config.mts`). Its pnpm/turbo
build is not needed, and the scheduling code shipped is exactly the pinned
upstream commit. `v5.4.2` is pinned because it is a single package with no runtime
dependencies. `v6` splits into a monorepo (`srs-kit` plus a separate `@` alias
per package) and would need a more involved resolver. To upgrade:
`cd lib/ts-fsrs && git checkout <tag>`, then run the tests.

## Layout

```
src/parser.ts       markup → cards (pure, tested)
src/store.ts        versioned JSON, migrations, card identity reconciliation (pure, tested)
src/queue.ts        decks, counts, study queue (pure, tested)
src/scheduler.ts    adapter to ts-fsrs (no scheduling maths of its own)
src/review-view.ts  responsive review UI
src/main.ts         Obsidian wiring: scan, file events, commands, persistence
lib/ts-fsrs         git submodule (FSRS)
```

## Known limitations

- Cards inside cards are not supported (reported as a warning).
- Two devices reviewing at the same time without syncing in between produce a sync
  conflict on the JSON file, as with any single-file database.
- No cloze or reverse cards yet.
- Plugins whose renderers need the note's line numbers (`getSectionInfo`) get
  `null` in the review view, as they do in hover previews.
