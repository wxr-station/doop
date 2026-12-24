# Storybook import

A team's real components, from its Storybook, as Doop components on a canvas, with its theme as
the canvas's tokens and its fonts in the font library, kept in step with code by re-syncing. Agents
then compose screens from the team's own parts (`<doop-use>`), not lookalikes.

Origin: a customer built this by hand (an exporter that lifts stories and an agent that sends each
part over MCP, 2026-11-19). Their findings shaped it: CSS from the CSSOM, variants from the class
differences between renders, Tailwind's escaped classes, hover-only rules, `.dark`.

## Shape

An extension (`server/storybook/`, `src/integrations/storybook/`), removable as a unit.

1. **Acquire**: render each story and capture it in the page (`shared/storybookCapture.ts`,
   `captureStoryInPage`, self-contained so it runs in any Chromium). The server does it for a public
   Storybook in its renderer (`server/storybook/browser.ts`); the CLI
   (`cli/doop-storybook.ts`, served as `/cli/doop-storybook.mjs`) does it on the developer's machine
   for `localhost` or a private Storybook and sends the captures over MCP with an agent key.
2. **Build**: captures → component inputs and tokens (`shared/storybookKit.ts`, pure).
3. **Write**: tokens, fonts, components on the canvas, the source remembered for sync
   (`server/storybook/importer.ts`, `storybook_sources`).

## Reading a Storybook

- `<base>/index.json` (v4/v5 `entries`, v3 `stories.json`): stories (not docs) grouped by `title`;
  a component is a title, named by its last segment (`Components/Button` → `Button`; a clash takes
  more of the path). `componentPath` (else `importPath`) becomes the component's `code.path`.
- One story per component is the **base**: the one named `Default`/`Primary`/`Basic`/`Playground`,
  else the first. A person or agent can pick another.
- Props come from the preview's own story store (`__STORYBOOK_PREVIEW__.storyStoreValue.loadStory`):
  `argTypes` with 2-12 `options` (select, radio, union of literals) and booleans become **enum**
  props (booleans as `false`/`true`); string args whose value shows as text become **text** props
  (`data-doop-prop`). Names are kebab-case lowercase (`buttonText` → `button-text`).
- Each enum value other than the default is rendered once, the others at their default, by
  `updateStoryArgs` on the preview's channel (waiting for `storyRendered`). At most
  `MAX_VARIANT_RENDERS` (24) per component; a prop past that is left out and said.

## Capturing a story

- The root: `#storybook-root` (`#root` before v7)'s one visible child, else the root itself; when
  the root is empty, the largest visible portal in `body`.
- HTML: the root cloned, scripts and Storybook scaffolding out, React/Radix generated ids out.
- CSS: every rule in `document.styleSheets` (the CSSOM, so CSS-in-JS counts) that could apply to
  an element of the root with states, pseudo-elements and `:not()` relaxed, inside its
  `@media`/`@supports`/`@container`/`@layer`/`@scope` wrappers (layers flattened in source order); keyframes its
  animations name, through a variable too; the `@property`, `@counter-style` and `@font-palette-values` rules it
  names (Tailwind v4 builds `translate` and others from registered `--tw-*` properties, which draw nothing without
  them); `@font-face` rules for the families it uses. Tailwind's `@supports` fallback for browsers without
  `@property` is unwrapped, so its `--tw-*` defaults hold in every browser. Document rules (`:root`, `html`, `body`) are not
  copied; the root's own computed text style is (font, color, size, line height, smoothing), on
  `:where(.sb-root)` so the component's own rules win over it as they did in the story.
- Custom properties the rules read, resolved transitively on the root, in light and (when the
  Storybook has a dark theme: `globals.theme`, `backgrounds`, `prefers-color-scheme`) in dark.
- URLs absolutized against their stylesheet. The CLI turns resources only it can reach into
  `data:` URIs, which the server uploads as assets (frames never hold base64).
- The root's box, and in the server a PNG of it for the fidelity check.

## Building a component

- Variant CSS: a class present in the renders of some values of a prop and not others belongs to
  that prop; its rules are rewritten to `.sb-root[data-<prop>="<value>"]` (root) or
  `.sb-v<k>:is(.sb-root[data-<prop>="<value>"] *)` (a descendant, marked `sb-v<k>`, one marker per class and prop condition), and the class
  leaves the markup. Descendants only when the renders have the same element tree. A value whose
  render differs in markup, not just classes, is noted (Doop variants are CSS).
