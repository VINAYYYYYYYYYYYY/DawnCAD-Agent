# Dawn CAD — UI Design DNA

**Status:** archival record, written 2026-11-03.
**Scope:** the desktop UI that lived in `studio/` (React + TypeScript + Vite + Three.js renderer, Electron
shell, icons, UI tests) and its visual/behavioural contract. The UI itself has been removed from the
repository; this document is the surviving description.
**Rule of use:** every value below is taken from the shipped code, not from the older mockups. Where an
older document or mockup disagrees with the code, the code wins. The final UI state is the chat-first
state of the 2026-10-31 chat-first commit (`ce9da5b`, see §10.1), with the token and component work of commits `c1ead69`,
`3cae767`, `19f0fce`, `e930481` and `f18e59b`.

This is a document for a designer or an agent who must rebuild a UI with the same look, feel and
behaviour without the old source. It gives prose, exact values and behaviour; it deliberately contains
no source-code dumps.

---

## 1. Vibe in one paragraph, and the product stance

Dawn CAD looked like a working engineering document, not like software pretending to be one: a warm
cotton-vellum sheet, a graphite 2B line, a 2H construction grey, a vermilion redline, a Prussian-blue
annotation and a rubber-stamp green, all held inside a strictly rectilinear frame of 1 px drafted
borders and 0.5 px hairlines. There were no rounded cards, no drop shadows, no gradients, no glow and no
decorative animation. The screen was quiet and dense at the same time — mono-spaced labels, tabular
numbers, coordinate ticks A–F and 1–8 around the sheet, a title block in the corner, a ledger at the
side — so it read as an instrument panel drawn by an engineer rather than a dashboard assembled from a
component library. The conversation was the centre of the app; the drawing appeared when there was
something real to draw, and every number on it was measured, declared or honestly absent.

**Adjectives:** archival, tactile, exacting, quiet, warm, rectilinear, legible, honest.

### Product stance

- **Chat-first.** The chat is the primary surface and stays visible. The user describes a part, a
  requirement or a CAD/CAE workflow in natural language.
- **Agent, not dashboard.** The app does not present every control at once. Setup, provider keys,
  CAD targets, primitive parameters, export and developer data live behind on-demand panels, dialogs
  and popovers.
- **The drawing is evidence, not decoration.** The drafting sheet appears only after a CAD tool has
  built a design (or when the operator explicitly opens it); it shows the imported provider STEP, the
  measured envelope, the kernel hidden-line views and the section cut.
- **Honesty is the aesthetic.** A value the backend did not report prints an em dash. A verification
  stamp appears only when a real verification exists. "FIT" is printed instead of a false 1:1 scale.
  Tolerances are labelled "declared — not analysed". There is no fabricated telemetry, no fake model
  name and no invented checksum.
- **Local-first, single-user, loopback-only.** The visual language reinforces that this is a private
  instrument on the operator's own machine: no account chrome, no cloud dashboard, no marketing.
- **One home per control.** Nothing is shown twice. The drawing panel owns the render mode; the sheet
  tool rail owns reset/dimensions/measure/section/grid/axes; the top bar owns panels and export;
  Settings owns theme, keys, CAD registry and connection.

This is the *post-AS 1100* look. An AS 1100 restyle was attempted on 2026-10-21 and reverted; it is not
part of the DNA and must not be reintroduced. The current look is the canonical one.

---

## 2. Design principles and anti-patterns

### Principles

1. **The conversation is the app.** A first-run screen is one centred column, one prompt, two setup
   chips and four starter tabs. Nothing else competes with it.
2. **Progressive disclosure, two clicks maximum.** The render mode sits in the drawing header; export
   is one top-bar button away; settings is one gear away; provider/model/CAD choices are one chip
   away; primitive parameters are one Details tab away.
3. **Paper, not glass.** Surfaces are flat and opaque. Depth is made with borders, tonal stepping and
   paper textures, never with shadows, blur or translucency.
4. **Rectilinear by law.** `--radius: 0`. Corners are square except for tiny status dots and the app
   icon. Curves in the drawing (circles, arcs) belong to the geometry, not to the chrome.
5. **Type does the hierarchy.** Three families and seven sizes. Uppercase mono labels for structure,
   Space Grotesk for prose and controls, Newsreader italic for the human asides.
6. **Numbers are mono and tabular.** Every dimension, digest, version, count, coordinate and receipt
   uses JetBrains Mono with `font-variant-numeric: tabular-nums` where columns must align.
7. **Every control is real.** No decorative buttons. If a control cannot do something, it is disabled
   with a reason in its tooltip; if a value is absent, it prints "—".
8. **One source of truth per fact.** The measurer is named; the viewer is named separately as the
   OpenCascade *import* of the provider's STEP; the chain verdict comes only from `/journal/verify`;
   the `B-Rep Verified` stamp comes only from `design.verified`.
9. **Quiet by default.** No transitions, no animation loop, no parallax, no skeleton shimmer. State
   changes are instant. The one moving thing is a text clock ticking once a second while a turn runs.
10. **The theme is a paper choice.** Vellum (day) is the default; Slate (night) is the same drawing
    board under dark paper. Only the theme name and non-secret model ids are persisted.

### Anti-patterns — what must never happen

- **No dashboard.** Never a persistent grid of cards, a left module sidebar, a top tab bar, or a
  "workspace" of equally weighted panels.
- **No fake data.** No invented dimensions, volumes, checksums, provider versions, model names,
  latencies, memory figures, "verified" stamps, "PRE_COMMIT READY", FIPS claims or chain states.
- **No duplicate controls.** The 2D/3D switch, reset/dims/section/grid, export and API-key entry each
  had one home. Do not recreate the retired 48 px multi-control ruler bar.
- **No SaaS visual language.** No 8–16 px radius, no soft shadows, no glassmorphism, no gradients, no
  neon accents, no floating action buttons, no pill buttons, no illustration mascots.
- **No remote assets.** No Google Fonts, no CDN Tailwind, no remote images; fonts and all patterns are
  local. The CSP must not need loosening.
- **No secret leakage.** No token in localStorage, logs, DOM echo, URL or chat. No API key ever
  returned to the browser.
- **No silent CAD default.** The CAD target starts unset; a turn without a target must ask, not pick
  one.
- **No false scale.** The sheet says `FIT`; the viewport fits the part, so it cannot claim 1:1.
- **No colour-only meaning.** Statuses carry a word or a glyph as well as a colour.
- **No document scrolling.** The app frame owns the viewport; every zone scrolls internally.
- **No motion decoration.** No entrance animations, no hover lift, no easing curves.
- **No all-caps body text.** Mono caps are for labels, never for paragraphs or measurements prose.

---

## 3. Layout and information architecture

### The app frame

The reference desktop is **1440 × 900**. The Electron window opens at **1280 × 820**, with a minimum of
**960 × 640**; the UI must remain usable down to 960 px wide. The document never scrolls: the root
elements are height 100% with overflow hidden.

```
┌ top bar 44 px ────────────────────────────────────────────────────────────────┐
│ DAWN CAD // STUDIO                                  Drawing  Details  Export  ⚙   │
├───────────────────────────────┬───────────────────────────┬───────────────────┤
│ chat column (primary)         │ drawing split panel       │ Details 360       │
│ content capped at 760 px      │ (only while open)         │ (only while open) │
│ ┌───────────────────────────┐ │ DRAWING <name> [2D|3D] ✕  │ Properties |      │
│ │ Agent          New chat   │ │                           │ Views | Activity  │
│ ├───────────────────────────┤ │ vellum sheet: frame,      │                   │
│ │ thread / empty stage      │ │ ticks, grid, model,       │                   │
│ │                           │ │ redline dims, title block,│                   │
│ ├───────────────────────────┤ │ tool rail, sheet tabs     │                   │
│ │ composer + two chips      │ │                           │                   │
│ │ [ Draft Part Geometry ↵ ] │ │                           │                   │
│ └───────────────────────────┘ │                           │                   │
├───────────────────────────────┴───────────────────────────┴───────────────────┤
│ status bar 28 px: ● connection · ENV · VOL · AREA · SCALE · source · FreeCAD   │
└───────────────────────────────────────────────────────────────────────────────┘
```

The grid is three rows: `auto` (top bar), `minmax(0, 1fr)` (content), `auto` (status bar). The content
row is `.studio-main`; its base case is a single column (`minmax(0, 1fr)`) holding the chat. Tracks are
added only when a panel is open:

| State | Columns |
|---|---|
| chat only (boot, empty, most turns) | `minmax(0, 1fr)` |
| drawing open | `minmax(var(--chat-min), 1fr) minmax(0, 1.3fr)` |
| details open, drawing closed | `minmax(0, 1fr) var(--details-width)` |
| both open | `minmax(var(--chat-min), 1fr) minmax(0, 1.3fr) var(--details-width)` |

`--chat-min` is **400 px** at normal width, **360 px** at ≤1279 px. `--details-width` is **360 px**,
**320 px** at ≤1400, **300 px** at ≤1100 and **260 px** at ≤900. The drawing column is a separate
surface with a 1 px hairline left border and a 34 px header; it is `container-type: inline-size`,
container name `drawing`, so the sheet reacts to the width of its split panel (about 610 px at 1440
with Details open), not to the window.

When the drawing is closed, **no DraftingSheet and no SceneCanvas are mounted at all** — the panel is
removed from the grid, not merely hidden. When it is open there is exactly one WebGL canvas in the
whole app (or zero while the 2D HLR sheet is shown).

The Details column is a separate right column when it fits. Below 1100 px it overlays the drawing
column instead of adding a fourth track: `position: absolute`, inset block 0, right 0, width
`--details-width`, z-index 20 within `.studio-main`.

### Zones in detail

**Top bar — 44 px, permanent.** Background `--panel` (`#EFECE4` / `#121214`), bottom border
**1.5 px solid `--ink`**. Three-column grid `minmax(0,1fr) auto minmax(0,1fr)` with 12 px gaps and
12 px horizontal padding.
- Left: the wordmark only, `DAWN CAD // STUDIO`, JetBrains Mono **11 px / 700**, letter-spacing **0.14em**,
  uppercase; the `//` is `--redline-ink`.
- Centre: intentionally empty. The render mode lives in the drawing panel header.
- Right: three text buttons (`Drawing`, `Details`, `Export`) and one icon button (gear).
  Buttons are **26 px high**, mono **9 px / 600**, card background, 1 px hairline border, 8 px
  horizontal padding. Hover darkens the border to ink; `is-active` inverts to ink background and sheet
  text. The gear is **26 × 26 px**, 1 px hairline, 14 × 14 px inline SVG with 1.2 px strokes.

**Chat column — primary.** Background `--sheet`; the chat panel itself uses `--margin` behind its
bands. Every band (header, thread/centre, composer) caps its content at **760 px** and centres it with
`margin-inline: auto`.
- Header: 8 px / 12 px padding, `--panel`, 1 px hairline bottom. Left label `Agent` in mono **9 px /
  700 / 0.1em** uppercase `--construction`; right `New chat` button (paper label, mono 9 px,
  uppercase, 0.06em, 1 px hairline) shown only when the thread is non-empty.
