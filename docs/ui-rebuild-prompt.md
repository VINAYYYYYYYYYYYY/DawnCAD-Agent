# Dawn CAD: UI rebuild brief

**What this is.** A self-contained build prompt for a designer or a coding agent. It defines a new
desktop frontend for **Dawn CAD**, a local-first mechanical-design agent. The old frontend (a
drafting-sheet interface) was removed on 2026-11-03 and survives only as
[`docs/ui-design-dna.md`](ui-design-dna.md), an archival description. This brief keeps **one** thing
from that interface: its colour palette. Everything else — layout, typography, borders, motion and
screen structure — is a conventional, modern desktop AI-agent app.

**How to use it.** Paste the whole file as the prompt, or hand it over with the repository. Build
what §5–§9 describe, wire it exactly as §10 specifies, and close every item in §13. Where this file
and an older document disagree, this file wins. Where this file and the backend code disagree, the
code wins: re-read `backend/crates/dawn-cad-studio/src/` before changing a contract.

**Status.** Written 2026-11-03. Backend facts were checked against
`backend/crates/dawn-cad-studio/src/{server.rs,schemas.rs,chat_design.rs,settings.rs,geometry_backend.rs}`,
`src/dawn_cad_agent/studio/{server.py,session_journal.py,schemas.py}` and
`docs/adr/0012-edit-turns-and-usage.md` on that date. The palette is carried over unchanged from the
old UI's token tables.

**Companion documents.** `docs/ui-design-dna.md` is the feature archive: it lists every capability
the old app had. Use it as a feature checklist, never as a layout reference. ADR-0012 defines edit
turns and reported token usage. `docs/adr/0011-*` defines the explicit CAD-provider choice.

---

## 0. Role and goal

You are building the desktop application for **Dawn CAD**, a local-first, single-user,
chat-first mechanical-design agent. The user describes a part or a requirement in natural
language — "size an L-bracket for 200 N", "make a stepped shaft", "export this as STEP" — and the
agent either answers in prose or turns the request into a design intent. An **external CAD tool**
(OpenCascade, FreeCAD or Solid Edge) then builds, measures and exports the part. Dawn CAD never
pretends to have measured anything itself: it names the tool that measured the part, shows the
imported STEP as the 3D view, and prints an em dash for every value the backend did not report.

The app is a normal desktop agent: a left sidebar of conversations, a centre chat with a composer,
and a right panel that shows the 3D view, the 2D drawing, the section cut, the measurements, the
files and the revision history. Builds and logs are first-class screens, because this agent's work
is expensive and must be inspectable. Everything runs against a loopback HTTP backend on the user's
own machine. There is no account, no cloud sync and no telemetry.

The tone is calm, dense and precise. It should feel like a professional engineering tool that
happens to be a chat app — not a marketing site, not a dashboard of cards, not a terminal costume.

---

## 1. Functional must-haves

These are product and security rules, not style preferences. Break none of them.

1. **No fabricated values.** A value the backend did not report prints `—`. Never print `N/A`,
   `null`, `0`, an estimate or a placeholder number. Never invent a model name, a provider version,
   a checksum, a latency, a percentage or a "verified" state.
2. **Verified means verified.** The **Verified** badge appears only when `design.verified === true`.
   The **Chain OK** badge appears only when `GET /journal/verify` returned `ok: true`. A build
   summary is derived only from `design.checks[].status` (`passed`, `failed`, `not_reported`).
   `not_reported` is not a failure.
3. **Name the measurer.** Show `measured by <provider> <version>` from `design.measured_by` /
   `design.provider_version`. The 3D view is labelled as the **OpenCascade import of the provider's
   STEP**, never as "the model Dawn CAD built".
4. **Token in memory only.** The bearer token lives in a JS variable for the session. Never put it in
   `localStorage`, `sessionStorage`, IndexedDB, a cookie, the DOM, a URL, a log, a crash report, a
   screenshot or the chat. Send it only as `Authorization: Bearer <token>`.
5. **API keys go one way.** An API key is typed, POSTed once to `POST /settings`, and the input is
   cleared. The backend never returns a key, so the UI can never display one again. Show only
   status: configured or not, and where the credential comes from (`stored`, `environment`,
   `subscription`).
6. **Explicit consent before egress.** Every provider except `local` requires `allow_remote: true`.
   The UI sets that flag only from a consent control the user ticked for the selected provider.
   Changing the provider clears consent. Restarting the app clears consent.
7. **No silent CAD default.** The CAD target starts unset in every new session. The app never
   selects OpenCascade (or anything else) on the user's behalf. A design request with no target
   either asks the user to choose, or returns the backend's provider-choice message verbatim.
8. **Honest waiting.** The backend does not stream. While a turn runs, show a working indicator and
   the elapsed time; render the whole reply when it arrives. Never type it out, never fake a
   percentage, never animate a number toward a value. A Stop action stops *waiting*; say so if the
   backend may still finish the build.
9. **Private by construction.** Only loopback origins are accepted. No remote fonts, CDNs, images,
   analytics or update checks. Persist UI preferences, conversation metadata and message text
   locally; persist no secret anywhere.
10. **Accessible and keyboard-complete.** WCAG 2.2 AA contrast for all text in both themes, visible
    focus everywhere, no meaning conveyed by colour alone, full keyboard paths, reduced-motion
    support, correct roles and live regions.

---

## 2. Colour DNA

### 2.1 How the theme is applied

The palette is the only visual DNA carried over from the old UI. It is applied as CSS custom
properties on the root element, switched by `data-theme="light"` or `data-theme="dark"`. Theme
options are **Light**, **Dark** and **System** (default). `System` resolves
`prefers-color-scheme` and follows changes live. The resolved theme is written to `data-theme`
before first paint by a small same-origin script in `<head>` (the CSP forbids inline scripts), so
there is no flash of the wrong theme.

Only these colours may appear anywhere in the product: the core tokens, the drafting tokens, the
derived tints defined in §2.5, and transparent. Do not add a brand colour, a gradient stop, a chart
colour, a syntax-highlighting colour or a status colour outside this set.

### 2.2 Core tokens

| Token | Light (Vellum) | Dark (Slate) | Meaning |
|---|---|---|---|
| `--sheet` | `#F6F3EB` | `#0A0A0B` | main content surface; document paper; dialog surface |
| `--margin` | `#EFECE4` | `#121214` | app background behind panels; chat panel base; quiet bands |
| `--panel` | `#EFECE4` | `#121214` | sidebar, headers, toolbars, status bar |
| `--card` | `#FAF8F2` | `#161619` | raised surface: message bubbles, cards, inputs, popovers |
| `--ink` | `#23211E` | `#F5F5F7` | primary text, icons, strong borders, active fills |
| `--construction` | `#645F55` | `#8E8D94` | secondary text, quiet icons, hidden edges, ticks |
| `--hairline` | `#C8C2B6` | `#26262A` | 1 px borders, dividers, scrollbar thumb |
| `--grid-major` | `#DFDBD0` | `#232326` | 3D grid major line; chart grid |
| `--grid-minor` | `#EAE6DC` | `#1A1A1E` | 3D grid minor line; faint fills |
| `--redline` | `#C84B31` | `#DD5A3E` | dimensions, section line and plane, warning lines |
| `--redline-ink` | `#B8432B` | `#DD5A3E` | redline **text** (dimensions, cut notes, warnings) |
| `--prussian` | `#2B5B84` | `#9ECBFA` | accent: primary button, links, selection, focus, info |
| `--stamp` | `#2A6B4C` | `#10B981` | success, connected, verified, chain OK |
| `--boxwood` | `#E8E1CE` | `#1A1A1E` | code/log background, table stripes, slider rails |
| `--boxwood-border` | `#BDAF95` | `#323238` | code/log border, slider rail border |
| `--error` | `#BA1A1A` | `#FF8F8F` | genuine errors: failed validation, refused action, broken chain |
| `--backdrop` | `rgba(35,33,30,0.38)` | `rgba(0,0,0,0.64)` | modal backdrop; shadow colour |
| `--focus-ring` | `var(--prussian)` | `#9ECBFA` | focus outlines |

### 2.3 Drafting and 3D tokens

These are colour tokens with a fixed meaning in the drawing and 3D views. They are re-themed with
the rest.

| Token | Light (Vellum) | Dark (Slate) | Use |
|---|---|---|---|
| `--drafting-pencil-face` | `#F1EAD9` | `#1A1A1E` | 3D "Flat" render: lit face |
| `--drafting-pencil-shade` | `#E4DCC7` | `#232328` | 3D "Flat" render: shaded face |
| `--drafting-clay-face` | `#C98F6B` | `#7D4D36` | 3D "Clay" render: lit face |
| `--drafting-clay-shade` | `#A96B4B` | `#613A29` | 3D "Clay" render: shaded face |
| `--drafting-hatch` | `#23211E` | `#F5F5F7` | section hatch lines |

### 2.4 Contrast notes

Contrast is deliberate. Construction grey `#645F55` reaches 5.72:1 on the sheet, 5.37:1 on the panel
and 4.86:1 on the boxwood. Redline-ink `#B8432B` reaches 4.89:1 on the sheet. Keep the line red and
the text red as separate tokens, and never swap them. In dark mode both are `#DD5A3E`; check any new
pairing at 12 px or below before shipping it.

### 2.5 Role map for a normal agent UI

Every row resolves to a palette token. A tint is the named token at an opacity over the surface
under it; write it with `color-mix(in srgb, var(--token) N%, transparent)` and never with a new hex.

| Role | Light (Vellum) | Dark (Slate) |
|---|---|---|
| App background (behind all panels) | `--margin` | `--margin` |
| Sidebar surface | `--panel` | `--panel` |
| Main content surface | `--sheet` | `--sheet` |
| Card / message surface | `--card` | `--card` |
| Elevated surface (popover, menu, combobox) | `--card` + `--shadow-popover` + 1 px `--hairline` | same |
| Dialog surface | `--sheet` + `--shadow-modal` + 1 px `--hairline` | same |
| Border, quiet | `--hairline` | `--hairline` |
| Border, strong (input hover, focused card) | `--construction` at 60 % | `--construction` at 60 % |
| Divider | `--hairline` | `--hairline` |
| Text primary | `--ink` | `--ink` |
| Text secondary | `--construction` | `--construction` |
| Text muted (timestamps, hints) | `--construction` at 90 % | `--construction` at 90 % |
| Text on accent | `--sheet` | `--sheet` |
| Accent / primary button | `--prussian`; hover 90 %; pressed 82 % | same |
| Accent text / link | `--prussian`; hover underline | same |
| Focus ring | `--focus-ring`, 2 px, 2 px offset | same |
| Text selection | `--prussian` at 22 %, text `--ink` | same |
| Selected row / active nav | `--prussian` at 10 % + 2 px left bar `--prussian` | same |
| Hover row | `--ink` at 4 % | `--ink` at 6 % |
| Success | `--stamp`; tint 10 % | same |
| Warning | text `--redline-ink`; border `--redline` at 40 %; tint 8 % | same |
| Danger / error | `--error`; border `--error` at 45 %; tint 8 % | same |
| Info | `--prussian`; tint 8 % | same |
| Code / log background | `--boxwood`; border `--boxwood-border`; text `--ink` | same |
| Table header / stripe | `--panel` / `--boxwood` at 40 % | same |
| Disabled | text `--construction` at 45 %; surface `--margin`; border `--hairline` | same |
| Backdrop / overlay | `--backdrop` | `--backdrop` |
| Scrollbar thumb | `--hairline`; hover `--construction` | same |
| 3D clay | `--drafting-clay-face` / `--drafting-clay-shade` | same |
| 3D flat | `--drafting-pencil-face` / `--drafting-pencil-shade` | same |
| HLR visible edge | `--ink` | `--ink` |
| HLR hidden edge | `--construction` at 80 % | `--construction` at 80 % |
| Dimension / section / measure | `--redline` (text `--redline-ink`) | same |
| Section hatch | `--drafting-hatch` | `--drafting-hatch` |
| 3D grid | `--grid-major` / `--grid-minor` | same |
| Success / warning / danger chart series | `--stamp` / `--redline` / `--error` | same |
| Neutral chart series | `--prussian` / `--construction` / `--boxwood-border` | same |

**Rules.**

- Never colour a whole panel with an accent. Accent fills are for primary buttons, active tabs and
  selection, and they stay small.
- Never use `--error` for a warning or a refusal that is not an error. Use the redline tokens.
- Never use colour alone to carry a state: pair it with a word, an icon or a shape.
- Opacity is for lines, fills and disabled controls, not for readable text. Text tokens are used at
  90 % or more; a lower opacity is reserved for disabled text, which is exempt from contrast rules.
- No decorative gradients, no neon, no coloured glow. Shadows use `--backdrop` only (see §3.5).
- Syntax highlighting in code/log blocks uses at most four tokens: `--ink` (default), `--prussian`
  (keys), `--stamp` (strings), `--construction` (punctuation). If that is not enough, do not
  highlight.
- The app icon uses `--prussian` and `--sheet` only.

---

## 3. Design system

### 3.1 Fonts

Bundle two variable families locally as `woff2` (for example through `@fontsource`). No remote font
request, no `data:` font (CSP `font-src 'self'`). Disable bundler asset inlining for fonts.

| Role | Family | Fallback stack |
|---|---|---|
| UI, prose, controls | **Inter** Variable | `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` |
| Code, logs, numbers, IDs | **IBM Plex Mono** | `ui-monospace, "Cascadia Mono", "SF Mono", monospace` |

- Base UI text is Inter 14 px / 20 px, weight 400. Headings are 600.
- All numerals that align in columns use IBM Plex Mono 12 px / 16 px with
  `font-variant-numeric: tabular-nums`. This includes sizes, volumes, counts, token counts,
  durations, versions, digests, sequences and byte counts.
- Prose line height is 1.55. UI line height is 1.4.
- Weights used: 400, 500, 600. Never 700+.
- No letter-spacing on prose. Small labels may use `0.01em`; nothing wider.
- Sentence case everywhere. No all-caps labels, no shouting. Product name: **Dawn CAD**.
- Minimum size 11 px. No text below 11 px, including badges.

### 3.2 Type scale

| Token | Size / line height | Weight | Use |
|---|---|---|---|
| `--text-2xs` | 11 / 14 | 500 | badges, table meta, status bar, timestamps |
| `--text-xs` | 12 / 16 | 400 | helper text, table cells, code/log body |
| `--text-sm` | 13 / 18 | 400–600 | controls, sidebar rows, composer chrome, buttons |
| `--text-base` | 14 / 22 | 400 | chat messages, settings prose |
| `--text-lg` | 16 / 24 | 600 | section titles, composer text |
| `--text-xl` | 20 / 28 | 600 | screen titles, dialog titles |
| `--text-2xl` | 24 / 32 | 600 | onboarding title, empty-state title |

Every font size in the product is one of these seven tokens. Define them once; do not write raw
`font-size` values in component files.

### 3.3 Spacing scale

`--space-0` 0, `--space-1` 2, `--space-2` 4, `--space-3` 6, `--space-4` 8, `--space-5` 12,
`--space-6` 16, `--space-7` 20, `--space-8` 24, `--space-9` 32, `--space-10` 40, `--space-11` 48,
`--space-12` 64 px.

- Default gap between related controls: 8 px. Between groups: 16 px. Between sections: 24–32 px.
- Panel padding: 16 px; dialog padding: 24 px; message column padding: 24 px horizontally.
- Table cell padding: 8 px 12 px; row height 40 px comfortable, 32 px compact.
- Never use arbitrary pixel gaps; pick the nearest token.

### 3.4 Radii

| Token | Value | Use |
|---|---|---|
| `--radius-xs` | 4 px | badges, tags, tiny chips |
| `--radius-sm` | 6 px | inputs, small buttons, list rows |
| `--radius-md` | 8 px | standard buttons, cards, message bubbles |
| `--radius-lg` | 12 px | panels, composer, large cards |
| `--radius-xl` | 16 px | dialogs, command palette |
| `--radius-full` | 999 px | avatars, status dots, pills |

Do not use zero radius as a style. Do not use a radius larger than 16 px except for pills.

### 3.5 Elevation

Shadows are colour-safe: they use only `--backdrop` (already translucent) and no new colour.

| Token | Value | Use |
|---|---|---|
| `--shadow-popover` | `0 4px 12px -4px var(--backdrop), 0 1px 2px var(--backdrop)` | menus, comboboxes, popovers |
| `--shadow-card` | `0 1px 2px var(--backdrop)` | raised cards, sticky composer |
| `--shadow-modal` | `0 24px 64px -16px var(--backdrop), 0 8px 24px -8px var(--backdrop)` | dialogs, palette |
| `--shadow-toast` | `0 8px 24px -8px var(--backdrop)` | toasts |

Cards at rest use a 1 px border and no shadow. Hover may add `--shadow-card`, never a lift larger
than 1 px. Do not stack a shadow on a shadow.

### 3.6 Icons and imagery

- Use one line-icon set, bundled locally: **Lucide** (ISC), imported per icon so only used glyphs
  ship. Never mix in a second set, an icon font or emoji as an icon.
- Sizes: 16 px in dense rows, 20 px default, 24 px in empty states and dialog headers.
- Stroke 1.5 px, round caps and joins, `fill: none; stroke: currentColor`.
- Icon-only buttons are 32 × 32 px with a 20 px glyph and a required `aria-label` plus tooltip.
- The app mark is a 28 × 28 rounded square (`--radius-sm`) filled `--prussian` with a `--sheet`
  "K" cut from it; it is decorative (`aria-hidden`), the wordmark carries the name.
- No illustrations, mascots, stock photos or decorative 3D art. The only imagery is the model the
  user asked for.
- The favicon/app icon is the mark at 512, 256 and 32 px.

### 3.7 Density

Two densities, persisted in preferences:

| Property | Comfortable (default) | Compact |
|---|---|---|
| List row height | 40 px | 32 px |
| Table row height | 40 px | 32 px |
| Message gap | 20 px | 12 px |
| Panel padding | 16 px | 12 px |
| Base font | `--text-base` | `--text-sm` |

Compact changes spacing only. It never hides information or shrinks text below 11 px.

### 3.8 Focus

- Focus ring: 2 px solid `--focus-ring`, `outline-offset: 2px`, `border-radius` inherited.
- On WebGL canvases, use a 2 px **inset** ring so the canvas edge cannot clip it.
- Never remove the ring. Never animate it. `:focus-visible` only; pointer clicks do not draw it.
- Dialogs trap focus, autofocus the first meaningful control, and restore focus to the trigger on
  close. Escape closes the topmost layer.
- Skip link: "Skip to conversation" as the first focusable element.

### 3.9 Scrollbars

- Width 10 px (8 px inside the sidebar and right panel). Track transparent; thumb `--hairline`,
  `--radius-full`; hover `--construction`.
- `scrollbar-width: thin` plus `::-webkit-scrollbar` styling.
- Each region scrolls itself. The document never scrolls.
- Scroll containers set `overscroll-behavior: contain`.

### 3.10 Formatting conventions

| Thing | Rule |
|---|---|
| Dimensions | `60.00 × 45.00 × 40.00 mm` (true `×`, two decimals) |
| Diameter | `⌀10.00` (U+2300) |
| Section | `A–A` (en dash); planes `XY`, `XZ`, `YZ` |
| Missing value | `—` (em dash), with the reason in a tooltip when one is known |
| Separators | `·` between facts; `,` in prose |
| Time | `14:32` local; durations `1.2 s`, `42 s`, `m:ss`; sub-100 ms in `ms` |
| Bytes | localised grouping: `14,820 bytes`; sizes above 1 MiB as `1.4 MiB` |
| Digests and ids | first 8 characters, mono; full value on hover and on copy |
| Token counts | `1,284 in · 96 out`; if null, `—` |
| Units | millimetres throughout; label the column, not every cell |
| Scale | `Fit` in the 2D toolbar. Never claim 1:1 |
| Numbers | no thousands separators in dimensions; separators in counts |
| Provider names | exactly as the backend reports them |
| Model names | exactly as the backend reports them; never beautify or shorten |

### 3.11 Copy tone

- Sentence case, active voice, second person. "Choose a CAD tool", not "CAD tool selection".
- Buttons are verbs: **Send**, **Stop**, **Revise**, **Export**, **Save key**, **Re-probe**.
- Empty states say what will appear and how to make it appear, in one or two sentences.
- Errors show the backend's `code: message` first, then details, then one action.
- Never say "Oops", "Something went wrong", "Success!" or "Please wait".
- No exclamation marks. No emoji. No jokes in error paths.

---

## 4. App shell

### 4.1 Window

| Property | Value |
|---|---|
| Reference size | 1440 × 900 |
| Default open size | 1280 × 820 |
| Minimum size | 1024 × 640 (enforced by the desktop shell) |
| Below minimum | not supported; the app does not reflow below 1024 |
| Frame | native OS frame and controls; no custom title bar |
| Document scrolling | none; each region scrolls internally |

The app uses a native window frame. Do not draw window buttons. Do not use a frameless window,
translucency, blur or rounded window corners.

### 4.2 Main window wireframe