- Rules: `(hover: hover)` unwrapped and `(hover: none)` dropped (canvas = desktop with a mouse);
  `.dark` gets `[data-doop-theme="dark"]` beside it; Tailwind's `--tw-*` defaults trimmed to the
  ones used; duplicates out.
- Tokens: a custom property whose value is a color becomes a `color` token, `--radius*` a
  `radius`, `--font-*` with a family list a `fontFamily`; dark values as the `dark` theme. The rest
  stay on the component's root rule (`.sb-root{--x:…}` plus a dark override).
- `description`: the story's `parameters.docs.description.component`, else "<title> from Storybook".

## Writing

- Tokens: missing ones created; ones this source created before updated to the new value; any
  other existing token of the same name left alone and said.
- Fonts: each `@font-face` file fetched (or taken from the capture) and added to the canvas's font
  library (`addCanvasFont`); the family named in CSS is renamed to the library family when they
  differ. Plan limits come back as notes.
- Components: created with `create_component`, through `runComponentTool`, so every check and note
  an agent gets applies. A component this source made before is updated (`update_component`) when
  its build changed (content hash) and skipped when not. A same-named component the source did not
  make is left alone and said.
- Fidelity: the main rendered (`renderFrame`, layer `[data-doop-component]`) against the story's
  PNG, sized alike, as a share of matching pixels. Under 90% is flagged.
- One progress task ("Storybook Import") shows on the canvas while it runs.

## Sync

`storybook_sources` (migration 0066): one row per canvas and Storybook URL, with the picked
components (title, base story, props) and what each became (component id, hash), and the tokens it
created. Sync re-runs the import for that row. Entry points: the import section's "Sync now", MCP
`sync_storybook`, and the CLI's `push` (which is a sync when the source exists), so CI can call
it after deploying a Storybook.

## Surfaces

- REST (`/api/canvases/:id/storybook`, edit role): `POST /discover {url}` → components;
  `POST /import {url, components}` → 202 + task; `GET /sources`; `POST /sources/:sourceId/sync`.
- MCP: `import_storybook` (url, optional component titles; or `captures` from the CLI),
  `sync_storybook`, `list_storybook_components`. Long imports run on; the tool waits up to 50s and
  then answers with the job's progress, `import_storybook` with `job_id` waits again.
- UI: "Storybook" in the import picker: URL → component checklist → import; existing sources with
  Sync now and the last result per component (fidelity, notes).

## Library parts

An app built on a shared component library imports its screens from its own Storybook; the parts of
those screens that come from the library should be instances of the library's published components,
not flat markup, so "Go to main component" opens the library and a comment on one can be routed to it.