- Empty thread: one centred stage (`align-content: safe center`, 20 px / 12 px padding) on the ruled
  paper. A mono-caps label `New design` (11 px / 600 / 0.14em) above the composer, then the four
  starter tabs below it.
- Thread: vertical scroll, 12 px padding, paper surface with a 24 px ruled-line pattern. Messages are
  a single column with 8 px gap.
- Composer: docked at the bottom once the thread has messages; in the empty state it is a block inside
  the centred stage with a 1 px hairline border instead of a full-width band.

**Drawing panel — secondary split panel.** Header 34 px, `--panel`, 1 px hairline bottom. Left:
`DRAWING` label in mono 9 px / 700 / 0.1em `--construction`, then the design label (or primitive name)
in UI 9 px / 600 ink, ellipsized. Right: a segmented render-mode control (`2D Pencil`, `3D Clay`,
24 px high, 1 px ink border, active button inverted to ink) and a 22 × 22 `✕` close button. Under the
header, the drafting sheet fills the rest.

**Details panel — optional right column.** 360 px, `--margin`, 1 px hairline left border, header 34 px
with three tabs (`Properties`, `Views`, `Activity`) and a 22 × 22 close button. Tabs are UI 9 px / 600
uppercase, 0.04em; active is inverted ink. Body scrolls internally. When open, focus lands on the first
tab so Escape has somewhere to start.

**Status bar — 28 px, read-only.** Background `--boxwood` (`#E8E1CE` / `#1A1A1E`), top border
**1.5 px solid `--ink`**, mono 9 px, one line, never wraps, never grows. Left: the connection label,
the bar's only control (opens Settings › Connection). Centre: the measured readout while the drawing
is open. Right: the FreeCAD integration pill and the backend version.
- The readout is `ENV · VOL · AREA · SCALE · source`, separated by `·`. Values ellipsize below
  1400 px; the full values live in each item's `title`.
- Connection dot: 6 px circle. Desktop = stamp green filled; browser fallback = Prussian filled;
  connecting = hollow boxwood with construction border; error = redline filled.
- Source chip: `server` (stamp), `local est.` (construction), `verifying…` (Prussian), `server
  refused` (error/redline), `—` (construction), or the provider short label (Prussian) when a design is
  active.
- FreeCAD pill: `FreeCAD: neutral` (Prussian), `FreeCAD: unset` (redline), `FreeCAD: no API`, or a
  neutral dot. Version: `backend v<version>` or `backend v—`.

**Modals.** Settings (860 × 600) and Export (620 wide) sit on a fixed full-screen backdrop with
`--backdrop` and `z-index: 100`, centred with 20 px padding. The dialog surface is `--sheet`, border
**1.5 px solid ink**, outline **0.5 px hairline** offset 4 px. No shadow. Clicking the backdrop closes;
Escape closes; focus is trapped and returns to the trigger.

**Boot gate.** Full viewport on the sheet grid; a single card, **max-width 480 px**, 20 px padding,
`--card`, 1.5 px ink border + 0.5 px hairline outline offset 4 px, and two `+` registration marks at
the top-left and bottom-right inside the card. Kicker line `DAWN CAD // LOOPBACK BOOT GATE` in mono
9 px / 0.12em with a hairline rule below; title `Dawn CAD` in headline 22 px uppercase, 0.06em.
The card scrolls if the window is short.

### Breakpoints

| Width | What changes |
|---|---|
| ≤ 1400 | Details 320; status-bar connection and FreeCAD gaps tighten; FreeCAD label max 108 px; title block columns 118/74/82/82; AuxView header wraps; ledger drops UTC and CHAIN columns; chat paddings tighten. |
| ≤ 1279 | Chat minimum 360; split view keeps a readable conversation. |
| ≤ 1100 | Details 300 and overlays the drawing column; no fourth track. |
| ≤ 900 | Details 260; settings nav becomes a horizontal scrolling row; inspector grids become one column; status readout left-aligns. |

There is no mobile layout. This is a desktop instrument; below 900 it degrades gracefully but is not
designed for phones.

---

## 4. Visual language

### 4.1 Colour

The theme is set by `data-theme` on the root element (`vellum` or `slate`). Only custom properties
change between themes.

**Vellum (day, default)**

| Token | Value | Use |
|---|---|---|
| `--sheet` | `#F6F3EB` | the vellum sheet, chat thread paper, dialog surface |
| `--margin` | `#EFECE4` | the desk/margin behind panels; chat panel base; details background |
| `--panel` | `#EFECE4` | bars, headers, panel bands, ledger header |
| `--card` | `#FAF8F2` | raised paper: messages, cards, title block, inputs, popovers |
| `--ink` | `#23211E` | primary text, visible edges, active fills, 2B graphite |
| `--construction` | `#645F55` | secondary text, hidden edges, ticks, labels, 2H construction grey |
| `--hairline` | `#C8C2B6` | 0.5 px rules, 1 px quiet borders, scrollbars |
| `--grid-major` | `#DFDBD0` | 50 px grid major line, 3D grid major |
| `--grid-minor` | `#EAE6DC` | 10 px grid minor line, ruled paper |
| `--redline` | `#C84B31` | dimension lines, section line, redline symbols |
| `--redline-ink` | `#B8432B` | redline **text** (dimensions, cut notes, error stamps) |
| `--prussian` | `#2B5B84` | links, active source labels, focus ring, verified stamp, user message accent |
| `--stamp` | `#2A6B4C` | success, configured, chain OK, desktop connection |
| `--boxwood` | `#E8E1CE` | the ruler/status bar, tape strips, slider rails |
| `--boxwood-border` | `#BDAF95` | tape edges, hover border on boxwood |
| `--error` | `#BA1A1A` | genuine input/validation errors |
| `--backdrop` | `rgba(35, 33, 30, 0.38)` | modal backdrop |
| `--focus-ring` | `var(--prussian)` | focus outlines |

The construction grey is deliberately darker than the raw 2H colour `#7A756C`: it reaches **5.72:1**
on the sheet, **5.37:1** on the panel and **4.86:1** on the boxwood bar, clearing WCAG AA for small
text. The line red stays `#C84B31`; the text red is `#B8432B`, **4.89:1** on the sheet, so small mono
labels are legible. Never swap them.

**Slate (night)**

| Token | Value |
|---|---|
| `--sheet` | `#0A0A0B` |
| `--margin` | `#121214` |
| `--panel` | `#121214` |
| `--card` | `#161619` |
| `--ink` | `#F5F5F7` |
| `--construction` | `#8E8D94` |
| `--hairline` | `#26262A` |
| `--grid-major` | `#232326` |
| `--grid-minor` | `#1A1A1E` |
| `--redline` | `#DD5A3E` |
| `--redline-ink` | `#DD5A3E` |
| `--prussian` | `#9ECBFA` |
| `--stamp` | `#10B981` |
| `--boxwood` | `#1A1A1E` |
| `--boxwood-border` | `#323238` |
| `--error` | `#FF8F8F` |
| `--backdrop` | `rgba(0, 0, 0, 0.64)` |
| `--focus-ring` | `#9ECBFA` |

Drafting-specific colours (outside the main token file, re-themed under Slate):

| Token | Vellum | Slate | Use |
|---|---|---|---|
| `--drafting-pencil-face` | `#F1EAD9` | `#1A1A1E` | 2D pencil solid face |
| `--drafting-pencil-shade` | `#E4DCC7` | `#232328` | matte pencil face |
| `--drafting-clay-face` | `#C98F6B` | `#7D4D36` | 3D warm clay |
| `--drafting-clay-shade` | `#A96B4B` | `#613A29` | matte clay |
| `--drafting-hatch` | `#23211E` | `#F5F5F7` | section hatch line |

**Semantic rules.** Ink is text and structure; construction is secondary information; hairline is
separation; redline is the drafting/attention line colour and redline-ink is its text; Prussian is
selection, link, verification and view provenance; stamp green is success and chain health; boxwood is
the physical ruler and tape; error is a real error, not a general warning (system refusals use
redline-ink). Never introduce a colour outside these tokens. Never use a coloured fill for decoration.

**Patterns.** All are inline SVG data URIs, no network request:
- Sheet grid: 50 × 50 px cell; 0.5 px `#EAE6DC` lines every 10 px; a 1 px `#DFDBD0` border on the cell.
- Ruled paper: 24 px horizontal lines (`#EAE6DC`, 1 px).
- Drafting tick pattern: 50 × 50 px with a tiny `+` (`#C4BDB0`, 0.8 px) at the centre.
- Paper grain: 140 × 140 px fractal-noise SVG, desaturated, opacity 0.16 in the pattern; applied at
  50 % overlay opacity (≈8 % effective in Vellum, ≈4 % in Slate).
No CSS gradients anywhere.

### 4.2 Typography

Three locally bundled variable families (via `@fontsource`; no remote fonts):
- **UI / prose / controls:** Space Grotesk Variable, then Space Grotesk, `-apple-system`, Segoe UI,
  system-ui, sans-serif.
- **Human asides / titles:** Newsreader Variable, then Newsreader, Georgia, Times New Roman, serif.
  Italic is used for notes and the user's own message.
- **Data / labels / logs:** JetBrains Mono Variable, then JetBrains Mono, ui-monospace, Cascadia Mono,
  SF Mono, monospace.

| Token | Size / line-height | Tracking | Typical use |
|---|---|---|---|
| `--text-headline` | 22 / 28 px | -0.01em | Settings and Export titles (Newsreader 500), boot gate title (uppercase) |
| `--text-body-lg` | 16 / 24 px | — | rare; large prose |
| `--text-body-md` | 14 / 20 px | — | base document text, some pickers |
| `--text-body-sm` | 12 / 16 px | — | chat messages, help text, notes, table values |
| `--text-label-lg` | 13 / 16 px | 0.04em | section headings, inspector header |
| `--text-label-md` | 11 / 14 px | 0.06em | ledger body, mono labels, keys, counts |
| `--text-label-sm` | 9 / 12 px | 0.08em | the dominant label size: caps labels, ticks, buttons, chips, status bar |

The base document is Space Grotesk **14 px / 1.45**, with `font-feature-settings: 'tnum' 1` and
antialiased rendering. Heading elements default to weight 600 and 0.01em tracking. Weights in use:
400 (body), 500 (Newsreader titles, design-tab id), 600 (labels, values, most buttons), 700 (mono caps,
stamps, primary buttons). There is no weight above 700.

No font size may be declared below **9 px**, and no raw px font-size may exist outside the token file.
Every font-size elsewhere must be one of the seven `--text-*` tokens. This was enforced by a test.

Letter-spacing conventions: mono caps labels 0.04–0.14em depending on size and role; the wordmark
0.14em; the boot kicker 0.12em; stamps and chain badges 0.08–0.1em; body text 0.01em at most.

Numerals are tabular where aligned (status bar, tables, dimensions, clocks, ledgers). Measurements use
two decimals for millimetres, up to six decimals trimmed of trailing zeros for provider-measured
values, and thin spaces (U+202F) as thousands separators in the compact status readout.

### 4.3 Spacing, geometry, borders, elevation