```
┌──────────────────────────────┬────────────────────────────────────────────┬────────────────────────────┐
│  Dawn CAD          ⌘K     │  L-bracket · 200 N                     ⋯   │ Design  L-bracket 03  ▾  ✕ │ 44 px
│                              │  measured by FreeCAD 1.1.4 · 14:32          │ 3D  2D  Section  Data  Files Rev │
│  [ +  New chat            ]  ├────────────────────────────────────────────┼────────────────────────────┤
│  [ Search conversations…  ]  │                                            │                            │
│                              │   You                                       │                            │
│  PINNED                      │   ┌──────────────────────────────────────┐  │      WebGL viewport        │
│   ▸ Bracket revision         │   │ size an L-bracket for 200 N          │  │      or 2D HLR sheet       │
│                              │   └──────────────────────────────────────┘  │      or section SVG        │
│  TODAY                       │                                            │                            │
│   ▸ Stepped shaft            │   Dawn CAD   claude_code · sonnet    1.2 s     │                            │
│   ▸ Housing envelope         │   Here is a 60 × 45 × 40 mm bracket …      │                            │
│                              │   ╭──────────────────────────────────────╮ │                            │
│  YESTERDAY                   │   │ Design  L-bracket 03   ✓ Verified    │ │                            │
│   ▸ Motor mount              │   │ 5/5 checks · FreeCAD 1.1.4   Open → │ │                            │
│   ▸ Flange, rev 2            │   ╰──────────────────────────────────────╯ │                            │
│                              │                                            │                            │
│  EARLIER                     │                                            │                            │
│   ▸ …                        │                                            │                            │
│                              ├────────────────────────────────────────────┤                            │
│  ────────────────────────    │  [ Ask Dawn CAD to design or explain…      ]   │                            │
│  Builds   Logs   Playground  │  [claude_code · sonnet ▾] [CAD: FreeCAD ▾] │                            │
│  ⚙ Settings      ◐ Theme     │  Remote egress allowed for this provider ✓ │                            │
│                              │  0 / 4096                            [ ↑ ] │                            │
├──────────────────────────────┴────────────────────────────────────────────┴────────────────────────────┤
│ ● Connected · backend v0.1.0 · worker ready · STEP ✓ · 3 designs · 1 build running · no telemetry       │ 24 px
└────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 4.3 Measurements

| Region | Value | Notes |
|---|---|---|
| Sidebar, expanded | 280 px | fixed; no drag resize |
| Sidebar, collapsed | 64 px | icon rail with tooltips |
| Conversation header | 56 px | title, metadata, actions |
| Right panel, default | 420 px | open only when a design exists or the user opens it |
| Right panel, range | 320–720 px | drag the 4 px splitter; double-click resets 420 |
| Right panel header | 44 px | design switcher + tabs + close |
| Status bar | 24 px | full width |
| Chat column, max width | 760 px | centred with `margin-inline: auto` |
| Composer, max width | 820 px | centred, aligned to chat column |
| Composer input | min 88 px, max 240 px | auto-grows, then scrolls |
| Thread padding | 24 px | 16 px below 1200 |
| Splitter | 4 px | `col-resize`; 8 px hit area |

The content area is a three-column grid: `var(--sidebar-width) minmax(0, 1fr) var(--panel-width)`.
Columns exist only when the region is open. The status bar spans all columns. The document never
scrolls.

### 4.4 Zones

**Sidebar (280 px, `--panel`, 1 px `--hairline` right border).**
- Top: app mark + wordmark (16 px 600), a **collapse** icon button on the right, then
  **+ New chat** (full width, 36 px, `--prussian`).
- Search field (32 px) with a search icon and `⌘K`/`Ctrl K` hint.
- Scrollable conversation list, grouped: **Pinned**, **Today**, **Yesterday**, **Previous 7 days**,
  **Earlier**. Group headers are `--text-2xs`, `--construction`, 24 px tall.
- Bottom utility nav: **Builds**, **Logs**, **Playground**, then a divider, **Settings** and a
  **theme** toggle (Light/Dark/System cycle). Utility rows are 36 px with a 20 px icon and a label.
- No account block, no plan badge, no upgrade button.

**Main column (`--sheet`).**
- Conversation header: title (editable inline), one metadata line
  (`measured by …` / `provider · model` / time), and an overflow menu (rename, pin, export
  transcript, delete). Right panel toggle at the far right.
- Thread: messages in one column, max 760 px. User messages are right-aligned bubbles (max 78 %);
  assistant messages are full width without a bubble. System notices are centred, 12 px, muted.
- Empty conversation: a welcome block (see §5.3) with four suggestion cards.
- Composer: docked at the bottom, sticky, with a 1 px top border only when the thread is scrolled.

**Right panel (`--margin`, 1 px `--hairline` left border).**
- Header: design switcher (`Design <label> <id8> ▾`), tab strip, close button.
- Tabs: **3D**, **2D**, **Section**, **Data**, **Files**, **Revisions**. The strip scrolls
  horizontally below 400 px panel width; arrows appear.
- Body owns its scroll. The 3D canvas fills the body without page scroll.

**Status bar (24 px, `--panel`, 1 px `--hairline` top border).**
- Left: connection dot + word (`Connected`, `Connecting`, `Disconnected`, `Reconnecting`), then
  `backend v<version>` (or `backend v—`), then worker state (`worker ready` / `worker starting` /
  `worker stopped` / `worker failed`) and `STEP ✓` when `step_available`.
- Centre: build activity summary (`1 build running`, `3 designs`) when relevant.
- Right: a **no telemetry** lock icon with tooltip, and the app version.
- Only the connection segment is interactive (opens Settings › Connection).

### 4.5 Breakpoints and collapse

| Width | Behaviour |
|---|---|
| ≥ 1360 | Sidebar 280; right panel 420 default |
| 1200–1359 | Sidebar 280; right panel 360 default |
| 1024–1199 | Sidebar auto-collapses to 64 (expandable as a 280 px overlay); right panel becomes a 400 px overlay drawer over the chat, with a scrim |
| < 1024 | Not supported; the window minimum prevents it |

- The right panel **never** permanently hides the chat. At narrow widths it overlays it.
- The sidebar collapse state is persisted. The right panel open state is persisted per conversation;
  a conversation with a design opens it once, then respects the user's choice.
- When the right panel overlays at ≤ 1199 px, Escape closes it and returns focus to the toggle.
- The composer stays visible at every supported width. It never moves into a modal.

### 4.6 Boot state

The app starts before the backend is known. Show a centred boot card (max 360 px) on `--margin`:
app mark, **Dawn CAD**, a 12 px line `Connecting to the local backend…`, and a static progress
bar (indeterminate, no percentage). After 5 s, add `Still connecting…`; after 15 s, show the error
with **Retry** and **Open setup**. The boot card never blocks on a decision; the onboarding wizard
takes over when no connection exists.

---

## 5. Screens

Every screen below lists its purpose, entry points, layout, elements, states and backend calls.
Paths are relative to `/api/studio`. "Bearer" means the request carries `Authorization: Bearer
<token>`. Build every screen; build every state.

### 5.1 First-run onboarding

**Purpose.** Take a fresh install from "nothing configured" to "one provider, one CAD tool, one
successful probe". It is the only place where setup is allowed to be linear.

**Entry points.**
- Automatically on first launch when there is no connection, or when `GET /settings` reports no
  configured provider. The CAD target is chosen here but is not persisted, so an unset target on a
  later launch does not re-open the wizard; the composer asks instead.
- Settings › Connection › **Run setup again**.
- The boot card's **Open setup** after a connection failure.

**Layout.** Full-window modal, no sidebar: `--margin` background, a 760 × 560 card
(`--sheet`, `--radius-xl`, `--shadow-modal`, 1 px `--hairline`) centred with 24 px padding. Inside,
a 200 px step rail on the left and the step body on the right. The rail lists five steps with a
number, a title and a state (`done` check, `current` accent bar, `pending` muted). The footer holds
**Back** (secondary), **Set up later** (text button, left) and **Continue** / **Finish** (primary,
right). Escape is disabled; **Set up later** closes the wizard and shows a persistent banner.

```
┌──────────────────────────────────────────────────────────────────────────┐
│  Dawn CAD                                                       ✕     │
│  ┌────────────────────┬─────────────────────────────────────────────────┐ │
│  │ (1) Connect     ●  │  Connect to the local backend                   │ │
│  │ (2) Model          │  ─────────────────────────────────────────────  │ │
│  │ (3) CAD tool       │  Mode        Desktop app                        │ │
│  │ (4) Test           │  Origin      http://127.0.0.1:8765              │ │
│  │ (5) Done           │  Token       Held by the app (not displayed)    │ │
│  │                    │                                                 │ │
│  │                    │  [ Test connection ]                            │ │
│  │                    │  ✓ Health ok · backend v0.1.0                   │ │
│  └────────────────────┴─────────────────────────────────────────────────┘ │
│  Set up later                                        Back   Continue     │
└──────────────────────────────────────────────────────────────────────────┘
```

**Step 1 — Connect.**
- **Desktop mode** (a bridge supplies `{ baseUrl, token }`): show Origin, Mode and Token status
  ("Held by the app (not displayed)"). No editable fields.
- **Browser mode** (no bridge): Origin field (URL), Token field (password, with an eye toggle while
  typing only), placeholder `Paste the per-launch token`. Prefill the origin from the page origin
  only when it is a valid loopback URL with an explicit port.
- Validation before submit: scheme `http`, host `127.0.0.1`, `localhost` or `[::1]`, explicit port,
  no credentials, query or hash in the URL, token length 16–128. Refuse with an inline message
  naming the rule.
- **Test connection** runs `GET /health` with a 5 s budget and prints `Health ok · backend v…` or
  the real error. Continue is enabled only after a successful test.
- Help text: "The token stays in memory for this session. It is never stored, shown or logged, and
  it changes when the backend restarts."

**Step 2 — Model provider.**
- Load `GET /providers` and `GET /settings` together. Show every provider row: name, id, status
  badge, credential source sentence, notes (verbatim), and availability reason when unavailable.
- Select exactly one provider. Preselect the first **configured and available** provider; if none,
  nothing is selected and Continue is disabled with the reason.
- **API-key providers** (`openai`, `openrouter`): a password field with an eye toggle (shown only
  while typing), **Save key** (POST `/settings`), **Clear key** (only when `source === "stored"`),
  and a note when `source === "environment"`: "Set in the backend environment; remove it there."
  On save, clear the field immediately and show `Key saved` from the returned settings shape.
- **Subscription CLIs** (`claude_code`, `codex_cli`, `opencode_cli`, and the legacy `codex` alias
  folded into `codex_cli`): show installed/signed-in status from `/providers` and the note "Uses the
  CLI's own sign-in. Dawn CAD never sees or stores the credential." No key field.
- **Remote consent**: a checkbox `Allow this provider to receive my prompts`, with one sentence
  naming the provider and saying the prompt leaves the machine. Ticking it is what later sets
  `allow_remote: true`. Continue requires the tick for every provider except `local`.
- **Model**: load `GET /providers/{id}/models?allow_remote=true` after consent, 20 s budget. A
  combobox with search, a **Free only** filter and a **Reload** button. API-key providers require a
  model id; CLIs may keep `default` and the UI must say the CLI chooses.
- Continue is enabled when: provider selected, configured, consent ticked (if remote), and a model
  id set (if an API-key provider).

**Step 3 — CAD tool.**
- Load `GET /providers/cad` (bearer). Show one radio card per provider: display name, id, `mode`
  (`opt-in` / `external`), `available`, `version` (or `—`), `reason` when unavailable, and
  `measured_by`.
- No default. Unavailable rows are disabled with the backend reason. OpenCascade is always labelled
  `opt-in`.
- **Re-probe** refetches the list. Show a spinner on the button only, never a fake page loader.
- **Skip for now** is allowed and sets no target; the app then shows the no-target hint in the
  composer. Finish is enabled when a target is selected or the user skipped.

**Step 4 — Test.**
- Run three checks and show each with a real result or `—`:
  1. **Backend**: `GET /health` → service, version, `design_available`, `step_available`.
  2. **Provider**: `GET /providers/{id}/models?allow_remote=true` → `N models` or the catalog's
     `error` verbatim. For `local`, the static row is enough.
  3. **CAD tool**: `GET /providers/cad` → the selected provider is `available` and its version.
- Any failure shows the envelope verbatim and a **Retry** for that check. Continue is enabled when
  the backend and provider checks pass; a failing CAD check warns but does not block (the user may
  fix a missing CAD installation later).

**Step 5 — Done.**
- Summary list: origin, provider + model, CAD tool + version, consent state.
- Two options: **Start a new chat** (default) and **Open the primitive playground**.
- **Finish** closes the wizard and lands on the chosen destination.

**States.** Per step: idle, loading, success, error (inline, `role="alert"`), blocked (Continue
disabled with a visible reason). The wizard is keyboard-complete; step rail items are not focusable,
the body is.

**Backend calls.** `GET /health`, `GET /providers`, `GET /settings`, `POST /settings`,
`GET /providers/{id}/models?allow_remote=true`, `GET /providers/cad`.

### 5.2 Sidebar and conversation list

**Purpose.** Navigate, search, create, rename, pin and delete conversations.

**Entry points.** Always visible when the sidebar is expanded; the icon rail when collapsed.

**Layout.**

```
┌──────────────────────────────┐
│ ▦ Dawn CAD           «    │  44 px
│ [ +  New chat            ]   │  36 px
│ [ ⌕ Search conversations ]   │  32 px
│                              │
│ PINNED                       │  group header 24 px
│  ▸ Bracket revision          │  row 40 px
│    claude_code · 2 h ago     │
│ TODAY                        │
│  ▸ Stepped shaft        •    │  • = build running
│    claude_code · 14:32       │
│  ▸ Housing envelope          │
│ YESTERDAY                    │
│  ▸ Motor mount               │
│ EARLIER                      │
│  ▸ Flange, rev 2             │
│                              │
│ ──────────────────────────   │
│  ▤ Builds                    │  36 px
│  ≡ Logs                      │
│  ◫ Playground                │
│  ⚙ Settings                  │
│  ◐ Theme: System             │
└──────────────────────────────┘
```

**Elements and behaviour.**
- **Collapse** toggles the 280/64 px rail (Ctrl/Cmd+B). Collapsed: mark, new-chat icon, search icon,
  utility icons; labels appear as tooltips on hover and on focus.
- **New chat** (Ctrl/Cmd+N) creates a conversation and focuses the composer. It does not send.
- **Search** filters by title, last message preview and design label; case-insensitive substring;
  results are highlighted. When the field has focus, ↑/↓ move through results, Enter opens, Escape
  clears and returns focus to the list. A result count appears under the field when a query is
  active. Empty result: "No conversations match “<query>”." plus **Clear search**.
- **Conversation row**: title (one line, ellipsized), second line with provider + relative time, a
  6 px status dot for a running build, and a design badge (`✓` verified, `!` checks failed) when the
  conversation's latest design has one. Hover reveals a `⋯` menu; the menu contains **Pin** /
  **Unpin**, **Rename**, **Export transcript**, **Delete**. Right-click opens the same menu at the
  pointer. Keyboard: ContextMenu key or Shift+F10.
- **Rename** turns the title into an inline text field (max 120 characters), Enter commits, Escape
  cancels. Empty titles are refused. Renaming never renames a backend design.
- **Delete** opens a confirm dialog naming the conversation and the number of messages. Delete is
  local; it never deletes backend designs, journal events or artifacts, and the dialog says so.
- **Pin** moves the row into **Pinned** at the top; multiple pins sort by most recently updated.
- **Grouping** is by the conversation's `updatedAt` in local time: Today, Yesterday, Previous 7
  days, Earlier. Pinned is always first and is not repeated in the date groups.
- **Persistence.** The list is client-side (IndexedDB). When **Local history** is off (§5.10), the
  list is held in memory only for the session and a banner says history is off. No backend call
  exists for conversations (§11).

**States.**
- Empty: "No conversations yet." + a **New chat** button.
- Loading: not applicable (local read); show nothing for ≤ 100 ms, then a 3-row static skeleton.
- Error (store unavailable, e.g. quota): an inline warning at the top of the list, "History could
  not be read. New messages will not be saved." with **Open data settings**.
- Running build: the row dot pulses only while the journal shows a build for that conversation.

**Backend calls.** None. Design status dots derive from `GET /journal` (see §5.6).

### 5.3 Conversation view

**Purpose.** Read the exchange, act on a design, and understand exactly what the agent and the CAD
tool did.

**Entry points.** Select a conversation; **New chat**; a starter card.

**Layout.**

```
┌──────────────────────────────────────────────────────────────────────┐
│ L-bracket · 200 N                                          ⋯    ▤   │ 56 px
│ measured by FreeCAD 1.1.4 · claude_code · sonnet · 14:32             │
├──────────────────────────────────────────────────────────────────────┤
│                                                                      │
│                                            ┌───────────────────────┐ │
│                                            │ size an L-bracket     │ │
│                                            │ for 200 N             │ │
│                                            └───────────────────────┘ │
│                                                                      │
│  ▦  Dawn CAD   claude_code · sonnet   1.2 s   1,284 in · 96 out         │
│  Here is a 60 × 45 × 40 mm bracket with two ⌀8 holes.               │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │ Design  L-bracket 03   ✓ Verified          5/5 checks        │   │
│  │ measured by FreeCAD 1.1.4            [Open panel]  [Revise]  │   │
│  └──────────────────────────────────────────────────────────────┘   │
│                                                                      │
│  ▦  Dawn CAD   claude_code · sonnet   —                                 │
│  Working… 0:42                                                     │
│   · provider.build.requested                                        │
│   · view.imported — 1,842 triangles                                 │
│                                                                      │
├──────────────────────────────────────────────────────────────────────┤
│ [ Ask Dawn CAD to design or explain…                                 ]  │
│ [claude_code · sonnet ▾] [CAD: FreeCAD 1.1.4 ▾] [Allow egress ✓]    │
│ 0 / 4096                                                       [ ↑ ] │
└──────────────────────────────────────────────────────────────────────┘
```

**Header.**
- Editable title; Enter commits, Escape cancels, max 120 characters. The first message's first 60
  characters seed the initial title (client-side), never a model summary.
- Metadata line: `measured by <provider> <version>` when the latest design exists, else the last
  provider/model; local time of the last message.
- Overflow menu: Rename, Pin/Unpin, Export transcript (Markdown), Delete, **Copy design ID** (when a
  design exists).
- **Panel toggle** at the right (Ctrl/Cmd+J), with the current state announced.

**Messages.**
- **User message**: right-aligned bubble, `--card`, 1 px `--hairline`, `--radius-md`, max-width 78 %,
  `--text-base`, pre-wrap, `overflow-wrap: anywhere`. Hover actions: Copy.
- **Assistant message**: full width, no bubble. Header row: 24 px mark, `Dawn CAD`, provider/model chip
  (`provider · model` as reported), reply duration, local time, and token counts when `usage` is not
  null. Hover actions: Copy, Retry, and for a design-bearing turn **Revise**.
- **Provider/model chip**: `--text-2xs`, mono, `--boxwood` background, `--boxwood-border`; for the
  local helper show `local · offline`; when a CLI reports the literal model id `default`, show
  `<provider> · default (CLI chooses)`; otherwise show exactly the reported provider and model.
  Never invent a model name.
- **Usage**: `1,284 in · 96 out`; when one side is null, `1,284 in · — out`; when both are null,
  show `—` with the tooltip "No token counts were reported for this turn". Never estimate.
- **Reply duration**: measured client-side from request start to response; show `1.2 s` or `m:ss`.
  A duration is real elapsed time, not model latency; the tooltip says "round trip".
- **Design card**: pinned under the assistant text. Collapsed line: mark (`✓` verified, `!` failed
  checks, `–` unverified), label, check summary (`5/5 checks`, `2 failed · 1 not reported of 7`),
  `measured by …`, **Open panel** and **Revise**. A failed check opens the card automatically;
  `not_reported` does not. Expanded: measured table (volume, surface area, envelope X/Y/Z, mass when
  reported), each as `—` when absent; checks table (label, expected, measured, tolerance, unit,
  status); warnings verbatim; artifact digests with copy; **Section A–A** shortcut opens the panel's
  Section tab; **Export** opens the Export dialog.
- **System notice**: centred, `--text-xs`, `--construction`, in a 1 px `--hairline` pill:
  "Cancelled — the turn was stopped.", "The backend reported no design for this turn.",
  "This turn was applied to <label> as a revision.".
- **Error row**: `--error` border, 8 % tint, `role="alert"`, header `code: message`, details joined
  with ` · `, and a **Retry** action when retrying is safe. Never style an error as a normal reply.
- **Pending row**: 24 px gap, three 6 px dots that pulse while the turn is in flight (static under
  reduced motion), `Working…` plus an elapsed clock (`aria-hidden`; announce "Working" once), and
  up to three **real** stage lines from journal events for the running design. No percentage.
- **Auto-scroll**: pinned to the bottom unless the user has scrolled more than 48 px up. A
  **Jump to latest** pill appears while unpinned. A new user message always re-pins.
- **Thread**: `role="log"`, `aria-live="polite"`, `aria-relevant="additions"`.

**Empty conversation.**
- Centred block, max 640 px: app mark, `How can I help?` (24 px), one sentence: "Describe a part,
  a tolerance, or a CAD hand-off. A drawing appears when a CAD tool has built something."
- Four suggestion cards in a 2 × 2 grid (collapsed to one column below 1100): **Size an L-bracket**,
  **Stepped shaft**, **Housing envelope**, **STEP hand-off**. Each card has a title, one line of
  detail and fills the composer with a complete prompt; it never sends.
- Below the cards, the CAD-target hint when none is selected: "No CAD tool selected — design
  requests will ask you to choose one." with **Choose**.

**States.** Empty (above), pending, reply, design present, design refused (text only with the
backend's provider-choice or refusal message), error, cancelled, offline (provider unavailable),
history-off notice.

**Backend calls.** `POST /chat`; `GET /journal` for stage lines and design status; no conversation
endpoint exists.

**Starter prompts** (fill only):
- "Size an L-bracket for a 200 N downward load, 60 mm wide, 45 mm tall, 40 mm deep, 6 mm wall, with
  two ⌀8 mm mounting holes. State assumptions."
- "Design a stepped shaft with a 12 mm input section, a 20 mm bearing seat and a 10 mm output, 120 mm
  overall. Include a 1 mm shoulder relief."
- "Give me a 120 × 80 × 55 mm housing envelope with 4 mm walls, a 3 mm lid, and four M3 bosses.
  Report the measured envelope and volume."
- "Take the current design and prepare it for STEP hand-off. List the artifacts and the exact
  export formats the backend supports."

### 5.4 Composer

**Purpose.** The single place where a turn is written, configured and sent.

**Placement.** Bottom of the main column, sticky, `--sheet` background with a 1 px `--hairline` top
border when the thread is scrolled. Max width 820 px, centred. 16 px bottom padding above the
status bar.

**Layout.**

```
┌────────────────────────────────────────────────────────────────────┐
│  Revising  L-bracket 03 · 3f2a91bc                             ×   │  revise chip (optional)
├────────────────────────────────────────────────────────────────────┤
│  Ask Dawn CAD to design or explain…                                    │
│                                                                    │
│                                                                    │
├────────────────────────────────────────────────────────────────────┤
│ [▦ claude_code · sonnet ▾] [◫ CAD: FreeCAD 1.1.4 ▾] [⇪]  0/4096  │
│ [✓ Allow this provider to receive this prompt]              [ ↑ ] │  consent (remote only)
└────────────────────────────────────────────────────────────────────┘
```

**Elements and behaviour.**
- **Textarea**: auto-grow 88–240 px, then scroll. Placeholder `Ask Dawn CAD to design or explain…`.
  Enter sends; Shift+Enter inserts a newline; IME composition is respected; paste is plain text.
  Max 4,096 characters (backend limit). The counter appears at 3,800 characters (`3,801 / 4,096`)
  and turns `--redline-ink` above 4,096; Send is blocked above the limit with a visible reason.
- **Send** button: 32 × 32, `--prussian` fill, `--sheet` arrow icon, `aria-label="Send message"`,
  disabled at 45 % when the turn is invalid. While a turn is in flight it becomes **Stop**
  (square icon), `aria-label="Stop"`. The tooltip reads `Stop this turn. A build in progress is
  cancelled.` Stop aborts the request. The default backend treats the disconnect as cancellation: it
  ends the FreeCAD process group and journals one `design.cancelled`. With the development Python
  worker a running build may still finish, so the tooltip then adds `The development worker may
  still finish it.`
- **Provider/model chip**: opens the provider popover. Content: 6 px status dot (`--stamp` when
  configured, `--redline` when unconfigured, `--construction` when unavailable, `--prussian` for a
  subscription CLI), `provider · model` or `provider · default`, chevron. `aria-label="Model:
  <provider> <model>"`.
