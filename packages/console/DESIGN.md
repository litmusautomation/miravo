---

version: alpha
name: Miravo
description: Dark-only industrial simulation with editorial typography, instrument-grade data treatment, and restrained amber signaling.
colors:
background: "#07090b"
chrome: "#090b0d"
surface: "#0f1214"
surface-raised: "#131719"
surface-muted: "#191b18"
surface-accent: "#141209"
surface-nav-hover: "#17191b"
ghost: "#161b20"
foreground: "#f3f5f7"
foreground-muted: "#9a9fa3"
foreground-subtle: "#8b9094"
divider: "#131719"
outline: "#44484c"
primary: "#e29b00"
on-primary: "#0f1214"
ring: "#e9aa3f"
success: "#49a46e"
warning: "#f0a646"
info: "#3fbcf0"
error: "#fa676e"
chart-1: "#e29b00"
chart-2: "#e37035"
chart-3: "#00b7c1"
chart-4: "#5d7bf1"
chart-5: "#c061d6"
typography:
display-watermark:
fontFamily: "Schibsted Grotesk Variable"
fontSize: 160px
fontWeight: 500
lineHeight: 0.88
letterSpacing: -0.02em
headline-xl:
fontFamily: "Schibsted Grotesk Variable"
fontSize: 36px
fontWeight: 500
lineHeight: 1.15
letterSpacing: -0.02em
headline-lg:
fontFamily: "Schibsted Grotesk Variable"
fontSize: 30px
fontWeight: 500
lineHeight: 1.2
letterSpacing: -0.02em
headline-md:
fontFamily: "Schibsted Grotesk Variable"
fontSize: 24px
fontWeight: 500
lineHeight: 1.25
letterSpacing: -0.02em
title-md:
fontFamily: "Schibsted Grotesk Variable"
fontSize: 20px
fontWeight: 500
lineHeight: 1.3
letterSpacing: -0.01em
body-md:
fontFamily: "Schibsted Grotesk Variable"
fontSize: 16px
fontWeight: 450
lineHeight: 1.6
body-sm:
fontFamily: "Schibsted Grotesk Variable"
fontSize: 14px
fontWeight: 450
lineHeight: 1.55
label-eyebrow:
fontFamily: "Schibsted Grotesk Variable"
fontSize: 14px
fontWeight: 700
lineHeight: 1.1
letterSpacing: 0.04em
label-signage:
fontFamily: "Schibsted Grotesk Variable"
fontSize: 11px
fontWeight: 600
lineHeight: 1.2
letterSpacing: 0.14em
code-md:
fontFamily: "Fira Code Variable"
fontSize: 12px
fontWeight: 500
lineHeight: 1.4
code-sm:
fontFamily: "Fira Code Variable"
fontSize: 10px
fontWeight: 600
lineHeight: 1.2
letterSpacing: 0.08em
metric-readout:
fontFamily: "Fira Code Variable"
fontSize: 24px
fontWeight: 600
lineHeight: 1.05
letterSpacing: -0.04em
rounded:
tight: 4px
control: 12px
frame: 28px
full: 9999px
spacing:
micro: 4px
tight: 8px
compact: 12px
base: 16px
section: 20px
panel: 24px
shell-gap: 8px
command-bar-height: 36px
footer-height: 28px
control-height: 32px
sidebar-width: 14rem
sidebar-width-icon: 2.75rem
table-header-height: 40px
elevation:
border-resting: 1px
border-signal: 1.5px
hover-lift: 1px
watermark-opacity: 0.18
auth-glow-blur: 72px
auth-grid-size: 48px
motion:
duration-fast: 120ms
duration-base: 200ms
duration-slow: 320ms
easing-standard: cubic-bezier(0.22, 1, 0.36, 1)
page-slide-distance: 28px
status-pulse-duration: 2400ms
auth-glow-drift-a: 16000ms
auth-glow-drift-b: 20000ms
auth-grid-drift: 28000ms
shadows:
none: none
inner-highlight: "inset 0 1px 0 #ffffff0f"
halo-soft: "0 14px 40px -20px #f3f5f71f"
halo-amber: "0 0 24px -6px #e29b001f"
halo-amber-inset: "inset 0 0 30px -12px #e29b000d"
halo-success: "0 0 12px #49a46e6b"
auth-glow-amber: "0 0 72px #e29b006b"
auth-glow-cyan: "0 0 72px #3fbcf047"
components:
shell-frame:
backgroundColor: "{colors.background}"
textColor: "{colors.foreground}"
rounded: "{rounded.control}"
command-bar:
backgroundColor: "{colors.chrome}"
textColor: "{colors.foreground-muted}"
height: "{spacing.command-bar-height}"
footer-strip:
backgroundColor: "{colors.chrome}"
textColor: "{colors.foreground-muted}"
height: "{spacing.footer-height}"
panel-frame:
backgroundColor: transparent
textColor: "{colors.foreground}"
rounded: "{rounded.control}"
padding: "{spacing.base}"
panel-frame-raised:
backgroundColor: "{colors.surface-raised}"
textColor: "{colors.foreground}"
rounded: "{rounded.control}"
padding: "{spacing.base}"
surface-panel:
backgroundColor: "{colors.surface}"
textColor: "{colors.foreground}"
rounded: "{rounded.control}"
padding: "{spacing.base}"
muted-surface-panel:
backgroundColor: "{colors.surface-muted}"
textColor: "{colors.foreground}"
rounded: "{rounded.control}"
padding: "{spacing.base}"
accent-surface-panel:
backgroundColor: "{colors.surface-accent}"
textColor: "{colors.foreground}"
rounded: "{rounded.control}"
padding: "{spacing.base}"
nav-hover-cell:
backgroundColor: "{colors.surface-nav-hover}"
textColor: "{colors.foreground}"
rounded: "{rounded.tight}"
padding: "{spacing.tight}"
watermark-signage:
backgroundColor: transparent
textColor: "{colors.ghost}"
typography: "{typography.display-watermark}"
sidebar-nav-item:
backgroundColor: transparent
textColor: "{colors.foreground}"
typography: "{typography.body-md}"
rounded: "{rounded.tight}"
padding: "{spacing.tight}"
height: 36px
sidebar-nav-item-active:
backgroundColor: "{colors.surface-raised}"
textColor: "{colors.foreground}"
typography: "{typography.body-md}"
rounded: "{rounded.tight}"
padding: "{spacing.tight}"
height: 36px
metric-tile:
backgroundColor: transparent
textColor: "{colors.foreground}"
rounded: "{rounded.control}"
padding: "{spacing.base}"
button-primary:
backgroundColor: "{colors.primary}"
textColor: "{colors.on-primary}"
typography: "{typography.body-sm}"
rounded: "{rounded.control}"
height: "{spacing.control-height}"
padding: 0 10px
button-ghost:
backgroundColor: transparent
textColor: "{colors.foreground-muted}"
typography: "{typography.body-sm}"
rounded: "{rounded.tight}"
height: 28px
padding: 0 8px
metadata-label:
backgroundColor: transparent
textColor: "{colors.foreground-subtle}"
typography: "{typography.body-sm}"
input-field:
backgroundColor: "{colors.surface-raised}"
textColor: "{colors.foreground}"
typography: "{typography.body-sm}"
rounded: "{rounded.control}"
height: "{spacing.control-height}"
padding: 0 10px
status-badge:
backgroundColor: transparent
textColor: "{colors.foreground}"
typography: "{typography.code-sm}"
rounded: "{rounded.full}"
height: 20px
padding: 0 8px
status-badge-healthy:
backgroundColor: transparent
textColor: "{colors.success}"
typography: "{typography.code-sm}"
rounded: "{rounded.full}"
height: 20px
padding: 0 8px
status-badge-warning:
backgroundColor: transparent
textColor: "{colors.warning}"
typography: "{typography.code-sm}"
rounded: "{rounded.full}"
height: 20px
padding: 0 8px
status-badge-info:
backgroundColor: transparent
textColor: "{colors.info}"
typography: "{typography.code-sm}"
rounded: "{rounded.full}"
height: 20px
padding: 0 8px
status-badge-error:
backgroundColor: transparent
textColor: "{colors.error}"
typography: "{typography.code-sm}"
rounded: "{rounded.full}"
height: 20px
padding: 0 8px
divider-stroke:
backgroundColor: "{colors.divider}"
textColor: "{colors.foreground-muted}"
height: 1px
outline-stroke:
backgroundColor: "{colors.outline}"
textColor: "{colors.foreground}"
height: 1px
focus-ring:
backgroundColor: "{colors.ring}"
textColor: "{colors.on-primary}"
rounded: "{rounded.full}"
height: 2px
table-header:
backgroundColor: "{colors.background}"
textColor: "{colors.foreground}"
typography: "{typography.label-signage}"
height: "{spacing.table-header-height}"
padding: 0 6px
table-row:
backgroundColor: transparent
textColor: "{colors.foreground}"
typography: "{typography.body-md}"
padding: 0 8px
chart-legend-1:
backgroundColor: transparent
textColor: "{colors.chart-1}"
typography: "{typography.code-md}"
chart-legend-2:
backgroundColor: transparent
textColor: "{colors.chart-2}"
typography: "{typography.code-md}"
chart-legend-3:
backgroundColor: transparent
textColor: "{colors.chart-3}"
typography: "{typography.code-md}"
chart-legend-4:
backgroundColor: transparent
textColor: "{colors.chart-4}"
typography: "{typography.code-md}"
chart-legend-5:
backgroundColor: transparent
textColor: "{colors.chart-5}"
typography: "{typography.code-md}"
---