**Spacing scale:** 4 (`xs`), 8 (`sm`), 12 (`md`), 20 (`lg`), 32 (`xl`) px. Gutter **12 px** (8 px
compact). Sheet margin **16 px**. The rhythm is a strict 4 px drafting grid. Common compounds: 4/8,
8/12, 12/12, 20/12, 32.

**Geometry tokens (as defined):** `--zone-left-width: 340px`, `--zone-right-width: 320px`,
`--bottom-bar-height: 48px`, `--aux-height: 250px`, `--radius: 0`, `--hairline-width: 0.5px`,
`--border-width: 1px`. The first four are legacy values from the four-zone era; the shipped layout uses
`--chat-min` (400/360), `--details-width` (360/320/300/260) and a **28 px** status bar, not 48 px. Do
not resurrect the 48 px bar.

**Radii:** none in the UI (`border-radius: 0` everywhere). The only 50 % radii are status dots (6 px),
FreeCAD dots (5 px), pending dots (4 px) and the connection dot. The application icon is the only
rounded artwork (96/512 radius).

**Borders and rules:**
- `0.5 px` hairline: the default separation, dotted table rules, quiet outlines, inner frame.
- `1 px` drafted border: controls, cards, panels, message left accents (2 px), input fields.
- `1.5 px` inked frame: top-bar bottom edge, sheet outer frame, title block, dialogs, boot card.
- `2 px` accent: message left border, error left border, estimates card (`2px double`, the only
  double rule).
- `1.5 px dashed redline`: the A–A section mark across the sheet.
- `1 px dashed`: remote-egress consent boxes, unavailable target outlines, disclosure rules.
- `0.5 px dotted`: ledger and table row separators, fact lists.
- Focus: **2 px solid `--focus-ring`**, offset 1 px (offset 2 px for popovers; inset -2 px inside the
  WebGL canvas so the sheet frame cannot clip it). Never remove a focus ring.

**Elevation:** there are **no shadows** in the entire stylesheet. Depth is:
1. paper tone stepping (sheet → margin → panel → card),
2. hairlines and 1 px/1.5 px drafted borders,
3. small offsets (dialog outline offset 4 px; tape strip overlapping the tab by 4 px; 1–2 px text
   nudges),
4. z-order.

**Z-order ladder** (within their stacking contexts): 0 stage; 1 coordinate labels, ticks, HLR drawing,
fallback; 2 sheet grain overlay and base frame; 3 sheet frame in drafting.css; 4 canvas source badge,
section mark; 5 sheet tabline, dimension/measure overlays, title block; 6 stage/cut notes, HLR heading;
7 tabs, tool rail, title block and HLR controls (drafting layer); 20 Details overlay (≤1100); 40
provider/model list popovers; 60 composer popover; 100 modal backdrop.

### 4.4 Iconography and logo

All icons are inline SVG line drawings, never an icon font, never emoji as a UI icon. The standard
canvas is 16 × 16; glyphs are drawn at 14 × 14 inside 26 × 26 top-bar buttons and 28 × 28 sheet tools.
Top-bar icons: 1.2 px stroke, square caps, miter joins. Sheet tools: 1.3 px stroke, round caps and
joins. Copy icon: 10 × 10, 1.2 px, square. Icons are `fill: none; stroke: currentColor`, so they invert
with the active state. Text glyphs are used deliberately: `✕` close, `▾`/`▸` disclosure, `✓`/`✗`/`—`
checks, `−`/`+` steppers, `↵` send, `↗` section pill, `×` tab close, `+` add tab and corner registration.
There is no icon for the app itself in the UI besides the wordmark.

**Logo / app icon** (source of truth: a 512 × 512 SVG; rasterised to 512 PNG, 256 PNG and a multi-size
ICO):
- A vellum sheet: full-bleed 512 square, corner radius **96**, fill `#F6F3EB`.
- A drafted frame: 460 × 460 rounded rectangle at (26, 26), radius 72, no fill, stroke `#C8C2B6`,
  stroke width **6**.
- A construction line: horizontal at y = 256 from x = 116 to 396, stroke `#DFDBD0`, width 6.
- The K of Dawn CAD in Prussian `#2B5B84`, stroke width **64**, butt caps, miter joins: one vertical stem
  from (176, 140) to (176, 372); an upper arm from (168, 256) to (340, 140); a lower arm from (168, 256)
  to (340, 372).
- Nothing is filled or shaded; no gradient. Strokes are deliberately heavy so the mark survives at
  16 px, where the frame and construction line fall away.
- **Wordmark:** `DAWN CAD // STUDIO` — mono, uppercase, 0.14em, `//` in redline-ink. In document titles:
  `Dawn CAD`.

### 4.5 Motion

There is none, by design. No CSS `transition` or `animation` is declared; the WebGL viewport renders on
demand with OrbitControls damping disabled; dialogs and popovers appear and disappear instantly.
`prefers-reduced-motion: reduce` still sets every animation/transition duration to 0.001 ms and
`scroll-behavior: auto`, as a guard for anything a future component might add. The only timed feedback
is text: the live turn clock (1 s tick), the copied/failed mark on a copy button (1.5 s), and the
throttled screen-reader announcement (500 ms).

### 4.6 Formatting conventions

- Dimensions: `60.00 × 45.00 × 40.00 mm`, multiplication sign `×`, no spaces around it except after
  the unit.
- Diameter: `⌀10.00` (U+2300), not "dia" or "phi".
- Section: `A–A` with an en dash. Planes: `XY`, `XZ`, `YZ`; labels `XZ · Y = 4.00 mm`.
- Missing: `—` (em dash). Never "N/A", "null", "unknown" or a zero substitute.
- Separators: `·` between facts, ` // ` between the brand words.
- Scale: `FIT`. Units: `METRIC (MM)`. Projection: `3RD ANGLE`.
- Redline notes are uppercase mono; explanatory notes are Newsreader italic sentence case.
- Percentages and counts: whole numbers; elapsed `1.2 s` or `m:ss`; sub-100 ms in `ms`.
- Digests: first 8 characters printed, full value in the title and on copy.
- Byte counts: localised decimal grouping (`14,820 bytes`).

---

## 5. Component inventory

Each entry gives purpose, contents, states and behaviour. This is the checklist for a rebuild.

### 5.1 Shell and chrome

**BootGate** — connection/bootstrap gate; wraps the whole app.
- States: connecting (message + spinner-less card, `role="status"`, `aria-busy`), awaiting-browser
  (manual form), error (`role="alertdialog"`, message, Retry, help note), ready (renders children).
- “Ready” is stricter than “connected”: connection ready **and** health known **and** at least one
  integration **and** at least one provider. Until then the card stays.
- Desktop path calls `window.dawnCadStudio.getConnection()`; a missing bridge switches to the manual form;
  any other bridge error is shown verbatim.
- Manual path validates the loopback origin and a token of at least 16 characters, then loads the three
  registries with 5 s timeouts each.
- Retry resets server state, records a journal line, and re-runs the bridge probe.
- Boot card: see §3. Error help copy explains that a token held by the desktop process is not visible
  in the browser and suggests relaunching the desktop app or pasting a token printed elsewhere.

**ConnectionForm** — in-page loopback connection.
- Fields: `Backend origin` (`type="url"`, prefilled from the window origin only when it is a valid
  loopback URL with a port), `Bearer token` (`type="password"`, placeholder “Paste the per-launch
  DAWN_CAD_STUDIO_TOKEN”).
- Labels are mono 9 px uppercase; inputs are mono 11 px.
- Help text states the token stays in this tab, is never persisted/logged/echoed, and clears on reload.
- Inline error block: 0.5 px `--error` border, mono 9 px, `role="alert"`.
- Submit: `Connect`, inked button, uppercase.
- Rejects: non-loopback host, URL credentials, query string, hash, missing port, token shorter than 16.

**TopBar** — the permanent command row (§3).

**DrawingPanel** — the split panel and its slim header; render mode segmented control; close.
- `2D Pencil` (default) shows the HLR SVG when a design is active, the clay/pencil viewport otherwise.
- `3D Clay` always shows the WebGL viewport, with the design's imported mesh if one is active.
- Switching mode changes the camera field of view (24° pencil, 38° clay) and re-frames the part.
- The panel opens automatically on a new design; closes via `✕`, the top-bar toggle, or Ctrl/Cmd+B.

**StatusBar** — read-only footer (§3). Only the connection label is interactive (opens Settings ›
Connection).

**Modals** (Settings, Export) — described in §5.5/§5.6. Shared backdrop, focus trap, Escape, return
focus on close, `role="dialog"` + `aria-modal="true"`.

### 5.2 Chat

**ChatPanel** — the primary surface.
- Three rows: header, thread/centre, composer. Panel background `--margin`; thread on ruled sheet.
- Empty state (`thread.length === 0`): header, then centred stage with `New design` label, support
  notice (if the backend cannot compile designs), composer, starter tabs. No `New chat` button.
- Non-empty state: header with `New chat`; scrollable thread; docked composer.
- New chat aborts an in-flight turn, clears the thread and errors; the starters return; designs and the
  journal remain.
- Auto-scroll: pinned to the newest message unless the operator has scrolled more than 24 px away from
  the bottom; a cleared thread re-pins.
- Footer note / support notice: when `design_available` is false or absent on a healthy backend, a
  bordered redline card carries the honest one-line note. It appears only after health answers.

**Starter tabs** — four paper tabs above/below the composer in the empty state:
`Size L-Bracket`, `Size Stepped Shaft`, `Housing Envelope`, `STEP Handoff`.
- Each is a card-background button with 1 px hairline, mono/UI 9 px / 600 uppercase, 0.05em, 8 px
  padding, and a 20 × 7 px drafting-tape strip at its top centre (boxwood at 78 %, dashed hairline
  sides, rotated −1.5°).
- Odd tabs rotate −0.4°, even tabs +0.5°. Hover: ink border, sheet background.
- Clicking fills the composer with a real engineering prompt and focuses it. It never sends, so a stray
  click cannot spend a remote call.

**Message** — one article per turn.
- Surface: `--card`, 0.5 px hairline border, **2 px left accent**: construction for neutral, Prussian
  for user, ink for assistant.
- Meta line: role (`You` / `Agent`) in mono 9 px uppercase 0.1em construction; assistant badge; reply
  time; local time `HH:MM` in mono 9 px.
- Assistant badge: paper chip with provider and model (`openai · gpt-…`), `local · offline` for the
  offline helper, or the honest CLI default label (“Codex CLI default model (chosen by Codex)”). A
  tooltip explains it is the provider/model and reply time the backend reported.
- Elapsed chip `(1.2 s)` right-aligned, mono 9 px tabular.
- User text: Newsreader italic 12 px. Assistant text: Space Grotesk 12 px / 1.5. Text is pre-wrapped,
  overflow-wrap anywhere.
- Pending row: 4 px square construction dot, `Awaiting response…` mono 9 px, and a live elapsed clock
  at the right (aria-hidden so the status is announced once, not every second).
- Error row: 0.5 px redline border with 2 px left, 5 % redline tint over card, mono 11 px `--error`,
  `role="alert"`. Cancellation gets its own neutral line: `Cancelled — the backend stopped the turn.`