- **CAD chip**: opens the CAD popover. Options: **No CAD tool (chat only)** plus every provider from
  `/providers/cad` with availability. When a target is selected, the chip shows
  `CAD: <name> <version>`; when none, it shows `CAD: none` in `--redline-ink` with a warning dot.
  The selection is per session and never persisted.
- **Consent control**: shown only when the selected provider is not `local` and consent is not yet
  granted. A checkbox and one sentence: "Allow <provider> to receive this prompt. It leaves this
  machine." Ticking sets the in-memory consent for that provider; changing provider clears it.
  The control is also reachable from the provider popover and from a 403 error's **Grant consent**
  action.
- **Attach (⇪)**: opens a file picker for `.step`/`.stp` only and posts the bytes to `/import`. On
  success the app switches to the Playground with the imported view and a
  `View-only STEP import — not a measured design` note. It is **not** a general attachment control,
  and the tooltip says "Import STEP for inspection (view-only)".
- **Revise chip**: when the conversation is in revise mode, a chip above the textarea shows
  `Revising <label> · <id8>` with a clear ×, and an optional **Focus** field (single line, max
  1,024 characters) labelled "What should change? (optional)". The focus text is trimmed and must
  not contain control characters other than newline; the UI blocks tabs and other control
  characters with an inline message.
- **Blocked reason line**: below the actions, `--text-xs`, `--redline-ink`, for example
  "Choose a model for openai before sending." or "Grant consent for openrouter before sending."
  Never disable Send without showing why.
- **Draft**: the text and the revise focus are saved per conversation locally after 400 ms idle,
  and cleared on send. Turning off local history removes drafts.

**Send validation** (all must hold):
1. connection ready and no turn in flight;
2. prompt non-empty after trim and ≤ 4,096 characters;
3. a provider selected, configured and available;
4. consent ticked when the provider is not `local`;
5. a model id for `openai` and `openrouter`;
6. in revise mode, a valid active design id and a non-local provider.

**States.** Idle, focused, over-limit, sending, stopping, blocked, consent-required, revise mode,
error (the error appears in the thread, not in the composer).

**Backend calls.** `POST /chat` on send; `GET /providers/cad` when the CAD popover opens;
`GET /providers` and `GET /settings` when the provider popover opens; `GET
/providers/{id}/models?allow_remote=<consent>` when the model popover opens.

### 5.5 Right result panel

**Purpose.** Show the evidence for the selected design without leaving the conversation.

**Entry point.** Opens automatically the first time a design arrives in a conversation; the header
toggle (Ctrl/Cmd+J); **Open panel** on a design card; **Section A–A** / **Export** shortcuts; the
Builds screen's **Open** action. Closes with ✕, Ctrl/Cmd+J or Escape (when it is the topmost layer).

**Layout.**

```
┌──────────────────────────────────────────────┐
│ Design  L-bracket 03 · 3f2a91bc         ▾ ✕ │ 44 px
│ [ 3D ] [ 2D ] [ Section ] [ Data ] [ Files ] [ Revisions ] │ 36 px tabs
├──────────────────────────────────────────────┤
│                                              │
│                                              │
│             3D / 2D / section                │
│                                              │
│                                              │
├──────────────────────────────────────────────┤
│ [⟲] [Fit] [Grid] [Axes] [Edges] [Measure]    │ 40 px view toolbar (3D only)
└──────────────────────────────────────────────┘
```

**Header.**
- **Design switcher**: a menu listing every design in the conversation, newest first, each with
  label, id8, verified state and time. Selecting one swaps the whole panel. When the conversation
  has no design, the switcher is disabled and reads `No design`.
- **Tabs**: 3D, 2D, Section, Data, Files, Revisions. `role="tablist"`, arrow/Home/End, `aria-controls`,
  panel `role="tabpanel"`. The strip scrolls horizontally when narrow.
- Close button `✕` with `aria-label="Close result panel"`.

**5.5.1 3D tab.**
- One WebGL canvas, no more. Render `design.view` (`positions`, `normals`, `indices`, `bounds`,
  `engine`, `solids`, `warnings`). This is the backend's OpenCascade import of the provider's STEP;
  label it in the tab footer: `View: OpenCascade import (view-only) of the <provider> STEP` and
  `Measured by <measured_by>` on a separate line.
- Render mode select in the toolbar: **Shaded** (default) and **Flat**. Shaded uses the clay tokens
  with roughness 1 and metalness 0; Flat uses the pencil tokens with Lambert shading. Both are
  theme-aware.
- Toolbar: **Reset view**, **Fit**, **Grid** (default on), **Axes** (default on), **Edges**
  (default on), **Measure**. Active tools are filled `--prussian` with `--sheet` icons.
- Camera: perspective, 38° field of view, orbit with left drag, pan with middle/Shift+drag, zoom
  with wheel (1.2× per notch, min/max derived from bounds), damping **off**, keyboard arrows orbit
  15°, `+`/`=` zoom in, `-`/`_` zoom out, `0` reset. The canvas is focusable and its accessible name
  lists these keys.
- Measure: arm, click point 1, click point 2, show a redline leader and the distance in `--redline-ink`
  mono, e.g. `20.10 mm`. A drag over 4 px is an orbit, not a pick. Escape or clicking Measure again
  clears. A third click starts a new measurement.
- Empty state: "No design in this conversation yet. A 3D view appears when a CAD tool has built
  one." + **Open playground**.
- Loading: static placeholder with the app mark and `Loading view…` (no shimmer).
- Error: the envelope verbatim + **Retry**.
- A truncated mesh shows `View truncated by the backend` and the warnings list.

**5.5.2 2D tab.**
- Render `GET /design/{id}/drawing?views=front,top,right,iso` (all views), 20 s budget, cached per
  design. SVG only: no WebGL canvas is mounted while this tab is active.
- Third-angle arrangement: iso large on the left; top above front, right of front; the empty
  top-right cell carries `Third angle · top above front · right of front`.
- Strokes: visible `--ink` 1.2 px round; hidden `--construction` 0.9 px dash `5 3`, 80 %; section
  trace `--redline` 1.1 px dash `7 4`, 95 %; view frames `--hairline` 0.5 px dash `2 4`, 70 %;
  dimensions `--redline` 0.9 px with `--redline-ink` text. Use `vector-effect: non-scaling-stroke`.
- Callouts: each orthographic view shows the two measured envelope dimensions it spans; the iso view
  shows `Measured envelope · X … · Y … · Z … mm`. A provider with no measured bounds gets no
  callouts.
- Toolbar: zoom out, live percentage, zoom in, **Fit**, **Reset**, **Dimensions** toggle, **Save
  PNG** (client-side render of the SVG; no backend endpoint). Zoom 0.5–8× around the pointer; drag
  pans; `Fit` returns to the bounds.
- Footer: `View: OpenCascade HLR of the imported STEP · Fit · no scale claim`.
- States: loading, empty (no design), error + **Retry drawing**, per-view `View not returned`, and
  `Truncated` when `view.truncated`.
- Below 720 px panel width, drop the provenance footer and the view captions' secondary line; keep
  the geometry and the dimension callouts.

**5.5.3 Section tab.**
- Query `GET /design/{id}/section?plane=<XY|XZ|YZ>&offset=<mm>`; omit `offset` for the backend
  mid-plane. 20 s budget, cached per (design, plane, offset).
- Controls: plane segmented control (XY/XZ/YZ), an **Offset** numeric field (step 0.5 mm, range
  ±10,000 mm), a **Mid-plane** toggle (default on; when on, `offset` is omitted), and a **Run**
  button. Changing plane or offset reruns; debounce field edits 300 ms.
- Drawing: closed loops, even-odd fill, 45° hatch at 7 px pitch with `--drafting-hatch` 0.8 px lines,
  1.2 px `--ink` boundary, 300 × 190 viewBox fitted to the panel.
- Readouts: area (`Kernel area` when `area_exact`, else `Polyline area`), resolved `offset_mm`,
  outer/inner loop counts, `Truncated` when set, and the chord tolerance.