## Overview

Miravo is a dark-only industrial simulation workbench. It should feel like instrument hardware translated into software: quiet, exact, engineered, and confident under dense data.

The visual personality mixes two registers. The first is **instrument-grade**: monospaced readouts, tight numeric alignment, restrained signals, and thin dividers that behave like panel seams. The second is **editorial**: large headings, deliberate negative space, long horizontal compositions, and oversized watermark type used as atmospheric signage. The result is not a generic dashboard and not a production HMI. It is a developer-facing control surface for inspecting assets, runtime state, and protocol activity.

This identity is fully applied in the authenticated console and its auth, loading, and fault views. Shared brand primitives also appear in the docs shell, but the full public-facing site is not yet restyled to this system.

## Colors

The palette is built on a stack of cool graphite tones that stay very close to black without collapsing into pure black. The shell uses tiny luminance steps between `background`, `chrome`, `surface`, and `surface-raised`, so hierarchy comes from tone changes and borders instead of filled cards everywhere.

- **Background** is the main canvas: nearly black, slightly blue, intentionally matte.
- **Chrome** is reserved for the thin top command bar, footer telemetry strip, and shell framing.
- **Surface** and **surface-raised** are the two main elevated neutrals. **Surface-muted**, **surface-accent**, and **surface-nav-hover** are computed mixes, not separate hue families.
- **Foreground** is bright but not stark white. **Foreground-muted** and **foreground-subtle** handle labels, captions, and secondary metadata.
- **Divider** and **outline** create the low-contrast mechanical seams that structure the interface.