**Composer** — prompt and setup.
- Textarea: min-height 64 px, card, 1 px hairline, 12 px, vertical resize, placeholder “Describe
  geometry, tolerance, or prompt…”.
- Two chips under it: the model/provider chip (grows) and the CAD chip (right, only as wide as its
  target name). Both are 4/7 px paper labels, mono 9 px, 0.04em, 1 px hairline; hover ink border.
- Model chip content: 6 px status dot (stamp filled = configured, red filled = not configured, red
  hollow = unavailable), value `Provider · model` (or `· default`), caret `▾`. Accessible label is the
  full “Model: …”, tooltip the same.
- CAD chip content: `CAD:` prefix in construction caps, target short name, caret. When no target has
  been chosen, the chip is in **attention** state: redline border, 5 % redline tint, redline-ink text.
- Remote-egress consent stamp: dashed redline box, 15 px checkbox, stamp line `Remote egress consent ·
  <provider>` and one explanatory sentence. Shown only when the selected provider leaves the machine and
  consent has not been granted for that provider. Changing provider clears consent.
- Actions: the primary button is full-flex, ink background, sheet text, mono 11 px / 700 / 0.05em
  uppercase; label `[Draft Part Geometry ↵]`; disabled at 55 % opacity; hover Prussian. While in
  flight the label reads `Drafting…` and a secondary `Cancel` button appears. A provider warning line
  (`Provider unavailable: …` / `Provider is not configured server-side.`) sits below in redline mono.
- Send conditions: connection ready, no turn in flight, non-empty prompt, a provider selected and
  configured, consent if remote, and a model id if the provider is an API-key route.
- Enter sends (unless Shift or IME composition); Shift+Enter inserts a newline.

**ComposerPopover** — one chip and the non-modal dialog above it.
- 300 px wide, max 62 vh, card, 1 px ink border, z-index 60, opens 4 px above the chip; the CAD
  popover is right-anchored so it never leaves the column.
- Moves focus into the panel on open; Escape closes and returns focus to the chip; a click outside
  closes; a nested listbox handles its own Escape first.
- `role="dialog"` with an accessible name derived from the chip label; no portal, no dependency.

**ProviderPicker** — the backend's provider registry.
- Trigger: name + status badge. Badges: `Configured` (stamp), `Not configured` (redline),
  `Unavailable` (redline, dashed), `Subscription (CLI)` (Prussian).
- Listbox 320 px max, 1 px ink border, rows 5/7 px; active row 10 % Prussian tint.
- Each row: name, id, badge, optional subscription badge, credential source line (“Key stored in Studio
  settings (OPENAI_API_KEY)”, “Key loaded from the environment (…)”, “Uses the subscription session
  already signed in on this machine.”), optional model note, optional unavailable reason verbatim.
- Keyboard: arrows, Home/End, Enter/Space, Escape, Tab. Unavailable rows are `aria-disabled` and cannot
  be chosen; unconfigured rows can be chosen so the reason and the key form remain reachable.
- The historical alias `codex` is folded into `codex_cli`; one route never appears twice.

**ModelPicker** — model catalog for the selected provider.
- Header: `Model` or `Model (optional)`; count `N models` / `N of M models`.
- Control: combobox input (`Search models…`), `Free only` checkbox, `Reload` button.
- Listbox 320 px max, rows with name, id, `Free` badge, meta line (context, price as reported). The
  literal `default` id of a CLI is labelled honestly.
- States, each with one truthful sentence and an action: no provider; provider not configured (API-key
  route → “Open API keys”; subscription CLI → backend reason); loading; consent required (403 with
  consent/egress wording → “Grant consent and load models”); error (verbatim + Retry); no models; a
  filter that matches nothing (distinguishes “Free only” from search).
- 20 s request budget; `allow_remote` reflects the operator's stamp, never the UI's choice; the model
  id is remembered per provider, the only model data in localStorage. The UI never stores a key.
- 500-row render cap.

**CadTargetSelector** — the CAD provider radio group.
- No default. Rows come from a live probe; each button shows name, version, and, if unavailable, the
  word `unavailable` in lowercase redline. Unavailable rows are disabled with the backend reason in
  the tooltip.
- Notes: probing; probe failed + Retry; no providers; selected provider became unavailable; selected
  provider disappeared; no target (“No CAD target selected — the first design turn will ask you to
  choose.”).
- OpenCascade is always labelled “(opt-in)”.
- The choice lives in memory for the session only.

**DesignAgentCard** — the record of one compiled design, pinned under its assistant message.
- Collapsed summary line: a mark (`✓` stamp, `✗` redline, `—` construction), a truthful summary
  (`5/5 checks · measured by FreeCAD 1.1.4`, `2 failed · 1 not reported of 7 checks · …`,
  `no checks reported · …`), a caret (`▸`/`▾`), and a `Show drawing` paper button that activates the
  design and opens the drawing.
- A failed check opens the card automatically; `not_reported` does not count as a failure.
- Expanded body: label, first 8 chars of `design_id`, and either a Prussian `B-Rep Verified` stamp
  (only when `verified === true`) or a failed/unverified stamp with counts; provider identity
  (`measured by …`); measured table (volume, area, envelope X/Y/Z, optional mass); backend checks with
  expected vs measured; digest chips (script/step/native) with copy and, when downloadable, download;
  warnings list; `Section A–A ↗` pill that activates the design, sets the section view and opens
  Details › Views. Errors are shown verbatim. A design evicted from the LRU renders a dashed card
  saying it is no longer in the session store.

### 5.3 Drawing

**DraftingSheet** — the vellum board.
- Surface: `--sheet` with the 50 px drafting grid and a ticked 50 px overlay plus the paper grain.
- Double frame: outer **1.5 px ink** inset 14 px; inner **0.5 px hairline** inset another 4 px.
- Coordinate labels: `1`–`8` across the top and bottom at cell centres, `A`–`F` down the left and right,
  rotated ±90° on the sides; mono 9 px / 600, 0.12em construction, with a sheet-coloured backing so they
  sit on the frame. Tick marks at every boundary; four `+` pins at the corners, offset 15 px.
- Sheet tabs, top-left at 24/20 px: design tabs (`label` + first 8 chars of id, 190 px max label, close
  `×`, active inverted ink), an add `+` tab that pre-fills the composer with the design starter, or a
  single `SHEET 01` tab when the backend has no design routes. A `SCALE FIT` line sits beside the tabs
  only while no design is active.
- Tool rail, top 58 px / left 24 px: a vertical 1 px ink-bordered card with six 28 × 28 px tools
  separated by 4 px: Reset view, Toggle dimensions, Measure, Toggle Section A–A (text “A–A”), Toggle
  grid, Toggle axes. Active tools invert to ink. Measure is disabled when no mesh exists and whenever
  a design is active (the tooltip says it is available on the 3D clay viewport rather than the static
  HLR sheet, but the shipped guard disabled it for any active design — a rebuild should fix that
  mismatch). A small status note under the rail carries the measure prompt or the server preview
  verdict (“Verifying the mesh on the server…” / “Server preview refused: …”).
- Sheet notes: stage hint bottom-right 96 px up (`DRAG ORBIT · SCROLL ZOOM`, or `DRAG PAN · SCROLL ZOOM`
  on the HLR sheet) in mono 9 px, 0.08em, 75 % opacity; cut note top-right 70 px down in redline-ink
  mono 9 px (`CUT A–A · XZ · Y = 4.00 mm`), moved to the left at 68 px when a design is shown.
- Title block, bottom 24 px / left 24 px: see §7.
- The whole sheet is non-scrolling; it fills its panel.

**HlrDrawing** — the 2D pencil vector sheet.
- A 940 × 1000 SVG viewBox. Large isometric view on the left (cell 76, 96, 520 × 470); third-angle
  small views at the right: top (620, 90, 140 × 200) **above** front (620, 330, 140 × 200), right
  (790, 330, 140 × 200). The top-right cell is intentionally empty and carries the projection note
  `THIRD ANGLE / TOP ABOVE FRONT / RIGHT OF FRONT / HLR · OCP`.
- Visible edges: ink, **1.2 px**, round caps/joins. Hidden edges: construction, **0.9 px**, dash
  **5 3**, 80 % opacity. Section trace: redline, **1.1 px**, dash **7 4**, 95 % opacity, with `A` flags
  at the trace ends. View frames: hairline, 0.5 px, dash 2 4, 70 %. Dimensions: redline 0.9 px, text
  redline-ink mono 9 px / 600 tabular. Captions: ink UI 9 px / 700, 0.06em.
- Heading block, bottom 128 px, right 24 px, left 452 px (404 px in a narrow drawing container):
  `HLR · <label>` (11 px bold), meta `id8 · N PTS · 2B VISIBLE / 2H HIDDEN` (+ `· TRUNCATED`), the
  provenance line `view: OpenCascade import (view-only) of the <provider> STEP` in Prussian, and the
  redline cut note. In a drawing container ≤760 px the meta/provenance/legend lines are dropped and the
  title becomes 9 px.
- Controls, bottom 20 px / right 24 px: `−`, zoom percentage, `+`, `RESET`; 22 px high, 0.5 px hairline
  frame. Wheel zoom is 1.2× per notch around the pointer; buttons 1.25×; range **0.5–8**; drag pans;
  reset returns to identity. The footnote bottom-right reads `HLR VECTOR · MEASURED ENVELOPE IN MM · NO
  SCALE CLAIM`.
- Redline callouts: each small view carries the two measured envelope dimensions it spans (front X/Z,
  top X/Y, right Y/Z); the iso view carries the full `MEASURED ENVELOPE · X … · Y … · Z … mm` note.
  Values come only from the provider's measured bounds.
- Empty states: loading (kernel message), not loaded, error with the backend message and a `Retry
  drawing` button, or a view that was not returned (`TOP VIEW NOT RETURNED`) / has no polylines.

**SceneCanvas** — the one WebGL viewport.
- 2D Pencil: flat vellum faces (`#F1EAD9`, matte `#E4DCC7`), Lambert material, 24° perspective field of
  view for an orthographic feel, graphite edge overlay.
- 3D Clay: warm clay (`#C98F6B`, matte `#A96B4B`), roughness 1, metalness 0, 38° field of view, soft
  lighting (ambient 0.85, warm/cool hemisphere 0.25, key 0.35, fill 0.18).
- Grid: 1000 mm, 50 divisions, theme grid colours, 75 % opacity, depth-write off, under the part.
- Axes: X solid ink, Y and Z construction dashed; a small 3D axis triad; drafted chain-dash centre
  lines with `+X (WIDTH)` / `+Y (HEIGHT)` labels when Axes is on.
- Dimensions: redline extension lines and labels projected from the measured bounds corners; labels are
  HTML overlays so they stay legible; hidden when Dimensions is off.
- Section: a redline dashed cutting-plane rectangle at the shared cut, plus the measure leader.
- Camera: starts at (220, 180, 260), target origin, min distance 1, max 10 000, damping off. The camera
  is the operator's: a new mesh re-frames only when its bounds actually change (or on first mesh/reset).
  Renderer clears transparent for paper/dark so the sheet shows through; the legacy `studio` background
  `#14181F` is the only opaque option.
- Measure: crosshair cursor while armed; raycast against the face mesh; picks are real model
  millimetres; a drag over 4 px is an orbit and is ignored; a miss changes nothing.
