# nano.community Style

How nano.community looks today, and the tokens that implement it. The fleet's binding rules are in the user-base guideline `guideline/software/design-interfaces-as-instruments.md`. This document holds the tokens and MAY tighten a rule there, but MUST NOT contradict one. Its sections follow the profile schema in `text/design-system/ABOUT.md`.

**Measurement basis.** Measured on 2026-12-03 in Chrome at 1440x1000 and device scale 1, against the production API (`yarn dev:live`). Type sizes are given in px and as a ratio to the body size of their tier. Spaces are given in px and as a ratio to the row pitch.

- Instrument tier body: 12px, the section row's type.
- Reading tier body: 16px, the docs' paragraph type.
- Row pitch: 35px, a section row with its 1px rule.

## Intent

- A community gateway to Nano with two halves: a wiki of reading pages, and live network instruments (representatives, telemetry, ledger, network events, accounts and blocks).
- Its character is a quiet, monospaced reference desk: grey ground, white panels, figures in IBM Plex Mono, and the brand blue only where something can be clicked.
- Both halves share one ground, one accent and one menu, so moving from a guide to the representatives table never changes sites.

## Colour

Every colour is a role in `src/styles/variables.styl`. A role has a light and a dark value and compiles to `var(--name)`. `src/styles/theme.styl` publishes both blocks once, keyed to `data-theme` on `<html>`. `yarn check:color-literals` fails on a colour literal in any other stylesheet and on an undeclared Stylus variable.

| Role                                            | Variable               | Light        | Dark         |
| ----------------------------------------------- | ---------------------- | ------------ | ------------ |
| Page ground                                     | `$ground`              | `#f0f0f0`    | `#161616`    |
| Panel, table and control surface                | `$paper`               | `#ffffff`    | `#1f1f1f`    |
| Subtle surface (hovered row, code, well)        | `$paper_subtle`        | `#fafafa`    | `#1b1b1b`    |
| Sunken fill (ledger tree guide)                 | `$control_fill`        | `#e5eaf2`    | `#2a2d33`    |
| Body ink, no colour of its own                  | `$body_ink`            | `#000000`    | `#e0e0e0`    |
| Chrome ink                                      | `$ink`                 | `#444444`    | `#c8c8c8`    |
| Strong ink (headings, figures)                  | `$ink_strong`          | `#1c2025`    | `#ececec`    |
| Muted ink (labels, timestamps)                  | `$ink_muted`           | `#666666`    | `#9a9a9a`    |
| Faint ink (hints, disabled)                     | `$ink_faint`           | `#9a9a9a`    | `#6e6e6e`    |
| Brand navy ink (network-event pages)            | `$brand_ink`           | `#000034`    | `#dcdcf0`    |
| Section label                                   | `$section_label`       | `#8191b5`    | `#8d9bbd`    |
| Rule (controls, frames)                         | `$rule`                | `#d0d0d0`    | `#3a3a3a`    |
| Faint rule (row dividers)                       | `$rule_faint`          | `#e4e4e4`    | `#2a2a2a`    |
| Outlined control border                         | `$control_border`      | black at 23% | white at 23% |
| Accent (links, hover, focus)                    | `$accent`              | `#4a90e2`    | `#5a9ce8`    |
| Selection (chosen control, Material-UI primary) | `$selection`           | `#1976d2`    | `#5ea4f0`    |
| Offset shadow colour                            | `$offset_shadow_color` | `#d0d0d0`    | `#454545`    |

- **Washes.** A black wash or hairline is written `fade($contrast_pole, n)`. The contrast pole is black in light and white in dark, so the wash inverts with the theme. A scrim behind a dialog is `fade($scrim, n)` and stays black.
- **Data hues.** They mean a state, and never decorate:
  - positive (confirmed, receive): `#389e0d` on `#e6ffe6`, dark `#73c64a` on `#1b2e1b`
  - negative (offline, critical): `#bf4f4f`, dark `#e07a7a`
  - caution, info and negative tints back the severity chips
  - online, offline and degraded (`#3bd671`, `#ee6666`, `#ffac33`) colour uptime figures and bars, the same in both themes
  - block send and representative change each have an ink, a tint and a rule
  - the task board's stage and priority hues are coloured text, each with a lighter dark value
