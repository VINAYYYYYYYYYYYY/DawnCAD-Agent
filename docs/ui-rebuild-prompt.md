# Kala Studio: UI rebuild prompt

**What this is.** A self-contained brief for a designer or a coding agent. It covers building a new
Kala Studio frontend that looks and feels like the original, does everything the original did, connects
to the Rust backend that remains in this repository, and adds purposeful motion.

**How to use it.** Paste this whole file as the prompt, or hand it over with the repository. The
long-form reference is [`docs/ui-design-dna.md`](ui-design-dna.md), the archival record of the original
UI. Where the two disagree, this file wins on **motion** and on **what to build next**, and the DNA
record wins on every other visual value.

**Status.** Written 2026-11-03, when the original `studio/` frontend, its Electron shell and its desktop
packaging were removed from the repository. Backend facts were checked against
`backend/crates/kala-studio/src/` on that date.

---

## 0. Role and goal

You are building the desktop frontend of **Kala Studio**, a local-first, chat-first
mechanical-design agent.

The user talks to the agent in natural language: "size an L-bracket for 200 N", "make a stepped
shaft", "hand this off as STEP". The agent reasons, then drives an **external CAD tool**
(OpenCascade, FreeCAD or Solid Edge), which builds and measures the part. Kala then shows the user
an honest drawing of what the CAD tool built: hidden-line views, a section cut, the measured envelope,
volume and area, the checks that passed or failed, and downloadable artefacts (STEP, STL, native
files).

The chat is the product. The drawing is the evidence. Build an app that feels like a quiet, exact
engineering instrument drawn on vellum, not a dashboard and not a SaaS console. Everything runs on the
user's own machine against a loopback backend.

---

## 1. Non-negotiables

Break none of these.

1. **Chat first, chat centred.** On first run the window shows one centred column with a
   `New design` label, the composer, two setup chips and four starter tabs. Nothing else competes
   with it. The chat stays visible and primary at every width.
2. **The drawing appears only after a CAD tool has built a design,** or when the user explicitly opens
   it (top bar `Drawing`, Ctrl/Cmd+B). While it is closed, no sheet and no WebGL canvas are mounted at
   all.
3. **On demand, never all at once.** Setup and developer data live behind panels, dialogs and
   popovers that open on request: provider keys, CAD registry, journal/ledger, primitive sliders,
   export. Any control is at most two clicks away.
4. **One home per control.** The render mode lives in the drawing header. Export lives in the top bar.
   Keys, theme, CAD registry and connection live in Settings. Never duplicate a control, and never
   bring back the retired 48 px multi-control bottom bar.
5. **Honesty is the aesthetic.**
   - A value the backend did not report prints an em dash (`—`). Never print "N/A", null, 0 or a guess.
   - No fake telemetry, progress, model names, versions, checksums, latencies or "verified" stamps.
   - Scale prints `FIT`, never a false `1:1`. Tolerances print `declared — not analysed`.
   - The `B-Rep Verified` stamp appears only when `design.verified === true`. `HASH-CHAIN OK` appears
     only when `/journal/verify` returns `ok: true`.
   - The 3D view is labelled as the OpenCascade *import* of the provider's STEP, and the provider that
     measured the part is named separately.
6. **No silent defaults that spend or build.** The CAD target starts **unset** and is never persisted.
   A starter tab only fills the composer and never sends. Remote providers need an explicit consent
   stamp before a turn is sent, and changing the provider clears that consent.
7. **Private by construction.** The token lives in memory only: never in localStorage, logs, the DOM,
   a URL or the chat. API keys go once to the backend and are never returned or echoed. The only
   persisted UI state is the theme name, one model id per provider and (new) the motion preference.
8. **Paper, not glass.** The rules:
   - Zero border radius, no shadows, no gradients, no glow, no blur, no translucency.
   - No pill buttons, no floating action buttons, no mascots.
   - No remote fonts, CDNs or remote images.
   - Depth comes from paper tone, drafted borders and z-order.
9. **Accessible.** WCAG AA contrast for all small text in both themes (the values in §2 already pass).
   Never remove a visible focus ring. Never convey meaning by colour alone. The UI must remain
   keyboard-complete.
10. **Desktop instrument.** The reference window is 1440 × 900 and the minimum is 960 × 640. There is
    no mobile layout. The document never scrolls; each zone scrolls internally.

---

## 2. Visual DNA (condensed)

### 2.1 Vibe

Kala Studio looks like a working engineering document. It is a warm cotton-vellum sheet with a
graphite 2B line, a 2H construction grey, a vermilion redline, a Prussian-blue annotation and a
rubber-stamp green. All of it sits inside a strictly rectilinear frame of 1 px drafted borders and
0.5 px hairlines. It is quiet and dense at once: mono-spaced labels, tabular numbers, A–F / 1–8 sheet
coordinates, a title block in the corner and a ledger at the side. It reads as an instrument panel
drawn by an engineer.

**Adjectives:** archival, tactile, exacting, quiet, warm, rectilinear, legible, honest.

### 2.2 Colour tokens

The theme is set by `data-theme` on the root element: `vellum` (day, default) or `slate` (night).
Only custom properties change between themes. Never introduce a colour outside these tokens.

| Token | Vellum | Slate | Meaning |
|---|---|---|---|
| `--sheet` | `#F6F3EB` | `#0A0A0B` | the sheet; chat thread paper; dialog surface |
| `--margin` | `#EFECE4` | `#121214` | the desk behind panels; chat panel base; Details background |
| `--panel` | `#EFECE4` | `#121214` | bars, headers, bands |
| `--card` | `#FAF8F2` | `#161619` | raised paper: messages, cards, inputs, popovers, title block |
| `--ink` | `#23211E` | `#F5F5F7` | primary text, visible edges, active fills |
| `--construction` | `#645F55` | `#8E8D94` | secondary text, hidden edges, ticks, labels |
| `--hairline` | `#C8C2B6` | `#26262A` | 0.5 px rules, quiet borders, scrollbars |
| `--grid-major` | `#DFDBD0` | `#232326` | 50 px grid line |
| `--grid-minor` | `#EAE6DC` | `#1A1A1E` | 10 px grid line, ruled paper |
| `--redline` | `#C84B31` | `#DD5A3E` | dimension lines, section line, attention borders |
| `--redline-ink` | `#B8432B` | `#DD5A3E` | redline **text** (dimensions, cut notes, refusals) |
| `--prussian` | `#2B5B84` | `#9ECBFA` | links, selection, focus ring, verification, user-message accent |
| `--stamp` | `#2A6B4C` | `#10B981` | success, configured, chain OK, connected |
| `--boxwood` | `#E8E1CE` | `#1A1A1E` | the status/ruler bar, tape strips, slider rails |
| `--boxwood-border` | `#BDAF95` | `#323238` | tape edges, boxwood hover border |
| `--error` | `#BA1A1A` | `#FF8F8F` | genuine input/validation errors only |
| `--backdrop` | `rgba(35,33,30,0.38)` | `rgba(0,0,0,0.64)` | modal backdrop |
| `--focus-ring` | `var(--prussian)` | `#9ECBFA` | focus outlines |

These drafting colours are re-themed under Slate:

| Token | Vellum | Slate | Use |
|---|---|---|---|
| `--drafting-pencil-face` | `#F1EAD9` | `#1A1A1E` | 2D pencil solid face |
| `--drafting-pencil-shade` | `#E4DCC7` | `#232328` | matte pencil face |
| `--drafting-clay-face` | `#C98F6B` | `#7D4D36` | 3D warm clay |
| `--drafting-clay-shade` | `#A96B4B` | `#613A29` | matte clay |
| `--drafting-hatch` | `#23211E` | `#F5F5F7` | section hatch |

Contrast is deliberate. Construction grey `#645F55` reaches 5.72:1 on the sheet, 5.37:1 on the panel
and 4.86:1 on the boxwood. Redline-ink `#B8432B` reaches 4.89:1 on the sheet. Keep the line red and
the text red as separate tokens, and never swap them.

**Patterns.** All patterns are inline SVG data URIs, with no network requests and no CSS gradients:

- sheet grid: a 50 × 50 cell with 0.5 px `#EAE6DC` lines every 10 px and a 1 px `#DFDBD0` cell border
- ruled paper: 1 px `#EAE6DC` lines every 24 px
- tick overlay: a tiny 0.8 px `+` in `#C4BDB0` at each 50 px cell centre
- paper grain: a 140 × 140 desaturated fractal-noise SVG at about 8 % effective opacity in Vellum and
  about 4 % in Slate

Decorative layers never take pointer events.

### 2.3 Typography

Use three locally bundled variable families (for example via `@fontsource`). Never load remote fonts.

- **Space Grotesk** (UI, prose, controls). Fallback stack: `-apple-system, 'Segoe UI', system-ui,
  sans-serif`.