- Keyboard (when focused): arrows orbit 15° per press, `+`/`=` zoom in 0.8×, `-`/`_` zoom out 1.25×,
  `0` reset. The canvas has a visible Prussian inset focus ring and announces its keys in its
  accessible name.
- Exactly one canvas exists when the drawing is open in 3D; none when the HLR sheet is shown.

### 5.4 Details panel

**DetailsPanel** — three sections, one at a time:
- **Properties**: Active geometry summary, then, only while no design is active, the estimate note and
  the primitive Inspector (heading and readouts suppressed).
- **Views**: the AuxView.
- **Activity**: the JournalPanel (footer suppressed because the status bar already has origin/version).
- Open with the top-bar button or the status-bar connection link (Connection section); close with `✕`
  or Escape when focus is inside and no modal is open. The panel never overlays the sheet except at
  ≤1100 px.

**ActiveGeometrySummary** — the honest context card.
- Card with hairline border; header tinted with 32 % boxwood; label `Active geometry` + kind code in
  Prussian (`box`, `cylinder`, `sphere`, or `design`).
- Rows, 86 px label column, mono: `DIMS`, `ENVELOPE`, `VOLUME`, `SURFACE AREA`, `SOURCE`.
- With a design: values are the provider's measurements, source `measured by <provider> <version>`;
  missing values are `—`.
- Without a design: closed-form nominal values and source `nominal estimate (closed-form)`.

**Inspector** — primitive parameters.
- Primitive segmented control `Box | Cylinder | Sphere` (radiogroup, active ink).
- `Surface material` segmented control `Default | Matte | Wireframe` (radiogroup, active ink).
- Parameter form, two columns (one in the 360 px Details column): each field is a bordered sheet panel
  containing a Vernier slider; errors turn the field and input border red and print a mono message.
- Estimates card: `2px double` ink border, heading `OpenCascade estimate (nominal)`, four rows
  (Volume, Surface area, Bounding envelope, Envelope volume), and a Newsreader italic note:
  “Closed-form nominal geometry for sizing & handoff. Not a certified FEA solver result…”
- Bounds card (when a local mesh exists): Width/Height/Depth in mm plus a drift note if server bounds
  differ by more than **0.01 mm**.
- Ranges: dimensions 0.1–2000 mm (step 0.5); box subdivisions 1–64; cylinder radial 6–256, height
  segments 1–64; sphere rings 3–96, sectors 4–128. Integer fields snap to integers.
- Validation messages: finite, greater than zero, integer where required, ≥ min, ≤ max.

**VernierSlider** — the caliper control.
- A 22 px rail with 1 px hairline border, panel background, a 1 px construction track at 13 px from
  the top, ticks every step (5 px; every fifth major at 10 px ink), and an inverted 8 × 10 px ink
  triangle thumb. Pointer scrub snaps to the min-anchored step grid; keyboard steps keep the current
  value's phase.
- Header: label (mono 9 px caps, ellipsized), `−` and `+` 18 × 18 px steppers, and a 46 px right-aligned
  numeric input. Below: `MIN … STEP … MAX …` in mono 9 px.
- Keyboard: arrows ±1 step, PageUp/PageDown ±10 steps, Home/End to bounds. `role="slider"` with
  `aria-valuemin/max/now/text`, `aria-orientation=horizontal`.
- Unit suffix shown as `(mm)` in the label and appended to the value text.

**SurfaceMaterialControl** — three-state material radiogroup, compact (`DEF/MAT/WIRE`) or full
(`Default/Matte/Wireframe`). Writes the one `viewport.material` field.

**AuxView** — the drafted auxiliary views; three tabs `Section A-A`, `Ortho 3-View`, `Tolerance`.
- Header 29 px, margin background; tabs UI 9 px / 600, active inverted; a redline note on the right:
  `CUT: 45° ANSI` (section), `PROJ: 3RD ANGLE` (ortho), `SOURCE: DECLARED` (tolerance).
- Footer 9 px mono construction: section plane/cut note + measured area; ortho projection + drawing
  source + view provenance; tolerance source/analysis/measured-by.
- **Section**: plane buttons `XY/XZ/YZ` (active ink); design section SVG 300 × 190 with even-odd loops
  filled by a 45° hatch (7 px pitch, 0.8 px lines, hatch colour), boundary 1.2 px ink, `SECTION <plane>`
  caption, exact/approx area at the right (`KERNEL AREA` vs `POLYLINE AREA`), offset, outer/inner loop
  counts and truncation. The fitted section cell is 11, 8, 278 × 128. Loading, error + Retry, and
  no-loops states are explicit.
- **Ortho**: design HLR views 300 × 180 in third angle, top above front and right of front, with faint
  centre lines in each cell, visible/hidden paths, `3RD ANGLE · OCP HLR`, and a truncation note. The
  design cells are top 8, 14, 136 × 58; front 8, 84, 136 × 82; right 154, 84, 138 × 82. The primitive
  cells use the same columns with tops at 56/78 px. Without a design: primitive silhouettes from the
  live bounds, centre lines, labels and dimensions; an honest empty state when no bounds exist.
- **Tolerance**: with a design, `declared — not analysed`, the measured-by line, the declared tolerance
  strings, declared material, and the sentence that no fits, GD&T or stacks are computed. Without a
  design, an explicit empty state with `Tolerance values —`, `Fit class —`, `Source Not provided`; a
  backend note appears when design turns are unavailable.

**JournalPanel** — the ledger.
- Header: `AGENT & KERNEL JOURNAL` mono 11 px / 700 / 0.08em; stamp at the right: `HASH-CHAIN OK`
  (stamp green), `CHAIN BROKEN @ n` or `HASH-CHAIN BROKEN` (redline), or `SESSION LOG` (neutral).
- Toolbar: `NEWEST FIRST` toggle (aria-pressed, inverted when on) and `N rows`.
- Six-column table: `SEQ | UTC | TYPE | MESSAGE | DIGEST | CHAIN`. Fixed widths at 1440: SEQ 28,
  UTC 52, TYPE 34, DIGEST 80, CHAIN 42 px; message takes the rest; sticky header on margin. Rows are
  table rows, 2/3 px padding, 0.5 px dotted separators. Message is one ellipsized line with the full
  text in the title; the same for type.
- Local rows: SEQ `—`, CHAIN `local`, TYPE `[PREVIEW]`, `[CHAT]`, `[TOOL]`, `[EXPORT]`, `[BRIDGE]`,
  `[SYSTEM]`. Server rows use the backend event type and sequence.
- Digest: first 8 chars + ellipsis, full digest in title, 16 × 16 copy button; `copied`/`failed` states
  are shown honestly.
- Chain cell: `ok` stamp, `broken` redline bold, `local` construction, `—` pending.
- Below 1400 px the UTC and CHAIN columns are hidden; both values remain in each row's title. The
  ledger never scrolls horizontally.
- Poll failure note: “Journal poll failed: … — the ledger below may be stale.” A failed poll never
  lights a chain stamp.
- Jump-to-latest pill appears when the operator has scrolled away. New rows are announced politely at
  most once per 500 ms. Empty state names the kinds of activity that will appear.
- Footer (when shown): origin and `backend v…`.
- Bounded to 500 local rows; server events bounded separately.

### 5.5 Settings dialog

Opened by the gear, Ctrl/Cmd+, or the status-bar connection link. 860 × 600; sheet surface; left nav
210 px + one section; four sections numbered `01`–`04`:

1. **Workspace** — theme switch `Vellum | Slate`; explains that the paper choice is remembered on this
   machine. Of the theme choice, only the name is stored (`dawn-cad-studio.theme`).
2. **Models & keys** — honesty note (keys go once to the local backend, are stored server-side, never
   echoed, never in localStorage); provider list with status badges and notes; API-key forms for
   OpenAI/OpenRouter (password input, `Save key`, `Clear key` only when the key is stored; environment
   keys carry a note that they cannot be removed here); subscription CLIs explain that they use the
   session already signed in on the machine and that Dawn CAD never sees or stores that credential.
3. **CAD** — integration registry (name, status badge: Neutral file / Native API unavailable / Not
   configured, capabilities, notes) and live CAD providers (name, Available/Unavailable, version,
   reason). The first visit runs the same read-only probe as the composer if no result exists.
4. **Connection** — facts: Status, Origin, Mode, Backend, Health, STEP export, Token (“In memory only
   (not displayed)”); `Reconnect / Retry Bridge`; notes that the desktop bridge holds the token and the
   manual browser path never persists it.

Nav items: mono 11 px uppercase 0.03em, 01–04 index in 9 px; active = Prussian border, Prussian text,
card background. Arrow keys/Home/End move the nav; Escape closes; focus is trapped; the close button
reads `Close [Esc]`. At ≤900 px the nav becomes a horizontal scrolling strip.

### 5.6 Export dialog

620 px wide, sheet surface, Newsreader title `Export`, `Close [Esc]`. The body scrolls and the panel
keeps its natural height.

- **With an active design:** the design export is primary. Header `ACTIVE DESIGN` + first 8 chars of
  id; label; measured-by line; artefact chips (script, step, native e.g. FCStd) with first 8 chars of
  each digest and a `download` button when the backend can serve that kind; receipt block (filename,
  byte count, full SHA-256 with copy) bounded to 72 px with its own scroll; format select `STEP | STL`
  and `Export design STEP` button. The primitive export sits behind a `+ Export the primitive instead`
  disclosure.
- **Without a design:** the primitive export is shown directly; if the backend reports
  `design_available: false`, a note explains why no design export exists.
- **Primitive export:** help paragraph (neutral artefact, handoff, never launches a native tool);
  Target select (`Direct export (no handoff)` plus registered CAD integrations with their status);
  Format select (`STL`, `STEP`, disabled when the target lacks the capability); contextual warnings for
  `native_api_unavailable` and `not_configured`; `Download STEP`/`Download STL` (label follows the
  format); success receipt `Saved <filename> · N bytes`; errors verbatim.
- Export and handoff are a single authenticated POST whose response body *is* the file. There is no
  second download call. The filename comes from `content-disposition`, reduced to a safe basename.

### 5.7 Small shared pieces

**CopyButton** — 16 × 16 grid, 0.5 px hairline, sheet background, 10 × 10 copy glyph; hover ink;
success stamp border/text; failure redline border/text; reverts after 1.5 s. Used by digest chips and
the export receipt.

**saveBlob** — one transient anchor download: object URL, `download` filename, `rel="noopener"`,
append, click, remove, revoke. Used by every download control.

---

## 6. Interaction flows

### 6.1 First run, boot and connection

1. The renderer starts with the persisted theme applied before first paint. The boot gate shows
   “Connecting to Dawn CAD backend…” on the vellum grid.
2. In the desktop app, the preload bridge returns `{ baseUrl, token }` from the Electron main process.
   The URL and token are validated: exact loopback host, explicit port, no credentials/query/hash,
   token at least 16 characters.
3. If the bridge is missing (a plain browser), the gate switches to the manual form. The origin
   prefills from the page origin when it is a valid loopback URL; the token is typed into a password
   field.