Amber is the signature accent, but it is intentionally scarce. It appears in live labels, active tab underlines, tiny metric dots, and selected emphasis states. It should read as signal, not wallpaper. Operational health uses green, attention uses amber, faults use red, and cyan stays secondary, mostly for telemetry accents and atmospheric auth/loading light.

The main shell should stay almost entirely free of gradients. Ambient color effects belong in transitional surfaces like bootstrap, login, and fault/loading views, where slow amber and cyan glows can sit behind the UI without turning the workbench into neon.

## Typography

The type system is a one-family voice with a precision side channel.

- **Schibsted Grotesk Variable** carries all headings, body copy, labels, and navigation.
- **Fira Code Variable** is reserved for IDs, browse paths, telemetry clocks, counters, units, and instrument-like readouts.

Body text must stay at weight **450**. That half-step is part of the identity: softer than a standard 500, firmer than a default 400, and noticeably calmer in a dense dark UI. Headings stay tight and editorial, using negative tracking and medium weight rather than extra-bold display styling.

Uppercase is limited to signage roles: section captions, tiny system labels, micro status chips, and table headers. These labels should feel like machine stamping, not marketing emphasis. Large watermark words on detail pages are background signage only. They are low-contrast atmosphere and must never compete with foreground content.

## Layout

The layout is a fixed-shell composition.