- **Newsreader** (human asides and dialog titles; italic for the user's own message and for notes).
  Fallback stack: `Georgia, 'Times New Roman', serif`.
- **JetBrains Mono** (data, labels, logs, every number). Fallback stack: `ui-monospace, 'Cascadia
  Mono', 'SF Mono', monospace`.

| Token | Size / line height | Tracking | Use |
|---|---|---|---|
| `--text-headline` | 22 / 28 px | −0.01em | dialog titles (Newsreader 500), boot title (uppercase) |
| `--text-body-lg` | 16 / 24 px | — | rare large prose |
| `--text-body-md` | 14 / 20 px | — | base text |
| `--text-body-sm` | 12 / 16 px | — | chat messages, help, table values |
| `--text-label-lg` | 13 / 16 px | 0.04em | section headings |
| `--text-label-md` | 11 / 14 px | 0.06em | ledger body, mono labels, inputs |
| `--text-label-sm` | 9 / 12 px | 0.08em | the dominant label size: caps labels, chips, buttons, status bar |

- **Base:** Space Grotesk 14 px / 1.45 with `font-feature-settings: 'tnum' 1`.
- **Weights:** 400, 500, 600 and 700 only.
- **Size floor:** no font size below 9 px. Every font size must be one of the seven tokens.
- **Labels:** mono caps labels use 0.04–0.14em tracking. Body text uses at most 0.01em. Never set body
  text in all caps.
- **Numbers:** all numbers are mono with `font-variant-numeric: tabular-nums` wherever they align.

### 2.4 Space, borders, elevation, icons

**Spacing.** The scale is 4 / 8 / 12 / 20 / 32 px on a strict 4 px rhythm. The gutter is 12 px (8 px
when compact) and the sheet margin is 16 px.

**Borders.** Radius is `0` everywhere, except 50 % on status dots (4–6 px) and the app icon.

- 0.5 px hairline: default separation, inner frames, dotted table rules.
- 1 px drafted: controls, cards, panels, inputs.
- 1.5 px inked: the top-bar bottom edge, the sheet outer frame, title block, dialogs and boot card.
- 2 px: message left accents and error left borders.
- `2px double`: the estimates card only.
- `1.5px dashed` redline: the A–A section mark.
- `1px dashed`: consent boxes and unavailable outlines.
- 0.5 px dotted: ledger rows.

**Focus.** A 2 px solid `--focus-ring` with a 1 px offset (2 px offset for popovers, −2 px inset on
the canvas).

**Elevation.** There are no shadows. Depth comes from four things, in order:

1. paper tone stepping (sheet → margin → panel → card)
2. drafted borders
3. small offsets (dialog outline offset 4 px, tape strips overlapping by 4 px)
4. z-order

The z-order ladder:

| Layer | z-index |
|---|---|
| sheet layers | 0–7 |
| Details overlay | 20 |
| provider/model popovers | 40 |
| composer popover | 60 |
| modal backdrop | 100 |

**Icons.** Use inline SVG line drawings only: no icon fonts, and no emoji used as icons.

- Drawn on a 16 × 16 canvas; glyphs render at 14 × 14 inside 26 × 26 top-bar buttons and 28 × 28 sheet
  tools.
- Strokes are 1.2 px (top bar, square caps) or 1.3 px (sheet tools, round caps).
- Use `fill: none; stroke: currentColor`.
- Deliberate text glyphs: `✕ ▾ ▸ ✓ ✗ — − + ↵ ↗ ×`.

**Logo.** A 512 × 512 vellum square (`#F6F3EB`) with corner radius 96. Inside it:

- a 460 × 460 drafted frame at (26, 26), radius 72, stroked `#C8C2B6` 6 px
- a horizontal construction line at y = 256 from x 116 to 396, `#DFDBD0`, 6 px
- a Prussian `#2B5B84` "K" drawn with 64 px strokes, butt caps and miter joins:
  - stem (176, 140) → (176, 372)
  - upper arm (168, 256) → (340, 140)
  - lower arm (168, 256) → (340, 372)

There are no fills and no gradients.

**Wordmark.** `KALA // STUDIO` in mono, uppercase, 0.14em tracking, with the `//` in `--redline-ink`.

### 2.5 Formatting conventions

| Thing | Rule |
|---|---|
| Dimensions | `60.00 × 45.00 × 40.00 mm` (true `×`, two decimals) |
| Diameter | `⌀10.00` (U+2300) |
| Section | `A–A` with an en dash |
| Planes | `XY`, `XZ`, `YZ`; cut label `CUT A–A · XZ · Y = 4.00 mm` |
| Missing value | `—` |
| Separators | `·` between facts; ` // ` between brand words |
| Fixed labels | scale `FIT`; units `METRIC (MM)`; projection `3RD ANGLE` |
| Note styles | redline notes are uppercase mono; explanatory notes are Newsreader italic, sentence case |
| Digests | first 8 characters shown; full value in the tooltip and on copy |
| Elapsed time | `1.2 s` or `m:ss`; sub-100 ms values in `ms` |
| Byte counts | localised grouping (`14,820 bytes`) |
| Provider-measured values | up to 6 decimals, trailing zeros trimmed |

### 2.6 Layout frame

The window is a three-row grid: top bar `auto`, content `minmax(0, 1fr)`, status bar `auto`.

```
┌ top bar 44 px ─────────────────────────────────────────────────────────────┐
│ KALA // STUDIO                                Drawing  Details  Export  ⚙  │
├──────────────────────────────┬──────────────────────────┬──────────────────┤
│ chat column (primary)        │ drawing split panel      │ Details 360 px   │
│ content capped at 760 px     │ (only while open)        │ (only while open)│
│  Agent                New chat│ DRAWING <name> [2D|3D] ✕ │ Properties|Views │
│  thread / empty stage        │ vellum sheet             │ |Activity        │
│  composer + two chips        │                          │                  │
│  [ Draft Part Geometry ↵ ]   │                          │                  │
├──────────────────────────────┴──────────────────────────┴──────────────────┤
│ status bar 28 px: ● connection · ENV · VOL · AREA · SCALE · source · CAD   │
└────────────────────────────────────────────────────────────────────────────┘
```

| State | Content columns |
|---|---|
| chat only (boot, empty, most turns) | `minmax(0, 1fr)` |
| drawing open | `minmax(var(--chat-min), 1fr) minmax(0, 1.3fr)` |
| Details open, drawing closed | `minmax(0, 1fr) var(--details-width)` |
| both open | `minmax(var(--chat-min), 1fr) minmax(0, 1.3fr) var(--details-width)` |

- `--chat-min` is 400 px, or 360 px at ≤ 1279 px.
- `--details-width` is 360 px, then 320 at ≤ 1400, 300 at ≤ 1100 and 260 at ≤ 900.
- At ≤ 1100 px Details overlays the drawing column (absolute, right 0, z 20) instead of adding a
  fourth track.
- At ≤ 900 px the Settings nav becomes a horizontal strip and the inspector grids collapse to one
  column.
- The drawing column is a size container named `drawing`, so the sheet adapts to its own panel width,
  not to the window width.

The zones:

- **Top bar** (44 px, `--panel`, 1.5 px ink bottom border):
  - left: the wordmark at 11 px / 700
  - centre: intentionally empty
  - right: three 26 px text buttons (`Drawing`, `Details`, `Export`) and a 26 × 26 gear. Buttons
    are mono 9 px / 600 on card with a 1 px hairline border; hover darkens the border to ink; active
    inverts to ink with sheet-coloured text.
- **Status bar** (28 px, `--boxwood`, 1.5 px ink top border, mono 9 px, one line, never wraps):
  - left: a connection dot and label, the bar's only control (it opens Settings › Connection)
  - centre: the measured readout `ENV · VOL · AREA · SCALE · source`
  - right: the CAD integration pill and `backend v<version>`

---

## 3. Motion system (new)

The original UI had a strict no-motion rule. The rebuild adds motion **to explain change, never to
decorate**, and every movement borrows from the drafting room: a pen stroke, a plotter pass, a
drafting-machine arm sliding along its rule, a stamp pressed onto paper, a sheet pinned to the board.
The colours, type, layout and honesty rules stay exactly as above.

### 3.1 Principles

1. **Causality only.** Every animation answers one of three questions: "where did this come from?",
   "what just changed?" or "what is the machine doing right now?". If it answers none, delete it.
2. **Mechanical, not bouncy.** Movements decelerate and settle; nothing overshoots, springs, wobbles,
   glows, blurs or uses parallax. Paper does not bounce.
3. **Small distances.** Use 4–24 px translations. Nothing flies across the screen, and nothing scales
   by more than 6 %.
4. **Cheap properties.** Animate `transform`, `opacity`, `clip-path` and SVG `stroke-dashoffset`.
   Colour or border changes are allowed only as ≤ 80 ms micro-transitions. Never animate width,
   height, top or left in a loop. For layout changes use FLIP: measure, invert, play the transform.
5. **Interruptible and skippable.** Any user input (click, key, wheel, drag, tab switch) during an
   animation jumps it to its end state immediately. Never block input waiting for an animation, and
   move focus at the start of a transition, not at its end.
6. **Direct manipulation stays direct.** Orbit drag, wheel zoom, slider scrubbing, typing, scrolling
   the thread and keyboard navigation in lists are never smoothed or delayed. OrbitControls damping
   stays **off**.
7. **No idle loops.** Nothing moves while the app is idle. The only repeating motion allowed is tied
   to real work in progress (§3.4, "pending") and stops the moment that work ends.
8. **Honest motion.**
   - Never tween a number toward a value: a changed value crossfades.
   - Never fake progress: no percentage bar unless the backend reported `step_index`/`total`.
   - Never fake streaming: `/chat` returns the whole reply at once, so the reply enters as one block
     and there is no typewriter effect.
   - Never shimmer: placeholders are `—`.
9. **First time only.** The signature draw-in plays once per design per session. Revisiting a cached
   drawing (tab switch, mode switch, reopening the panel) crossfades in 140 ms.
10. **60 fps budget.** If a frame budget is blown (very large drawings), degrade to the cheaper form
    (§3.5) rather than dropping frames.

### 3.2 Tokens

```css
:root {
  --motion-instant: 80ms;   /* hover/press colour and border changes */
  --motion-quick:   140ms;  /* popovers, chips, crossfades, carets, small reveals */
  --motion-base:    200ms;  /* message entrance, dialogs, tab indicator */
  --motion-panel:   280ms;  /* drawing/Details panels, composer re-dock, camera re-frame, cut sweep */
  --motion-sheet:   420ms;  /* the sheet frame drawing itself on first design */
  --motion-draw-min: 600ms; /* HLR plotter pass, per sheet, lower bound */
  --motion-draw-max: 1200ms;/* … upper bound, scaled by polyline count */
  --motion-stamp:   180ms;  /* verification / chain stamps */

  --ease-standard: cubic-bezier(0.2, 0, 0, 1);  /* decisive start, long settle: the drafting arm */
  --ease-enter:    cubic-bezier(0, 0, 0.2, 1);  /* pure deceleration: things arriving */
  --ease-exit:     cubic-bezier(0.4, 0, 1, 1);  /* pure acceleration: things leaving */
  --ease-pen:      cubic-bezier(0.4, 0, 0.6, 1);/* symmetric: a pen leaving and landing */
  --ease-stamp:    cubic-bezier(0.3, 0, 0, 1);  /* fast press, no rebound */
}
```

- **Exits** use `--ease-exit` and run at about 70 % of the matching enter duration, so leaving feels
  quicker than arriving.
- **Why these curves:** `--ease-standard` and `--ease-enter` have no overshoot (every control point
  stays in [0, 1]), so motion settles the way a counter-weighted drafting arm does. `--ease-pen` is
  symmetric because a plotter pen accelerates off a point and slows onto the next. `--ease-stamp` front-loads
  the travel so the stamp "lands" early and holds.
- **Staggers:** 12 ms for sheet coordinates, 30 ms for title-block cells and 90 ms between drawing
  views. Cap any stagger chain at 300 ms total.

### 3.3 Reduced motion and the motion setting

- **Respect `prefers-reduced-motion: reduce`.** Under it, remove every translate, scale, draw-in,
  plotter pass, sweep and shake. State changes become instant. Opacity crossfades of at most
  `--motion-instant` (80 ms) are allowed, so content swaps are not jarring. The pending indicator
  becomes static, and smooth scrolling becomes `auto`.
- **New option: Settings › Workspace › Motion.** Offer `Follow system` (default), `Reduced` and `Full`.
  Persist only the choice, as `kala-studio.motion`. `Reduced` forces the reduced behaviour above even
  when the OS does not ask for it. `Full` cannot override an OS reduce request for the large movements:
  the draw-in, sweeps and panel slides. Show one honest sentence under the control saying so.
- Implement the setting as a root attribute (`data-motion="full|reduced"`) that switches the tokens to
  `0ms` / no transform. Do not scatter checks through components.

### 3.4 Motion catalogue

| Interaction | What moves | Duration / easing | Notes |
|---|---|---|---|
| Button and chip hover | border to ink, background to sheet | `instant`, linear | colour only, no lift |
| Button press | `translateY(1px)` while pressed | `instant` | a key being pressed; released on pointer up |
| Focus ring | none | instant | never animate the focus ring |
| Starter tab hover | the tab's rotation settles from ±0.4–0.5° to 0° | `quick`, `ease-standard` | like straightening a sheet on the desk; the tape strip stays fixed |
| Starter tab click | composer text appears, caret placed at end | none | it never sends; no flourish |
| First message sent (empty → thread) | starter tabs fade out (`opacity`, `translateY(−4px)`); the composer re-docks from the centred stage to the bottom via FLIP | tabs `quick` exit; composer `panel`, `ease-standard` | the `New design` label leaves with the tabs |
| User message | enters from below: `opacity 0→1`, `translateY(8px→0)` | `base`, `ease-enter` | it comes from the composer's direction |
| Assistant message | `opacity 0→1`, `translateY(4px→0)` as one block | `base`, `ease-enter` | no typewriter; the reply arrives whole |
| Thread auto-scroll | smooth scroll to newest | `base` | only when pinned (within 24 px of the bottom); never steals scroll the user moved |
| Pending row | 4 px square dot dips to 35 % opacity and back, once per real clock tick (1 s) | 600 ms, `ease-pen` | tied to the live elapsed clock; stops the instant the turn ends; static under reduced motion |
| Work events during a turn | each new journal event line under the pending row enters (`opacity`, `translateY(4px)`) | `quick`, `ease-enter` | only real events from `/journal`; at most 3 lines visible; no percentage |
| Stepped progress (only if `step_index`/`total` are reported) | a boxwood ruler fills by one tick per real step | `quick` per step | discrete steps, never a smooth fake sweep |
| Composer popover (model / CAD) | opens 4 px above the chip: `opacity`, `translateY(4px→0)`, origin at the chip | `quick` enter, ~100 ms exit | focus moves into the popover immediately |
| Listbox active row | tint | instant | keyboard navigation must feel instant |
| Consent stamp appearing | dashed redline box draws its border (stroke-dashoffset) and fades in | `quick`, `ease-pen` | only when a remote provider is chosen without consent |
| Send button → `Drafting…` | label crossfade; `Cancel` slides in from the right (`translateX(8px→0)`) | `quick` | |
| Drawing panel open | panel slides in from the right (`translateX(24px→0)`, `opacity`); chat content FLIPs to its new width | `panel`, `ease-standard` | close: reverse at ~200 ms, `ease-exit`; mount the canvas after the slide starts, never block on it |
| Details panel open | `translateX(16px→0)`, `opacity` (same in overlay mode) | `panel`, `ease-standard` | focus lands on the first tab at the start |
| Tab switch (Details, Aux, Settings nav, design tabs) | the ink "active" fill slides between tabs like a parallel rule; content crossfades | indicator `base`, `ease-standard`; content `quick` | |
| **First design arrives** | the signature sequence, §3.5 | ≤ 2.0 s total | skippable by any input |
| Revisit cached drawing | crossfade | `quick` | no draw-in again |
| 2D Pencil ↔ 3D Clay | crossfade of the two surfaces; the camera re-frames | `panel` | the field of view changes (24° pencil, 38° clay) in the same tween |
| Camera reset / re-frame / keyboard orbit step (15°) | camera position and target tween | reset `panel`; key step 120 ms; both `ease-standard` | mouse drag and wheel are never tweened |
| HLR `+` / `−` / `RESET` buttons | zoom and pan tween | `quick`, `ease-standard` | wheel zoom (1.2× per notch) is immediate |
| Section plane change (XY/XZ/YZ) | old trace and hatch fade out, new ones fade in | `base` | |
| Section offset change | the redline cutting plane or trace sweeps from the old to the new offset; hatch fades in after | sweep `panel`, `ease-standard`; hatch `quick` | the label value crossfades and never counts up |
| Section toggle on | the A–A redline mark draws along its length (stroke-dashoffset) | `sheet`, `ease-pen` | |
| Dimensions toggle on | extension lines grow from their anchor (`scaleX`/`scaleY` from the anchor); labels fade in after | `base` + `quick` | |
| Measure: point 1 | a redline `+` registration mark settles from scale 1.06 to 1 and fades in | `quick`, `ease-stamp` | |
| Measure: point 2 | the leader is already live (no animation); the value label fades in | `quick` | the value appears whole, never counted |
| Design card expand/collapse | body reveals via `clip-path` (or `grid-template-rows: 0fr→1fr` once); the caret rotates 90° | `base`; caret `quick` | a failed check opens it automatically, without the animation if the card is off-screen |
| `B-Rep Verified` stamp (only if `verified === true`) | press: `opacity 0→1`, `scale 1.06→1`, rotation settles at −1° | `stamp`, `ease-stamp` | plays once per design; never on unverified |
| `HASH-CHAIN OK` (first ok after a new design) | the same stamp press | `stamp` | a later identical verdict changes nothing |
| `CHAIN BROKEN` / a refused action | one horizontal shake, 0 → −4 → 4 → −2 → 0 px, plus redline | 240 ms, once | never repeats; never used for warnings |
| Error message row | enters like a message | `base`, `ease-enter` | `role="alert"` fires at once |
| Status bar values | the old value fades out up 2 px and the new one fades in | `quick` | no counting animation |
| Connection dot state change | colour crossfade | `quick` | |
| Copy button success | the ✓ draws in (stroke-dashoffset) | `quick`, `ease-pen` | reverts after 1.5 s with an `instant` crossfade |
| Jump-to-latest pill (ledger, thread) | `opacity`, `translateY(4px→0)` | `quick` | |
| New ledger rows | fade in | `quick` | screen-reader announcement stays throttled to 500 ms |
| Modal open (Settings 860 × 600, Export 620) | backdrop `opacity`; dialog `opacity`, `translateY(8px→0)`: a sheet placed on the desk | `base`, `ease-enter`; exit ~140 ms | focus is trapped at once and returns to the trigger on close |
| Theme switch Vellum ↔ Slate | crossfade of the whole frame via the View Transitions API when available, else instant | `panel` | like turning the sheet over to the dark side |
| Boot gate | card fades in; its two `+` registration marks draw in | `base` | |
| Boot: connecting | a short hairline segment travels under the kicker line, left to right, repeating | 1.2 s per pass, `ease-pen` | indeterminate and labelled "Connecting…", never a percentage; stops on ready or error |
| Boot ready → app | card exits (`opacity`, `translateY(−4px)`), then the frame fades in | `quick` exit, then `base` | |
| Inputs with validation errors | border switches to `--error` instantly; message fades in | `quick` | one shake only on submit of the connection form |

### 3.5 The signature sequence: a design arrives

This sequence shows that a CAD tool has just produced a real drawing. It runs once per design. It
starts when the validated `DesignResult` is in the store, before the assistant message renders, which
matches the original order.

| t (ms) | Beat | Detail |
|---|---|---|
| 0 | Panel | The drawing panel slides in (if closed); the chat column FLIPs to its new width. |
| 120 | Frame | The sheet's outer 1.5 px frame draws itself as one pen stroke around the sheet (`--motion-sheet`, `--ease-pen`); the 0.5 px inner frame fades in behind it. |
| 300 | Furniture | The coordinate labels `1–8` / `A–F`, ticks and corner `+` pins fade in with a 12 ms stagger, capped at 300 ms. |
| 420 | Plotter pass | Each HLR view is revealed by a **plotter pass**: a `clip-path: inset(0 100% 0 0) → inset(0 0 0 0)` wipe, left to right. Order: iso, front, top, right, with 90 ms stagger. The total runs from `--motion-draw-min` to `--motion-draw-max`, scaled by `polyline_count` (≤ 50 → 600 ms, ≥ 400 → 1200 ms, linear between), with `--ease-pen`. Visible edges are revealed first; hidden (dashed) edges fade in 200 ms after their view's pass starts. |
| pass end − 200 | Dimensions | Redline extension lines grow from their anchors (`--motion-base`); values fade in (`--motion-quick`). |
| then | Title block | Cells fill left to right, top to bottom: each value fades in (`--motion-instant`), 30 ms stagger. Values that are `—` simply appear. |
| then | Stamp | `B-Rep Verified` presses on **only if** `verified === true`. Otherwise nothing is stamped, and the card shows the failed or unverified state without fanfare. |
| ≤ 2000 | Done | The status bar readout crossfades from `—` to the measured values. |

Rules for the sequence:

- Any pointer, key or wheel input during the sequence completes it instantly.
- **Why a wipe instead of per-path drawing:** HLR strokes use `vector-effect: non-scaling-stroke` and
  hidden edges are dashed (`5 3`), so per-path `stroke-dashoffset` drawing is unreliable there. The
  clip-path wipe is cheap and robust, and reads as a plotter pass. Per-path draw-in is allowed only on
  the sheet frame and other solid, non-dashed furniture.
- **Large drawings:** above about 2,000 total points per view, skip the per-view stagger and run one
  600 ms wipe across the whole sheet.
- **3D Clay:** if the panel opens in clay mode, the mesh fades in (`--motion-base`) after the camera
  frames it. Never animate the geometry itself (no growing or morphing parts).
- **Reduced motion:** everything appears at once.

---

## 4. Screens, components and options to build

Each block lists purpose, contents and options, states, keys and the backend calls it uses (paths
relative to `/api/studio`). Build every item. Items marked **(new)** did not exist in the original.

### 4.1 Boot gate and connection

**Purpose.** Gate the whole app until the backend is reachable and its registries are loaded.

**Contents.**
- A centred card (max width 480, `--card`, 1.5 px ink border, 0.5 px hairline outline offset 4 px,
  two `+` registration marks).
- Kicker `KALA STUDIO // LOOPBACK BOOT GATE` (mono 9 px, 0.12em, hairline rule below).
- Title `Kala Studio` (22 px uppercase, 0.06em).

**States.**
- `connecting`: `role="status"`, `aria-busy`.
- `awaiting manual connection`: the form below.
- `error`: `role="alertdialog"`, the real message verbatim, `Retry`, and help copy.
- `ready`: render the app.

"Ready" means **connection ready + health known + ≥ 1 integration + ≥ 1 provider**.

**Connection form.** Use it when no desktop bridge exists.

| Field | Type | Behaviour |
|---|---|---|
| `Backend origin` | URL | Prefilled from the page origin if it is a valid loopback URL with a port. |
| `Bearer token` | password | Placeholder "Paste the per-launch KALA_STUDIO_TOKEN". |

- `Connect` submits the form. Reject a non-loopback host, URL credentials, a query, a hash, a missing
  port, or a token outside 16–128 characters.
- Help text: "The token stays in this tab only. It is never stored, logged or shown, and it clears on
  reload."

**Backend calls.** `GET /health`, `GET /integrations` and `GET /providers` run in parallel, 5 s budget
each.

**Retry.** Clears server state, writes a local journal line and re-probes.

**Document title.** `Kala Studio · Desktop`, `Kala Studio · Browser fallback`, or `Kala Studio · Connecting`.

### 4.2 Top bar and status bar

See §2.6.

**Top bar.**
- `Drawing` toggles the drawing panel (Ctrl/Cmd+B).
- `Details` toggles Details.
- `Export` opens Export.
- The gear opens Settings (Ctrl/Cmd+,).
- Active panels show the inverted state.

**Status bar.**

| Element | Values |
|---|---|
| Connection dot | desktop: stamp green filled; browser: Prussian filled; connecting: hollow boxwood; error: redline filled |
| Readout | `ENV · VOL · AREA · SCALE · source`, shown only while a drawing is open; values ellipsize below 1400 px, with full values in the tooltips |
| Source chip | `server`, `local est.`, `verifying…`, `server refused`, `—`, or the provider short label when a design is active |
| CAD pill | `FreeCAD: neutral`, `FreeCAD: unset`, `FreeCAD: no API` |
| Version | `backend v<version>`, or `backend v—` |

### 4.3 Chat panel

**Structure.** Header, then the thread (or the empty stage), then the composer.
- Header: label `Agent` on the left. `New chat` on the right, only when the thread is non-empty.
  `New chat` aborts any in-flight turn and clears the thread and errors, but keeps designs and the
  ledger.
- Empty stage: a centred `New design` label, the composer, then four **starter tabs**:
  `Size L-Bracket`, `Size Stepped Shaft`, `Housing Envelope`, `STEP Handoff`.
  - Each tab is a paper card with a 20 × 7 px drafting-tape strip at its top centre, rotated −1.5°.
  - Odd tabs sit at −0.4° and even tabs at +0.5°.
  - Clicking a tab fills the composer with a real engineering prompt and focuses it. It never sends.
- If `/health` says `design_available` is false or absent, show a single bordered redline note
  explaining that design turns are unavailable on this backend.

**Messages.**
- One article per turn: `--card`, 0.5 px hairline border, and a 2 px left accent (Prussian for the
  user, ink for the assistant, construction for neutral rows).
- Meta line: role (`You` / `Agent`), the assistant badge with provider and model **as the backend
  reported them**, reply time, and local `HH:MM`.
- Badge labels: `local · offline` for the local helper. For CLIs the honest label is "Codex CLI default
  model (chosen by Codex)", and so on. The UI never invents a model name.
- Text: the user's text is Newsreader italic 12 px; the assistant's is Space Grotesk 12 px / 1.5,
  pre-wrapped.
- Pending row: a 4 px square dot, `Awaiting response…` and a live elapsed clock. The clock is
  `aria-hidden`; the status is announced once.
- Error row: redline border with a 2 px left accent and a 5 % redline tint, text in `--error`,
  `role="alert"`.
- Cancellation is neutral: "Cancelled — the backend stopped the turn."
- Client timeout: "timeout: /api/studio/chat did not answer within the client deadline — the backend
  may still be working on this turn. Press Cancel to stop waiting."

**Auto-scroll.** Pin to the newest message unless the user has scrolled more than 24 px up.

**Thread role.** The thread is `role="log"` with polite announcements.

### 4.4 Composer, provider picker, model picker, CAD target

**Composer.**
- Textarea: min height 64 px, vertical resize, placeholder "Describe geometry, tolerance, or
  prompt…". The backend accepts at most 4,096 characters, so show a counter near the limit and block
  Send above it.
- Enter sends; Shift+Enter inserts a newline; IME composition is respected.
- Primary button `[Draft Part Geometry ↵]`: ink background, mono 11 px / 700 uppercase, 55 % opacity
  when disabled, Prussian on hover.
- While a turn runs, the button reads `Drafting…` and a `Cancel` button appears.
- Send is allowed only when all of these hold:
  - the connection is ready and no turn is in flight
  - the prompt is non-empty
  - a provider is selected and configured
  - consent is ticked if the provider is remote
  - a model id is set for API-key providers
- A provider warning line sits under the actions in redline mono, for example
  `Provider unavailable: …`.

**Two chips under the textarea.**

| Chip | Content | Notes |
|---|---|---|
| Model / provider (grows) | 6 px status dot (configured: stamp filled; not configured: red filled; unavailable: red hollow), `Provider · model` or `Provider · default`, `▾` | Accessible label "Model: …" |
| CAD (right) | `CAD:` + target short name + `▾` | Starts **unset**, in the attention state: redline border, 5 % tint |

**Remote-egress consent stamp.**
- A dashed redline box with a 15 px checkbox and the line `Remote egress consent · <provider>`, plus
  one sentence explaining that the prompt leaves the machine.
- Shown when a remote provider is selected and consent has not been given.
- Changing the provider clears it.
- The ticked state becomes `allow_remote: true` on requests. The UI never sets it on its own.

**Popover behaviour.** Each chip opens a non-modal dialog 300 px wide, max 62 vh, `--card` with a 1 px
ink border and z 60.
- The CAD popover is right-anchored.
- Escape closes it and returns focus to the chip; clicking outside closes it.
- A nested listbox handles Escape first.

**Provider picker.** Data comes from `GET /providers` and `GET /settings`. When the providers arrive,
select the first one and restore the model last used with it, or leave the model empty if there is
none.

| Field | Values |
|---|---|
| Provider ids (closed set) | `local`, `openai`, `openrouter`, `claude_code`, `codex_cli`, `opencode_cli` |
| Alias | `codex` is a historical alias of `codex_cli`; fold it in so no route appears twice |
| Status badges | `Configured` (stamp), `Not configured` (redline), `Unavailable` (redline dashed), `Subscription (CLI)` (Prussian) |

- Each row shows: name, id, badge, the credential-source sentence, an optional model note, and the
  backend's unavailable reason verbatim. Example credential sentences:
  - "Key stored in Studio settings (OPENAI_API_KEY)"
  - "Key loaded from the environment (…)"
  - "Uses the subscription session already signed in on this machine."
- Unavailable rows are `aria-disabled`. Unconfigured rows stay selectable, so the reason and the key
  form remain reachable, but Send stays disabled.
- Keys: arrows, Home/End, Enter/Space, Escape and Tab, using `aria-activedescendant`.

**Model picker.** Data comes from `GET /providers/{id}/models?allow_remote=<consent>`, with a 20 s
budget.
- Header: `Model` (or `Model (optional)` for CLIs) and a count (`N models` / `N of M models`).
- Controls: a combobox (`Search models…`), a `Free only` checkbox and `Reload`.
- Rows: name, id, a `Free` badge, and meta (context and price, exactly as reported). Render at most
  500 rows.
- States, each with one truthful sentence and one action:

| State | Sentence / action |
|---|---|
| no provider | — |
| not configured | API-key route: `Open API keys`; CLI: the backend reason |
| loading | — |
| consent required (403 whose code/message mentions consent, egress or allow_remote) | `Grant consent and load models` ticks the composer stamp |
| error | message verbatim + `Retry` |
| no models | — |
| filter matches nothing | say whether `Free only` or the search caused it |

- Remember the last model id per provider as `kala-studio.model.<provider>`.
- A CLI's literal `default` id is labelled honestly.

**CAD target selector.** Data comes from `GET /providers/cad`, a live probe.
- A radiogroup with no default. Ids: `opencascade` (always labelled "(opt-in)"), `freecad` and
  `solidedge`.
- Each row shows name and version. An unavailable row shows `unavailable` in lowercase redline, is
  disabled, and carries the backend reason as its tooltip.
- Notes to show when they apply:
  - probing
  - probe failed + `Retry`
  - no providers
  - the selected target became unavailable
  - the selected target disappeared
  - nothing selected: "No CAD target selected — the first design turn will ask you to choose."
- The choice lives in memory for the session only.

### 4.5 Design agent card

**Placement.** Pinned under the assistant message that produced a design.

**Collapsed line.**
- A mark: `✓` stamp, `✗` redline or `—` construction.
- A truthful summary, for example:
  - `5/5 checks · measured by FreeCAD 1.1.4`
  - `2 failed · 1 not reported of 7 checks · …`
  - `no checks reported · …`
- A caret, and a `Show drawing` button that activates the design and opens the drawing.

**Auto-open.** A failed check opens the card automatically. `not_reported` is **not** a failure.

**Expanded contents.**
- Label and `design_id` (first 8 characters).
- A stamp: `B-Rep Verified` (Prussian, only when `verified === true`), or a failed/unverified stamp
  with counts.
- `measured by <provider> <version>`.
- A measured table: volume, area, envelope X/Y/Z, and mass if reported.
- Checks, each with expected vs measured, tolerance and unit.
- Digest chips (script, STEP, native), each with copy, plus `download` when the backend serves that
  kind (`GET /design/{id}/artifact/{kind}`).
- Warnings.
- A `Section A–A ↗` pill: it activates the design, sets the section view and opens Details › Views.

**Edge states.** Errors appear verbatim. A design evicted from the 16-entry session store renders a
dashed card saying so.

### 4.6 Drawing panel and drafting sheet

**Panel header** (34 px).
- `DRAWING`, then the design label.
- A segmented render-mode control: `2D Pencil` (default) or `3D Clay`.
- A `✕` close button.

The panel opens automatically when a new design arrives.

**Sheet.**
- Background: the vellum grid, the tick overlay and the grain.
- Double frame: outer 1.5 px ink inset 14 px; inner 0.5 px hairline inset a further 4 px.
- Coordinates `1–8` along the top and bottom and `A–F` along the sides (the side labels rotated
  ±90°), with ticks at every zone boundary and corner `+` pins.

**Sheet tabs** (top left).
- One tab per design: label plus the first 8 characters of its id, max 190 px, a `×` close, and
  inverted styling when active.
- A `+` tab pre-fills the composer with the design starter.
- When the backend has no design routes, show a single `SHEET 01` tab, with `SCALE FIT` beside it
  while no design is active.
- Closing a tab removes it from the strip but not from the store. Closing the active tab moves to the
  nearest remaining tab, or falls back to the primitive.

**Tool rail.** A vertical card of six 28 × 28 tools, top left:

| Tool | Behaviour |
|---|---|
| Reset view | Re-frames the camera or resets HLR zoom/pan |
| Dimensions | Toggles dimension lines |
| Measure | Two-pick distance (§4.9) |
| Section A–A | Toggles the section cut; shown as the text `A–A` |
| Grid | Toggles the grid |
| Axes | Toggles the axes |

- Active tools invert to ink.
- Measure is enabled whenever a rendered face mesh exists (both 3D Clay and primitives). It is
  disabled only on the static 2D HLR sheet, with that reason in its tooltip. This fixes a bug in the
  original.

**Sheet notes.**
- Stage hint: `DRAG ORBIT · SCROLL ZOOM`, or `DRAG PAN · SCROLL ZOOM` on the HLR sheet.
- Cut note in redline mono: `CUT A–A · XZ · Y = 4.00 mm`.
- Measure and preview status notes under the rail.

**Title block** (bottom left, 1.5 px ink, mono 9 px). Columns are 132 / 84 / 92 / 92 px (118 / 74 / 82
/ 82 at ≤ 1400).

| Case | Cells |
|---|---|
| With a design | `SUBJECT // DESIGN ID` (id8), `DRAWING` (label), `MEASURED BY`, `MATERIAL (DECLARED)`, `TOLERANCES (DECLARED)`, `SCALE` `FIT`, `UNITS` `METRIC (MM)`, `PROJECTION` `3RD ANGLE`, `REV` `—` |
| Without a design | `SUBJECT // PART ID` `STUDIO-BOX`, `DRAWING` (`box · 40.00 × 20.00 × 30.00 mm`), `SCALE` `FIT`, `UNITS`, `PROJECTION`, `SHEET` `SHEET 01`, `TOLERANCE` `—`, `REV` `DRAFT`, `AUTHOR` `Kala Studio` |

Never invent a revision, tolerance, material or verification.

**2D Pencil, with a design: the HLR sheet.** Data comes from `GET /design/{id}/drawing?views=` (all
views), with a 20 s budget, cached per design.

*Layout.* A 940 × 1000 SVG viewBox.

| View | Cell (x, y, w × h) |
|---|---|
| Iso (large, left) | 76, 96, 520 × 470 |
| Top (third angle, above front) | 620, 90, 140 × 200 |
| Front | 620, 330, 140 × 200 |
| Right (right of front) | 790, 330, 140 × 200 |

The empty top-right cell carries the note `THIRD ANGLE / TOP ABOVE FRONT / RIGHT OF FRONT / HLR · OCP`.

*View bases.*

| View | Looking direction | Axes | Caption |
|---|---|---|---|
| Front | +Y | X horizontal, Z vertical | `FRONT · LOOKING +Y` |
| Top | −Z | X/Y | `TOP · LOOKING −Z` |
| Right | −X | Y/Z | `RIGHT · LOOKING −X` |
| Iso | from (+X −Y +Z) | u = (x + y)/√2, v = (−x + y + 2z)/√6 | `ISO · FROM (+X −Y +Z)` |

*Strokes.* All use `vector-effect: non-scaling-stroke`.

| Line | Style |
|---|---|
| Visible | ink 1.2 px, round caps |
| Hidden | construction 0.9 px, dash `5 3`, 80 % |
| Section trace | redline 1.1 px, dash `7 4`, 95 %, with `A` flags at the ends |
| View frames | hairline 0.5 px, dash `2 4`, 70 % |
| Dimensions | redline 0.9 px; text redline-ink mono 9 px / 600 |

*Callouts.* Each orthographic view carries the two measured envelope dimensions it spans. The iso view
carries `MEASURED ENVELOPE · X … · Y … · Z … mm`. All values come only from the provider's measured
bounds; a provider that reports no bounds gets no callouts.

*Heading block.*
- `HLR · <label>`
- `id8 · N PTS · 2B VISIBLE / 2H HIDDEN` (plus `· TRUNCATED` when it applies)
- The Prussian provenance line `view: OpenCascade import (view-only) of the <provider> STEP`
- The cut note

Below a drawing-container width of 760 px, drop the meta, provenance and legend lines.

*Controls.* `−`, a zoom percentage, `+` and `RESET`. Zoom range 0.5–8. The wheel zooms 1.2× per notch
around the pointer; the buttons zoom 1.25×; drag pans. Footnote:
`HLR VECTOR · MEASURED ENVELOPE IN MM · NO SCALE CLAIM`.

*States.* Loading; error with the backend message and `Retry drawing`; and per-view
`TOP VIEW NOT RETURNED` or no polylines.

*Mounting.* No WebGL canvas is mounted while the HLR sheet shows.

**3D Clay, or 2D Pencil with no design: the viewport.** Exactly one WebGL canvas.

| Setting | Pencil | Clay |
|---|---|---|
| Faces | `--drafting-pencil-*`, Lambert | `--drafting-clay-*`, roughness 1, metalness 0 |
| Field of view | 24° (an orthographic feel; it is still perspective, so say so) | 38° |

- Lighting: ambient 0.85, hemisphere 0.25, key 0.35, fill 0.18.
- Grid: 1000 mm with 50 divisions.
- Axes: X solid ink, Y and Z dashed construction, with an axis triad and labelled centre lines when
  Axes is on.
- Dimensions are redline, with HTML overlay labels. The section cut is a redline dashed plane.
- Camera: starts at (220, 180, 260) looking at the origin, distance 1–10,000, damping off. Re-frame
  only when the bounds change, on the first mesh, or on Reset.
- Keys when focused: arrows orbit 15°; `+`/`=` zooms 0.8×; `-`/`_` zooms 1.25×; `0` resets. The canvas
  has a visible inset focus ring and announces its keys in its accessible name.
- The design mesh is the backend's `design.view`, the OpenCascade import of the provider's STEP and
  never a re-compile.

**Geometry conventions.** Millimetres, right-handed, +Y up, origin at the solid centre. Cylinder axis
along Z; sphere poles on Z.

### 4.7 Details panel

Three tabs, one visible at a time, with arrow/Home/End navigation **(new: the original lacked
arrow keys here)**. Close with `✕`, or with Escape while focus is inside.

**Properties.**
- **Active geometry card:** kind code (`box`, `cylinder`, `sphere`, `design`) with rows `DIMS`,
  `ENVELOPE`, `VOLUME`, `SURFACE AREA` and `SOURCE`.
  - With a design: the provider's measurements, source `measured by <provider> <version>`, and `—`
    for anything missing.
  - Without a design: closed-form values, source `nominal estimate (closed-form)`.
- **Primitive inspector** (only while no design is active):
  - `Box | Cylinder | Sphere` segmented control.
  - **Surface material** `Default | Matte | Wireframe` (compact form `DEF / MAT / WIRE`). It writes the
    single `viewport.material` field.
  - Parameters, each as a Vernier slider:

    | Parameter | Range |
    |---|---|
    | Dimensions | 0.1–2000 mm, step 0.5 |
    | Box subdivisions | 1–64 |
    | Cylinder radial segments | 6–256 |
    | Cylinder height segments | 1–64 |
    | Sphere rings | 3–96 |
    | Sphere sectors | 4–128 |

    Integer fields snap to integers. Validation messages: finite, > 0, integer, ≥ min, ≤ max.
  - Estimates card (`2px double` ink): `OpenCascade estimate (nominal)` with Volume, Surface area,
    Bounding envelope and Envelope volume, plus a Newsreader italic disclaimer that this is not a
    certified FEA result.
  - A bounds card with a drift note when the server bounds differ from the local bounds by more than
    0.01 mm.
  - Preview data comes from `POST /preview`: render locally at once, debounce the server call 220 ms,
    abort the previous request, ignore out-of-order replies, keep the last good mesh on refusal, and
    show the refusal verbatim.
- **Vernier slider:**
  - A 22 px rail with ticks every step (every fifth one major), a 1 px track and an inverted 8 × 10 px
    ink triangle thumb.
  - Header: label, `−`/`+` 18 px steppers and a 46 px numeric input. Footer:
    `MIN … STEP … MAX …`.
  - Keys: arrows ±1 step, PageUp/PageDown ±10, Home/End to the bounds.
  - Uses `role="slider"` with full ARIA values.

**Views (AuxView).** Three tabs: `Section A-A`, `Ortho 3-View`, `Tolerance`. Each has a redline header
note (`CUT: 45° ANSI`, `PROJ: 3RD ANGLE`, `SOURCE: DECLARED`).

- **Section** (`GET /design/{id}/section?plane=&offset=`):
  - plane buttons `XY` / `XZ` / `YZ`
  - a 300 × 190 SVG: even-odd filled loops with a 45° hatch (7 px pitch, 0.8 px lines) and a 1.2 px ink
    boundary
  - the area labelled `KERNEL AREA` (exact) or `POLYLINE AREA`, plus offset, outer/inner loop counts
    and truncation
  - explicit states: loading, error + `Retry`, no loops
  - design default **XZ at y = 4.00 mm**; XY and YZ use the backend mid-plane (offset `null`, shown
    resolved, with the word `mid-plane`)
  - primitive default: XY at the Z mid-plane
- One shared cut state drives the sheet note, the HLR trace, this view and the clay plane.
- **Ortho:** third-angle HLR views in 300 × 180 with faint centre lines and a truncation note. Without
  a design, show primitive silhouettes from the bounds, or an honest empty state.
- **Tolerance:**
  - With a design: `declared — not analysed`, the measured-by line, the declared tolerance strings
    and the declared material, plus: "The backend reports declared limits only. Kala Studio computes
    no fits, GD&T, or tolerance stacks."
  - Without a design: `Tolerance values —`, `Fit class —`, `Source Not provided`.

**Activity (ledger).**
- Header `AGENT & KERNEL JOURNAL`, with a stamp: `HASH-CHAIN OK` (stamp green), `CHAIN BROKEN @ n`
  (redline) or `SESSION LOG`.
- Toolbar: a `NEWEST FIRST` toggle and `N rows`.
- Table:
  - columns `SEQ | UTC | TYPE | MESSAGE | DIGEST | CHAIN`, widths 28 / 52 / 34 / flex / 80 / 42 px
  - a sticky header and dotted 0.5 px row rules
  - messages are one ellipsized line with the full text in the tooltip
  - digests show the first 8 characters + `…` and a 16 × 16 copy button
- Below 1400 px, drop the UTC and CHAIN columns but keep their values in the row tooltip. Never scroll
  horizontally.
- Local rows: SEQ `—`, CHAIN `local`, and types `[PREVIEW] [CHAT] [TOOL] [EXPORT] [BRIDGE] [SYSTEM]`.
- Chain cell values: `ok`, `broken`, `local` or `—`.
- A poll failure shows "Journal poll failed: … — the ledger below may be stale." It never lights a
  stamp.
- A jump-to-latest pill appears when scrolled away. Announcements are throttled to 500 ms.
- Bounds: 500 local rows.
- Data: `GET /journal?after=&limit=200` and `GET /journal/verify` (cadence in §5.8).

### 4.8 Settings dialog (860 × 600)

Opened by the gear, Ctrl/Cmd+, or the status-bar connection link.
- Layout: a left nav (210 px) with four numbered sections; at ≤ 900 px the nav becomes a horizontal
  strip.
- Nav items: mono 11 px uppercase; the active item has a Prussian border and text.
- The close button reads `Close [Esc]`. Focus is trapped.

| # | Section | Options |
|---|---|---|
| 01 | **Workspace** | Theme `Vellum` / `Slate`, persisted as `kala-studio.theme` and applied before first paint, so there is no flash of the wrong paper. **(new)** Motion `Follow system` / `Reduced` / `Full`, persisted as `kala-studio.motion`; see §3.3. |
| 02 | **Models & keys** | Honesty note: keys go once to the local backend, are stored server-side, and are never echoed or put in localStorage. Provider list with badges and notes. API-key forms for `openai` and `openrouter` only: a password input, `Save key`, and `Clear key` (only when a stored key exists). Environment keys carry a note that they cannot be removed here. CLIs explain that they use the session already signed in on the machine and that Kala never sees that credential. Data: `GET /settings`; `POST /settings {provider, api_key \| null}`. |
| 03 | **CAD** | The integration registry from `GET /integrations` (name, badge `Neutral file` / `Native API unavailable` / `Not configured`, capabilities, notes), plus the live CAD providers from `GET /providers/cad` (Available/Unavailable, version, reason). The first visit runs the probe if no result exists yet. |
| 04 | **Connection** | Facts: Status, Origin, Mode, Backend version, Health, STEP export, Token ("In memory only (not displayed)"). A `Reconnect` button. Notes on how the token reached this window. |

### 4.9 Measure

1. Arm Measure from the tool rail. The sheet note reads `MEASURE · PICK POINT 1 ON THE MESH`.
2. The first raycast hit sets point 1; the note then asks for point 2.
3. The second hit completes the measurement, for example `MEASURE · 20.10 mm`.

- A third pick starts a new measurement.
- Escape, or clicking the tool again, clears it.
- A drag over 4 px counts as an orbit and is ignored. A miss changes nothing.
- The measured line and its label are redline and follow the camera.

### 4.10 Export dialog (620 wide)

Opened from the top-bar `Export`. The title is Newsreader `Export`.

**With an active design (primary).**
- `ACTIVE DESIGN` + id8, the label and the measured-by line.
- Artefact chips (script / STEP / native, for example FCStd), each with the first 8 characters of its
  digest and a `download` button when servable (`GET /design/{id}/artifact/{script|step|fcstd|stl}`).
- Format select `STEP` / `STL`, then `Export design STEP`, which calls
  `POST /export {design_id, format}`.
- A receipt: filename, byte count, and the full SHA-256 from `x-studio-digest` with copy. It is
  72 px tall and scrolls.
- The primitive export sits behind a `+ Export the primitive instead` disclosure.

**Without a design.** The primitive export shows directly.
- Target select: `Direct export (no handoff)` plus the registered CAD integrations, with their status.
- Format select `STL` / `STEP`. An option is disabled when the target lacks that capability.
- Warnings:
  - `native_api_unavailable` still exports a neutral file and says it will not launch the tool.
  - `not_configured` disables that target.
- Button label `Download STEP` or `Download STL`.
- Calls: `POST /export {kind, parameters, format}`, or `POST /handoff {integration_id, kind,
  parameters, format}`.
- Receipt: `Saved <filename> · N bytes`.

**Downloads.** Every download goes through one transient anchor: an object URL, a safe basename from
`content-disposition`, `rel="noopener"`, then revoke. Failures show verbatim (`code: message`) and
are never dressed as success.

### 4.11 Edit turns (new: backend-ready, never exposed before)

The backend revises a stored design when a turn carries `base_design_id` and an optional `focus`, and
it returns a **new** design without mutating the base (ADR-0012).

**Add.**
- A `Revise` action on the design card and on the active sheet tab.
- It sets a visible chip above the composer, `Revising <label> · <id8>` with `×` to clear, and an
  optional focus field: at most 1,024 characters, with no control characters except newline.
- The next turn sends those fields. The backend refuses a `base_design_id` it does not hold, so show
  that refusal verbatim. That happens, for example, after the design was evicted or the backend was
  restarted.

**Never** present a normal turn as an edit.

### 4.12 Shared pieces and accessibility

**Copy button.** A 16 × 16 button with a 0.5 px hairline on the sheet, holding a 10 × 10 copy glyph.
Hover turns the border ink. Success shows a stamp-coloured ✓ and failure shows a redline ✗, each with
its word in the accessible name. It reverts after 1.5 s. The digest chips, the export receipt and the
ledger use it.

**Accessibility essentials.**
- Use `html lang="en"`.
- Dialogs use `role="dialog"` + `aria-modal="true"` and are labelled by their title. Focus is trapped
  and returns to the trigger on close.
- Tabs use `role="tablist"` / `tab` / `aria-selected` / `aria-controls`, with arrow, Home and End keys.
- The provider list and the model combobox use `aria-activedescendant`. CAD targets and segmented
  controls are radiogroups.
- Live regions:
  - the thread is `role="log"`, polite
  - the pending status is announced once, and the clock is `aria-hidden`
  - errors are `role="alert"`
  - the status readout is polite
  - ledger announcements are throttled to 500 ms
- SVG drawings carry descriptive `aria-label`s, and decorative furniture is `aria-hidden`.
- Animations never hide content from assistive technology. Content is in the DOM and announced at the
  start of its transition.

### 4.13 Keyboard map

| Keys | Effect |
|---|---|
| Ctrl/Cmd + B | Toggle the drawing panel (ignored while typing) |
| Ctrl/Cmd + , | Open Settings (ignored while typing) |
| Enter / Shift+Enter | Send / newline in the composer |
| Escape | Close in this order: the open popover, then the modal, then Details, then measure |
| Arrows / `+` `=` / `-` `_` / `0` | Viewport orbit 15° / zoom in / zoom out / reset |
| Wheel / drag | HLR zoom around the pointer / pan |
| Arrows, Home/End, Enter/Space | Listboxes, tabs, Settings nav, radiogroups |
| Arrows, PageUp/PageDown, Home/End | Vernier sliders |

---

## 5. Backend connection

The backend is the Rust binary **`kala-studio`** (crate `backend/crates/kala-studio`). It owns the HTTP
boundary, the settings and token stores, the chat providers, and the geometry, via the real
OpenCascade and the supervised geometry worker. All API routes live under **`/api/studio`**.

### 5.1 Starting it

```
kala-studio --host 127.0.0.1 --port 8765 [--data-dir <dir>]
```

| Setting | Detail |
|---|---|
| `--host` | Loopback only: `127.0.0.1` (default), `::1` or `localhost`; anything else is refused |
| `--port` | 1–65535, default **8765**; read from argv only, not from an environment variable |
| Data directory | `--data-dir`, else `KALA_STUDIO_DATA_DIR`, else `KALA_AGENT_DATA_DIR` (+ `/studio`), else the platform default, else a temp fallback; created owner-only |
| STEP import ceiling | `KALA_STEP_IMPORT_MAX_BYTES`, default 64 MiB (only for `/import`) |

### 5.2 The token

- **Per launch.** If `KALA_STUDIO_TOKEN` is set in the backend's environment, that value is the token.
  Otherwise the backend mints a fresh one on every start and writes it to `<data-dir>/studio-token`
  (owner-only, `0600` on Unix, an owner/SYSTEM/Admins DACL on Windows).
- **Getting it into the UI.**
  - A desktop shell should mint the token itself and pass it to the backend as `KALA_STUDIO_TOKEN`
    (never in argv, never in a log line), then hand it to the renderer through a narrow bridge. The
    original exposed `window.kalaStudio.getConnection() → { baseUrl, token }`.
  - In a plain browser, the user pastes the token.
- **Rules.** Keep the token in memory only. Send `Authorization: Bearer <token>`. It must be 16–128
  characters.
- **Known issue (security audit, 2026-11-03).** A second `kala-studio` started on the same data dir
  and port overwrites the token file before its bind fails. A shell that reads the token file should
  prefer passing `KALA_STUDIO_TOKEN` explicitly.

### 5.3 The front-door rules (enforced in this order)

1. **Host.** Exactly one `Host` header, and it must be a loopback authority. Otherwise:
   `421 invalid_host`.
2. **Body size.** At most 262,144 bytes (256 KiB) per request (the `/import` limit is separate).
   Otherwise: `413`.
3. **Origin.** If an `Origin` header is present, there must be exactly one, and it must equal
   `http://<Host>` exactly: same scheme, host and port. Otherwise:
   `403 cross_origin_denied — "the studio serves no cross-origin client"`. **The server sends no CORS
   headers, by design.**
4. **Bearer on every mutating method** (POST, PUT, PATCH, DELETE). Otherwise: `401 unauthorized` with
   a `Bearer` challenge.
5. **Route-level bearer on these GETs:** `/journal`, `/journal/verify`, `/design/{id}/drawing`,
   `/design/{id}/section`, `/design/{id}/artifact/{kind}`, `/providers/cad` and
   `/providers/{id}/models`. The public GETs `/health`, `/integrations`, `/providers` and `/settings`
   need none. Sending the header anyway is harmless.
6. **Router.** An unknown path returns `404 not_found`.

**Response security headers.**

```
content-security-policy: default-src 'self'; script-src 'self'; connect-src 'self';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self';
  object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
referrer-policy: no-referrer
x-content-type-options: nosniff
x-frame-options: DENY
cross-origin-opener-policy: same-origin
```

Consequences for the frontend:

- **Fonts** must ship as same-origin files. `font-src 'self'` means no `data:` fonts, so turn off
  bundler inlining for font files.
- **No inline scripts** and no `eval`.
- **Web Workers.** The response CSP has no `worker-src`, so workers fall back to `default-src 'self'`.
  Load workers from same-origin files, not `blob:` URLs.
- **Requests.** Send `cache: 'no-store'`, `referrerPolicy: 'no-referrer'`, `redirect: 'error'`, and no
  cookies or credentials.

### 5.4 Where the UI may be served from

Because of rule 3, a page on any other origin is refused the moment it POSTs. Examples: a Vite dev
server on `:5173`, `file://`, or a Tauri `tauri://` origin. Pick one of these setups:

| Option | How | Notes |
|---|---|---|
| **A. Same origin (recommended; how the original worked)** | The backend serves the built bundle from the same loopback origin as the API. | The static-file serving was **removed on 2026-11-03** together with the old UI (§5.9). Re-adding it is the first backend task of the rebuild. |
| B. Desktop shell, renderer on the backend origin | Electron (or similar) spawns `kala-studio`, then loads `http://127.0.0.1:<port>/`. This is option A inside a window. | Lock it down: `contextIsolation`, `sandbox`, no `nodeIntegration`, deny navigation off-origin, deny `window.open`/`<webview>`/permissions. Bridge only `{ baseUrl, token }`, validating sender and frame. |
| C. Shell with a main-process proxy | The renderer runs on a custom scheme; the shell's main process forwards `/api/studio/*` to the backend without an `Origin` header (or with `Origin` = the backend origin). | Keep the token in the main process if possible. |
| D. Development dev server | The dev server proxies `/api` to the backend and **rewrites or strips the `Origin` header**. A plain `changeOrigin: true` only rewrites `Host`, so the request still fails rule 3. | Development only. Never ship a proxy that strips `Origin` for arbitrary pages. |

Whichever you choose, a re-added static server must:

- serve GET/HEAD for non-`/api` paths only, **after** the Host, Origin and token guards
- serve from the raw path, with traversal and symlink-escape protection
- fall back to `index.html` for SPA routes
- keep the same security headers

### 5.5 Request conventions

- Resolve every path against the connection base URL, and accept only loopback origins.
- Send JSON bodies as `content-type: application/json`. A `204` is an empty success.
- **Errors** are JSON `{ code, message, details: string[] }`. Show `code: message`, with details joined
  by ` · `. Add `(401/403)` for auth errors and name the failing path for network errors.
- **Cancellation.** Every call takes an `AbortSignal`. Compose the caller's signal with the client
  deadline so an expired budget reports as **timeout** and a user abort reports as **cancelled**.
- **Validate before sending:**

| Value | Rule |
|---|---|
| Design id | 64 lowercase hex |
| Section plane | `XY` / `XZ` / `YZ` |
| Section offset | finite, within ±10,000 mm |
| Views | `front` / `top` / `right` / `iso` |
| Artifact kind | `script` / `step` / `fcstd` / `stl` |
| Export format | `step` / `stl` |
| Journal `after` | integer ≥ 0 |
| Journal `limit` | 1–500 |
| Chat provider id, CAD provider id | closed sets |

- **Validate responses before use.** Refuse malformed designs, drawings, sections, journals and
  catalogs rather than half-rendering them.

### 5.6 Endpoints

All paths are under `/api/studio`. "Bearer" means `Authorization: Bearer <token>` is required.

| Method | Path | Bearer | Request | Response |
|---|---|---|---|---|
| GET | `/health` | no | — | `{ status, service, version, offline, design_turn_budget_seconds?, step_available, design_available?, integrations[], providers[] }` |
| GET | `/integrations` | no | — | `{ integrations: IntegrationRecord[] }` |
| GET | `/providers` | no | — | `{ providers: ProviderRecord[] }` |
| GET | `/providers/{id}/models?allow_remote=true\|false` | yes | the consent flag is the user's tick | `{ provider, source, fetched_at?, models[], error? }` |
| GET | `/providers/cad` | yes | — (live probe) | `{ providers: CadProviderRecord[] }` |
| GET | `/settings` | no | — | `{ credentials[], providers[], offline }` (never contains a key) |
| POST | `/settings` | yes | `{ provider: "openai"\|"openrouter", api_key: string\|null }` | the same settings shape |
| POST | `/chat` | yes | `{ provider, model, prompt, allow_remote, cad_provider?, base_design_id?, focus? }` | `{ text, provider, model, offline, design? }` |
| POST | `/preview` | yes | `{ kind: "box"\|"cylinder"\|"sphere", parameters }` | `{ positions[], normals[], indices[], bounds, engine, warnings[] }` |
| POST | `/design` | yes | `DesignIntent` (exactly one of `template` / `script`; optional `material`, `tolerances`, `label`) + required `provider` (`opencascade`\|`freecad`\|`solidedge`) | `DesignResult` |
| GET | `/design/{id}/drawing?views=front,top,right,iso` | yes | empty `views` means all | drawing response |
| GET | `/design/{id}/section?plane=XZ&offset=4` | yes | omit `offset` for the mid-plane | section response |
| GET | `/design/{id}/artifact/{kind}` | yes | `kind` ∈ `script`, `step`, `fcstd`, `stl` | file bytes |
| GET | `/journal?after=<seq>&limit=<1..500>` | yes | — | `{ events[], next_after, has_more, limit }` |
| GET | `/journal/verify` | yes | — | `{ ok, event_count, head_digest, first_bad_sequence }` |
| POST | `/export` | yes | design `{ design_id, format }` or primitive `{ kind, parameters, format }` | file bytes |
| POST | `/handoff` | yes | `{ integration_id, kind, parameters, format }` | file bytes |
| POST | `/import` | yes | view-only STEP import (own body ceiling, `KALA_STEP_IMPORT_MAX_BYTES`) | not used by the original UI; leave it out unless a feature needs it |

The original UI never sent `base_design_id` or `focus`. They are listed because §4.11 adds them.

**Native and proxied routes.** `/health`, `/integrations`, `/providers*`, `/settings` and `/chat` are
handled natively in Rust. The geometry routes (`/preview`, `/export`, `/handoff`, `/design*`,
`/journal*`, `/providers/cad`, `/import`) are proxied to the supervised geometry worker. If that worker
is down, those routes answer **503** while chat keeps working. Show that state honestly, for example
"Geometry worker unavailable", and keep chat usable.

### 5.7 Key payload shapes

**`DesignResult`.**

| Field | Contents |
|---|---|
| `design_id` | 64 hex |
| `label`, `provider`, `provider_version`, `measured_by` | strings |
| `measured` | `volume_mm3`, `surface_area_mm2`, `centroid_mm`, `bounds`, `size_mm`, `valid`, `solid_count`, `mass_g?` |
| `checks[]` | `id`, `label`, `expected`, `measured`, `tolerance`, `unit`, `passed`, `status` ∈ `passed`/`failed`/`not_reported` |
| `verified` | boolean |
| `view` | `positions`, `normals`, `indices`, vertex/triangle counts, `deflection`, `engine`, `bounds`, `solids`, `warnings` |
| `artifacts` | `script_sha256`, `step_sha256`, `native_sha256`, `native_kind` |
| other fields | `journal_head`, `material`, `tolerances`, `declared_envelope`, `cached`, `warnings`, `component_count`, `fused` |

**Drawing response.** `{ design_id, views: [{ name, visible[], hidden[], truncated, point_count,
polyline_count }], chord_tolerance_mm, max_points, point_count }`. Each polyline is
`{ points: [u, v][], closed, point_count }`, in view-plane millimetres.

**Section response.** `{ design_id, plane, offset_mm, loops: [{ points, area_mm2, area_exact, outer,
bounds, centroid, point_count }], area_mm2, area_exact, chord_tolerance_mm, truncated,
outer_loop_count, inner_loop_count, point_count }`.

**Journal event.** `{ sequence, event_type, aggregate_id, payload, digest, occurred_at,
previous_event_digest, event_digest }`.

**File responses** (export, handoff, artifact). The body is the file. Read these headers:

| Header | Meaning |
|---|---|
| `content-disposition` | the filename; reduce it to a basename and strip control characters and quotes |
| `x-studio-digest` | SHA-256 of the bytes |
| `x-studio-design-id` | the design id |
| `x-studio-artifact-kind` | the artifact kind |
| `x-studio-handoff` | the integration id |

- Fallback filename: `kala-studio-<id8>.<ext>`.
- Extensions: script `json`, step `step`, stl `stl`, native `FCStd`.

**Design limits** (the backend enforces them; surface its refusal verbatim): at most **64 components**
and **500 construction steps** in total per design.

### 5.8 Budgets and polling

| Operation | Client budget |
|---|---|
| Boot registries | 5 s each, in parallel |
| Preview | 8 s, after a 220 ms debounce |
| Model catalog | 20 s |
| Design compile (`POST /design`) | 60 s |
| Drawing / section read | 20 s |
| Export / artifact | 60 s |
| Journal page / verify | 10 s |
| Chat turn | `design_turn_budget_seconds` + 5 min (fallback 70 min when absent) |

**Journal polling.**
- Poll only when `/health` reports `design_available === true`.
- Cadence: every **1 s** while a chat or design request is in flight, **5 s** when idle, and paused
  while the document is hidden.
- Failure backoff: 1, 2, 4, 8, 16, 30, 30… s.
- Drain up to 20 pages back to back.
- Verify the chain after every new design and every 30 s when idle. A new design wakes the poller
  immediately.

**Compatibility.**
- If `design_available` is absent, treat the backend as older: no polling, and one note.
- If `design_turn_budget_seconds` is absent, use the 70-minute fallback.
- `step_available` drives the Connection facts.

### 5.9 Backend pieces removed with the old UI (2026-11-03)

These were part of how the original UI was delivered and connected. They were removed with it, so the
rebuild must restore or replace each one.

| Removed | What it did | What the new UI needs instead |
|---|---|---|
| Static-file serving in `kala-studio` (`static_files.rs`, the `--static-dist` flag, the `KALA_STUDIO_DIST` env var, the walk up to `studio/dist`, the `index.html` SPA fallback) and its Python twin (`StaticFileMiddleware`, `src/kala_agent/studio/static.py`) | Served the built UI from the same origin as the API | Option A in §5.4: re-add a static root that honours the same guards and headers |
| The Electron shell (`studio/electron/*`) | Picked a free port; minted a 24-byte base64url token; spawned `kala-studio --host 127.0.0.1 --port <p>` with `KALA_STUDIO_TOKEN`; waited for `/health`; loaded the UI from the backend origin; exposed `getConnection()`; denied navigation, popups and permissions; kept a rotating backend log (5 × 1 MiB) with the token scrubbed; showed a startup-failure dialog; stopped the backend on quit | A desktop shell with the same duties (option B or C), or document the browser path (paste the token) |
| Launch nonce (`KALA_STUDIO_LAUNCH_NONCE`, header `x-kala-launch-nonce`) | Let the shell check that the process answering `/health` was its own child. The Python reference server echoed it; the Rust server never did. | Removed from both. If the new shell wants that guarantee, add the echo to the Rust `/health` |
| Desktop packaging (`packaging/`: Linux AppImage, Windows NSIS, PyInstaller spec, smoke tests), the `studio-release.yml` CI workflow, and the Python `kala-studio` console script and `[studio]` extra (`[serve]` still provides uvicorn) | Bundled the binary, the OpenCascade shared-library closure and the FreeCAD adapter | New packaging and CI for whichever shell you choose |
| The browser fallback build | The same bundle served from the backend, with manual token entry | Comes back with option A |

Before implementing, read the current request pipeline in `backend/crates/kala-studio/src/server.rs`.
The 2026-11-03 UI-removal commit records exactly what was taken out.

---

## 6. Recommended stack and structure (a recommendation, not a requirement)

The original used **React + TypeScript + Vite**, **Three.js** for the one WebGL viewport, plain CSS
with custom-property tokens (no CSS framework), `@fontsource` variable fonts, Vitest for tests and
**Electron** for the desktop shell. That stack fits the requirements above. Motion needs no animation
library: CSS transitions plus the Web Animations API (`element.animate`) for FLIP and sequences, and
the View Transitions API for the theme swap.

Suggested layout:

```
ui/
  index.html
  src/
    main.tsx  App.tsx
    styles/      tokens.css (colour, type, space, motion)  base.css  + one file per area
    motion/      tokens.ts  flip.ts  sequence.ts (signature sequence)  reduced.ts
    api/         client.ts (fetch, deadlines, errors)  validators.ts  connection.ts
    state/       store.ts  designs.ts (16-entry LRU)  journal.ts  journalPoller.ts  preview.ts
    components/  shell/  chat/  composer/  drawing/  details/  settings/  export/  shared/
    viewer/      hlr.ts  HlrSheet.tsx  SceneCanvas.tsx  measure.ts  raycast.ts  keys.ts
  shell/         (desktop main process + preload bridge, if a shell is used)
  test/
```

---

## 7. Acceptance checklist

**DNA fidelity**
- [ ] Every colour in the UI comes from the tokens in §2.2, in both themes, and no other colours are
  used.
- [ ] Small text meets WCAG AA on every surface in both themes.
- [ ] Fonts are local, and every font size is one of the seven tokens (none below 9 px).
- [ ] There are no shadows, gradients or non-zero radius (except status dots and the app icon).
- [ ] The layout matches §2.6 at 1440 × 900, 1280 × 820 and 960 × 640, with every breakpoint, and the
  document never scrolls.

**Chat-first behaviour**
- [ ] First run shows only the centred stage: label, composer, two chips and four starter tabs.
- [ ] With the drawing closed, no sheet and no canvas are mounted. A new design opens the panel.
- [ ] Starter tabs never send. The CAD target starts unset and is never persisted. Remote consent is
  required and is cleared when the provider changes.

**Every option present**
- [ ] Every component in §4 exists with every listed option, state and message.
- [ ] Measure works on any face mesh and is disabled only on the HLR sheet.
- [ ] Details tabs support arrow keys.
- [ ] Edit turns (§4.11) send `base_design_id` / `focus` and return a new design.

**Backend wiring**
- [ ] Every endpoint in §5.6 is wired with its budget (§5.8) and validation (§5.5).
- [ ] The UI is served same-origin (or through option B/C/D) and passes the Host and Origin guards.
- [ ] The token is only in memory, sent only as a bearer header, and absent from localStorage, logs,
  the DOM and URLs.
- [ ] Errors show `code: message · details`. Timeout and cancellation are distinct. The 503 worker-down
  state is shown honestly.
- [ ] Journal polling follows §5.8, and the chain stamp lights only on `ok: true`.

**Motion**
- [ ] All durations and easings come from the tokens in §3.2. Nothing overshoots, loops while idle,
  glows or uses parallax.
- [ ] The signature sequence (§3.5) plays once per design, finishes within 2.0 s, and any input skips
  it.
- [ ] Direct manipulation (drag, wheel, scrub, typing, list keys) is never delayed or smoothed.
- [ ] `prefers-reduced-motion` and the Motion setting remove every movement; only fades of ≤ 80 ms
  remain.
- [ ] No number is ever tweened, no progress is faked, no reply is typed out, and no shimmer is shown.
- [ ] Animations hold 60 fps on a 2,000-point drawing; larger drawings use the single-wipe fallback.

**Honesty**
- [ ] Missing values print `—`.
- [ ] `FIT` scale, `declared — not analysed` and `3RD ANGLE` appear wherever they apply.
- [ ] Every stamp is backed by a real backend field.

**Platforms**
- [ ] Works on Linux and Windows at 960 × 640 and up, keyboard-only, with visible focus everywhere.