4. After connection, three registries load in parallel: health, integrations, providers, each with a
   5 s budget. The gate opens only when health is known and both lists are non-empty.
5. A failure shows the real message and a Retry. Retry records a journal line, clears server state and
   re-runs the bridge probe.
6. The document title follows the state: `Dawn CAD · Desktop`, `Dawn CAD · Browser fallback`, or
   `Dawn CAD · Connecting`.

### 6.2 Choosing a provider, model and CAD target

1. When providers arrive, the first provider is selected and the model last used with it (from
   localStorage) is restored; otherwise the model field is empty.
2. The model chip shows `Provider · model` or `Provider · default`. The setup work happens in the
   popover, not in the thread.
3. A remote provider (anything but the local helper) requires the consent stamp before sending.
   Changing provider clears consent. The closed set was `local`, `openai`, `openrouter`,
   `claude_code`, `codex_cli`, `opencode_cli`, with `codex` kept as the historical alias of
   `codex_cli`.
4. API-key routes require a model id. Subscription CLIs may run their own default; the UI says the CLI
   does not report which model it picked and never invents a name.
5. The CAD target is chosen in the second chip. It starts unset, is never persisted, and has no default.
   If a design turn is sent without one, the backend replies with its provider-choice prompt and builds
   nothing.
6. Unavailable providers/targets are disabled with the backend's reason. Unconfigured providers can be
   selected so the operator can reach the key form and see why they are unusable, but Send stays
   disabled.

### 6.3 A design turn, end to end

1. The operator types a prompt (or clicks a starter tab, which only fills the prompt). Send is enabled
   only when the whole turn is valid.
2. The composer clears; a user message appears; the local ledger records the user line and
   `POST /api/studio/chat · provider · model · CAD target`. The live clock starts.
3. The client POSTs `{ provider, model, prompt, allow_remote, cad_provider }` with the bearer token.
   The request deadline is the backend's `design_turn_budget_seconds` + 5 minutes (70-minute fallback).
4. While in flight: the pending row reads `Awaiting response…`, the clock ticks, the Send button reads
   `Drafting…`, and Cancel is available.
5. The backend may return text only, or text plus a `design`. If a design is present, the client
   validates the whole `DesignResult` and dispatches `design/received` **before** the reply is shown.
6. The store stores the design in a 16-entry LRU, makes it active and **opens the drawing panel**. The
   sheet shows the design tabs; the 2D pencil mode loads the HLR drawing; the section load begins if
   the section toggle is on.
7. The assistant message appears with the real provider/model badge and the measured round-trip time.
   If the turn carried a design, the DesignAgentCard is pinned under it, collapsed to one summary line
   (or open if a check failed).
8. The bottom bar stops saying `—` and quotes the provider's measured envelope, volume and area, with
   the provider as the source. The title block fills with the design id, label, measured-by, declared
   material/tolerances, `FIT`, `METRIC (MM)`, `3RD ANGLE`, revision `—`.
9. The journal poller wakes; the provider/build/artifact/view/measure events appear in the ledger; the
   chain is verified immediately after a new design; `HASH-CHAIN OK` lights only if `/journal/verify`
   says `ok: true`.
10. The drawings/sections are cached per design and per request parameters. Switching tabs or modes
    reuses the cache; a failed request shows its error and can be retried.
11. A new active design resets the shared section plane to the documented design default: **XZ at
    y = 4.00 mm** (`DEFAULT_DESIGN_SECTION_CUT`).

### 6.4 Edit turns

The backend supports revising a stored design with `base_design_id` and an optional `focus` (ADR-0012),
returning a **new** design and never mutating the base. **The shipped UI did not expose this**: its
`ChatRequest` type carried only provider, model, prompt, allow_remote and cad_provider. A rebuilt UI
that wants edit turns must add an explicit affordance and send those fields; do not pretend a normal
turn is an edit.

### 6.5 Export and handoff

1. Top bar `Export` opens the modal. With an active design, the design block is primary.
2. Choose `STEP` or `STL`, press `Export design STEP`. The client POSTs `{ design_id, format }`; the
   response is the file bytes. It saves under the backend filename and shows the real byte count and
   the SHA-256 the backend reported (`x-studio-digest`), with a copy button. The journal records the
   POST and `Saved <filename>`.
3. Stored artefacts (script, STEP, native FCStd/STL) download through
   `GET /design/{id}/artifact/{kind}`; the bytes are re-hashed by the backend before they are served.
4. Without a design, the primitive export offers `Direct export` or a neutral-file handoff to a CAD
   integration. The file is saved and the receipt names the real filename and byte count. A
   `native_api_unavailable` target still exports a neutral file and says it will not launch that tool;
   a `not_configured` target is disabled.
5. Every failure is shown verbatim (`code: message`), written to the ledger as `Export failed · …`, and
   never dressed as a success.

### 6.6 Errors, cancellation and timeouts

- **Cancellation** aborts the browser request. The UI says “Cancelled — the backend stopped the turn.”
  and the ledger records “Turn cancelled — the backend stopped it”. No design is claimed.
- **Client timeout** is distinct: “timeout: /api/studio/chat did not answer within the client deadline —
  the backend may still be working on this turn. Press Cancel to stop waiting.” It is not reported as a
  cancellation.
- **Server error** renders the backend's `code`, `message` and `details` joined by `·`.
- **Auth error** adds status `(401/403)`.
- **Network error** names the path that failed.
- A preview refusal appears in the Inspector, on the sheet and in the status bar with the server's real
  message; the last local mesh is kept.
- A failed journal poll prints the stale-ledger warning and never changes the chain stamp.
- A model picker with a consent refusal (403 whose code/message mentions consent, egress or
  allow_remote) shows the consent state, with a button that ticks the composer's stamp.

### 6.7 Measure

Arm Measure in the sheet tool rail. The sheet says `MEASURE · PICK POINT 1 ON THE MESH`; the first
raycast hit sets point 1; the note asks for point 2; the second completes the measurement and shows
`MEASURE · 20.10 mm`. A third pick starts a new measurement. Escape or a second click on the tool
clears it. It is disabled with no mesh and, in the shipped guard, whenever a design is active (even
though the tooltip suggests the clay design viewport would allow it). To rebuild the intent rather than
the bug, enable it for any rendered face mesh and label the HLR sheet as the only disabled case. The
measured line and label are redline, projected with the same camera so they follow the orbit.

### 6.8 Chrome and keyboard

| Shortcut | Effect |
|---|---|
| Ctrl/Cmd + B | Show/hide the drawing split panel (ignored while typing) |
| Ctrl/Cmd + , | Open Settings (ignored while typing) |
| Enter (composer) | Send the turn; Shift+Enter inserts a newline; IME composition is respected |
| Escape | Close the open popover first, else the modal, else Details, else cancel measure (the modal wins) |
| Arrow keys (viewport focused) | Orbit 15° per press |
| `+` / `=` | Zoom in 0.8× |
| `-` / `_` | Zoom out 1.25× |
| `0` | Reset the camera |
| Wheel / drag (HLR) | Zoom 1.2× per notch around the pointer / pan |
| Provider list | Arrows, Home/End, Enter/Space, Escape, Tab |
| Model combobox | Arrows, Enter, Escape |
| Vernier | Arrows, PageUp/PageDown, Home/End |
| Settings/Aux tabs | Arrows, Home/End |

New chat clears the conversation and errors but keeps designs and the ledger. Design tabs switch the
active design; closing a tab removes it from the strip but not from the store; closing the active tab
moves to the nearest remaining tab, or clears the active design so the sheet falls back to the
primitive.

---

## 7. Drafting sheet and viewer conventions

### 7.1 Geometry and units

- Millimetres, right-handed, **+Y up**, origin at the solid centre.
- Box: `size_x` (X) × `size_y` (Y) × `size_z` (Z).
- Cylinder: axis along **Z**, radius in XY, ±height/2 in Z.
- Sphere: centred on origin, poles on Z.
- The viewport frames the part to fit the sheet. The sheet therefore prints **`FIT`** for scale and
  never claims a fixed ratio. The status bar's SCALE readout says the same.
- The section plane offset is measured along the plane normal: XY → Z, XZ → Y, YZ → X.
- `offsetMm: null` means the backend's documented mid-plane of the measured bounds, resolved from the
  bounds in the UI label; the UI does not invent an offset.

### 7.2 The sheet frame

- Outer frame 1.5 px ink inset 14 px; inner frame 0.5 px hairline inset 4 px more.
- Horizontal zones `1`–`8`; vertical zones `A`–`F`; labels centred in each zone with a small gap in
  the frame line so they read as drafting coordinates.
- Ticks at every zone boundary, 5 px long, 1 px wide, construction at 70 % opacity.
- Corner `+` registration pins, 15 px outside the frame, construction at 65 % opacity.
- Background: 50 px grid, drafting tick pattern, and paper grain. The grain and grid are decorative and
  never intercept pointer events.

### 7.3 Title block

Bottom-left, 24 px from the sheet edges; 1.5 px ink border, card background, mono 9 px, columns
**132 / 84 / 92 / 92 px** at normal width and **118 / 74 / 82 / 82 px** at ≤1400. Cells have 0.5 px
hairline right/bottom rules and 4/8 px padding; the label is 9 px construction uppercase 0.08em; the
value is 9 px / 600 ink, ellipsized.

**With a design** (9 cells, wide cells span 2):
`SUBJECT // DESIGN ID` (first 8 chars), `DRAWING` (label), `MEASURED BY` (`measured by <provider>
<version>`), `MATERIAL (DECLARED)` (or `—`), `TOLERANCES (DECLARED)` (joined `·`, or `—`), `SCALE`
(`FIT`), `UNITS` (`METRIC (MM)`), `PROJECTION` (`3RD ANGLE`), `REV` (`—`).

**Without a design**:
`SUBJECT // PART ID` (`STUDIO-BOX`), `DRAWING` (`box · 40.00 × 20.00 × 30.00 mm`), `SCALE` (`FIT`),
`UNITS` (`METRIC (MM)`), `PROJECTION` (`3RD ANGLE`), `SHEET` (`SHEET 01`), `TOLERANCE` (`—`), `REV`
(`DRAFT`), `AUTHOR` (`Dawn CAD`).

Never invent a revision, tolerance, verification or material. An absent value is `—`.

### 7.4 Hidden-line (HLR) sheet

The HLR sheet is the 2D pencil view of a design. Its geometry is the backend's hidden-line removal
output in view-plane millimetres. The UI only fits and strokes it.

- View basis (design): front viewer `[0, −1, 0]` (X horizontal, Z vertical, caption `FRONT · LOOKING
  +Y`); top `[0, 0, 1]` (X/Y, `TOP · LOOKING −Z`); right `[1, 0, 0]` (Y/Z, `RIGHT · LOOKING −X`); iso
  viewer `(+X, −Y, +Z)` with `u = (x + y)/√2`, `v = (−x + y + 2z)/√6`, caption
  `ISO · FROM (+X −Y +Z)`.
- Third-angle arrangement: top above front, right of front; the empty top-right cell carries the
  projection note. Never first angle.