- States: loading, error + **Retry**, no loops ("The section returned no closed loops for this
  plane."), empty (no design).
- The cut state is shared with the 3D tab's section plane and the 2D section trace; changing it in
  one place updates the others.

**5.5.4 Data tab (measurements and checks).**
- **Verified panel**: `Verified` (`--stamp`) only when `design.verified === true`; otherwise
  `Not verified` with the check counts (`2 failed · 1 not reported of 7`) or `No checks reported`.
- **Identity**: label, `design_id` (full mono, copy), provider, `provider_version` or `—`,
  `measured_by`, `cached` ("Cached result from the backend" when true), `journal_head` id8 when
  present.
- **Measured table**: volume (`mm³`), surface area (`mm²`), mass (`g`), envelope X/Y/Z (`mm`), size
  X/Y/Z, centroid X/Y/Z, solid count, valid. Every missing value `—`.
- **Checks table**: label, expected, measured, tolerance, unit, status badge (`Passed`, `Failed`,
  `Not reported`). A failed row is `--error` tinted; not-reported is muted, never red.
- **Declared**: material and tolerances exactly as declared, plus `Declared — not analysed` and the
  sentence "The backend reports declared limits only. Dawn CAD computes no fits, GD&T or tolerance
  stacks."
- **Warnings**: a list, verbatim, each with a warning icon; empty state "No warnings reported."
- **Component count / fused**: only when `component_count > 0`; otherwise omit.
- Copy actions: design id, journal head.

**5.5.5 Files tab.**
- List every stored artifact the design declares: script (`json`), STEP (`step`), and the native
  artifact when `native_kind` is set (for example `fcstd` for FreeCAD). Each row: name, kind, digest
  id8 + copy, and **Download**.
- Download `GET /design/{id}/artifact/{script|step|fcstd|stl}`; a kind the design does not have is
  not shown. A 404 is shown verbatim.
- **Export design**: format segmented control `STEP` / `STL` and an **Export** button that opens the
  Export dialog with the design preselected (the dialog owns the request and the receipt).
- Empty state: "No artifacts reported for this design."

**5.5.6 Revisions tab.**
- A vertical list, oldest first: each revision with label, id8, time, verified badge, provider and
  the turn that produced it. The current design is marked **Current**; the design it was revised
  from is marked **Base**.
- Provenance: display `base_design_id` from the client's turn record and, when available, the
  `chat.turn` journal event that carries `base_design_id` and `focus_chars`. The backend's
  `DesignResult` does not carry the parent id, so never claim a lineage that the client cannot
  prove; label the list "Revisions in this conversation".
- Actions: **Open** (select the revision), **Revise this** (starts a revision from that design),
  **Compare** (optional: select two revisions and compare the measured table side by side; values
  that differ get a neutral accent, never a fabricated delta).
- A revision whose `design_id` is no longer loadable shows a dashed card: "This design is no longer
  available from the backend; the stored metadata is shown."
- Empty state: "No revisions yet. Use Revise on a design to create one."

**Panel states.** No design, loading, error, ready, truncated, design unavailable, panel overlaying
at narrow width.

**Backend calls.** `GET /design/{id}/drawing`, `GET /design/{id}/section`,
`GET /design/{id}/artifact/{kind}`, `GET /journal`, `POST /export`.

### 5.6 Builds

**Purpose.** A durable list of every design build this machine knows about, including ones from
earlier conversations. This is the screen an engineer opens when a build failed yesterday.

**Entry points.** Sidebar **Builds**; command palette; a status-bar build count; a design card's
**View events** action.

**Layout.**

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ Builds                                                         [⟳]  [Export CSV]         │ 44 px
│ 12 builds · 9 verified · 1 failed · 1 rejected · 1 running                                │
│ [Search label or ID…]      [Status ▾]   [Provider ▾]   [Date ▾]        [Live updates ✓]  │ 40 px
├──────────────────────────────────────────────────────────────────────────────────────────┤
│ Time        Design              Status       Provider        Checks     Duration   ID     │ header
│ 14:32       L-bracket 03        ✓ Verified   FreeCAD 1.1.4   5/5        12.4 s     3f2a91 │
│ 14:05       Stepped shaft       ! Checks failed FreeCAD 1.1.4  2/7       41.0 s     a81c0e │
│ 13:47       Housing envelope    ⟳ Building   FreeCAD 1.1.4   —          —          77bd02 │
│ 13:20       Flange, rev 2       ! Rejected   —               —          1.1 s      9c01aa │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

**Data source.** There is no `GET /designs`. Derive the table from two places, and label the source:
1. **Journal events** (authoritative): `chat.turn` (`design_id`, `design_requested`,
   `cad_provider`, `failure`, `base_design_id`, `focus_chars`), `design.intent`,
   `provider.build.requested`, `provider.build.completed`, `provider.build.failed`,
   `design.rejected`, `design.measured`, `design.checked`, `design.cancelled`, `artifact.stored`,
   `export.completed`.
2. **Client store**: the `DesignResult` returned by a `/chat` turn, kept so the table can show a
   label and checks without re-fetching.

A row whose journal events exist but whose `DesignResult` was never received is still shown, with
label `—` and status from the events. A row with neither is not shown.

**Status vocabulary** (one of):
- `Building` — a `design.intent`/`provider.build.requested` exists for the id and no terminal event
  yet.
- `Verified` — `design.checked` with `verified: true`.
- `Checks failed` — `design.checked` with `verified: false` and at least one `failed`.
- `Unverified` — `design.checked` with no failed checks but `verified: false` (for example only
  `not_reported` checks).
- `Rejected` — `design.rejected`.
- `Build failed` — `provider.build.failed`.
- `Cancelled` — `design.cancelled`.
- `Unknown` — events exist but do not settle the state; show `—` and a tooltip naming what is
  missing.

**Columns.**

| Column | Width | Content |
|---|---|---|
| Time | 88 px | local start time from the first event; `—` if none |
| Design | flex | label (client store) or `—`; below it id8 in mono |
| Status | 132 px | badge from the vocabulary, with icon + word |
| Provider | 160 px | `cad_provider` from `chat.turn`, plus version from a completed build when known |
| Checks | 88 px | `5/5`, `2 failed of 7`, `—` |
| Duration | 88 px | first to terminal event; `—` while building |
| ID | 80 px | id8, copy on click |

**Filters.** Status multi-select; provider multi-select (only values seen in the data); date range
(Today, 7 days, 30 days, All); text search over label and id (substring, case-insensitive). Filters
compose. A filter bar reset is always visible when any filter is active. Result count updates live.

**Row.** Click selects and opens a 360 px detail drawer (right, inside the screen): label, id (full,
copy), provider/version, status, checks table, measured table, artifact digests, warnings, the event
timeline (type, time, digest id8), and actions **Open in conversation**, **Open panel**, **Export**,
**Download artifacts**, **Revise**. If the conversation for the design is not in the local store,
**Open in conversation** is disabled with "This build is not linked to a local conversation"; the
panel can still open it because it loads by design id.

**Actions.** Refresh (refetch the journal from the client's cursor); **Live updates** toggle
(default on) polls the journal while the screen is visible; **Export CSV** writes the visible rows
with the real values and `—` for missing ones (client-side file; no backend endpoint).

**States.**
- Empty (no designs yet): "No builds yet. Ask for a part in a chat, and the build will appear here."
- Loading: 6 static skeleton rows.
- Error: "The journal could not be read: <code: message>" + **Retry**.
- Journal polling failure while showing rows: a warning bar above the table, "Live updates paused:
  <error>. The table may be stale." Keep the rows.
- When the backend omits `design_available`: an info bar, "This backend does not report design
  availability; builds may not appear."

**Backend calls.** `GET /journal?after=&limit=200`, `GET /journal/verify`, `GET
/design/{id}/artifact/{kind}`, `POST /export`.

### 5.7 Logs

**Purpose.** A readable, filterable view of the Studio journal and, when the desktop shell offers
one, the backend process log.

**Entry points.** Sidebar **Logs**; the chain badge in the status bar when broken; a build's
**View events** action.

**Layout.**

```
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│ Logs                                                    [Verify chain]  [Copy] [Export] │ 44 px
│ ✓ Chain OK · 412 events · verified 14:33:02 · head 9f2c…                                │
│ [ Search events… ] [Types ▾] [Range ▾] [Newest first ▾] [Live tail ✓] [Clear]           │ 40 px
├─────────────────────────────────────────────────────────────────────────────────────────┤
│ SEQ   TIME      TYPE                      DESIGN     MESSAGE                    CHAIN     │
│ 412   14:33:01  design.checked            3f2a91bc   verified · 5/5 checks       ok       │
│ 411   14:33:01  design.measured           3f2a91bc   volume 84,120 mm³ …         ok       │
│ 410   14:32:58  provider.build.completed  3f2a91bc   FreeCAD 1.1.4 · 12.4 s      ok       │
│ 409   14:32:46  provider.build.requested  3f2a91bc   FreeCAD 1.1.4               ok       │
│ 408   14:32:44  chat.turn                 3f2a91bc   claude_code · 1,284 in …     ok       │
├─────────────────────────────────────────────────────────────────────────────────────────┤
│ Event 410  provider.build.completed                                    [Copy event]    │
│ payload  { "design_id": "…", "provider": "freecad", … }                                 │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

**Header.**
- **Verify chain** calls `GET /journal/verify` (10 s budget) and updates the badge:
  `Chain OK` (`--stamp`) only on `ok: true`; `Chain broken at <first_bad_sequence>` (`--error`);
  otherwise `Chain unknown` (`--construction`) with the error in a tooltip.
- Badge detail line: event count, verification time, head digest id8 with copy.
- **Copy** copies the selected event, or the current page when none is selected. **Export** writes
  the current filtered rows as JSONL (one event per line, full payload) via a client-side download.

**Toolbar.**
- **Search**: matches `event_type`, `aggregate_id`, design id, and the stringified payload; 250 ms
  debounce; highlights matches. Search is client-side over the loaded pages.
- **Types**: a multi-select with the 15 event types the backend writes today: `chat.turn`,
  `provider.call`, `settings.changed`, `design.intent`, `provider.build.requested`,
  `provider.build.completed`, `provider.build.failed`, `design.rejected`, `view.imported`,
  `artifact.stored`, `design.compiled`, `design.measured`, `design.checked`, `design.cancelled`,
  `export.completed`. Build the list from the loaded events as well, so a type added later still
  appears. Show an unknown type verbatim, with its raw payload.
- **Range**: Last 5 min, Last hour, Last 24 h, All (client-side over loaded rows).
- **Order**: Newest first (default) / Oldest first.
- **Live tail** (default on): poll `GET /journal?after=<next_after>&limit=200` every 1 s while a
  request is in flight and every 5 s when idle; pause when the tab is hidden; back off on failure
  1, 2, 4, 8, 16, 30, 30… s. Drain up to 20 pages back to back when behind. A failed poll shows
  "Journal poll failed: <code: message> — the table may be stale." and never changes the chain
  badge.
- **Clear** clears the loaded rows only (a view action; it never deletes the journal). Confirm when
  more than 100 rows are loaded.

**Table.** Columns: `SEQ` 56 px, `TIME` 88 px, `TYPE` 176 px, `DESIGN` 80 px, `MESSAGE` flex,
`CHAIN` 64 px. The message is one line, built from the event payload by type:
- `chat.turn`: `provider · model · <n> in / <n> out` or `provider · <n> chars`; append
  `· edit of <id8>` for `base_design_id`; append `· failed: <code>` when `failure` is set.
- `design.intent`: `design requested · <cad_provider>` or `no CAD provider`.
- `provider.build.requested` / `completed` / `failed`: provider name and version or reason.
- `design.measured`: `volume <n> mm³ · area <n> mm²` (values `—` when null).
- `design.checked`: `verified` or `<n> failed · <n> not reported of <n> checks`.
- `design.rejected` / `design.cancelled`: the reason.
- `artifact.stored`: `<kind> · <size> bytes · <digest id8>`.
- `export.completed`: `<format> · <filename> · <size> bytes`.
- `view.imported`: `OpenCascade import · <solids> solids · <triangles> triangles`.
- Anything else: the payload's first string value, or the type alone.

Rows are 40 px (32 px compact), separated by 1 px `--hairline`. Click selects and shows the detail
drawer below (240 px): full event JSON (pretty-printed, mono), sequence, aggregate id, occurred_at,
digest, previous digest, event digest, all with copy buttons. The drawer is resizable; Escape closes
it.

**Chain column.** `ok` when the loaded row is before the verified head and no break was reported;
`broken` for rows at or after `first_bad_sequence`; `—` when the chain has never been verified.
This is a derived display; the badge is the only authoritative verdict.

**Process log tab.** If the desktop shell exposes a bounded backend log through its bridge, show a
second tab **Backend log** with a read-only mono viewer, **Copy**, **Export** and a **Follow** toggle.
If the bridge does not expose it, the tab exists but reads: "This build does not provide the backend
process log. The studio writes to standard error; the desktop shell may capture it." There is no
backend endpoint for it (§11).

**States.** Loading, empty ("No events yet. Chat turns and builds are recorded here."), error,
poll-paused, chain broken, history cleared, process log unavailable.

**Backend calls.** `GET /journal?after=&limit=200`, `GET /journal/verify`.

### 5.8 Exports

**Purpose.** Produce a file, show exactly what was written, and never fake a success.

**Entry points.** **Export** on a design card, the Files tab, the 3D/2D toolbar overflow, the
Builds drawer, Ctrl/Cmd+Shift+E for the active design, the Export button in the primitive playground.

**Layout.** Modal, 560 px wide, `--sheet`, `--radius-xl`, `--shadow-modal`, 1 px `--hairline`,
title `Export`, close `✕` and `Close [Esc]`.

```
┌──────────────────────────────────────────────────────────────┐
│ Export                                                    ✕  │
├──────────────────────────────────────────────────────────────┤
│ Active design                                                │
│ L-bracket 03 · 3f2a91bc                                      │
│ measured by FreeCAD 1.1.4                                    │
│                                                              │
│ Format   [ STEP ] [ STL ]                                    │
│ [ Export design ]                                            │
│                                                              │
│ Receipt                                                      │
│ l-bracket-03.step · 14,820 bytes                             │
│ SHA-256  9f2c1a…  [copy]                                     │
│                                                              │
│ ▸ Export the primitive instead                               │
└──────────────────────────────────────────────────────────────┘
```

**Design export.**
- Header: `Active design`, label, id8, `measured by …`.
- Artifact chips: script, STEP, native (when present), each with digest id8 and **Download** when
  the backend serves the kind.
- Format: STEP / STL (the only formats the backend accepts for a design).
- **Export design** posts `{ "design_id": "<64 hex>", "format": "step" | "stl" }` to `/export` with
  60 s budget; the response body is the file.
- Receipt: filename from `content-disposition` (basename, control characters and quotes stripped),
  real byte count, full `x-studio-digest` with copy. The receipt scrolls after 72 px. Do not show a
  digest when the header is absent; show `—` with the reason.
- Download through one transient anchor: object URL, `download`, `rel="noopener"`, click, remove,
  revoke. A failure shows `code: message` and is never dressed as success.

**Primitive export** (behind a disclosure when a design is active, shown directly otherwise).
- Help text: "A neutral file for the primitive parameters. A hand-off writes the same file and
  records the integration; it never launches the CAD tool."
- Target select: `Direct export (no hand-off)` plus every integration from `GET /integrations`,
  each with its status label (`available_via_neutral_file`, `native_api_unavailable`,
  `not_configured`). A `native_api_unavailable` target is allowed and warns that the file will not
  open the tool; a `not_configured` target is disabled with the registry note as the reason.
- Format: STEP / STL; disable a format the target's `capabilities` do not include.
- Button label follows the action and format: `Download STEP`, `Download STL`, `Hand off STEP`.
- Calls: `POST /export { kind, parameters, format }` for direct; `POST /handoff { integration_id,
  kind, parameters, format }` for a hand-off. 60 s budget.
- Receipt: `Saved <filename> · <n> bytes`, plus the digest when reported.

**States.** Idle, exporting (button spinner + disabled), success (receipt), error (inline
`role="alert"` with the envelope verbatim and **Retry**), no design (design section replaced by the
primitive section and a note), no artifacts, integration list loading/error.

**Backend calls.** `GET /integrations`, `POST /export`, `POST /handoff`, `GET
/design/{id}/artifact/{kind}`.

### 5.9 Primitive playground

**Purpose.** The old Inspector, re-homed as a tool: size a box, cylinder or sphere, look at the
tessellation the backend actually produces, export it, or hand it off. It is not part of a
conversation.

**Entry points.** Sidebar **Playground**; onboarding step 5; the **Open playground** action in
empty states; command palette.

**Layout.** Main area only (sidebar stays). Two columns: viewport `minmax(0, 1fr)` and a 320 px
parameter panel. Below 1200 px the panel becomes a bottom sheet 280 px tall.

```
┌─────────────────────────────────────────────────┬──────────────────────────────┐
│                                                 │ Primitive                    │
│                                                 │ [ Box ] [ Cylinder ] [ Sphere]│
│                                                 │                              │
│                 WebGL viewport                  │ Size X     [ 10.00 ] mm      │
│                                                 │ Size Y     [ 10.00 ] mm      │
│                                                 │ Size Z     [ 10.00 ] mm      │
│                                                 │ Subdivisions [ 1 ]           │
│                                                 │                              │
│                                                 │ Surface  [Shaded][Flat][Wire]│
│                                                 │                              │
│                                                 │ Bounds  10.00 × 10.00 × 10.00│
│                                                 │ Engine  analytic             │
│                                                 │ ⚠ preview tessellation …     │
│                                                 │ [ Export ]  [ Hand off ]     │
└─────────────────────────────────────────────────┴──────────────────────────────┘
```

**Elements.**
- **Kind** segmented control; changing kind keeps each kind's own last parameters (in memory).
- **Parameters** (numeric input + unit suffix; slider under each numeric field):
  - Box: `size_x`, `size_y`, `size_z` (0.1–2000 mm, step 0.5, default 10.00), `subdivisions`
    (integer 1–64, default 1).
  - Cylinder: `radius` (0.1–2000, default 5.00), `height` (0.1–2000, default 10.00),
    `radial_segments` (6–256, default 48), `height_segments` (1–64, default 1).
  - Sphere: `radius` (0.1–2000, default 5.00), `rings` (3–96, default 24), `sectors` (4–128,
    default 32).
- Invalid input (non-finite, ≤ 0, out of range, non-integer) is refused inline before the request,
  with the same rules the backend applies. The last valid preview stays on screen.
- **Surface**: Shaded (default), Flat, Wireframe. This is a render choice only; it sends no field.
- **Preview** `POST /preview` with `{ kind, parameters }`, 220 ms debounce, 8 s budget, abort the
  previous request, ignore out-of-order replies by generation. Keep the last good mesh on refusal.
  Show the response's `engine` and `warnings` verbatim.
- **Readouts**: bounds width/height/depth from the response (`—` when missing). Do not compute or
  display volume or surface area: the preview endpoint does not report them.
- **Export** opens the Export dialog with the current kind and parameters; **Hand off** opens it
  with the primitive section focused.
- **Imported STEP**: when the composer's import produced a view, show it in the viewport instead of
  the primitive, with `step_sha256` id8, `solids`, warnings and a prominent
  `View-only import — this is not a measured design` note. **Clear import** returns to the
  primitive. There is no file picker here: the import action lives in the composer, so there is one
  home for it.
- **Reset** restores the defaults for the current kind.

**States.** Empty (first visit: defaults are previewed automatically), loading, error, refused
parameters, imported, backend unavailable (`503 geometry_worker_unavailable`).

**Backend calls.** `POST /preview`, `GET /integrations` (hand-off targets), `POST /export`,
`POST /handoff`. An imported view was fetched by the composer with `POST /import`.

### 5.10 Settings

**Purpose.** Every durable preference, credential status and connection fact in one dialog.

**Entry points.** Sidebar **Settings**, Ctrl/Cmd+,; status-bar connection segment (opens
Connection); a model-popover **Open API keys** link (opens Models & API keys); a banner's
**Open settings** action.

**Layout.** Modal 960 × 720 (max 92 vw × 88 vh), `--sheet`, `--radius-xl`, 1 px `--hairline`,
`--shadow-modal`. Left nav 220 px with seven items; content scrolls; footer 56 px with `Close` and
the app version. Nav items are 36 px rows with a 20 px icon and a label; the active item has a
`--prussian` 2 px left bar and 10 % tint. Escape closes; focus is trapped and returns to the
trigger. Below 1100 px the nav becomes a horizontal scrolling strip at the top.

```
┌────────────────────────────────────────────────────────────────────────────┐
│ Settings                                                              ✕    │
│ ┌──────────────────┬─────────────────────────────────────────────────────┐ │
│ │ General          │ Appearance                                          │ │
│ │ Models & keys    │ Theme      ( ) Light  ( ) Dark  (•) System           │ │
│ │ CAD tools        │ Density    (•) Comfortable  ( ) Compact             │ │
│ │ Connection       │ Motion     (•) Follow system  ( ) Reduced  ( ) Full │ │
│ │ Data & privacy   │ Start-up   (•) New chat  ( ) Restore last chat      │ │
│ │ Shortcuts        │                                                     │ │
│ │ About            │                                                     │ │
│ └──────────────────┴─────────────────────────────────────────────────────┘ │
│ Close                                                          v0.1.0      │
└────────────────────────────────────────────────────────────────────────────┘
```

**5.10.1 General.**
- **Theme**: Light / Dark / System (default System). Applies immediately; persists as a preference
  (not a secret). The selected option is a radiogroup.
- **Density**: Comfortable (default) / Compact. Applies immediately.
- **Motion**: Follow system (default), Reduced, Full. Reduced forces reduced behaviour even when the
  OS does not ask; Full cannot override an OS reduce request for large movements. One sentence under
  the control says so.
- **Start-up**: New chat (default) / Restore last conversation. "Restore" opens the last conversation
  if it still exists; otherwise a new chat.
- **Language**: `English` only, disabled, with the note "This build ships one language."
- **Check for updates**: disabled with "This build has no update endpoint." No fake version check.
- **Reset preferences**: a text button that resets theme, density, motion and start-up after a
  confirm. It does not clear history, keys or designs.

**5.10.2 Models & API keys.**
- Honesty note at the top: "Keys are sent once to the local backend and stored on this machine.
  They are never returned to this window, never logged and never placed in browser storage."
- **Provider list** from `GET /providers` and `GET /settings`, one card per provider:
  - name, id, status badge (`Configured`, `Not configured`, `Unavailable`, `Subscription CLI`);
  - credential source sentence: `Key stored in Studio settings (OPENAI_API_KEY)`, `Key loaded from
    the environment (OPENAI_API_KEY)`, `Uses the subscription session already signed in on this
    machine.`, or `No credential`;
  - `notes` from the provider record, verbatim;
  - `reason` when `available === false`, verbatim;
  - for `openai`/`openrouter`: a password field (`Show` eye toggle while typing only), **Save key**,
    and **Clear key** (enabled only when `source === "stored"`). The field is cleared on submit and
    whenever the section is closed. Show the backend's 422 message verbatim. An environment key
    shows a note that it must be removed in the backend's environment;
  - for `claude_code`, `codex_cli`, `opencode_cli`: no key field; show the CLI status and the
    subscription note;
  - **Load models** / **Test**: opens the model list for that provider (see §5.4's model popover)
    with the consent rule; a 403 consent refusal shows **Grant consent and load models**.
- **Default model**: a per-provider select of the last used model id; stored locally per provider,
  never presented as a backend fact. Clearing it leaves the picker on `default` for CLIs.
- **Legacy alias**: `codex` is folded into `codex_cli`; never render two rows for the same route.

**5.10.3 CAD tools.**
- **Build targets** from `GET /providers/cad` (bearer, live probe): one row per provider with
  display name, id, mode (`opt-in` / `external`), availability, version or `—`, `reason` when
  unavailable, `measured_by`. **Re-probe** reruns the call. Show the probe time.
- **Integrations** from `GET /integrations`: a table with name, category, platforms, status,
  capabilities and notes. Statuses: `available_via_neutral_file` (`--stamp`),
  `native_api_unavailable` (`--redline-ink`), `not_configured` (`--construction`). Never call an
  integration "connected".
- A note: "CAD targets build; integrations receive neutral files. A hand-off never launches the
  tool."
- Selecting a target here is the same session choice as the composer's CAD chip; it is never
  persisted across launches.

**5.10.4 Connection.**
- Fact rows: Status (`Healthy` / `Unreachable`), Origin (`http://127.0.0.1:<port>`), Mode (`Desktop
  app` / `Browser`), Backend version, Health (`ok` or the error), STEP export (`step_available`),
  Geometry worker (`state`, `version` or `—`, `design_available`), Token (`In memory only (not
  displayed)`), Token source (`Desktop bridge` / `Entered in this window` / `Backend token file`).
- **Reconnect** re-runs the bridge handshake in desktop mode or reuses the current token in browser
  mode; if the backend restarted, the old token is refused and the dialog asks for the new one.
- **Disconnect** clears the token from memory and returns to the boot/setup state. It does not stop
  the backend process.
- **Run setup again** opens the onboarding wizard at step 1.
- Notes: the token changes on every backend launch unless the backend was given
  `DAWN_CAD_STUDIO_TOKEN`; the backend refuses cross-origin pages by design.

**5.10.5 Data & privacy.**
- **Local history** toggle (default on): when off, conversations and messages live in memory for
  the session only; nothing is written to IndexedDB. Turning it off does not delete existing history;
  the delete action is separate.
- **Clear history**: confirm dialog; deletes the local conversation store, drafts and saved model
  preferences. It does not delete backend designs, artifacts or the journal, and the dialog says so
  with the count of conversations.
- **What is stored where** table:

| Data | Where | Survives restart |
|---|---|---|
| Bearer token | This window's memory | No |
| API keys | Backend data directory (`studio-settings.json`) | Yes, until cleared |
| Conversations, messages, drafts | This device (IndexedDB) | Yes, unless history is off |
| Designs, artifacts, journal | Backend data directory (`studio-journal.sqlite3`, `artifacts/`) | Yes |
| Theme, density, motion, start-up, panel widths, model preference | This device (localStorage) | Yes |
| Telemetry | Nowhere — none is collected | — |

- **Open data folder**: only in desktop mode, through the shell bridge; otherwise show the path as
  read-only text when the backend or shell reports it, or `—`.
- One sentence: "Nothing leaves this machine unless you tick consent for a remote provider and send
  a prompt."

**5.10.6 Keyboard shortcuts.** A read-only, grouped table of the shortcuts in §9, with a search
field when the list exceeds one screen. Each row shows the action and the key caps; platform
modifiers render as `⌘` on macOS and `Ctrl` elsewhere.

**5.10.7 About.**
- App version, backend version, geometry worker version, build date, licence name.
- Open-source notices: Inter (OFL), IBM Plex Mono (OFL), Lucide (ISC), React (MIT), Three.js (MIT),
  and every other bundled dependency. A scrollable list with licence names; no external links
  required (the CSP allows none).
- A copyable diagnostics block (no secrets): app version, backend version, worker state, provider
  ids and statuses, CAD provider ids and statuses, last error code. Never include the token, keys,
  prompts or message text.
- "Dawn CAD runs locally. It does not phone home."

**States.** Per section: loading, ready, error (inline with the envelope verbatim and **Retry**),
read-only (no backend), unsaved (key field dirty), saved (brief inline confirmation), confirm-open.

**Backend calls.** `GET /providers`, `GET /settings`, `POST /settings`, `GET /providers/cad`,
`GET /integrations`, `GET /health`, `GET /providers/{id}/models?allow_remote=true`.

### 5.11 Command palette

**Purpose.** Reach anything in two keystrokes.

**Entry.** Ctrl/Cmd+K from anywhere; the sidebar search hint; the header `⌘K` chip.

**Layout.** Modal 640 px wide, top offset 120 px, `--sheet`, `--radius-xl`, `--shadow-modal`;
input 48 px with a search icon; results list max 420 px; footer hint row with `↑↓` navigate, `↵`
run, `esc` close.

```
            ┌──────────────── 640 px ────────────────┐   ← 120 px from the window top
            │ ⌕   Search conversations, actions…      │   input 48 px
            ├─────────────────────────────────────────┤
            │ CONVERSATIONS                           │
            │  L-bracket for 200 N           2 h ago  │
            │ ACTIONS                                 │
            │ ▸ New chat                      Mod+N   │   ← active row
            │   Go to Builds                          │
            │ DESIGNS                                 │
            │   l-bracket · 3f9a0c21                  │
            │ SETTINGS                                │
            │   Models & API keys                     │   list max 420 px
            ├─────────────────────────────────────────┤
            │ ↑↓ navigate   ↵ run   esc close         │   footer hint row
            └─────────────────────────────────────────┘
```

**Groups and actions.**
- **Conversations** (max 5): title + relative time; opens the conversation.
- **Actions**: New chat; Go to Builds; Go to Logs; Go to Playground; Open Settings; Toggle sidebar;
  Toggle result panel; Toggle theme (Light/Dark/System); Reconnect; Run setup; Copy active design
  ID; Export active design; Clear conversation search.
- **Designs** (max 5, from the client store and journal): label + id8; opens the conversation and the
  design in the panel.
- **Settings** (max 5): jump to a settings section, deep-linked.

Search is fuzzy over labels and keywords; no result: "No matches for “<query>”." Empty query shows
recents and the six most useful actions. Keyboard only; the pointer works too.

**States.** Idle, searching, no results, action running (close immediately and show a toast).

**Backend calls.** None directly; actions call their own screens' endpoints.

### 5.12 Toasts and notifications

**Purpose.** Confirm a completed action or surface a non-blocking failure.

**Placement.** Bottom-right, 16 px above the status bar and 16 px from the right edge, stacked
upward, max 3 visible, 360 px wide.

```
                                   main window ──────────────────────────┐
                                                                         │
                                          ┌──────────── 360 px ───────┐  │
                                          │ ✓ Key saved            ✕  │  │  ← newest at the bottom
                                          └───────────────────────────┘  │
                                          ┌───────────────────────────┐  │
                                          │ ! Export failed: …     ✕  │  │
                                          │   detail line   [Retry]   │  │
                                          └───────────────────────────┘  │ 16 px from the right
                                            16 px above the status bar   │
  ───────────────────────────────── status bar ──────────────────────────┘
```

**Anatomy.** Icon, title (one line), optional detail (two lines max), optional action, close `✕`.
Success uses `--stamp`, error `--error`, info `--prussian`, warning `--redline`. Always include the
word; colour is not the message.

**Behaviour.**
- Success auto-dismisses after 5 s; errors stay until dismissed; warnings stay 8 s.
- Hover pauses the timer; focus moves into the toast only for errors with an action.
- `role="status"` for success/info, `role="alert"` for errors.
- Duplicate identical toasts collapse into one with a count.
- Examples: `Copied design ID`, `Saved l-bracket-03.step · 14,820 bytes`, `Key saved`,
  `Reconnected`, `Export failed: geometry_worker_unavailable — …`.

**Never** toast a value that the backend did not report, and never toast a design as verified.

### 5.13 Confirm dialogs

**Purpose.** Guard destructive or irreversible actions.

**Layout.** 420 px wide, `--sheet`, `--radius-xl`, `--shadow-modal`; title, one paragraph, a
consequence line in `--text-xs`, and two buttons: **Cancel** (secondary, focused by default) and the
destructive action (`--error` fill) or the primary action (`--prussian`).

```
        ┌────────────── 420 px ──────────────┐
        │ Delete “L-bracket for 200 N”?      │   title
        │ The conversation and its 14        │   one paragraph
        │ messages are removed from this     │
        │ machine.                           │
        │ Builds and the journal are kept.   │   consequence line (--text-xs)
        │                                    │
        │            [ Cancel ]  [ Delete ]  │   Cancel focused; Delete in --error
        └────────────────────────────────────┘
```

**Used for:** delete conversation; clear history; clear API key; disconnect; reset preferences;
clear loaded log rows (> 100); discard unsaved key text when closing settings.

**Rules.** Name the object and the count. Say what is **not** deleted. Enter triggers the focused
button, Escape cancels. Never put a destructive action first in tab order. Never use a confirm for
Stop.

### 5.14 Banners

**Purpose.** Persistent, non-modal state that changes what the app can do.

**Placement.** Full width at the top of the main column, below the conversation header; 40 px tall
(56 px when two lines); 1 px bottom border; icon, message, optional action, optional dismiss. The
thread scrolls beneath it.

```
┌ sidebar ┬──────────────── main column ─────────────────────────────┬ result panel ┐
│         │ Conversation title                 model · CAD    ⋯     │              │
│         ├──────────────────────────────────────────────────────────┤              │
│         │ ⚠ CAD pipeline unavailable — chat still works…  [Retry] ✕│ 40 px banner │
│         ├──────────────────────────────────────────────────────────┤              │
│         │ thread scrolls beneath                                   │              │
```

| Banner | Trigger | Copy | Action |
|---|---|---|---|
| Backend unreachable | Health poll or any request fails to connect | `Backend unreachable — <error>. Chat is unavailable.` | **Reconnect** / **Open settings** |
| Backend restarted | A 401 arrives while a token is held | `The backend restarted and this session's token is no longer valid.` | **Reconnect** |
| CAD pipeline unavailable | A geometry route answers 503 `geometry_worker_unavailable` | `CAD pipeline unavailable — chat still works; builds, drawings and exports do not.` | **Retry** / **Open logs** |
| No CAD target | Composer has no target | `No CAD tool selected. Design requests will ask you to choose one.` | **Choose CAD tool** |
| Consent required | A remote turn is attempted without consent | `<provider> needs your consent before a prompt leaves this machine.` | **Review consent** |
| Provider not configured | The selected provider is unavailable/unconfigured | `<provider> is not configured: <reason>` | **Open API keys** |
| Offline helper | `offline === true` | `No remote provider is configured. The local helper is template-only.` | **Set up a provider** |
| History off | Local history is off | `Local history is off. This conversation will disappear when you quit.` | **Turn on** |
| Chain broken | `/journal/verify` returns `ok: false` | `Journal chain broken at event <n>. Treat the log as untrusted.` | **Open logs** |
| Older backend | `design_available` absent | `This backend does not report design availability. Design features may be missing.` | none |

Banners are dismissible only while their condition is informational (history off, older backend).
Errors and broken-chain banners persist until resolved. Never stack more than two: the rest collapse
into a `+2 more` chip that opens Logs.

---

## 6. Element catalogue

Every interactive element and every persistent information display. Column meanings: **ID** is
stable for tests; **Type & options** gives the control type and its values with the default first;
**Binding** names the backend field or endpoint, or `local` for client-only state. "—" in Binding
means the element renders no backend value.

### 6.1 Shell

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| SH-01 | App grid | whole window | 3 columns + status row | boot, ready, panel open | — | `role="application"` not used; landmarks instead | — |
| SH-02 | Sidebar | left, 280/64 px | region | expanded, collapsed, overlay | Ctrl/Cmd+B | `<nav aria-label="Conversations">` | local |
| SH-03 | Main column | centre, flex | region | empty, thread, screen | — | `<main>` | — |
| SH-04 | Right panel | right, 420 px | region | closed, open, overlay | Ctrl/Cmd+J | `<aside aria-label="Design results">` | local |
| SH-05 | Splitter | panel left edge | drag | idle, dragging | drag 320–720; double-click 420; arrows ±20 px when focused | `role="separator"`, `aria-valuenow` | local |
| SH-06 | Status bar | bottom, 24 px | status line | connecting, connected, disconnected | — | `role="status"`, polite | `GET /health` |
| SH-07 | Connection segment | status left | button | connected, connecting, disconnected | click → Settings › Connection | `aria-label` includes the full state | `GET /health` |
| SH-08 | Backend version | status left | text | — | tooltip with service | — | `health.version` |
| SH-09 | Worker state | status left | text + dot | ready, starting, restarting, stopped, failed, unknown | tooltip with worker version | word + colour | `health.geometry_worker.state` |
| SH-10 | STEP capability | status left | text | shown, hidden | — | `STEP available` / absent | `health.step_available` |
| SH-11 | Build activity | status centre | text | none, running | click → Builds | — | journal/client store |
| SH-12 | No telemetry | status right | icon | static | tooltip | `aria-label="No telemetry is collected"` | — |
| SH-13 | App version | status right | text | — | — | — | app build |
| SH-14 | Boot card | full window | card | connecting, slow, error | Retry, Open setup | `role="status"`, `aria-busy` | `GET /health` |

### 6.2 Onboarding

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| OB-01 | Wizard dialog | full window | modal card 760×560 | open, step, closing | — | `role="dialog"`, `aria-modal`, labelled | — |
| OB-02 | Step rail | card left, 200 px | ordered list | done, current, pending | not focusable | `aria-current="step"` | local |
| OB-03 | Back | footer left | button | enabled, disabled on step 1 | Enter/Space | — | — |
| OB-04 | Set up later | footer left | text button | always | closes + banner | — | — |
| OB-05 | Continue / Finish | footer right | primary button | enabled, disabled + reason | Enter | `aria-disabled` with reason in `aria-describedby` | local |
| OB-06 | Origin field | step 1 | URL input | valid, invalid | paste; validation on blur and submit | label + error `role="alert"` | connection base URL |
| OB-07 | Token field | step 1 browser only | password input | empty, valid, invalid | paste; eye toggle | `aria-describedby` help | token (memory) |
| OB-08 | Show token | inside field | icon toggle | hidden, shown while typing | Space/Enter | `aria-pressed` | — |
| OB-09 | Test connection | step 1 | button | idle, testing, ok, error | Enter | — | `GET /health` |
| OB-10 | Provider list | step 2 | radio list | loading, ready, error | ↑/↓, Home/End, Enter | `role="radiogroup"` | `GET /providers`, `GET /settings` |
| OB-11 | Provider row | step 2 | radio card | configured, not configured, unavailable, subscription | select | one radio per row | `provider.configured`, `available`, `source`, `notes` |
| OB-12 | API-key field | step 2 | password input | empty, dirty, saving, error | type; Enter saves | label + error | `POST /settings` |
| OB-13 | Show key | inside field | icon toggle | hidden, shown while typing | Space/Enter | `aria-pressed` | — |
| OB-14 | Save key | step 2 | button | idle, saving, saved, error | Enter | — | `POST /settings` |
| OB-15 | Clear key | step 2 | text button | enabled only when stored | confirm-free, toast | — | `POST /settings {api_key:null}` |
| OB-16 | Consent checkbox | step 2 | checkbox | unticked, ticked | Space | label names provider + egress | sets `allow_remote` |
| OB-17 | Model combobox | step 2 | combobox + search | idle, loading, ready, consent, error, empty | type, ↑/↓, Enter, Esc | `role="combobox"`, `aria-activedescendant` | `GET /providers/{id}/models` |
| OB-18 | Free only | step 2 | checkbox | off, on | Space | — | `model.free` |
| OB-19 | Reload models | step 2 | icon button | idle, loading | Enter | `aria-label="Reload models"` | `GET /providers/{id}/models` |
| OB-20 | CAD provider card | step 3 | radio card | available, unavailable, probing | select | `role="radiogroup"` | `GET /providers/cad` |
| OB-21 | Re-probe | step 3 | button | idle, probing, error | Enter | — | `GET /providers/cad` |
| OB-22 | Test result row | step 4 | status row | pending, pass, fail, skipped | Retry per row | `role="status"` | health/models/cad |
| OB-23 | Destination | step 5 | radio | New chat (default), Playground | select | — | local |

### 6.3 Sidebar and conversations

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| SB-01 | App mark + wordmark | top left | static | — | — | mark `aria-hidden`; text "Dawn CAD" | — |
| SB-02 | Collapse | top right | icon button | expanded, collapsed | Ctrl/Cmd+B | `aria-label="Collapse sidebar"` / "Expand sidebar" | local |
| SB-03 | New chat | below header, full width | primary button | always | Ctrl/Cmd+N | — | local |
| SB-04 | Search conversations | below new chat | search input | empty, query, no results | Ctrl/Cmd+F; Esc clears | `type="search"`, label | local store |
| SB-05 | Result count | under search | text | hidden when empty | — | `aria-live="polite"` | local |
| SB-06 | Group header | list | heading | Pinned, Today, Yesterday, Previous 7 days, Earlier | — | `role="heading"` level 3 | local |
| SB-07 | Conversation row | list | button row | default, hover, selected, unread, running | click, ↑/↓, Enter | `aria-current="true"` when open | local store |
| SB-08 | Build dot | row right | 6 px dot | running, idle | tooltip | word in row's accessible name | journal |
| SB-09 | Design badge | row right | icon | verified, failed, unverified, none | tooltip | icon + text in name | client store |
| SB-10 | Row menu | row hover / right click | menu | closed, open | Shift+F10, Esc | `role="menu"` | local |
| SB-11 | Rename | inline row | text input | view, edit, error | F2, Enter, Esc | label "Conversation title" | local |
| SB-12 | Pin / Unpin | row menu | menu item | — | Enter | — | local |
| SB-13 | Delete conversation | row menu | menu item | — | Enter → confirm | — | local |
| SB-14 | Utility nav | sidebar bottom | 4 list items | default, hover, active | Tab, Enter | `<nav aria-label="Tools">` | — |
| SB-15 | Theme cycle | sidebar bottom | button | Light, Dark, System | Enter cycles; Shift+Enter reverse | `aria-label` includes current | preference |

### 6.4 Conversation view

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| CV-01 | Conversation title | header left | editable heading | view, edit, error | click/F2; Enter/Esc | `aria-label="Conversation title"` | local |
| CV-02 | Metadata line | under title | text | design, chat, empty | — | — | client store + `design.measured_by` |
| CV-03 | Header overflow | header right | menu | closed, open | Enter, Esc | `role="menu"` | local |
| CV-04 | Panel toggle | header far right | icon toggle | closed, open | Ctrl/Cmd+J | `aria-pressed` | local |
| CV-05 | Thread | centre | scroll region | empty, messages, pending | scroll; Home/End when focused | `role="log"`, polite | — |
| CV-06 | User message | thread, right | bubble | — | hover copy | — | client store |
| CV-07 | Copy user message | bubble hover | icon button | idle, copied | Enter | `aria-label="Copy message"` | — |
| CV-08 | Assistant header | thread | row | — | — | — | — |
| CV-09 | Provider chip | assistant header | static chip | API, CLI default, local offline | tooltip explains reported values | text label | response `provider`, `model`, `offline` |
| CV-10 | Usage | assistant header | text | reported, partial, none | tooltip | — | response `usage` |
| CV-11 | Reply duration | assistant header | text | measured, — | tooltip "round trip" | — | client timer |
| CV-12 | Copy reply | assistant hover | icon button | idle, copied, failed | Enter | `aria-label="Copy reply"` | — |
| CV-13 | Retry | assistant hover | icon button | enabled, disabled while pending | Enter | `aria-label="Retry this turn"` | `POST /chat` |
| CV-14 | Assistant text | thread | prose | — | select/copy | — | response `text` |
| CV-15 | Design card | under reply | card | collapsed, expanded, failed-open | click header, Enter | `aria-expanded` | response `design` |
| CV-16 | Design card actions | card footer | buttons | Open panel, Revise, Export | Enter | — | local / `POST /export` |
| CV-17 | Checks summary | card header | text | `5/5`, `2 failed`, `—` | tooltip lists statuses | — | `design.checks` |
| CV-18 | Measured table | card expanded | table | values, all `—` | — | `<table>` with headers | `design.measured` |
| CV-19 | Artifact chips | card expanded | chips | available, missing | copy; download opens Files | — | `design.artifacts` |
| CV-20 | Warnings | card expanded | list | none, n items | — | — | `design.warnings` |
| CV-21 | System notice | thread centre | pill | cancelled, refused, revised | — | `role="status"` | response/error |
| CV-22 | Error row | thread | alert card | error | Retry when safe | `role="alert"` | error envelope |
| CV-23 | Pending row | thread | row | working, stopping | Stop in composer | status announced once | — |
| CV-24 | Stage lines | pending row | list (max 3) | none, updating | — | `aria-live="polite"` throttled 500 ms | journal |
| CV-25 | Jump to latest | thread bottom | pill | hidden, shown | Enter | — | — |
| CV-26 | Empty state | thread centre | block | — | — | — | — |
| CV-27 | Suggestion card | empty state grid | button | default, hover, focus | Enter fills composer | — | — |
| CV-28 | No-CAD hint | empty state | inline note | shown, hidden | Choose → CAD popover | — | local |
| CV-29 | History-off notice | thread top | info pill | shown when off | — | `role="status"` | preference |

### 6.5 Composer

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| CO-01 | Prompt textarea | composer top | multiline text | empty, typing, over-limit, IME | Enter send, Shift+Enter newline | label "Message Dawn CAD"; `aria-describedby` counter | `POST /chat.prompt` |
| CO-02 | Character counter | bottom right | text | hidden < 3,800; shown; over-limit | — | `aria-live="polite"` only near limit | `prompt.length` |
| CO-03 | Send | bottom right | icon button | enabled, disabled + reason, sending | Enter/Ctrl+Enter | `aria-label="Send message"` | `POST /chat` |
| CO-04 | Stop | replaces Send | icon button | shown while pending | Ctrl/Cmd+. | `aria-label="Stop"` | abort fetch (the default backend cancels the build on disconnect) |
| CO-05 | Provider chip | toolbar left | button | configured, unconfigured, unavailable, no provider | Enter → popover | `aria-haspopup="dialog"` | `GET /providers` |
| CO-06 | Provider popover | above chip | dialog 320 px | loading, ready, error, consent | ↑/↓, Enter, Esc | `role="dialog"`, labelled | providers/settings |
| CO-07 | Provider row | popover | radio option | configured, unavailable, subscription | select | `aria-disabled` for unavailable | `provider.*` |
| CO-08 | Model combobox | popover | combobox | idle, loading, ready, consent, error, empty | type, ↑/↓, Enter, Esc | `aria-activedescendant` | models endpoint |
| CO-09 | Free only | popover | checkbox | off, on | Space | — | `model.free` |
| CO-10 | Reload models | popover | button | idle, loading | Enter | — | models endpoint |
| CO-11 | Consent checkbox | under composer | checkbox | shown (remote, unticked), ticked, hidden | Space | label + one-sentence description | sets `allow_remote` |
| CO-12 | CAD chip | toolbar right | button | none (attention), selected, probing | Enter → popover | `aria-label="CAD tool: …"` | `GET /providers/cad` |
| CO-13 | CAD popover | above chip | radio list | loading, ready, error, no providers | ↑/↓, Enter, Esc | `role="radiogroup"` | cad providers |
| CO-14 | CAD option | popover | radio | available, unavailable, selected | select; unavailable disabled | reason in `aria-describedby` | `available`, `reason`, `version` |
| CO-15 | Attach STEP | toolbar | icon button | enabled, disabled (no design backend) | Enter → picker | `aria-label="Import STEP"` | `POST /import` |
| CO-16 | Revise chip | above textarea | chip + clear | hidden, shown | × or Backspace clears | `aria-label="Revising …"` | `base_design_id` |
| CO-17 | Focus field | revise mode | single-line input | empty, valid, control-char error | Enter (no send), Esc clears | label "What should change?" | `POST /chat.focus` |
| CO-18 | Blocked reason | under toolbar | text | hidden, shown | — | `role="status"` | local validation |
| CO-19 | Draft indicator | toolbar right | text | saving, saved | — | — | local store |

### 6.6 Right result panel

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| RP-01 | Panel header | top, 44 px | row | — | — | — | — |
| RP-02 | Design switcher | header left | menu button | no design, one, many | Enter, ↑/↓ | `aria-haspopup="menu"` | client store |
| RP-03 | Tabs | header | tablist | 3D (default), 2D, Section, Data, Files, Revisions | ←/→, Home/End | `role="tablist"`, `aria-selected` | — |
| RP-04 | Close panel | header right | icon button | — | Esc | `aria-label="Close result panel"` | — |
| RP-05 | 3D canvas | 3D body | WebGL canvas | loading, ready, error, empty | drag orbit, wheel zoom, keys | `role="img"`, label lists keys + provenance | `design.view` |
| RP-06 | 3D toolbar | 3D bottom | icon toggles | Reset, Fit, Grid (on), Axes (on), Edges (on), Measure | Enter | `aria-pressed` on toggles | local |
| RP-07 | Render mode | 3D toolbar | segmented | Shaded (default), Flat | ←/→ | radiogroup | local |
| RP-08 | Measure tool | 3D toolbar | toggle | idle, pick 1, pick 2, result | click picks; Esc clears | status announcements | `design.view` geometry |
| RP-09 | 3D provenance | 3D footer | text | — | — | — | `design.provider`, `measured_by` |
| RP-10 | 2D SVG sheet | 2D body | SVG | loading, ready, error, empty | wheel zoom, drag pan | `role="img"`, label | `GET /design/{id}/drawing` |
| RP-11 | 2D toolbar | 2D bottom | buttons | −, %, +, Fit, Reset, Dimensions (on), Save PNG | Enter | — | local |
| RP-12 | 2D callouts | 2D sheet | labels | shown when bounds exist | — | — | `design.measured.bounds` |
| RP-13 | Section controls | Section top | segmented + number + toggle | XY/XZ/YZ, offset, Mid-plane (on), Run | ←/→, ↑/↓ on number | labels + units | section query |
| RP-14 | Section drawing | Section body | SVG | loading, ready, no loops, error | — | `role="img"` | `GET /design/{id}/section` |
| RP-15 | Section readouts | Section footer | text | exact, polyline, truncated | — | — | section response |
| RP-16 | Verified panel | Data top | status | verified, failed, unverified, no checks | — | icon + word | `design.verified`, `checks` |
| RP-17 | Identity block | Data | text + copy | — | copy id/head | — | `design_id`, `journal_head` |
| RP-18 | Measured table | Data | table | values, `—` | — | `<table>` | `design.measured` |
| RP-19 | Checks table | Data | table | passed, failed, not reported | — | status text in each row | `design.checks` |
| RP-20 | Declared block | Data | text | values, `—` | — | — | `material`, `tolerances` |
| RP-21 | Warnings | Data | list | none, n | — | — | `design.warnings` |
| RP-22 | File rows | Files | list | present, missing | Download | — | `design.artifacts` |
| RP-23 | Export design | Files | button | enabled | Enter → Export dialog | — | `POST /export` |
| RP-24 | Revision list | Revisions | list | empty, rows | select, Enter | `role="list"` | client + journal |
| RP-25 | Revision actions | Revisions | buttons | Open, Revise, Compare | Enter | — | `base_design_id` |
| RP-26 | Panel empty state | body | block | no design | Open playground | — | — |

### 6.7 Builds

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| BU-01 | Summary line | screen top | text | counts by status | — | — | journal + store |
| BU-02 | Search | toolbar | search input | empty, query, none | Esc clears | label | journal + store |
| BU-03 | Status filter | toolbar | multi-select | All (default) | Enter, Space | `aria-expanded` | derived status |
| BU-04 | Provider filter | toolbar | multi-select | all seen providers | — | — | `cad_provider` |
| BU-05 | Date filter | toolbar | select | All (default), Today, 7 d, 30 d | — | — | event time |
| BU-06 | Live updates | toolbar right | switch | on (default), off, paused | Space | `aria-checked` | journal poll |
| BU-07 | Refresh | toolbar right | icon button | idle, loading | Enter | `aria-label="Refresh builds"` | `GET /journal` |
| BU-08 | Export CSV | header right | button | enabled, empty | Enter | — | local file |
| BU-09 | Build table | body | table | loading, empty, rows, error | row click/Enter | `<table>` with caption | journal + store |
| BU-10 | Status badge | row | badge | 8 statuses (§5.6) | tooltip with evidence | icon + word | derived |
| BU-11 | Detail drawer | right, 360 px | panel | closed, open | Esc closes | `role="region"` | journal + design |
| BU-12 | Drawer actions | drawer footer | buttons | Open, Export, Download, Revise | Enter | disabled reasons shown | endpoints |
| BU-13 | Stale warning | above table | banner | shown on poll failure | Retry | `role="alert"` | journal |

### 6.8 Logs

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| LG-01 | Verify chain | header right | button | idle, verifying, ok, broken, error | Enter | — | `GET /journal/verify` |
| LG-02 | Chain badge | header | badge | OK, broken, unknown | tooltip with head | icon + word | verify response |
| LG-03 | Search | toolbar | search input | empty, query | 250 ms debounce | label | loaded rows |
| LG-04 | Type filter | toolbar | multi-select | all 15 types (plus any new type seen) | Space | `aria-expanded` | `event_type` |
| LG-05 | Range filter | toolbar | select | All (default), 5 min, 1 h, 24 h | — | — | `occurred_at` |
| LG-06 | Order | toolbar | select | Newest (default), Oldest | — | — | `sequence` |
| LG-07 | Live tail | toolbar | switch | on (default), off, paused | Space | `aria-checked` | journal poll |
| LG-08 | Clear view | toolbar | button | enabled, confirm | Enter | — | local rows |
| LG-09 | Copy | header | button | event selected, page | Enter | — | loaded rows |
| LG-10 | Export JSONL | header | button | enabled, empty | Enter | — | loaded rows |
| LG-11 | Event table | body | table | loading, empty, rows, error | row select | `<table>` | `GET /journal` |
| LG-12 | Chain cell | row | text | ok, broken, — | tooltip | word | derived |
| LG-13 | Event drawer | body bottom, 240 px | panel | closed, open | Esc | `role="region"` | selected event |
| LG-14 | Copy field | drawer | icon buttons | idle, copied | Enter | labels per field | event fields |
| LG-15 | Process log tab | screen tab | tab | available, unavailable | ←/→ | tablist | shell bridge |
| LG-16 | Poll warning | above table | banner | shown, hidden | — | `role="alert"` | poll error |

### 6.9 Exports

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| EX-01 | Dialog | centred modal | 560 px | open, busy, error | Esc closes when idle | `role="dialog"` | — |
| EX-02 | Design header | body top | text | design, none | — | — | `design.label`, id, `measured_by` |
| EX-03 | Artifact chip | body | chip + copy + download | available, missing, downloading | Enter | — | `design.artifacts`, artifact route |
| EX-04 | Format select | body | segmented | STEP (default), STL | ←/→ | radiogroup | `format` |
| EX-05 | Export design | body | primary button | enabled, exporting, error | Enter | — | `POST /export` |
| EX-06 | Receipt | body | block | hidden, success, error | scroll | `role="status"` | file response |
| EX-07 | Digest copy | receipt | icon button | idle, copied | Enter | — | `x-studio-digest` |
| EX-08 | Primitive disclosure | body bottom | disclosure | collapsed, expanded | Enter | `aria-expanded` | — |
| EX-09 | Target select | primitive | select | Direct (default) + integrations | — | label + status per option | `GET /integrations` |
| EX-10 | Primitive format | primitive | segmented | STL/STEP; disabled by capability | ←/→ | radiogroup | integration capabilities |
| EX-11 | Primitive action | primitive | button | Download STEP/STL, Hand off | Enter | — | `/export` or `/handoff` |
| EX-12 | Primitive receipt | primitive | text | hidden, saved, error | — | `role="status"` | file response |
| EX-13 | Warning note | primitive | note | native-unavailable, not-configured, none | — | — | integration status |

### 6.10 Primitive playground

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| PG-01 | Kind control | panel top | segmented | Box (default), Cylinder, Sphere | ←/→ | radiogroup | `preview.kind` |
| PG-02 | Parameter field | panel | number input + unit | valid, invalid, disabled | ↑/↓ step, Tab | label + error | `preview.parameters` |
| PG-03 | Parameter slider | under field | range | synced with input | arrows, PageUp/Down | `role="slider"` | same |
| PG-04 | Surface | panel | segmented | Shaded (default), Flat, Wireframe | ←/→ | radiogroup | local render |
| PG-05 | Viewport | left | WebGL canvas | loading, ready, error, imported | orbit/zoom/keys | `role="img"` | `POST /preview` |
| PG-06 | Bounds readout | panel | table | values, `—` | — | — | `preview.bounds` |
| PG-07 | Engine + warnings | panel | text/list | engine present, warnings | — | — | `preview.engine`, `warnings` |
| PG-08 | Export primitive | panel | button | enabled | Enter | — | `POST /export` |
| PG-09 | Hand off | panel | button | enabled, integrations empty | Enter | — | `POST /handoff` |
| PG-10 | Imported STEP banner | viewport top | status card | none, imported | Clear returns to the primitive | `role="status"` | composer `/import` response |
| PG-11 | Import metadata | banner | text | sha8, solids, warnings | copy | — | `step_sha256`, `solids`, `warnings` |
| PG-12 | Reset | panel | text button | enabled | Enter | — | local |

### 6.11 Settings

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| ST-01 | Settings dialog | centred modal | 960×720 | open, closing | Esc | `role="dialog"`, `aria-modal` | — |
| ST-02 | Nav | left, 220 px | list of 7 | active, hover | ↑/↓, Home/End | `role="tablist"` or nav | — |
| ST-03 | Theme | General | radio | Light, Dark, System (default) | ↑/↓ | radiogroup | preference |
| ST-04 | Density | General | radio | Comfortable (default), Compact | ↑/↓ | radiogroup | preference |
| ST-05 | Motion | General | radio | Follow system (default), Reduced, Full | ↑/↓ | radiogroup | preference |
| ST-06 | Start-up | General | radio | New chat (default), Restore last | ↑/↓ | radiogroup | preference |
| ST-07 | Reset preferences | General | text button | enabled | Enter → confirm | — | local |
| ST-08 | Provider card | Models | card | configured, not configured, unavailable, subscription | — | — | `GET /providers`, `/settings` |
| ST-09 | Key field | Models | password input | empty, dirty, saving, error | type, Enter saves | label | `POST /settings` |
| ST-10 | Show key | Models | icon toggle | hidden, shown while typing | Space | `aria-pressed` | — |
| ST-11 | Save key | Models | button | enabled when dirty | Enter | — | `POST /settings` |
| ST-12 | Clear key | Models | text button | stored only | Enter | — | `POST /settings` |
| ST-13 | Load / test models | Models | button | idle, loading, error | Enter | — | models endpoint |
| ST-14 | Default model | Models | select | `default` or a model id | ↑/↓ | — | local preference |
| ST-15 | CAD target list | CAD tools | radio list | available, unavailable | ↑/↓ | radiogroup | `GET /providers/cad` |
| ST-16 | Re-probe | CAD tools | button | idle, probing, error | Enter | — | `GET /providers/cad` |
| ST-17 | Integrations table | CAD tools | table | rows, loading, error | — | `<table>` | `GET /integrations` |
| ST-18 | Connection facts | Connection | definition list | — | — | — | `GET /health` |
| ST-19 | Reconnect | Connection | primary button | idle, connecting, error | Enter | — | bridge/health |
| ST-20 | Disconnect | Connection | text button | enabled when connected | Enter → confirm | — | local |
| ST-21 | Run setup again | Connection | text button | enabled | Enter | — | onboarding |
| ST-22 | Local history | Data | switch | on (default), off | Space | `aria-checked` | preference |
| ST-23 | Clear history | Data | destructive button | enabled, empty | Enter → confirm | — | local store |
| ST-24 | Storage table | Data | table | static | — | `<table>` | — |
| ST-25 | Open data folder | Data | button | desktop, unavailable | Enter | — | shell bridge |
| ST-26 | Shortcuts table | Shortcuts | table + search | — | — | `<table>` | — |
| ST-27 | About versions | About | text | — | — | — | health + build |
| ST-28 | Notices | About | list | — | — | — | bundled licences |
| ST-29 | Diagnostics | About | code block + copy | idle, copied | Enter | — | local, secret-free |
| ST-30 | Close | footer | button | — | Esc | — | — |

### 6.12 Palette and global

| ID | Element | Placement | Type & options (default) | States | Interaction / keys | Accessibility | Binding |
|---|---|---|---|---|---|---|---|
| CP-01 | Command palette | centred top modal | 640 px | open, searching, no results | Ctrl/Cmd+K; Esc | `role="dialog"` | — |
| CP-02 | Palette input | top | search input | empty, query | type; ↑/↓; Enter | `role="combobox"` | — |
| CP-03 | Result group | list | group | Conversations, Actions, Designs, Settings | — | group label | — |
| CP-04 | Result row | list | option | default, active | Enter runs | `aria-selected` | — |
| CP-05 | Palette footer | bottom | hints | — | — | — | — |
| GL-01 | Toast | bottom right | status card | success, error, warning, info | dismiss; action | `role="status"` / `alert` | — |
| GL-02 | Toast action | toast | button | present, absent | Enter | — | action |
| GL-03 | Confirm dialog | centred | 420 px | open | Esc; Enter on focused | `role="alertdialog"` | — |
| GL-04 | Banner | main top | bar | shown, dismissed | action; dismiss when allowed | `role="status"` / `alert` | condition |
| GL-05 | Banner action | banner | button | present | Enter | — | action |
| GL-06 | Skip link | first focusable | link | hidden until focus | Enter → thread | "Skip to conversation" | — |

---
## 7. Key flows

Each flow is written as the UI's sequence. Request bodies are exact; responses are the fields the
UI reads.

### 7.1 First run

1. The shell starts the backend (or the user points the browser build at one). The boot card shows
   `Connecting to the local backend…` and starts `GET /health` with a 5 s budget.
2. No stored connection exists. The onboarding wizard opens at step 1.
3. In desktop mode the bridge returns `{ baseUrl, token }`; validate the URL (loopback, explicit
   port, no credentials/query/hash) and the token (16–128 characters) before using either. In
   browser mode the user enters both; the same validation applies.
4. **Test connection** calls `GET /health`. On success show `service`, `version`, `design_available`
   and `step_available`. On failure show the error and keep the user on step 1.
5. Step 2 loads `GET /providers` and `GET /settings` in parallel. The user picks a provider. For
   `openai`/`openrouter` they paste a key and press **Save key**; the UI posts
   `{ "provider": "openai", "api_key": "<key>" }`, clears the field, and re-renders from the
   returned settings shape. For a CLI they tick nothing and rely on the CLI's own sign-in.
6. If the provider is not `local`, the user ticks **Allow this provider to receive my prompts**.
   Only then is `allow_remote: true` possible.
7. The model list loads with `GET /providers/{id}/models?allow_remote=true`; the user picks a model
   (API-key providers must) or keeps `default` (CLIs may).
8. Step 3 calls `GET /providers/cad` and lists the live probe. The user selects a tool; nothing is
   preselected. **Re-probe** refetches.
9. Step 4 runs the three checks and shows real values. Continue is enabled when the backend and
   provider checks pass.
10. Step 5 summarises the choices and lands on a new chat or the playground. If the user chose
    **Set up later**, close the wizard and show the `No CAD tool selected` and/or
    `Provider not configured` banner as applicable.

### 7.2 A normal chat turn

1. The user types a prompt (≤ 4,096 characters), a provider is selected and configured, and consent
   is ticked when required.
2. Send clears the composer, appends the user message locally, and appends a pending row. The status
   bar records a turn in flight.
3. The client posts:

   ```json
   {
     "provider": "claude_code",
     "model": "sonnet",
     "prompt": "Explain the difference between a fillet and a chamfer.",
     "allow_remote": true
   }
   ```

   Omit `model` only for a CLI that should use its own default. Omit `cad_provider` for a chat-only
   turn. Never send `base_design_id` or `focus` unless the user is revising a design.
4. The client deadline is `design_turn_budget_seconds + 300` seconds for every chat turn (70 minutes
   when the field is absent), as in the original UI: a subscription CLI can take minutes even
   without a build. A user **Stop** aborts the fetch and shows `Cancelled — the turn was stopped.`
   With the default backend the disconnect also cancels a running build. Mark the Builds row
   `Cancelled` only once the journal's `design.cancelled` arrives (§11 #8).
5. While waiting, the pending row shows the pulse, the elapsed clock and any real stage lines from
   the journal. There is no streaming and no percentage.
6. On success, render the whole `text` at once. Show `provider` and `model` exactly as returned,
   `offline`, the round-trip duration, and `usage` if not null. If `design` is present, handle it as
   §7.3.
7. Append the assistant message to the local store, update `updatedAt`, re-sort the sidebar, and
   clear the pending row. The journal poller continues; the `chat.turn` event appears in Logs.

Errors:
- `400 missing_api_key` / `provider_not_configured`: show the message; offer **Open API keys**.
- `400 provider_not_configured` mentioning consent: show **Grant consent**.
- `503 provider_unavailable`: show the reason; the turn is not retried automatically.
- `504 provider_timeout`: show it; offer **Retry**.
- Network failure: `Could not reach the backend at <origin>.` with **Reconnect**.
- Timeout of the client deadline: distinguish it from a cancellation in the copy.

### 7.3 A design turn with a build

1. The user selects a CAD target (or the conversation already has one) and sends a design prompt.
   The request is the same as §7.2 plus `"cad_provider": "freecad"`.
2. The pending row starts. The journal poller moves to 1 s.
3. The backend decides whether the turn is a design turn. With a remote provider and a CAD target it
   is always a design turn; with the `local` provider it is template-only. The same request may
   return prose only when no design candidate is found.
4. On success the response includes `design` (a `DesignResult`) and `usage`. Validate the design
   before use: `design_id` 64 lowercase hex, `provider`, `measured`, `checks[]`, `view.positions`
   and `view.indices` present, `verified` boolean. Refuse a malformed design and show
   "The backend returned a design this app cannot display."
5. Store the design in the conversation's design list; make it active; open the right panel if this
   is the conversation's first design. Do **not** claim the drawing is ready before the drawing
   request succeeds.
6. Render the assistant text and the design card. The card's summary comes from
   `design.checks[].status`; `verified` comes only from `design.verified`.
7. The right panel loads the 3D tab from `design.view` immediately. The 2D tab loads
   `GET /design/{id}/drawing?views=front,top,right,iso` when opened (20 s, cached). The Section tab
   loads `GET /design/{id}/section` when opened. Files come from `design.artifacts`.
8. Journal events for the design appear: `design.intent`, `provider.build.requested`,
   `provider.build.completed`, `view.imported`, `artifact.stored` (×N), `design.compiled` (OCP
   only), `design.measured`, `design.checked`. The Builds row moves to `Verified` / `Checks failed`.
9. After the design arrives, run `GET /journal/verify` once. Light `Chain OK` only on `ok: true`.
10. If a check failed, expand the card automatically and keep the panel open on Data. Do not
    auto-retry.

### 7.4 A failed build

There are five distinct failures; the UI must not merge them.

| Failure | Evidence | UI |
|---|---|---|
| No CAD target | `chat` response is prose with the backend's provider-choice message; no `design` | Show the message; append a **Choose CAD tool** action under the message; do not mark the turn failed |
| Design rejected | `design.rejected` event; a 4xx/5xx envelope on a direct `/design` call; no `design` in the response | Show the envelope verbatim; Builds row `Rejected`; offer **View events** and **Revise** |
| Build failed | `provider.build.failed`; response error code such as `provider_unavailable`, `provider_subprocess_error`, `design_rejected` | Error row with `code: message`; Builds row `Build failed`; offer **Retry** only when the code is retryable (timeout, worker unavailable) |
| Geometry unavailable | `503 geometry_worker_unavailable` on any geometry route | Global banner (`CAD pipeline unavailable`, with the backend's detail); chat still works; Builds/Logs show what is known |
| Worker timeout (development worker only) | `504 geometry_worker_timeout`: the 120 s ceiling of the opt-in Python worker | Say `The development geometry worker exceeded its 120 s limit.`; offer **Check builds**, because that worker may still finish and journal the design |

Never show a failed design as verified. Never substitute zeros for missing measurements. Keep the
assistant's prose; the failure lives in the card, the error row and the events.

### 7.5 Revising a design

1. **Revise** is available on a design card, in the panel's Revisions tab, in the Builds drawer, and
   from the command palette when a design is active.
2. It sets revise mode: a chip above the composer reads `Revising <label> · <id8>`, and the optional
   **Focus** field appears (max 1,024 characters; trimmed; control characters other than newline are
   refused inline).
3. On send, the body adds `base_design_id` and, when present, `focus`:

   ```json
   {
     "provider": "claude_code",
     "model": "sonnet",
     "prompt": "Add a 4 mm fillet to the upright.",
     "allow_remote": true,
     "cad_provider": "freecad",
     "base_design_id": "<64 lowercase hex>",
     "focus": "the upright-to-base junction"
   }
   ```

4. Refusals to show verbatim, in this order:
   - `400 focus_requires_base_design` (a UI bug if it ever happens);
   - `400 edit_requires_design_turn` (no CAD target — open the CAD picker);
   - `400 edit_requires_model` (the `local` provider cannot revise — disable Revise for `local`);
   - `404 design_not_found` (the design is not in the backend store);
   - `502 base_design_unavailable` (the stored script cannot be used; do not retry blindly).
5. On success the response contains a **new** `design_id`. Append it to the revision list with the
   base id, make it active, and leave the base untouched. Say `Revision created` in the card, never
   "updated".
6. The backend does not return `base_design_id` in `DesignResult`; the lineage is the client's
   record plus the `chat.turn` journal event. If the client lost the record, show the design as a
   root, not as a revision.

### 7.6 Export and hand-off

1. Open Export from a design card, the Files tab, the Builds drawer, Ctrl/Cmd+Shift+E, or the
   playground.
2. **Design export**: choose STEP or STL, press **Export design**. POST
   `{ "design_id": "<64 hex>", "format": "step" }` to `/export` with a 60 s budget.
3. The response is the file. Read `content-disposition` for the filename (basename only; strip
   control characters and quotes), `x-studio-digest` for SHA-256, `x-studio-design-id`,
   `x-studio-artifact-kind` and `x-studio-handoff`. If the filename is missing, use
   `dawn-cad-studio-<id8>.<ext>` with `step`/`stl`.
4. Save through one transient anchor, then show the receipt: filename, real byte count, full digest
   with copy. Do not show a digest the backend did not send.
5. **Artifact download**: `GET /design/{id}/artifact/{script|step|fcstd|stl}`. The body is the file;
   the same header rules apply. A missing artifact returns the error envelope, shown verbatim.
6. **Primitive export**: with no design, or behind the disclosure, POST
   `{ "kind": "box", "parameters": { "size_x": 10, "size_y": 10, "size_z": 10 }, "format": "step" }`
   to `/export`, or `{ "integration_id": "freecad", "kind": "box", "parameters": {…}, "format":
   "step" }` to `/handoff`.
7. A `native_api_unavailable` integration is allowed and warns "This writes a neutral file; it will
   not open <name>." A `not_configured` integration is disabled with the registry note. A format the
   integration does not list in `capabilities` is disabled.
8. Every failure shows the envelope verbatim, is written to Logs as an export error, and is never
   presented as success. Toasts for success only.

### 7.7 Adding and clearing an API key

1. Settings › Models & API keys (or the onboarding key form, or **Open API keys** from an error).
2. Only `openai` and `openrouter` have key fields. Type the key; the field is `type="password"` with
   an eye toggle that reveals it only while the field is focused and being edited.
3. **Save key** posts `{ "provider": "<id>", "api_key": "<key>" }` to `/settings`. On success the
   field clears immediately, the provider card re-renders from the response, and a toast says
   `Key saved`. The key is never written to React state beyond the input's own value, never logged,
   and never put in a URL.
4. Validation failures (`422 invalid_request`, details such as `API key must not contain whitespace`)
   are shown under the field. The key is not echoed in the error.
5. **Clear key** is enabled only when `source === "stored"`. It posts `{ "provider": "<id>",
   "api_key": null }` after a confirm. The card then shows `Not configured` (or `Environment` if an
   environment key exists).
6. When `source === "environment"`, the clear button is disabled and the note says the key comes from
   the backend's environment and must be removed there.
7. When `source === "subscription"`, there is no key field; the card says the CLI's own sign-in is
   used.

### 7.8 Switching the CAD tool

1. Open the composer's CAD chip or Settings › CAD tools. Both read `GET /providers/cad` (bearer).
2. The list shows each provider's name, id, mode, availability, version and reason. Unavailable rows
   are disabled. No row is preselected.
3. Select one. The chip updates to `CAD: <name> <version>`; the value lives in memory for the
   session and is never persisted.
4. The next turn sends `cad_provider`. Existing designs keep their original provider and version in
   the panel; switching the target does not rebuild anything.
5. Choose **No CAD tool (chat only)** to clear the target. The chip returns to the attention state,
   and design requests will ask again. The current conversation's designs stay visible.
6. If the probe fails (`503` worker down), show the error and keep the last successful list visible
   with a `Stale` label; never silently empty the list.

### 7.9 Reading logs and verifying the chain

1. Open Logs. Load `GET /journal?after=0&limit=200` (10 s budget).
2. Render newest first. Poll with `after=<next_after>&limit=200`; when `has_more` is true, drain up
   to 20 pages before rendering the batch.
3. **Verify chain** calls `GET /journal/verify`. Show `Chain OK · <event_count> events · head
   <id8> · verified <time>` only on `ok: true`; otherwise `Chain broken at <first_bad_sequence>` and
   mark rows from that sequence onward `broken`.
4. Filter by type, range and text; the table and the row count update without a request.
5. Select a row to open the detail drawer; copy any field; **Export** writes the filtered rows as
   JSONL, including `payload`, digests and timestamps.
6. A failed poll shows the stale warning and does not change the badge. A successful poll never
   clears a `broken` verdict until the next explicit verify.
7. The **Backend log** tab appears only when the shell bridge exposes one; otherwise it explains
   that there is no endpoint.

### 7.10 Reconnecting after the backend restarts

1. The backend mints a new token on each launch (unless `DAWN_CAD_STUDIO_TOKEN` is set). The old token
   now yields `401 unauthorized`.
2. The next request shows the `Backend restarted` banner. Do not retry with the old token.
3. In desktop mode, **Reconnect** asks the shell for a fresh `{ baseUrl, token }` and re-runs
   `GET /health`; it resumes the current conversation if the same data directory is still in use.
4. In browser mode, **Reconnect** opens Settings › Connection; the user pastes the new token from
   `<data-dir>/studio-token` (or the value the shell prints). Validate it as in §7.1.
5. After success, reload `GET /health`, `GET /providers`, `GET /providers/cad` and `GET /settings`,
   then resume the journal from the last known sequence. Local conversations and messages are
   unaffected; designs are re-read from the backend by id.
6. If the backend restarted with a **different data directory**, designs and journal events from the
   old run are gone. Say so: `Connected to a backend with a different data directory; earlier
   designs are not available.` Do not show them as if they loaded.

---

## 8. Motion

### 8.1 Principles

1. **Explain change.** Motion answers "where did this come from?" or "what changed?". If it answers
   neither, delete it.
2. **Small, quick, settled.** 4–12 px translations, 0.98–1.0 scale, 90–280 ms. Nothing bounces,
   springs, floats, glows, blurs or parallaxes.
3. **Cheap properties.** Animate `transform` and `opacity`; colour/border changes are ≤ 90 ms
   transitions. Do not animate layout in loops. For panel resize, the drag is direct; the release
   snaps without easing.
4. **Interruptible.** Any pointer, key or wheel input during an entrance completes it. Move focus at
   the start of a transition, not the end. Never block input for an animation.
5. **Direct manipulation is never smoothed.** Orbit, wheel zoom, slider scrub, typing, scrolling,
   dragging the splitter and keyboard navigation respond immediately. No inertia, no damping.
6. **No idle motion.** Nothing loops while the app is idle. The only repeating motion is the working
   indicator while a real turn is in flight; it stops when the turn ends.
7. **Honest motion.** Never tween a number, never fake progress, never type out a reply, never
   shimmer a skeleton. A changed value crossfades in 90 ms.
8. **Reduced motion.** Under `prefers-reduced-motion: reduce` or Settings › Motion = Reduced, every
   translate, scale, slide and pulse is removed; only opacity crossfades of ≤ 90 ms remain. Smooth
   scrolling becomes instant.

### 8.2 Tokens

```css
:root {
  --motion-instant: 90ms;   /* hover, press, colour, focus-adjacent changes */
  --motion-fast:    140ms;  /* chips, carets, small reveals, tab content */
  --motion-base:    200ms;  /* messages, toasts, dialogs, tab indicator */
  --motion-panel:   260ms;  /* result panel, sidebar overlay, drawer */
  --motion-slow:    320ms;  /* onboarding step change, theme crossfade */

  --ease-standard: cubic-bezier(0.2, 0, 0, 1);  /* decisive start, long settle */
  --ease-enter:    cubic-bezier(0, 0, 0.2, 1);  /* decelerate in */
  --ease-exit:     cubic-bezier(0.4, 0, 1, 1);  /* accelerate out */
}
```

Exits run at ~70 % of the matching entrance duration. No stagger chain may exceed 240 ms total.

### 8.3 Catalogue

| Interaction | What moves | Duration / easing | Notes |
|---|---|---|---|
| Button hover | background/border colour | `instant`, linear | no lift |
| Button press | `scale(0.98)` while pressed | `instant` | releases on pointer up |
| Focus ring | nothing | — | never animated |
| Sidebar collapse | width 280 ↔ 64; labels fade | `base`, `standard` | content reflows; no bounce |
| Panel open | `translateX(12px → 0)` + opacity; chat reflows | `panel`, `standard` | close 180 ms, `exit` |
| Panel tab switch | content crossfade; indicator slides | indicator `base`; content `fast` | no directional slide |
| Dialog open | `scale(0.98 → 1)` + opacity; backdrop fades | `base`, `enter`; backdrop `fast` | focus trapped at once |
| Dialog close | opacity → 0 | `fast`, `exit` | restore focus immediately |
| Toast enter | `translateY(8px → 0)` + opacity | `base`, `enter` | exit `fast`, `exit` |
| Message enter (user) | `translateY(6px → 0)` + opacity | `base`, `enter` | from the composer's direction |
| Message enter (assistant) | opacity only | `base`, `enter` | the whole block, no typing |
| Pending indicator | three dots pulse | 1.2 s loop while in flight | static under reduced motion |
| Stage line add | opacity + 4 px | `fast`, `enter` | real journal events only |
| Jump-to-latest pill | opacity + 4 px | `fast` | — |
| Provider/CAD popover | opacity + 4 px, origin at the chip | `fast`, `enter`; exit ~100 ms | focus moves in immediately |
| Listbox active row | background tint | `instant` | keyboard must feel instant |
| Autocomplete results update | no motion | — | — |
| Working → reply | pending row fades out, reply fades in | `base` | one crossfade |
| Error row | opacity + 4 px | `base`, `enter` | `role="alert"` fires at once |
| Toast stack reflow | remaining toasts move up | `fast`, `standard` | no spring |
| Theme switch | whole-frame crossfade via View Transitions when available, else instant | `slow` | no colour tween |
| Onboarding step | content fade + 8 px; rail marker slides | `base`, `standard` | Back/Continue never blocked |
| Command palette | `scale(0.99 → 1)` + opacity | `fast`, `enter` | input focused immediately |
| 3D measure pick | the pick marker settles from `scale(1.06)` | `fast` | value appears whole |
| 3D section plane change | plane fades/slides to the new offset | `panel` | label crossfades, never counts |
| 2D view load | opacity only | `fast` | no plotter wipe, no draw-in |
| Build status change | badge crossfade | `fast` | icon and word change together |
| Sidebar row build dot | pulse while running | 1.2 s loop | stops with the build |

**Streaming note.** The backend answers `/chat` with one JSON body after the whole turn. Do not
simulate a stream, a caret, a typewriter or token-by-token text. Show the working state, then render
the reply in one block. If a future backend adds SSE, add a caret and incremental text only then,
and keep the reduced-motion behaviour.

### 8.4 Reduced motion and the setting

- Implement the setting as `data-motion="full|reduced"` on the root; when `reduced`, set every
  motion token to `0ms` and remove transforms in one stylesheet rule set. Do not scatter checks.
- `Follow system` (default) reads `prefers-reduced-motion`.
- `Reduced` forces the reduced behaviour even when the OS does not ask.
- `Full` cannot override an OS reduce request for large movements (panel slides, onboarding, theme
  crossfade); say so in one sentence under the control.

---

## 9. Keyboard shortcuts

"Mod" is `⌘` on macOS and `Ctrl` elsewhere. Shortcuts are ignored while typing in a text field,
except those marked "always".

| Keys | Action |
|---|---|
| Mod + K | Open the command palette (always) |
| Mod + N | New chat (always) |
| Mod + B | Toggle the sidebar |
| Mod + J | Toggle the result panel |
| Mod + , | Open Settings (always) |
| Mod + F | Focus conversation search |
| Mod + Shift + F | Search within the open conversation |
| Mod + L | Focus the composer |
| Mod + Enter | Send the prompt from anywhere in the composer (always) |
| Enter / Shift + Enter | Send / newline in the composer |
| Mod + . | Stop the in-flight turn (always) |
| Mod + 1 … 6 | Result panel tabs: 3D, 2D, Section, Data, Files, Revisions |
| Mod + Shift + E | Export the active design |
| Mod + Shift + V | Paste as plain text in the composer |
| Escape | Close the topmost layer: palette → popover → dialog → panel overlay → drawer |
| `?` | Open Settings › Keyboard shortcuts (when not typing) |
| ↑ / ↓ | Move in lists, menus, tabs, the palette |
| Home / End | First / last item in a list or tab strip |
| ← / → | Move between tabs; adjust segmented controls |
| Space | Toggle a checkbox, switch or pressed button |
| Enter | Activate the focused item; commit an inline rename |
| F2 | Rename the selected conversation |
| Shift + F10 / ContextMenu | Open the row context menu |
| Delete | Delete the selected conversation (after confirm) |
| Tab / Shift + Tab | Move focus; never trapped except in dialogs |
| Page Up / Page Down | Scroll the thread by one viewport |
| Mod + Home / Mod + End | Jump to the first / last message |
| 3D canvas: arrows / `+` `=` / `-` `_` / `0` | Orbit 15° / zoom in / zoom out / reset |
| 3D canvas: wheel / drag | Zoom / orbit (immediate) |
| 2D canvas: wheel / drag | Zoom around the pointer / pan (immediate) |
| Slider: arrows / Page keys / Home / End | ±1 step / ±10 steps / bounds |

Shortcuts are discoverable: every menu item shows its shortcut on the right, and the palette lists
actions with their keys.

---
## 10. Backend connection

The backend is the Rust service **`dawn-cad-studio`** (crate `backend/crates/dawn-cad-studio`). It owns the
HTTP front door, the token and settings stores, the chat providers and the geometry pipeline. By
default (ADR-0010 phase 2, cargo feature `native-geometry`) geometry runs **in-process**: the real
OpenCascade adapter and the CAD provider connections, with no Python process. A supervised Python
geometry worker exists only as a development opt-in (`DAWN_CAD_STUDIO_GEOMETRY_WORKER`). Every API
route lives under **`/api/studio`**.

### 10.1 Starting it

```
dawn-cad-studio --host 127.0.0.1 --port 8765 [--data-dir <dir>]
```

| Setting | Detail |
|---|---|
| `--host` | Loopback only: `127.0.0.1` (default), `::1` or `localhost`; anything else is refused at startup |
| `--port` | 1–65,535, default **8765**; read from argv only, never from an environment variable |
| `--data-dir` | `--data-dir`, else `DAWN_CAD_STUDIO_DATA_DIR`, else `DAWN_CAD_AGENT_DATA_DIR` + `/studio`, else `$XDG_DATA_HOME/dawn-cad-agent/studio`, else `$HOME/.local/share/dawn-cad-agent/studio`, else a temp fallback; created owner-only |
| STEP import ceiling | `DAWN_CAD_STEP_IMPORT_MAX_BYTES`, default 64 MiB; applies only to `POST /import` |
| Token | `DAWN_CAD_STUDIO_TOKEN` when set; otherwise minted per launch (§10.2) |

The data directory contains `studio-token`, `studio-settings.json`, `studio-journal.sqlite3` and
`artifacts/`. A different `--data-dir` is a different machine as far as the UI is concerned: no
designs, no journal and no settings carry over.

### 10.2 The token

- **Per launch.** If `DAWN_CAD_STUDIO_TOKEN` is in the backend's environment, that value is the token.
  Otherwise the backend mints a fresh one at startup and writes it to `<data-dir>/studio-token`
  with owner-only permissions (0600 on Unix; an owner/SYSTEM/Administrators DACL on Windows).
- **Getting it into the UI.**
  - A desktop shell should mint the token itself, pass it to the backend as an environment variable
    (never argv, never a log line), and hand it to the renderer through a narrow bridge. The bridge
    exposes only `{ baseUrl, token }` and validates the sender window and frame.
  - In a plain browser the user pastes it. There is no discovery endpoint and no cookie.
- **Rules.** Keep it in memory only. Send `Authorization: Bearer <token>`. It must be 16–128
  characters. The backend never echoes it.
- **Known issue.** A second `dawn-cad-studio` started on the same data directory and port overwrites
  the token file before its bind fails. A shell that reads the file should prefer passing
  `DAWN_CAD_STUDIO_TOKEN` explicitly. The UI handles the resulting 401 with §7.10.

### 10.3 Front-door rules, in order

1. **Host.** Exactly one `Host` header, and it must be a loopback authority. Otherwise:
   `421 invalid_host`.
2. **Body size.** At most **262,144 bytes** per request. `/import` has its own ceiling
   (`DAWN_CAD_STEP_IMPORT_MAX_BYTES`, default 64 MiB, configurable), which may be lower or higher.
   Otherwise: `413 payload_too_large`. The body is read before the Origin and token checks.
3. **Origin.** If an `Origin` header is present, there must be exactly one and it must equal
   `http://<Host>` exactly — same scheme, host and port. Otherwise:
   `403 cross_origin_denied`, message `the studio serves no cross-origin client`. **The server sends
   no CORS headers, by design.**
4. **Bearer on every mutating method** (POST, PUT, PATCH, DELETE). Otherwise: `401 unauthorized`
   with a `WWW-Authenticate: Bearer` challenge.
5. **Router.** An unknown path is `404 not_found`; a known path with the wrong method is
   `405 method_not_allowed`. A known route with the opposite trailing slash answers `307` with a
   same-origin `location`; the client should use the exact paths below and treat redirects as
   errors.
6. **Route-level bearer** on these GETs: `/journal`, `/journal/verify`, `/design/{id}/drawing`,
   `/design/{id}/section`, `/design/{id}/artifact/{kind}`, `/providers/cad` and
   `/providers/{id}/models`. The public GETs `/health`, `/integrations`, `/providers` and `/settings`
   need none; sending the header anyway is harmless.

**Response security headers** on every response:

```
cache-control: no-store
content-security-policy: default-src 'self'; script-src 'self'; connect-src 'self';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self';
  object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
cross-origin-opener-policy: same-origin
cross-origin-resource-policy: same-origin
referrer-policy: no-referrer
x-content-type-options: nosniff
x-frame-options: DENY
```

Consequences for the frontend:

- **Fonts** must ship as same-origin files. `font-src 'self'` means no `data:` fonts, so turn off
  bundler inlining for font files.
- **No inline scripts** and no `eval`. The theme pre-paint script must be a same-origin file.
- **Workers** fall back to `default-src 'self'`; load them from same-origin files, not `blob:`.
- **Images** may use `data:` and `blob:`; `img-src` allows both.
- **`connect-src 'self'`** means the UI can only call its own origin. Even a backend that allowed
  CORS would be blocked by CSP, so the UI must be served from the backend origin (or proxied by the
  shell).
- **Requests** use `cache: "no-store"`, `referrerPolicy: "no-referrer"`, `redirect: "error"`,
  `credentials: "omit"` and no cookies.

### 10.4 Where the UI may be served from

Because of rule 3, a page on any other origin is refused the moment it POSTs: a Vite dev server on
`:5173`, `file://`, or a `tauri://` origin all fail. Choose one of these:

| Option | How | Notes |
|---|---|---|
| **A. Same origin (recommended)** | The backend serves the built bundle from the same loopback origin as the API. | Restored 2026-11-03 (cell `backend-static`): `dawn-cad-studio` serves `ui/dist` from `--static-dist`, else `DAWN_CAD_STUDIO_DIST`, else a walk up to `ui/dist`; with no root it serves no static route. |
| B. Desktop shell, renderer on the backend origin | Electron (or similar) spawns `dawn-cad-studio`, then loads `http://127.0.0.1:<port>/`. This is option A inside a window. | `contextIsolation`, `sandbox`, no `nodeIntegration`, deny navigation off-origin, deny `window.open`/`<webview>`/permissions. Bridge only `{ baseUrl, token }`, validating sender and frame. |
| C. Shell with a main-process proxy | The renderer runs on a custom scheme; the main process forwards `/api/studio/*` to the backend with no `Origin` (or with the backend origin). | Keep the token in the main process if possible. |
| D. Development dev server | The dev server proxies `/api` to the backend and **rewrites or strips `Origin`**. `changeOrigin: true` only rewrites `Host`, so the request still fails rule 3. | Development only. Never ship a proxy that strips `Origin` for arbitrary pages. |

Whichever you choose, a re-added static server must:

- serve GET/HEAD for non-`/api` paths only, **after** the Host, Origin and token guards;
- serve from a fixed root with traversal and symlink-escape protection;
- fall back to `index.html` for SPA routes;
- keep the same security headers.

### 10.5 Request conventions

- Resolve every path against the connection base URL; accept only loopback origins.
- Send JSON bodies as `content-type: application/json`. `204` is an empty success (rare; most routes
  return JSON or bytes).
- **Errors** are `{ "code": string, "message": string, "details": string[] }`. Show
  `code: message`, with details joined by ` · `. Add `(401/403)` for auth errors and name the failing
  path for network errors.
- **Cancellation.** Every call takes an `AbortSignal`. Compose the caller's signal with the client
  deadline so an expired budget reports as **timeout** and a user abort reports as **cancelled**.
  They are different messages.
- **Validate before sending:**

| Value | Rule |
|---|---|
| Design id | exactly 64 lowercase hex characters |
| Section plane | `XY` / `XZ` / `YZ` |
| Section offset | finite, within ±10,000 mm; omit for mid-plane |
| Drawing views | subset of `front`, `top`, `right`, `iso`; empty/absent means all |
| Artifact kind | `script` / `step` / `fcstd` / `stl` |
| Export format | `step` / `stl` |
| Journal `after` | integer ≥ 0 |
| Journal `limit` | 1–500 |
| Chat provider id | one of `local`, `openai`, `openrouter`, `codex`, `claude_code`, `codex_cli`, `opencode_cli` |
| CAD provider id | `opencascade`, `freecad`, `solidedge` |
| Focus | ≤ 1,024 characters after trim; no control characters except newline |
| Prompt | 1–4,096 characters |

- **Validate responses before use.** Refuse malformed designs, drawings, sections, journal pages and
  catalogs rather than half-rendering them. A `DesignResult` without `design_id`, `provider` or
  `view.positions` is malformed.
- Providers are a closed set. Fold `codex` into `codex_cli` in the UI so the same route never
  appears twice; send whichever id the user selected (both are accepted).

### 10.6 Endpoints

All paths are under `/api/studio`. "Bearer" means `Authorization: Bearer <token>` is required.

| Method | Path | Bearer | Request | Response |
|---|---|---|---|---|
| GET | `/health` | no | — | `{ status, service, version, offline, design_turn_budget_seconds, step_available, design_available, integrations[], providers[], geometry_worker{state, version, design_available} }` |
| GET | `/integrations` | no | — | `{ integrations: IntegrationRecord[] }` |
| GET | `/providers` | no | — | `{ providers: ProviderRecord[] }` |
| GET | `/providers/{id}/models?allow_remote=true\|false` | yes | `allow_remote` is the user's consent | `{ provider, source, fetched_at?, models[], error? }` |
| GET | `/providers/cad` | yes | — (live probe) | `{ providers: CadProviderRecord[] }` or `503 geometry_worker_unavailable` |
| GET | `/settings` | no | — | `{ credentials[], providers[], offline }`; never contains a key |
| POST | `/settings` | yes | `{ provider: "openai"\|"openrouter", api_key: string\|null }` | the same settings shape |
| POST | `/chat` | yes | `{ provider, model?, prompt, allow_remote, cad_provider?, base_design_id?, focus? }` | `{ text, provider, model, offline, design, usage }` |
| POST | `/preview` | yes | `{ kind: "box"\|"cylinder"\|"sphere", parameters }` | `{ positions[], normals[], indices[], bounds, engine, warnings[] }` |
| POST | `/design` | yes | a `DesignIntent` (exactly one of `template` / `script`; optional `material`, `tolerances`, `label`) **plus required** `provider` | `DesignResult` |
| GET | `/design/{id}/drawing?views=front,top,right,iso` | yes | empty `views` means all | drawing response |
| GET | `/design/{id}/section?plane=XZ&offset=4` | yes | omit `offset` for the mid-plane | section response |
| GET | `/design/{id}/artifact/{kind}` | yes | `kind` ∈ `script`, `step`, `fcstd`, `stl` | file bytes |
| GET | `/journal?after=<seq>&limit=<1..500>` | yes | — | `{ events[], next_after, has_more, limit }` |
| GET | `/journal/verify` | yes | — | `{ ok, event_count, head_digest, first_bad_sequence }` |
| POST | `/export` | yes | design `{ design_id, format }` **or** primitive `{ kind, parameters, format }` | file bytes |
| POST | `/handoff` | yes | `{ integration_id, kind, parameters, format }` | file bytes |
| POST | `/import` | yes | raw STEP bytes (`application/step`), own body ceiling | `{ view{positions,normals,indices,bounds}, step_sha256, solids, warnings[] }` |

**`usage` is the correction to older documents.** `POST /api/studio/chat` always returns `usage`:

```json
{ "text": "…", "provider": "openai", "model": "gpt-4o-mini", "offline": false,
  "design": null, "usage": { "input_tokens": 321, "output_tokens": 45 } }
```

`usage` is `null` when **no** model call of the turn reported a count. Inside the object either
count may be `null`. The backend never estimates, rounds or substitutes zero (ADR-0012). The value is
the sum over every call of the turn, including the one repair call when the design path spent it.

**Geometry routes.** `/preview`, `/export`, `/handoff`, `/design*`, `/journal*`, `/providers/cad`
and `/import` go to the geometry backend. By default that is the in-process native backend; with the
development Python worker opted in, they are proxied to it. If no geometry backend is available,
those routes answer **503** `geometry_worker_unavailable`, while chat, settings and health keep
working. The code name is historical: the native backend uses it too, for example when OpenCascade
could not load. Show that state honestly and keep chat usable. The development worker also has a
fixed 120 s ceiling per proxied request (`504 geometry_worker_timeout`); the default backend has no
such ceiling and is bounded by the turn budget instead.

### 10.7 Payload shapes

**Health.**

| Field | Contents |
|---|---|
| `status` | `"ok"` |
| `service` | `"dawn-cad-studio"` |
| `version` | backend version, e.g. `"0.1.0"` |
| `offline` | true when no remote route is available (local helper only) |
| `design_turn_budget_seconds` | the backend's worst-case design-turn budget, derived from its provider timeouts |
| `step_available` | whether the worker can export STEP right now |
| `design_available` | whether the worker can compile a design right now |
| `integrations[]` | integration **ids** (strings), not records |
| `providers[]` | chat provider **ids** (strings), not records |
| `geometry_worker.state` | `starting`, `ready`, `restarting`, `stopped` or `failed` |
| `geometry_worker.version` | worker version or `null` |
| `geometry_worker.design_available` | duplicate of the top-level flag, scoped to the worker |

**ProviderRecord.** `{ id, name, configured, notes, available, reason, source }`, where `available`
is `true`/`false`/`null` (`null` means not probed, never "available"), `reason` is the backend's
sentence, and `source` is `"subscription (CLI)"` when it applies.

**CredentialStatus.** `{ provider, env_var, configured, source }`, `source` ∈ `none`,
`environment`, `stored`, `subscription`. The key itself is never present.

**CadProviderRecord.** `{ id, name, available, version, reason, measured_by, mode }`, `mode` ∈
`opt-in` (the built-in OpenCascade builder) or `external`. The live probe is the authority; when the
worker is down the route is a 503 and the UI must say so rather than invent availability.

**Model row.** `{ id, name, context_length?, pricing?{prompt,completion}, free, supports_tools? }`.
`pricing` is in the provider's own unit; do not convert it.

**`ChatResponse`.** `text` is bounded to 4,096 characters; `model` to 256 characters. `design` is
`null` when the turn built nothing. `offline` is the provider's honesty flag (the local helper
answers `true`). `usage` as above.

**`DesignResult`.**

| Field | Contents |
|---|---|
| `design_id` | 64 lowercase hex |
| `label`, `provider`, `provider_version`, `measured_by` | strings; version may be `null` |
| `script` | the canonical construction script (object) |
| `measured` | `volume_mm3`, `surface_area_mm2`, `centroid_mm`, `bounds`, `size_mm`, `valid`, `solid_count`, `mass_g` — each may be `null` |
| `checks[]` | `id`, `label`, `expected`, `measured`, `tolerance`, `unit`, `passed`, `status` ∈ `passed`/`failed`/`not_reported` |
| `verified` | boolean; true only when at least one check exists and every check has `passed: true` |
| `view` | `positions`, `normals`, `indices`, `vertex_count`, `triangle_count`, `deflection_mm`, `engine`, `bounds`, `solids`, `warnings[]` |
| `artifacts` | `script_sha256`, `step_sha256?`, `native_sha256?`, `native_kind?` |
| other | `journal_head?`, `material?`, `tolerances[]`, `declared_envelope?`, `cached`, `warnings[]`, `component_count`, `fused` |

**Drawing response.** `{ design_id, views: [{ name, visible[], hidden[], truncated, point_count,
polyline_count }], chord_tolerance_mm, max_points, point_count }`. Each polyline is
`{ points: [u, v][], closed, point_count }`, in view-plane millimetres.

**Section response.** `{ design_id, plane, offset_mm, loops: [{ points, area_mm2, area_exact,
outer, bounds, centroid, point_count }], area_mm2, area_exact, chord_tolerance_mm, truncated,
outer_loop_count, inner_loop_count, point_count }`.

**Journal event.** `{ sequence, event_type, aggregate_id, payload, digest, occurred_at,
previous_event_digest, event_digest }`. `payload` is an object or `null` (only if edited outside the
Studio). The chain covers `sequence`, `event_type`, `aggregate_id`, `payload`, `occurred_at`,
`previous_event_digest`.

**File responses** (export, hand-off, artifact): the body is the file. Read these headers:

| Header | Meaning |
|---|---|
| `content-disposition` | filename; reduce to a basename and strip control characters and quotes |
| `x-studio-digest` | SHA-256 of the bytes |
| `x-studio-design-id` | the design id |
| `x-studio-artifact-kind` | the artifact kind |
| `x-studio-handoff` | the integration id |

Fallback filename: `dawn-cad-studio-<id8>.<ext>`. Extensions: script `json`, step `step`, stl `stl`,
native `FCStd`.

**Design limits.** The backend enforces at most **64 components** and **500 construction steps**
in total per design. Surface its refusal verbatim; do not pre-validate geometry in the UI.

### 10.8 Budgets, polling and compatibility

| Operation | Client budget | Notes |
|---|---|---|
| Boot registries (health, integrations, providers) | 5 s each, parallel | — |
| Provider model catalog | 20 s | the server's own catalog timeout is 15 s |
| Preview | 8 s, after a 220 ms debounce | abort the previous request |
| Design compile (direct `POST /design`) | 60 s | — |
| Drawing / section read | 20 s | cache per design + parameters |
| Export / artifact | 60 s | — |
| Journal page / verify | 10 s | — |
| Chat turn | `design_turn_budget_seconds` + 5 min (fallback 70 min when absent) | the same for every turn: subscription CLIs can be slow even without a build |

**The development worker's ceiling (verified).** Only when the opt-in Python geometry worker is in
use, every proxied worker call uses one HTTP client with a **120 s** timeout. That includes the
design compile inside a chat turn. A call over it answers `504 geometry_worker_timeout`, and the
worker may still finish and journal the build. The UI must say this plainly (see §7.4) and offer
**Check builds** rather than claiming the build failed. The default native backend has no such
ceiling (§11 #12).

**Journal polling.**
- Poll only when `/health` reports `design_available === true`.
- Cadence: **1 s** while a chat or design request is in flight, **5 s** idle, paused while the
  document is hidden.
- Failure backoff: 1, 2, 4, 8, 16, 30, 30… seconds.
- Drain up to 20 pages back to back when `has_more` is true.
- Verify the chain after every new design and every 30 s when idle. A new design wakes the poller
  immediately.
- The poller is shared by the sidebar build dots, the conversation stage lines, Builds and Logs. One
  poller, one cursor.

**Compatibility.**
- `design_available` absent: treat the backend as older — no polling, design features hidden with
  one note. Do not guess.
- `design_turn_budget_seconds` absent: use 70 minutes.
- `geometry_worker` absent: fall back to the top-level `design_available` and hide the worker version.
- `step_available` drives the Connection facts and the STEP export affordance.

### 10.9 Backend pieces removed with the old UI (2026-11-03)

These were part of the old delivery. The rebuild must restore or replace each one.

**Update 2026-11-03 (cell `backend-static`):** the Rust static root (option A) and the
launch-nonce echo are restored; the two rows say exactly what is back.

| Removed | What it did | What the new UI needs instead |
|---|---|---|
| Static-file serving in `dawn-cad-studio` (`static_files.rs`, `--static-dist`, `DAWN_CAD_STUDIO_DIST`, the walk up to `studio/dist`, the `index.html` fallback) and its Python twin (`StaticFileMiddleware`, `src/dawn_cad_agent/studio/static.py`) | Served the built UI from the same origin as the API | **Restored for Rust on 2026-11-03** (`backend/crates/dawn-cad-studio/src/static_files.rs` and the `server.rs` static branch): the walk is `ui/dist`, the guards and headers are the API's, and the SPA fallback is `index.html`. The Python twin stays removed. |
| The Electron shell (`studio/electron/*`) | Picked a free port; minted a 24-byte base64url token; spawned the backend with `DAWN_CAD_STUDIO_TOKEN`; waited for `/health`; loaded the UI from the backend origin; exposed `getConnection()`; denied navigation, popups and permissions; kept a rotating backend log (5 × 1 MiB) with the token scrubbed; showed a startup-failure dialog; stopped the backend on quit | A desktop shell with the same duties (option B or C), or document the browser path (paste the token) |
| Launch nonce (`DAWN_CAD_STUDIO_LAUNCH_NONCE`, header `x-dawn-cad-launch-nonce`) | Let the shell check that the process answering `/health` was its own child. The Python reference echoed it; the Rust server never did. | **Restored for Rust on 2026-11-03**: `/api/studio/health` echoes `x-dawn-cad-launch-nonce` when the backend's environment carries a header-safe `DAWN_CAD_STUDIO_LAUNCH_NONCE`; the value never enters the body. The Python reference still has no echo. |
| Desktop packaging (`packaging/`: AppImage, NSIS, PyInstaller spec, smoke tests), the `studio-release.yml` workflow, and the Python `dawn-cad-studio` console script and `[studio]` extra | Bundled the binary, the OpenCascade shared-library closure and the FreeCAD adapter | New packaging and CI for whichever shell you choose |
| The browser fallback build | The same bundle served from the backend, with manual token entry | Comes back with option A |

---

## 11. Backend gaps

Things a normal agent UI expects that this backend does **not** provide today. "Where verified" names
the code that settles the claim. Build the interim behaviour exactly; never simulate the missing
capability.

| # | Need | Verified today | Where verified | Interim UI behaviour | Suggested backend addition |
|---|---|---|---|---|---|
| 1 | Conversation memory | `ChatRequest` carries `provider`, `model`, `prompt`, `allow_remote`, `cad_provider`, `base_design_id`, `focus` only. Unknown fields are rejected with `422 extra_forbidden`. Every provider call is stateless. | `backend/crates/dawn-cad-studio/src/schemas.rs:190-215` (`ChatRequest`), `:904-958` (`validate_chat`, `report_extras`) | Send only the current prompt. Say in the composer's help (and in Settings › About) "Each turn is independent; the agent sees only this message." Render the local conversation for the human, never imply the model remembers it. | `messages[]` or `session_id` plus a server-side turn store |
| 2 | Persistent conversation list | No conversation routes exist. `GET /journal` exposes events, not chat threads; prompts are journalled as `prompt_sha256` + `prompt_chars`, never as text. | `backend/crates/dawn-cad-studio/src/server.rs:221-273` (`classify`); `chat_design.rs:1510-1531` (prompt digest) | Store conversations, messages and drafts in IndexedDB on this device. Label the storage location in Data & privacy. Search, rename, pin and delete are local. | `GET/POST/PATCH/DELETE /conversations` |
| 3 | Listing past builds | There is no `GET /designs`. `DesignResult` is returned only in a chat response; the journal has per-design events. | `server.rs:221-273` (no design-list route); `src/dawn_cad_agent/studio/schemas.py:539-560` (`DesignResult` is a response only) | Derive the Builds table from `GET /journal` plus the client store, and label the source. Show `—` where an event is missing. | `GET /designs?after=&limit=` with label, provider, status, checks and timestamps |
| 4 | Backend process log | No endpoint, no log file written by `dawn-cad-studio`; diagnostics go to standard error via `eprintln!`. The old shell captured and rotated them; that shell was removed. | `backend/crates/dawn-cad-studio/src/` (no logging module; `eprintln!` in `server.rs`); no `/logs` in `classify` | Show the **Backend log** tab only when a shell bridge exposes a captured log. Otherwise the tab says this build does not provide it. Offer the in-app journal instead. | `GET /logs?tail=<n>` (bounded, token-scrubbed) or a shell-owned log file |
| 5 | Streaming replies | No SSE, WebSocket or chunked text route. `/chat` returns one JSON body; `text` is capped at 4,096 characters. | `server.rs:1754-1788` (`chat_success`, one JSON response); `src/dawn_cad_agent/studio/schemas.py:416-427` (`ChatResponse`) | Show a working indicator, elapsed time and real journal stage lines, then render the whole reply. No caret, no typewriter, no fake tokens. | `POST /chat/stream` (SSE) or `GET /chat/{turn_id}/events` |
| 6 | General file attachments | No attachment field on `/chat` (`extra_forbidden`); `POST /import` accepts STEP bytes only, returns a view-only mesh plus `step_sha256` and `solids`, and creates no design or conversation link. | `schemas.rs:904-958`; `server.rs:234` (`/import` route); `src/dawn_cad_agent/studio/internal_api.py:346-405` (`StepImportResponse`) | One import action in the composer, `.step`/`.stp` only, opening the view in the Playground with the `view-only` label. No general paperclip, no image/PDF attachments, nothing attached to a turn. | `POST /attachments` + `attachment_ids[]` on chat, or a design import that returns a design id |
| 7 | User accounts | One bearer token, no identity, no login, no roles. `GET /settings` has no user object. | `server.rs:633-699` (bearer only); `boundary.rs` (one launch token) | No account chrome, no avatar, no "Sign out"; show **Disconnect** (clear token) instead. Data & privacy explains that everything is local to this machine. | None for local-first; OIDC only if the product becomes multi-user |
| 8 | Explicit turn cancellation | There is no turn id and no cancel route: cancellation happens by disconnect. The default native backend honours it. A client disconnect drops the handler, kills the FreeCAD process group within about 2 s, and journals exactly one `design.cancelled`, with no later build event; this holds for `/design` and for design turns sent through `/chat`. The development Python worker runs the build in a thread pool and cannot be cancelled. | `backend/crates/dawn-cad-studio/tests/design_cancel.rs` (module docs and tests); `native_geometry/service.rs` (`DESIGN_CANCELLED`); `src/dawn_cad_agent/studio/design/service.py:556-570` (reference-worker note) | **Stop** aborts the fetch and marks the turn `Cancelled`. The Builds row shows `Cancelled` only after the journal's `design.cancelled` arrives; until then it shows `Stopping…`. | `POST /chat/{turn_id}/cancel`, with turn ids returned at turn start, so the UI can cancel without dropping the connection and can show cancellation for turns started elsewhere. |
| 9 | Build progress | No progress events or percentages. The journal reports only stage boundaries (`design.intent`, `provider.build.requested`, `provider.build.completed`, `design.measured`, `design.checked`). | `backend/crates/dawn-cad-studio/src/native_geometry/service.rs:62-95`; `src/dawn_cad_agent/studio/session_journal.py:168-183` | Indeterminate working indicator plus stage lines. No progress bar. Duration is elapsed time only. | SSE build events or `GET /builds/{id}` with `step_index`/`total` |
| 10 | Serving the UI | **Restored in the Rust front door on 2026-11-03**: `GET`/`HEAD` for non-`/api` paths are served from a fixed, traversal-safe root after the Host, Origin and token guards. There is no Python static route. | `backend/crates/dawn-cad-studio/src/static_files.rs` and the static branch in `server.rs` (`--static-dist`, `DAWN_CAD_STUDIO_DIST`, the `ui/dist` walk); `src/dawn_cad_agent/studio/static.py` stays absent | None in production: option A serves the built bundle and its `index.html` fallback. Development may still use the proxy that rewrites `Origin` (§10.4 D). | Done 2026-11-03 (option A restored). |
| 11 | Revision lineage on the design | `DesignResult` has no `base_design_id`; the parent is recorded only in the `chat.turn` journal event (`base_design_id`, `focus_chars`). | `src/dawn_cad_agent/studio/schemas.py:539-560`; `chat_design.rs:1564-1572` (journal payload) | Keep the lineage in the client and the journal. Label the Revisions tab "Revisions in this conversation"; never invent a parent. | Add `base_design_id` to `DesignResult`, or `GET /designs/{id}/revisions` |
| 12 | Long builds on the development worker | Only the opt-in Python worker path has a fixed `WORKER_REQUEST_TIMEOUT` of 120 s per proxied call; over it the front door answers `504 geometry_worker_timeout` and the worker may still finish. The default native backend has no such ceiling: a turn is bounded by `design_turn_budget_seconds`. | `backend/crates/dawn-cad-studio/src/geometry_backend.rs:23,277` (`PythonWorkerBackend` only); `cli.rs` (native backend is the default; the worker is used only when `DAWN_CAD_STUDIO_GEOMETRY_WORKER` is set); `Cargo.toml` `default = ["native-geometry"]` | For a 504, say so and offer **Check builds** (poll the journal for the design). | A worker timeout aligned with the turn budget, or job ids with polling. |
| 13 | Conversation-level token totals | `usage` is per turn and is often `null`; no aggregate or session total endpoint. | `src/dawn_cad_agent/studio/schemas.py:403-427`; no usage route in `server.rs:221-273` | Sum reported counts across turns and show the coverage: `12,480 in · 940 out · 7 of 12 turns reported`. Never extrapolate. | `GET /usage?conversation=` or `usage` on a conversation record |
| 14 | Health and build push | Polling only; no WebSocket or SSE. The token changes on restart with no push notification. | `server.rs:221-273` (GET-only routes); `boundary.rs` (per-launch token) | Poll `/health` every 10 s while idle, 2 s while disconnected; detect 401 as a restart (§7.10). | `GET /events` (SSE) with health and journal events |

Two more facts to keep in the UI, both verified:

- **`offline` is about remote routes, not the network.** A signed-in CLI or a stored API key makes
  `offline: false`. Use it only to explain why remote turns may be unavailable; do not show a
  "No internet" banner from it.
- **`GET /designs`-style discovery is impossible from artifacts alone.** Artifact digests are
  content-addressed and not enumerated anywhere; never guess a design id.

---

## 12. Recommended stack and structure

A recommendation, not a requirement.

| Layer | Recommendation |
|---|---|
| Language | TypeScript 5.x, strict |
| UI | React 19 with function components and hooks |
| Build | Vite 6 |
| State | Zustand for app/session state; TanStack Query for request state and caching |
| Styling | CSS custom properties (the tokens in §2–§3) + CSS Modules; no utility framework needed |
| Primitives | Radix UI for dialog, popover, menu, tabs, tooltip, switch (accessible, unstyled) |
| 3D | Three.js directly, or `@react-three/fiber` if the team prefers React ownership of the scene |
| Icons | Lucide, individual imports |
| Fonts | `@fontsource-variable/inter`, `@fontsource-variable/ibm-plex-mono`; no runtime fetch |
| Tests | Vitest + Testing Library for units and components; Playwright for the flows in §7 |
| Desktop | Electron with `contextIsolation`, `sandbox`, no `nodeIntegration`; or Tauri with an allow-listed HTTP bridge |

Suggested layout:

```
ui/
  index.html
  public/                 icons, manifest
  src/
    main.tsx
    App.tsx
    styles/               tokens.css  base.css  layout.css  + one file per area
    api/                  client.ts  endpoints.ts  errors.ts  connection.ts  validators.ts
    state/                session.ts  conversations.ts  designs.ts  journal.ts  preferences.ts
    components/
      shell/              Sidebar  StatusBar  Splitter  BootCard  Banner
      chat/               Conversation  Message  DesignCard  Composer
      pickers/            ProviderPicker  ModelPicker  CadPicker  ConsentControl
      result/             ResultPanel  View3D  Drawing2D  SectionView  DataTab  FilesTab  Revisions
      builds/             BuildsScreen  BuildTable  BuildDrawer
      logs/               LogsScreen  EventTable  EventDrawer  ChainBadge
      exports/            ExportDialog
      playground/         Playground  PrimitivePanel  StepImport
      settings/           SettingsDialog  sections/*
      shared/             Button  Input  Select  Toast  Confirm  CopyButton  EmptyState
    viewer/                scene.ts  hlr.ts  measure.ts  camera.ts  section.ts
    lib/                   format.ts  download.ts  ids.ts  time.ts  motion.ts
  shell/                  (desktop main process + preload bridge, if a shell is used)
  test/
```

Rules for the structure:

- One API module per route family; no component calls `fetch` directly.
- All formatting goes through `lib/format.ts` (§3.10), so `—`, units and ids are consistent.
- All motion durations/easings come from the tokens in §8.2; no component invents a duration.
- The journal poller is a singleton; screens subscribe.
- The design store keeps the last 32 `DesignResult` objects per session, plus the conversation's
  design index. Older designs are re-fetched by id when the panel opens them. If the backend answers
  `404`, show the dashed "no longer available" card.
- Never persist API keys, tokens, prompts or design geometry in `localStorage`. Conversation text
  goes to IndexedDB only, and only when local history is on.

---

## 13. Acceptance checklist

**Colour and theme**
- [ ] Every colour in the UI resolves to a token in §2.2 or §2.3, or to one of those tokens at an
  opacity. No raw hex outside the token file.
- [ ] Light and Dark both render every screen; System follows the OS live and applies before first
  paint with no flash.
- [ ] Small text meets WCAG AA on every surface in both themes; `--redline` is never used for small
  text in light mode.
- [ ] No gradients, glows, coloured shadows, translucency or blur. Shadows use `--backdrop` only.

**Design system**
- [ ] Only Inter and IBM Plex Mono are used; both are bundled; no remote font request; no inline
  font data.
- [ ] Every font size is one of the seven tokens; nothing below 11 px.
- [ ] Radii are 4/6/8/12/16/full only; spacing uses the scale; icons are Lucide only.
- [ ] Focus rings are visible on every interactive element, including the WebGL canvas.
- [ ] Density switches between Comfortable and Compact without hiding information.

**Shell**
- [ ] At 1440 × 900, 1280 × 820 and 1024 × 640 the layout matches §4.3–§4.5; the document never
  scrolls.
- [ ] The sidebar collapses to 64 px and returns; the right panel resizes 320–720 px; the composer
  stays visible at every supported width.
- [ ] A conversation with no design has no mounted WebGL canvas; opening 2D unmounts the 3D canvas.
- [ ] Boot, connecting-slow, error and onboarding states all render without a backend.

**Screens and options**
- [ ] Every screen in §5 exists with every state listed.
- [ ] Every element in §6 exists with its listed options, defaults, keyboard path and accessible
  name.
- [ ] The Builds screen shows all eight statuses and derives them only from journal events and the
  client store.
- [ ] The Logs screen filters all 15 event types (and any new one it sees), tails live, verifies the chain and exports JSONL.
- [ ] Settings has all seven sections with every control and note.
- [ ] The command palette, toasts, confirm dialogs and all ten banners exist.

**Honesty**
- [ ] Missing values print `—` everywhere; no `N/A`, `null`, `0` or guessed values.
- [ ] `Verified` only on `design.verified === true`; `Chain OK` only on `/journal/verify` `ok: true`.
- [ ] `not_reported` is never styled as a failure.
- [ ] Usage shows per-turn counts only when reported, and `—` otherwise; no estimation.
- [ ] The 3D view names the OpenCascade import and the provider that measured the part separately.
- [ ] A failed build, a refused build, a missing CAD target, a worker timeout and a failed check are
  five different states with different copy.
- [ ] Stop says it stops waiting, not that it stopped the backend.
- [ ] No progress percentage, no shimmer, no typewriter, no animated number.

**Security**
- [ ] The token exists only in memory; a grep of `localStorage`, IndexedDB, cookies, logs and the DOM
  finds no token.
- [ ] API keys are POSTed once, the field is cleared on submit, and no key is ever readable back.
- [ ] Consent is required for every non-`local` provider, is per provider, clears on provider change
  and on restart.
- [ ] No CAD target is preselected; a design request without one asks.
- [ ] All requests use `redirect: "error"`, `cache: "no-store"`, `referrerPolicy: "no-referrer"` and
  no credentials.
- [ ] The UI is served same-origin (or through the documented shell proxy) and passes the Host and
  Origin guards.
- [ ] No telemetry, analytics, remote image, remote font or update check exists.

**Backend wiring**
- [ ] Every endpoint in §10.6 is wired with its validation and budget.
- [ ] Errors render `code: message · details`; timeout and cancellation are distinct.
- [ ] A 503 worker-down response leaves chat usable and raises the banner.
- [ ] A 401 raises the restart banner and the reconnect flow; the app never retries with the old
  token.
- [ ] The journal poller follows §10.8, shares one cursor, and never lights a chain badge on a poll
  failure.
- [ ] `usage` is parsed from `/chat`, including `null` and one-sided nulls.
- [ ] Edit turns send `base_design_id` and `focus`, and every refusal code is handled.

**Motion**
- [ ] All durations and easings come from §8.2.
- [ ] Nothing moves while idle except the working indicator during a real turn.
- [ ] Direct manipulation is never smoothed; orbit damping is off.
- [ ] Reduced motion removes every translate/scale/pulse; only ≤ 90 ms fades remain.
- [ ] The theme switch uses View Transitions where available and falls back to instant.

**Accessibility**
- [ ] `html lang="en"`; landmarks for nav, main and aside; one `h1` per screen.
- [ ] Dialogs trap focus, are labelled, close on Escape and restore focus.
- [ ] Tabs, lists, menus, switches and radios use the correct roles and arrow/Home/End keys.
- [ ] Live regions: thread polite, errors assertive, pending announced once, clock `aria-hidden`.
- [ ] No meaning is conveyed by colour alone; every status has a word or icon.
- [ ] The app is keyboard-complete from onboarding to export.

**Platform**
- [ ] Works on Linux and Windows at the minimum size, with native window controls.
- [ ] The desktop shell denies navigation, popups, permissions and `<webview>`; the bridge exposes
  only `{ baseUrl, token }`.
- [ ] The backend stops when the shell quits, and a startup failure shows the real error and the
  log location before exiting.

**Definition of done.** Every box above is checked in both themes at 1440 × 900 and 1024 × 640, with
the backend running, with the backend stopped, with the geometry worker stopped, and with no
provider configured.
