# Dawn brand system

**Status:** adopted 2026-11-10, from the owner's identity study "Dawn
Identity Study 01/02" (the PDF export of the Figma file *Kala — Sunset
Identity*).
**Scope:** every Dawn product. That is the Dawn inference platform, this
repository (the **Dawn CAD Agent**) and the **Dawn Code** coding agent. Copy
this file into each Dawn repository so all products share one source of truth.

> A little light, a lot of possibility. A shared identity for intelligent tools.
> Warm intelligence. A calm point of view.

---

## 1. The symbol

A half sun rising (or setting) over two Water Blue horizon lines: a long upper
line and a short lower line, like the sun's reflection on water. The sun is a
vertical gradient from Sun Gold at the top, through Ember, to Sunset Red at the
horizon.

The primary mark is the symbol above the wordmark **Dawn**, in Inter at regular
weight.

Geometry (64 × 48 grid, as built in `ui/src/components/shared/BrandMarks.tsx`):

| Part | Geometry |
|---|---|
| Sun | half disc, centre (32, 30.4), radius 16 |
| Horizon | 44 × 2.6, rounded ends, top at y 31.6 |
| Reflection | 22 × 1.6, rounded ends, top at y 37.4, centred |

## 2. Products: one family, many possibilities

| Product | Lockup | Tag | Product mark |
|---|---|---|---|
| Dawn (platform) | **Dawn** | — | the sun symbol |
| Inference | **Dawn / Inference** | INFERENCE | four-node cross: Water Blue spokes, Ember centre node |
| CAD (this repo) | **Dawn / CAD** | CAD AGENT | isometric cube, Water Blue outline, Ember top-right edges |
| Code | **Dawn / Code** | CODING AGENT | `</>`: Water Blue chevrons, Ember slash |

Product marks are line icons (stroke 1.8 on a 24 grid, round caps and joins).
In this app the **app icon and sidebar logo are the sun with the cube under it**
(sun over a Water Blue horizon, cube below; `AppMark`, `packaging/icons/icon.svg`).
The **cube alone is the assistant avatar**. The **sun
symbol** is used for moments: the boot screen, the empty chat, and "working" or
loading states.

## 3. Colour

### Brand colours (the same in both themes)

| Name | Hex | Token |
|---|---|---|
| Sun Gold | `#FFC15C` | `--dawn-sun-gold` |
| Ember | `#F47B32` | `--dawn-ember` |
| Sunset Red | `#C9402A` | `--dawn-sunset-red` |
| Water Blue | `#68A9BC` | `--dawn-water-blue` |
| AMOLED | `#000000` | `--dawn-amoled` |
| Paper | `#FAF7F1` | `--dawn-paper` |

### Themes

The two themes are named after the symbol:

- **Last Light** is the dark theme: an AMOLED black ground, "last light at the
  horizon".
- **First Light** is the light theme: a Paper ground, "first light at the
  horizon".

The internal preference values stay `dark` and `light`, so saved settings keep
working.

| Role | First Light | Last Light |
|---|---|---|
| Ground (sheet) | `#FAF7F1` Paper | `#000000` AMOLED |
| Panel | `#F3EFE6` | `#070B0C` |
| Card | `#FFFFFF` | `#0A0F10` |
| Text | `#1C2A2E` | `#F5F1E8` |
| Secondary text | `#5C6B70` | `#8D9A9E` |
| Hairline | `#E3DDD1` | `#1A2326` |
| Accent (links, focus, primary) | `#276C81` deep Water Blue | `#68A9BC` Water Blue |
| Horizon line (mark) | `#3F8AA3` | `#68A9BC` |
| Reflection line (mark) | `#7FB6C6` | `#33697A` |
| Warning ink | `#B23A26` | `#F47B32` Ember |
| Success | `#2A6B4C` | `#10B981` |

### Rules

- On Paper, Water Blue `#68A9BC` is for the mark only. Text and buttons use the
  deep `#276C81`, which reaches 5.5:1. On AMOLED, `#68A9BC` passes as text
  (8:1).
- Ember is never body text on Paper (2.5:1). It is fine on AMOLED (7.7:1).
- The sun gradient is only ever used inside the sun. It is never a surface or
  button fill.
- No glow, blur or shadows on the mark.

## 4. Type

**Inter** for everything. Display text is regular weight with tight tracking
(the study's "A little light, a lot of possibility."). Tags are upper case,
small, letter-spaced +0.12 em, in secondary text colour (`CAD AGENT`).

**IBM Plex Mono** is used for numbers, digests and code inside the product.

## 5. Motion: sunrise and sunset

The sun mark animates in three ways (`SunMark animation=…`):

| Mode | Use | Length |
|---|---|---|
| `rise` | first paint of a welcome or boot surface | 2.2 s, once |
| `set` | a surface that failed or is closing | 2.2 s, once |
| `cycle` | working and loading states | 7 s loop: rise, hold, set |

**First light is the beat.** The sun climbs quickly until its top edge breaks
the horizon. It hangs there for a moment and slows. At exactly that frame a gold
glint sweeps outwards along the horizon line and a small spark flashes at its
centre. Then the sun eases up to rest. The set mirrors this: the same glint and
spark mark the instant of **last light**, as the edge slips under.

Reduced motion (the OS setting, or Settings → Motion → Reduced) removes all of
it. The sun then rests fully risen.

## 6. Naming in code

| Product | Display | Code prefix | Env prefix |
|---|---|---|---|
| Platform | Dawn | `dawn` / `dawn-` (reserved for cross-product code) | `DAWN_` |
| CAD agent | Dawn CAD (title), Dawn CAD Agent (long) | `dawn_cad_` / `dawn-cad-` | `DAWN_CAD_` |
| Coding agent | Dawn Code | `dawn_code_` / `dawn-code-` | `DAWN_CODE_` |

- Types use `DawnCad…`. Folder names that cannot contain spaces use `DawnCAD`.
  Bare file names use `dawncad` (for example `dawncad.sqlite3`).
- The Electron app id is `dev.dawncad.studio`.

## 7. Voice

Calm and plain. Say what was built, what was measured and what is unknown. Never
claim a check that did not run; a missing value prints `—`. No exclamation
marks and no emoji in product UI.

## 8. Journal format compatibility

Journal hash-domain strings are persisted format identifiers. Product naming
changes must not rename them. New events use the released
`dawn-cad-agent.event-chain.v1.sha256` format. Readers also verify the historical
`kala-agent.event-chain.v1.sha256` format, including a journal that crosses the
rename boundary. Both formats hash the same complete set of fields and links.
Historical payloads and event hashes are preserved byte for byte; verification
does not migrate, rewrite or bless changed history.