- Line weights: visible 1.2 px ink; hidden 0.9 px construction dash 5/3 at 80 %; section trace 1.1 px
  redline dash 7/4 at 95 %; view frames 0.5 px hairline dash 2/4 at 70 %; dimensions 0.9 px redline.
  All strokes use `vector-effect: non-scaling-stroke`, so zoom does not thicken them.
- The redline callouts carry only the measured envelope, two axes per orthographic view, plus the full
  envelope on the iso view. A provider that reports no bounds gets no callouts, not a substitute.
- The section trace appears only when the section is measured on the selected plane. The coplanar view
  shows the true shape (XY → top, XZ → front, YZ → right); the iso view shows the projected loops. A
  plane with no matching section draws no redline.
- Zoom 0.5–8×, wheel around the pointer, drag pan, RESET; the zoom readout is a live percentage.
- The sheet is deliberately static: no WebGL canvas is mounted while it is shown.
- Provenance lines: `view: OpenCascade import (view-only) of the <provider> STEP` (or generic when no
  design) and `SOURCE: OCP HLR OF THE IMPORTED MODEL`. The drawing is a view of the imported STEP, never
  a claim that OpenCascade built the part.

### 7.5 Section and auxiliary views

- One shared cut state serves the sheet note, the HLR redline trace, the AuxView section and the clay
  cutting plane. Changing the plane in the AuxView changes the sheet label and the drawing line in the
  same render.
- Design default: **XZ at y = 4.00 mm** — through the upright wall and base of the reference L-bracket,
  clear of the holes. Selecting XY or YZ uses the backend mid-plane (`null`), displayed with the
  resolved value and the word `mid-plane`.
- Primitive default: **XY at the Z mid-plane** (`z = 0` for the centred primitives, read from bounds).
- The label format is `CUT A–A · XZ · Y = 4.00 mm` (or `… · mid-plane`). Values are two-decimal.
- Section drawing: closed loops, even-odd fill, 45° ANSI hatch at 7 px pitch (a symbolic cut convention,
  not a material claim), 1.2 px ink boundary, exact area if the kernel reports it (`KERNEL AREA`) else
  the polyline area (`POLYLINE AREA`), offset, loop counts and truncation.
- Ortho aux: third-angle HLR views in a 300 × 180 cell, top above front, right of front, faint centre
  lines, visible/hidden weights matching the sheet (1.1 px / 0.8 px dash 4/2.5), captions and a
  truncation note.
- Tolerance aux: declared strings only; the sentence “The backend reports declared limits only. Dawn CAD
  Studio computes no fits, GD&T, or tolerance stacks.” No tolerance stack, no fit class, no GD&T.

### 7.6 Clay viewport conventions

- The viewport is the OpenCascade **import** of the provider's STEP, tessellated. It is never a
  re-compile.
- Material: matte warm clay, roughness 1, metalness 0. Edges: ink 0.95 opacity; hidden edges construction
  dash 0.6 opacity with `GreaterDepth`; construction lines construction at 0.16.
- Grid and axes follow the theme tokens; dimensions and centre lines are redline; the section plane is
  a redline dashed rectangle padded past the part.
- The camera is a narrow-FOV perspective, not orthographic. Do not claim orthographic.
- Status/source labels say the view is the OpenCascade import and separately name the provider that
  measured the part.

---

## 8. Backend contract the UI consumed

The UI was a static bundle served by the same loopback origin as the API. All routes live under
`/api/studio`. It never followed a redirect, never sent credentials/cookies, used `cache: 'no-store'`
and `referrerPolicy: 'no-referrer'`, and accepted JSON (or file bytes on export routes).

### 8.1 Connection and auth

- **Desktop:** `window.dawnCadStudio.getConnection()` returns `{ baseUrl, token }` from the Electron main
  process; the bridge validates the sender window and frame.
- **Browser fallback:** the operator enters a loopback origin (`http://127.0.0.1:<port>`,
  `http://localhost:<port>`, `http://[::1]:<port>`) and a token of at least 16 characters.
- **Token storage:** in memory only, for the session. It is never written to localStorage, never
  logged, never echoed into the DOM, and never put in a URL.
- **Authorization:** every POST carries `Authorization: Bearer <token>`; the design-turn GETs
  (`/design/{id}/drawing`, `/design/{id}/section`, `/design/{id}/artifact/{kind}`, `/journal`,
  `/journal/verify`, `/providers/cad`, `/providers/{id}/models`) also carry it. The older public GETs
  (`/health`, `/integrations`, `/providers`, `/settings`) are sent without it.
- **Persisted state:** only the theme name (`dawn-cad-studio.theme`) and one model id per provider
  (`dawn-cad-studio.model.<provider>`). No prompt, token, key, origin or journal content.

### 8.2 Common request behaviour

- Paths are resolved against the connection base URL; only loopback origins are accepted.
- Errors are JSON `{ code, message, details: string[] }`. A 401/403 becomes an auth error; other
  non-2xx become API errors; a network failure becomes a network error; an abort is distinguished from
  a timeout.
- Every call takes an `AbortSignal`; the caller can cancel. The client composes its own deadline with
  the caller's signal so an expired budget reports as a timeout, not a cancellation.
- Response payloads are validated before use; a malformed design/drawing/section/journal/catalog is
  refused rather than half-rendered.
- `204` is treated as an empty success.
- Path and parameter validation before the request: a design id must be 64 lowercase hex; a section
  plane is one of `XY`, `XZ`, `YZ`; a section offset is finite and within ±10,000 mm; view names are
  `front`, `top`, `right`, `iso`; artifact kinds are `script`, `step`, `fcstd`, `stl`; export formats
  are `step`, `stl`; a journal `after` is a non-negative integer and its limit is 1–500; chat provider
  ids and CAD provider ids are closed sets. The UI refused an invalid value before it became a path
  segment or a request.

### 8.3 Endpoints

| Method | Path | Auth | Purpose / request | Response |
|---|---|---|---|---|
| GET | `/health` | no | capability probe | `{ status, service, version, offline, design_turn_budget_seconds?, step_available, design_available?, integrations[], providers[] }` |
| GET | `/integrations` | no | registry | `{ integrations: IntegrationRecord[] }` |
| GET | `/providers` | no | chat providers | `{ providers: ProviderRecord[] }` |
| GET | `/providers/{id}/models?allow_remote=` | bearer | model catalog; consent flag is the operator's | `{ provider, source, fetched_at?, models[], error? }` |
| GET | `/providers/cad` | bearer | live CAD probe | `{ providers: CadProviderRecord[] }` |
| GET | `/settings` | no | credentials + providers | `{ credentials[], providers[], offline }` |
| POST | `/settings` | bearer | set/clear a key: `{ provider: 'openai' or 'openrouter', api_key: string or null }` | same settings shape |
| POST | `/chat` | bearer | `{ provider, model, prompt, allow_remote, cad_provider? }` | `{ text, provider, model, offline, design? }` |
| POST | `/preview` | bearer | `{ kind, parameters }` | `{ positions[], normals[], indices[], bounds, engine, warnings[] }` |
| POST | `/design` | bearer | `DesignIntent` + required `provider` | `DesignResult` |
| GET | `/design/{id}/drawing` | bearer | `?views=front,top,right,iso` (empty = all) | drawing response |
| GET | `/design/{id}/section` | bearer | `?plane=XY, XZ or YZ` plus `offset=<mm>` | section response |
| GET | `/design/{id}/artifact/{kind}` | bearer | `kind` = script, step, fcstd, stl | file bytes |
| GET | `/journal?after=&limit=` | bearer | bounded page; after is a non-negative sequence; limit 1–500 (UI uses 200) | `{ events[], next_after, has_more, limit }` |
| GET | `/journal/verify` | bearer | chain verdict | `{ ok, event_count, head_digest, first_bad_sequence }` |
| POST | `/export` | bearer | design: `{ design_id, format }`; primitive: `{ kind, parameters, format }` | file bytes |
| POST | `/handoff` | bearer | `{ integration_id, kind, parameters, format }` | file bytes |
| POST | `/import` | — | native-only STEP import route; **not used by the UI** | — |

`DesignResult` key fields: `design_id` (64 lowercase hex), `label`, `provider`, `provider_version`,
`measured_by`, `measured` (`volume_mm3`, `surface_area_mm2`, `centroid_mm`, `bounds`, `size_mm`,
`valid`, `solid_count`, `mass_g`), `checks[]` (`id`, `label`, `expected`, `measured`, `tolerance`,
`unit`, `passed`, `status` = passed/failed/not_reported), `verified`, `view` (positions, normals,
indices, vertex/triangle counts, deflection, engine, bounds, solids, warnings), `artifacts`
(`script_sha256`, `step_sha256`, `native_sha256`, `native_kind`), `journal_head`, `material`,
`tolerances`, `declared_envelope`, `cached`, `warnings`, `component_count`, `fused`.
`DesignRequest` is a `DesignIntent` (exactly one of `template` or `script`, optional material,
tolerances, label) **plus** a required `provider` (`opencascade`, `freecad`, `solidedge`).

Drawing response: `{ design_id, views[{ name, visible[], hidden[], truncated, point_count,
polyline_count }], chord_tolerance_mm, max_points, point_count }`; a polyline is
`{ points: [u,v][], closed, point_count }`, in view-plane millimetres.

Section response: `{ design_id, plane, offset_mm, loops[{ points, area_mm2, area_exact, outer, bounds,
centroid, point_count }], area_mm2, area_exact, chord_tolerance_mm, truncated, outer_loop_count,
inner_loop_count, point_count }`.

Journal event: `{ sequence, event_type, aggregate_id, payload, digest, occurred_at,
previous_event_digest, event_digest }`.

Errors: `{ code, message, details[] }`. User-facing text always includes the code and the backend's
message; details are joined by `·`.

### 8.4 File responses

Export, handoff and artifact routes answer with the file bytes, not JSON. The client reads:
`content-disposition` (filename), `x-studio-digest` (SHA-256 of the bytes, when reported),
`x-studio-design-id`, `x-studio-artifact-kind`, and `x-studio-handoff` (integration id).
The filename is reduced to a basename; control characters and quotes are stripped; a missing or empty
name falls back to `dawn-cad-studio-<id8>.<ext>`. Extensions: script `json`, step `step`, stl `stl`, native
`FCStd`; design export `step`/`stl`.

### 8.5 Timeouts, polling and compatibility

| Operation | Client budget |
|---|---|
| Preview | 8 s (after a 220 ms debounce) |
| Boot registries | 5 s each, in parallel |
| Model catalog | 20 s |
| Design compile | 60 s |
| Design drawing/section read | 20 s |
| Export/artifact | 60 s |
| Journal page/verify | 10 s |
| Chat turn | `design_turn_budget_seconds` + 5 min (fallback 70 min) |

Preview behaviour: render the local mesh immediately on every parameter change; debounce the server
request 220 ms; abort the previous request; ignore out-of-order responses by generation; keep the last
good local mesh on refusal; report the server's refusal verbatim.

Journal polling: only when `/health` reports `design_available === true`. Cadence **1 s** while a chat
or design request is in flight, **5 s** idle, paused while the document is hidden. Failure backoff
1, 2, 4, 8, 16, 30, 30 … s. Up to 20 pages drained back to back. Verify the chain after every new
design and every 30 s idle. A new design wakes the poller immediately.