- **Fixed colours.** Brand marks (Reddit, Discord) and the live dot keep one value in both themes.
- **Dark surfaces.** Surfaces step by lightness: ground `#161616`, subtle `#1b1b1b`, paper `#1f1f1f`. The dark theme adds no borders of its own.
- **Charts.** echarts draws on a canvas that CSS variables cannot reach. `src/views/components/themed-chart` wraps every chart and hands it the `nano-dark` echarts theme in the dark theme: transparent background, chrome ink for text, rule colours for axes and grid. A per-chart series colour is a fixed data identity and stays at its chart. A chart's ink-coloured series takes `CHART_COLORS[scheme]` from the same module.
- **Theme switch.** `src/core/color-theme.js` resolves the reader's preference to a scheme and writes it as `data-theme` on `<html>`. Its `use_color_theme()` hook re-renders Material-UI, the menu choice and the charts when the scheme changes.
- **Material-UI.** `src/views/theme.js` builds one plain theme per scheme, and the app hands Material-UI the active one. Material-UI's CSS-variables mode is not used, because it inlines several hundred variables into every prerendered page and overran the page budget. Its palettes repeat the matching hex values, because Material-UI derives shades from them at build time. Its style overrides read the site's CSS variables.
- **react-table.** `src/styles/theme.styl` maps the `--rt-*` tokens. In both themes the table's ground, surface, frame rule, accent and offset shadow take the site's roles. Under the dark theme every remaining `--rt-*` colour takes the role that means the same thing.

## Typography

- **IBM Plex Mono** carries figures, chrome and headings: section rows, table headers, buttons, the menu trigger, headline figures.
- **Inter** carries prose and soft labels: doc paragraphs, section labels, highlight captions, menu links.
- **Montserrat** (weight 100 to 300) sets the `NANO` wordmark and the account alias.
- **Roboto Mono** sets doc headings.
- Material-UI components take Plex Mono from the theme's typography, so the representatives grid, chips, inputs and menus match the chrome.
- Fonts load from Google Fonts in `src/index.html`.

Instrument tier, body 12px:

| Role                                             | px         | Against body | Treatment                                              |
| ------------------------------------------------ | ---------- | ------------ | ------------------------------------------------------ |
| Toggle button label                              | 10         | 0.83         | regular                                                |
| Section heading overline                         | 10.7 (8pt) | 0.89         | Plex Mono 600, letterspaced 0.1em, capitalized         |
| Highlight caption                                | 11         | 0.92         | Plex Mono 600, letterspaced 0.2em, uppercase           |
| Section row, menu trigger, menu link             | 12         | 1.0          | row regular, trigger 600 uppercase letterspaced 0.12em |
| Network event row, search field, highlight label | 13         | 1.08         | regular                                                |
| Button, section label                            | 14         | 1.17         | button Plex Mono 500 uppercase, label Inter            |
| Home property title                              | 20         | 1.67         | Plex Mono 600                                          |
| Network events page title                        | 26         | 2.17         | 600                                                    |
| Highlight figure                                 | 28         | 2.33         | Plex Mono 500, tabular figures, tracking −0.02em       |
| Home headline                                    | 40         | 3.33         | Plex Mono 600, tracking −0.02em                        |

Reading tier, body 16px:

| Role               | px  | Against body | Treatment                          |
| ------------------ | --- | ------------ | ---------------------------------- |
| Doc table cell     | 14  | 0.875        | Inter, line height 1.6, header 700 |
| Home property text | 15  | 0.94         | Inter, line height 1.5             |
| Doc paragraph      | 16  | 1.0          | Inter, line height 1.7             |
| Doc page title     | 28  | 1.75         | Roboto Mono 700                    |

- On the instrument tier, bold is 600 and nothing is heavier. The reading tier's doc headings and table headers keep the browser's 700.
- Uppercase is reserved for buttons, the menu trigger and highlight captions. Section headings are capitalized.

## Size and spacing

| Element                                           | px   | Against row pitch |
| ------------------------------------------------- | ---- | ----------------- |
| Section row, 1px rule included (padding 8px 16px) | 35   | 1.0               |
| Material-UI DataGrid row (representatives)        | 36   | 1.03              |
| react-table row (telemetry, `--rt-row-height`)    | 28   | 0.8               |
| Network event row                                 | 41   | 1.17              |
| Button                                            | 36.5 | 1.04              |
| Menu trigger, home search field                   | 40   | 1.14              |
| Search field elsewhere                            | 48   | 1.37              |
| Severity chip                                     | 24   | 0.69              |
| Row side padding                                  | 16   | 0.46              |
| Menu trigger inset from the corner                | 16   | 0.46              |
| Gap between home highlight figures                | 24   | 0.69              |

- The section row pitch is about 2.9× its 12px type, looser than the fleet's 2.2×. This is deliberate: half the site is reading pages, and the stats rows sit between prose sections, so they keep the more open pitch. The operator ruled to keep it on 2026-12-03.
- Content columns cap at 1100px in the menu and 680px on the subscription form.

## Shape and depth