- **The library declares its convention** when it imports its own Storybook: `rendered_as` on
  `import_storybook` (the CLI's `--rendered-class-prefix ui-` or `--rendered-attribute data-component`).
  The convention is kept on the source per component, so a run not told it (Sync now) reads the same.
  With it, a story that draws more than its component (a wrapper, a trigger beside a dialog) is
  captured from the element the convention marks as that component (`.ui-stat-tile`,
  `[data-component="stat-tile" i]`) where it draws one (the first that paints: a native control laid invisibly
  over the styled one, or a 1px element, is passed over for one that does; none painting, the first, noted),
  else from the story's root as before; and a
  root `data-<prop>` holding the value the render shows is a CSS variant, not a markup change (any other
  attribute differing still is). A render at which the marked part is gone (a dialog closed) is that value's
  error, and the rest stand. Captures sent without the convention an earlier import kept are noted.
  Each component then keeps, in `code.rendered`, what its root is recognised by (the classes with that
  prefix every render of it wears, modifiers with `--` or `__` left out, or the attribute and its value;
  an attribute alone never marks; the prefix is kept, so what follows it says which component a class
  names) and which root attributes its props
  show as: for each enum or boolean prop, the attribute whose value follows the prop across its
  renders (`data-<prop>` first, then `aria-*`; a boolean as present or absent; an enum's `data-<prop>` may
  be absent for its default alone, a control's unset option). A story whose root is another component (one it
  renders, or a wrapper) records that one's marker, and its notes say so. A person or agent can
  set `code.rendered` on any component too (`create_component` / `update_component`). Publishing carries
  it in the snapshot.
- **An app's import recognises the parts** of each screen it builds (`useLibraryParts`): an element
  wearing a published component's marker, of a library the canvas's workspace serves it, becomes
  `<doop-use component="<library id>">`, the component taken up first, linked to its library
  (`import_component`). The most specific marker wins, then the one whose marker names it (Button over an ArmedButton that
  renders one); two alike otherwise leave the part flat. The screen's own
  root never becomes one, and parts inside a part become instances inside its children. A component
  the canvas already holds linked, perhaps at an older publication, is built against what it holds.
- **Pixel-identical, by overrides.** An instance renders the library's template, which is never the
  markup the app drew: the kit rewrote the library's classes into prop rules, and the app adds classes,
  styles and children of its own (a chart drawn from data). So the instance keeps the captured root's
  tag and attributes, and its children whole (`html`), as overrides on the template's root; its props
  are read from the mapped attributes. An enum prop's `data-<prop>` is the engine's to write where the
  capture says the same; where it does not (`data-full=""`, or absent and read by `[data-full]`) the
  root override, marked `captured`, keeps it as the app wrote it. The instance draws exactly the
  captured element, so the screen looks as it did, while it is an instance of the library component.
  The library component's own CSS comes along with it, scoped to the instance: it is the same CSS while
  the app runs the published version of the library. The screen's rules for what it drew inside the
  instance (an app utility class on the part's root, a class on one of the part's sub-elements) stay in
  the screen's CSS: to `shared/componentCss.ts` an instance drawn as captured is the screen's own
  markup, not a nested component that only its own component styles. Drawn, such an instance's marker
  (`data-doop-overrides`) keeps its captured root but not its children, which are the DOM below it and are
  read back from there: a screen whose parts are all instances, nested, is not held again in every
  ancestor's marker.
- **Kept through every publication** (`shared/capturedRoot.ts`). The captured root is one record: the part override
  marked `captured`, with the root's tag, every attribute, its content, the names of the instance's props
  (`props`) and those whose `data-<prop>` shows the prop (`follows`). The root is drawn from that record alone,
  on an element with nothing of the template's but its part key, so a publication with another root, key, class,
  binding or prop changes nothing. Every edit goes into the record, under whichever root key it is made; a class on
  the `<doop-use>` is added to the captured one. Resetting the root's key is refused, since the edits and the
  capture are one; `reset: true` gives the component's own look.
- **Older captures** (no `follows`) left out what their template's root had too. The first revision that changes
  what the component renders keeps the roots and prop names it had (`ComponentDef.source.capturedOver`, with the
  revision they start at), and those complete such a record each time it is drawn. The stored record is not
  rewritten. An instance drawn from one is marked `data-doop-capture`; without the mark, its markup is compared
  with what the version before would have drawn, so only a person's edit is taken from it.
- **Not carried**: a copy already on another canvas does not take kept roots its origin gained later, and a
  canvas linking a published component, or a Community copy, gets none. It matters to older captures only;
  importing the screens again makes whole records.
- **A capture, not a live instance.** Its look is its overrides, so changing a prop in Doop or a newer
  publication of the library does not restyle it; resetting its overrides gives the library's own
  rendering (the screen's rules for the library's classes, as the app loaded them, still reach it there:
  the capture needs them, since the kit rewrote the library component's own classes to prop rules), and
  the app's next push brings what the app draws then. The import's notes say so.
- **Flat, and said**: a part whose published template has no root key, one the screen binds a prop or
  slot inside, an ambiguous marker, or a component the canvas cannot take up (an id it has as its own)
  stays as captured markup. Each component's result has `library`: the instances by component and
  library, and the flat parts with why; its notes say the same.
- A screen whose parts changed is written again (the rewrite is part of its hash).

## Limits

`MAX_STORYBOOK_COMPONENTS` 60 per import, `MAX_VARIANT_RENDERS` 24 per component, 400 KB of CSS
per component (past it, the component is skipped and said), the shared import rate slot.
Not handled: shadow DOM (web components) is noted and captured as its light DOM; canvas/WebGL
paints nothing; interaction states that need a `play` function render as the story leaves them.