Compatibility flags: `design_available` absent means an older backend; the UI treats it as “not
available” for polling and shows a one-line note once health answers. `design_turn_budget_seconds`
absent means the 70-minute fallback. `step_available` drives the connection facts.

What the UI did **not** send: the `/import` route, ADR-0012 edit fields (`base_design_id`, `focus`),
step/view choices beyond the default all-views request, or any consent flag the operator had not
ticked.

---

## 9. Accessibility and platform notes

### Accessibility

- `html lang="en"`; the document title names the mode. The root has `aria-live="polite"` in
  `index.html`, but the app uses targeted live regions rather than relying on it.
- Focus: a 2 px Prussian-blue ring with 1 px offset on every focusable control; a 2 px inset ring on the
  WebGL canvas; focus is never removed. Dialogs trap focus and return it to the trigger on close.
- Dialogs: `role="dialog"`, `aria-modal="true"`, labelled by their title; Escape closes; backdrop
  click closes. Settings and Export share this behaviour.
- Tabs: `role="tablist"`/`role="tab"`/`aria-selected`/`aria-controls`; Aux and Settings support
  arrow/Home/End; Details tabs are click-first (the first tab receives focus on open).
- Lists: provider listbox with `aria-activedescendant`; model combobox with the same; CAD targets are a
  radiogroup.
- Live regions: chat thread `role="log"` + polite; pending status announced once; the elapsed clock is
  `aria-hidden`; journal announcements throttled to 500 ms; measure/preview notes are status/alert as
  appropriate; the status bar readout is polite.
- Error text is never colour-only: it carries a glyph, a label or a role.
- Contrast: small text meets WCAG AA on every surface in both themes (see §4.1). The redline line and
  redline text are separate tokens for this reason.
- Minimum type size 9 px; tabular numerals; no text in images; SVG drawings carry descriptive
  `aria-label`s and decorative furniture is `aria-hidden`.
- Reduced motion is respected even though nothing animates.

### Electron window and security

- Window: 1280 × 820, minimum 960 × 640, title `Dawn CAD`, native OS frame (no custom title bar),
  background `#0C1116`, shown on `ready-to-show`.
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`,
  `allowRunningInsecureContent: false`.
- One preload bridge: `window.dawnCadStudio.getConnection()` → `{ baseUrl, token }`; the main process
  validates the sender window, main frame and exact origin.
- All navigation off the trusted origin is denied, including server redirects; `<webview>` attachment
  is denied; `window.open` is denied; no external links are opened.
- Permission request and permission check handlers both answer “no”.
- The renderer is served from the same loopback origin as the API (no separate asset origin).
- CSP (meta and response header): `default-src 'self'; script-src 'self'; style-src 'self'
  'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; worker-src
  'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`. Fonts are local; no
  remote request is needed.
- The backend log is bounded and rotating (five files of 1 MiB); the bearer token is scrubbed from
  every line. A startup failure opens a modal naming the missing binary/early exit/timeout, the log
  location and its last lines, before the app exits. The backend child is shut down on window close,
  quit, unexpected exit and startup failure.
- Packaged mode resolves only `resources/backend/dawn-cad-studio[.exe]`, strips Python selection variables,
  and stages the OCCT libraries and FreeCAD adapter. Development defaults to the staged native slice;
  the Python reference is an explicit development-only override.

### Linux and Windows

- Linux: unsigned AppImage; native window frame; logs under the Electron logs directory
  (`~/.config/dawn-cad-studio/logs/backend.log`); OCCT libraries staged with an `$ORIGIN/lib` runpath.
- Windows: NSIS installer script (not executed at the time of the UI); logs under
  `%APPDATA%\dawn-cad-studio\logs\backend.log`; the OCCT DLL closure sits next to `dawn-cad-studio.exe`.
- The browser fallback is the same build served from the loopback backend; it is the only way to reach
  the UI without the Electron shell and requires manual token entry.
- No auto-login, no third-party auth, no telemetry, no update check in the UI.

---

## 10. Provenance, adopted ideas and known gaps

### 10.1 Where this description comes from

> **Commit hashes.** On 2026-11-03 the repository history was rewritten to remove the UI, so the hashes
> below are the post-rewrite ones. The chat-first commit `ce9da5b` changed only UI files, so it no longer
> exists in the history; its hash is kept here as a label only.

Derived on **2026-11-03** from the shipped UI at commit **`ce9da5b`** (2026-10-31, “Make Studio
chat-first: centred conversation, drawing on demand”) and the work it builds on:

| Commit | Date | Why it matters |
|---|---|---|
| `c1ead69` | 2026-10-18 | original Dawn CAD UI, tokens, fonts, chat/agent workflow |
| `3cae767` | 2026-10-21 | native runtime and design-provider support behind the UI |
| `19f0fce` | 2026-10-20 | native Studio / Solid Edge CI |
| `e930481` | 2026-10-28 | security-audit and Windows portability fixes |
| `f18e59b` | 2026-10-30 | Linux typecheck/test fixes after the audit |
| `ce9da5b` | 2026-10-31 | **the final chat-first layout, composer and Details panel** |

Primary files read. Everything under `studio/` and the `.mece/waves/*` folders named below were removed from the repository and its history on 2026-11-03, so this list records provenance only. They were: `src/styles/tokens.css`, `base.css`,
`layout.css`, `shell.css`, `chat.css`, `composer.css`, `models.css`, `drafting.css`, `journal.css`,
`settings.css`, `studio.css`, `bottombar.css`; `src/App.tsx`, `src/main.tsx`, `src/components/**`,
`src/state/**`, `src/viewer/**`, `src/api/**`, `src/types/studio.ts`; `electron/main.cjs`,
`electron/preload.cjs`, `electron/bootstrap.cjs`, `electron/icon.svg`; `index.html`; `README.md`,
`studio/README.md`; `docs/ui-screens-wireframes.md`, `docs/studio.md`, `docs/studio-providers.md`,
`docs/studio-limitations.md`; `.mece/waves/vellum-ui-20261019/**`; `.mece/waves/app-feel-20261031/**`;
`.mece/waves/ui-revert-20261021/**`; and the design-system/layout tests that pinned the tokens,
breakpoints, type scale, radius and status-bar height.

The root README's UI Note and `docs/studio.md` still describe the earlier always-on four-zone
workbench (chat 340 / sheet / aux+ledger 320 / 48 px bottom bar) and the old four-card Options drawer.
They are useful for the drafting-board language and the backend, but they are **stale on layout and
control placement**; the chat-first code and this document supersede them.

### 10.2 What the Vellum wave adopted, and what stayed exploration

The 2026-10-19 “Vellum Drafting Board” wave produced a Stitch mockup set and a design system
(`tactile_drafting_graphite_workbench/DESIGN.md`). The shipped UI adopted:

- **The palette and the paper metaphor.** Vellum `#F6F3EB`, panel `#EFECE4`, ink `#23211E`, hairline
  `#C8C2B6`, grid `#DFDBD0`/`#EAE6DC`, redline `#C84B31`, Prussian `#2B5B84`, stamp green `#2A6B4C`.
- **The three families** (Space Grotesk / Newsreader / JetBrains Mono), the type scale, the 4 px
  rhythm and the zero-radius rule.
- **The sheet furniture:** the double frame, A–F/1–8 coordinates, 50 px grid, corner crosses, the
  title block, the tool rail, sheet tabs, redline dimension callouts, the A–A section with 45° ANSI
  hatching, the AuxView (Section/Ortho/Tolerance) and the six-column hash-chain ledger.
- **The tactile details:** taped paper starter tabs, paper-tab buttons, stamped badges, ruled-paper
  chat, the warm-clay 3D material and the 2D pencil mode.
- **Day and night papers:** Vellum and Slate themes.
- **The app icon** in the same drafting language.

It stayed **exploration only**, and must not be copied back:

- the persistent left “modules / kernels” sidebar, top module tabs and multi-card dashboard;
- the “slide-rule companion” floating overlay, the floating-overlay system mockups and the parametric
  constraint matrix;
- the full-bleed sheet touching the top edge with no top bar, and the 48 px multi-control bottom ruler
  bar (retired by the chat-first wave);
- fake telemetry and sample data: socket latency, RAM/GPU readouts, PID, “FreeCAD 1.1.3”, 28.16 cm³,
  `sha256:8f3a…`, “PRE_COMMIT READY”, “SUBJECT // PART ID: DAWN-CAD-BRKT-01”, 1:1 scale, “audit.merkle”,
  CLI import commands, FIPS/security claims;
- the invented “Apply 8 mm Web” action card and the voice/sketch input icons;
- the dark terminal styling as the default (Slate is a paper, not a cyberpunk theme).

**AS 1100 (2026-10-21):** a restyle was designed and then reverted by the user before it was committed
(the evidence lives in `.mece/waves/as1100-sheet-20261021/`,
`.mece/waves/as1100-final-20261021/` and `.mece/waves/ui-revert-20261021/`; the verification record
is commit `3979bcf`). It invented a new language and new features and is explicitly not canonical.

**Chat-first (2026-10-31):** the final stance. The old four-zone board (chat 340 / sheet / aux+ledger
320 / bottom bar 48) became: top bar 44, centred chat (content 760), drawing as an on-demand split
panel, Details 360 on demand, status bar 28. The design language did not change; only what is visible
when and where a control lives did.

### 10.3 Known gaps and cautions for a rebuild

- **No screenshots are required.** This document is enough for structure, tokens and behaviour, but a
  rebuild should be visually reviewed against the described values, not against a memory of the old
  app.
- **Two primitive-view conventions differ.** Design HLR views use the backend basis (front looks +Y,
  top −Z, right −X); the primitive AuxView labels use (front −Z, top −Y, right +X). The shipped UI
  carried both. A rebuild should pick the design basis and use it everywhere unless it deliberately
  preserves the historical labels.
- **Legacy layout tokens.** `--zone-left-width` (340), `--zone-right-width` (320),
  `--bottom-bar-height` (48) and `--aux-height` (250) survive in the token file but are not the shipped
  layout. The real values are `--chat-min` 400/360, `--details-width` 360/320/300/260 and a 28 px
  status bar.
- **The Details tabs are not arrow-key navigable** in the shipped UI (only Aux and Settings are); a
  rebuild should add it.
- **Edit turns were backend-only.** The UI has no `base_design_id`/`focus` affordance; do not claim it
  did.
- **The render-mode control moved twice.** The old bottom bar and top bar both carried copies; the
  final home is the drawing panel header. Do not restore the duplicates.
- **The `studio` background colour** `#14181F` is a legacy opaque option; paper/dark are transparent so
  the sheet shows through. The UI followed the theme and did not expose a background picker.
- **The clay viewport is perspective**, not orthographic. State that honestly in any rebuilt docs.
- **No mobile design.** The smallest supported window is 960 × 640; below that the UI degrades but is
  not a target.
- **No claim of verified visual equivalence** to the Stitch mockups: the mockups were reference, not
  specification. Where they showed fake data, the UI deliberately diverged.

---

*End of record. If a future UI is built from this document, keep the honesty rules first and the
paper second: the look is memorable, but the reason it worked is that every number on it could be
defended.*