- Radius is 4px or less everywhere: controls, chips, panels, the menu trigger and the menu panel's lower corners. Circles (dots, avatars) are the only exception.
- A hovered or focused control takes the hard offset shadow, `$offset_shadow` (`4px 4px 0 0`, no blur). Its colour is lifted in the dark theme so it stays visible on the ground.
- A group sits in one flat hairline frame (`1px solid $rule_faint`) with no shadow and no nested frame: the representatives grid and weight panels, delegators, doc tables, code blocks, images, quotes, the posts list and GitHub discussions.
- Blurred shadows appear only on overlays: menus, tooltips and the notification toast.
- The search field takes the offset shadow on hover, like any other control.

## Layout and chrome

- **Menu trigger.** A solid pill fixed top-left: black in light, near-white in dark. Below 750px it moves to the bottom-right, and the body reserves room under it.
- **Menu panel.** It drops from the top over a scrim. The header holds the `NANO` wordmark, the search field and the colour theme choice (System, Light, Dark). Section boxes in a wrap grid follow.
- **Doc pages.** Two columns. The content runs on the left. The right column holds contributors, an Edit page button, the wordmark and the section grid.
- **Table pages.** The table is the page: `.page-table__container` fills the screen and scrolls on both axes (`src/styles/table.styl`).
- **Home.** A headline with two buttons, then the six-property grid, the warm highlight band of live figures, and the Network and Development columns of section rows.
- **Account and block pages.** A title, an address panel, metric panels, section rows, then collapsible chart sections.
- There is no footer bar.

## Components

- **Section row.** Label at the left, value at the right, a faint rule under it, 12px Plex Mono. The workhorse of the stats and account pages.
- **Section heading.** A small letterspaced Plex Mono overline above a group of rows.
- **Representatives table.** Material-UI DataGrid in Plex Mono, with uptime bars in a cell and a status mark at the row's left edge.
- **Telemetry table.** react-table with grouped column headers, a numbered index column, a sorted-column wash and a view switcher.
- **Toggle button group.** A 4px hairline frame on paper with 10px labels.
- **Severity chips.** Info, warning and critical on their tints. Critical adds the negative ink and an inset rule.
- **Block type tag.** Uppercase Plex Mono on a tint per type: send, receive or open, change and epoch.
- **Uptime bars.** A row of thin bars, green for online and red for offline, with `Now` and `30 days ago` at the ends.
- **Highlight band.** The home page's one filled shape: four live figures on a warm ground with a pulsing live dot.
- **Charts.** echarts line, bar, heatmap and calendar charts, themed through `themed-chart`.
- **Search field.** A magnifier, the input and a `⌘L` badge.

## Data display

- Figures are set in Plex Mono, right-aligned in section rows. Only the reading tier's doc tables set them in Inter.
- Large counts carry thousands separators (`226,694,992`). Weights abbreviate to `M` and `K` with one decimal (`87.6M`).
- Shares carry two decimals (`29.44%`). Units follow the figure after a space (`832 ms`, `0.4 CPS`, `47.51 secs`).
- A missing value is a hyphen (`-`).
- Relative times are short (`8m`, `1d`, `1Y ago`). Absolute times read `Nov 13, 2025 9:23 pm`.
- State is coloured: an online representative's figures and bars are green, an offline one's red, a degraded one's amber.
- The network stats views show no signed changes, so no gain or loss hue is drawn. Their "Diff" figures are unsigned lag counts.

## Interaction and motion

- `⌘L` focuses the search field. `Escape` closes the menu, and focus cycles inside the open menu.
- Keyboard focus draws a 2px accent outline. Material-UI buttons show the hover look on keyboard focus instead of a ripple.
- Hover turns a button's ink to the accent and raises it on the offset shadow. A link gains a 2px accent underline.
- The menu animates background and shadow over 250ms. The live dot pulses every 2s. Unconfirmed blocks spin their status icon.
- Loading is a Material-UI circular spinner in the chart area.
- The colour theme follows the system setting until the reader picks Light or Dark in the menu. The choice is stored under `color-theme`, and a pre-paint script in `src/index.html` applies it before first paint.

## Microcopy and formatting

- Sentence case for prose, labels and buttons (`Get alerts`, `Edit page`, `Make your first payment`). Material-UI renders button labels in uppercase.
- Section headings are capitalized nouns (`Account Info`, `Network`, `Telemetry`).
- Counts follow their noun (`3 Contributors`, `69 total rows`).
- Units are spelled short and follow the figure (`ms`, `CPS`, `secs`, `kWh`).

## Sources

- The site itself, measured on 2026-12-03 with `yarn dev:live` at 1440x1000. Screenshots were taken in both themes and are not kept in git.
- Tokens: `src/styles/variables.styl` (palette), `src/styles/theme.styl` (published blocks and react-table mapping), `src/views/theme.js` (Material-UI), `src/views/components/themed-chart` (charts).
- The fleet guideline and the profile schema are in user-base: `guideline/software/design-interfaces-as-instruments.md` and `text/design-system/ABOUT.md`.