- A permanent left rail carries navigation, catalog counts, and running-model health.
- A thin top command bar holds global controls and status affordances.
- A thin bottom strip carries mono telemetry such as sim time, tick count, uptime, and live connection state.
- Main content sits inside an inset framed work area with small outer gutters on desktop.

The overall rhythm favors long horizontal spans and deep rows. Tables, metric grids, and process lists should read as one framed instrument surface, not a collage of unrelated cards. Nested boxes are used sparingly. If one large bounded panel can hold the content, prefer that over stacking multiple tinted containers.

Specialized surfaces can introduce drafting cues: fine grid paper, datum brackets, midpoint ticks, or ghosted registration lines. These motifs should stay subtle and technical. They are seasoning, not decoration on every surface.

## Elevation & Depth

Depth is deliberately restrained. The default state is almost flat: thin borders, dark tonal steps, and clean separation lines do most of the structural work.

Hover states are the only place where surfaces noticeably lift. A typical hover adds three things:

- a slightly stronger border,
- a soft halo rather than a hard drop shadow,
- at most a one-pixel vertical lift.

The shadow model is atmospheric, not directional. No chunky material shadows. No glossy bevels. No glassmorphism in the day-to-day shell. The exception is auth/loading chrome, where blurred amber and cyan glows plus a slow drifting grid are allowed to create a more cinematic sense of arrival.

## Shapes

The shape language is intentionally narrow.

- **4px** is for dense utility controls, tiny chips, and icon buttons.
- **12px** is the default control and card radius.
- **28px** is for oversized framed modules, fault canvases, and special large panels rather than day-to-day controls.
- **Full pill** is for status chips, count badges, and live dots.

Do not invent intermediate radii unless there is a structural reason. The interface should feel machined and repeatable, not softly interpolated.

## Components

The most important component behaviors are structural rather than decorative.

- **Sidebar navigation:** inactive items are mostly transparent; active items use a subtle charcoal fill, never a loud accent flood.
- **Metric tiles:** labels sit in small signage uppercase at the top; values are larger and often monospaced; the tile itself usually relies on dividers rather than tinted backgrounds.
- **Data tables and process panels:** rows are transparent, separators are hairline dark borders, and key numeric values align cleanly to the right.
- **Tabs:** the active state is a precise amber underline or edge cue, not a filled segmented control.
- **Status badges:** use pill geometry, a tiny status dot, and restrained outline treatment. They should read like instrument labels, not celebratory pills.
- **Buttons:** primary buttons may use amber, but most shell actions should remain ghost or outline style so signal color retains weight.
- **Inputs and selects:** use inset dark surfaces with low-contrast borders and clean focus rings. They should look embedded into the console, not pasted on top.
- **Watermark signage:** oversized background words on detail pages use the low-contrast ghost tone. They stay atmospheric and never become foreground copy.

## Do's and Don'ts

- Do keep amber rare enough that a single live indicator still matters.
- Do rely on typography, borders, and alignment before introducing extra background fills.
- Do use monospaced treatment for IDs, paths, clocks, counters, and units.
- Do preserve the graphite shell and the almost-black chrome bands at the top and bottom of the app.
- Do let empty space create calm inside dense views.
- Don't introduce light mode, neon cyan-on-black, purple gradients, or generic SaaS panel stacks.
- Don't turn the active sidebar item into a bright button.
- Don't use strong shadows, glossy highlights, or floating-card piles in the main shell.
- Don't apply hero-style gradients to operational views; reserve atmospheric glow for auth/loading and rare fault states.
