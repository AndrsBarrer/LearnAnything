# Visual Style Guide

Every diagram, the tree map and the app UI follow this guide. Diagram agents receive
this file verbatim. If a rule here conflicts with a prompt, this file wins.

## 1. Principles

1. **One idea per diagram.** If you need the word "and" to describe it, split it.
2. **Glanceable.** A reader should get the point in under 5 seconds. Max ~9 labelled
   elements; max ~6 words per label.
3. **Color means something.** Use color to encode a role (input, process, output,
   warning, highlight), never for decoration. Unrelated items are neutral.
4. **Whitespace over borders.** Prefer spacing to boxes inside boxes.

## 2. Color palette

A warm, editorial palette: ivory paper, near-black ink, one clay accent, and four
muted supporting hues. Five hues, each with a *light* (fill) and *dark* (stroke /
text) variant, plus neutrals. Text on a light fill always uses the dark variant of the
same hue or `ink`.

| Token     | Role                          | Light (fill) | Dark (stroke/text) |
|-----------|-------------------------------|--------------|--------------------|
| `sky`     | primary / process / focus     | `#E3EAF2`    | `#2F5779`          |
| `sage`    | input / data / "given"        | `#E5ECDF`    | `#46613C`          |
| `ochre`   | output / result / attention   | `#F5EAD2`    | `#7D5810`          |
| `clay`    | emphasis / contrast / "wrong" | `#F6E3D8`    | `#A3492A`          |
| `heather` | abstraction / meta / aside    | `#EAE5F3`    | `#574687`          |

Neutrals:

| Token     | Value     | Use                                 |
|-----------|-----------|-------------------------------------|
| `ink`     | `#1F1E1B` | primary text, default stroke        |
| `muted`   | `#66645C` | secondary text, captions, axes      |
| `line`    | `#D6D2C4` | gridlines, separators, neutral edge |
| `surface` | `#F4F2EC` | neutral fill                        |
| `paper`   | `#FFFFFF` | diagram background                  |

`clay` is the single accent. Use it for at most one emphasised element per diagram.

App UI (not diagrams): page `#FAF9F5` (ivory), cards `#FFFFFF`, wells `#F4F2EC`,
hairlines `#E8E5DA`, accent button `#B5532F`. Dark theme: page `#1C1B19`, cards
`#252421`, text `#ECEAE3`, accent `#E08A64`. Diagrams always render on `paper` inside a
card, so they never need a dark version.

**Contrast:** text must reach WCAG 4.5:1 against what sits behind it. All dark
variants above pass on their own light fill and on `paper`. Never put `muted` text on
a colored fill. Never use a light variant for text.

## 3. Typography

- **Serif (headings, lesson body):** `Source Serif 4` (variable, optical sizes), with
  fallback `Georgia, serif`. Large headings use tight tracking (-0.015em) and weight 500.
- **Sans (UI, labels, diagram text):** `Inter`, fallback `system-ui, sans-serif`.
- Code: `ui-monospace, "SFMono-Regular", Menlo, monospace` (not part of the pairing;
  only for code).

Diagram text sizes (in SVG user units, with the diagram shown at its natural width):

| Use                | Size | Weight |
|--------------------|------|--------|
| Diagram title      | 18   | 600    |
| Node / box label   | 14   | 500    |
| Edge / small label | 12   | 400    |
| Minimum allowed    | 12   | n/a    |

The learning map (the app's own tree view) follows the same palette. Node states:
locked = `surface`/`line`, available = `paper` with a `sky` rule, in progress = `ochre`,
mastered = `sage`, goal = `heather`. Its edges are smooth curves.

## 4. Spacing scale

Base unit 4. Allowed values: `4, 8, 12, 16, 24, 32, 48, 64`.

- Padding inside a box: 12 horizontal × 8 vertical (minimum).
- Gap between sibling boxes: ≥ 24.
- Gap between a label and its shape: ≥ 8.
- Outer margin of a diagram (content to viewBox edge): 24.

## 5. Strokes, corners, shapes

- Stroke weights: **1.5** for shapes and edges (default), **2.5** for the single
  emphasized element, **1** for gridlines/axes. No other weights.
- Corner radius: **8** for boxes, **999** (pill) for tags/states, **0** for
  charts/axes.
- Shapes: rounded rectangles for things/steps, circles for states/points,
  diamonds only for decisions. No drop shadows, gradients or 3D.

## 6. Arrows and edges

- Edges are straight or orthogonal (right-angle) polylines; curves only for loops.
- Arrowhead: a filled triangle, 8 long × 8 wide, same color as the edge, defined
  once as an SVG `<marker id="arrow">` with `orient="auto-start-reverse"`.
- Edge default color `muted`; an emphasized path uses `blue` dark at 2.5.
- Arrows must start and end with a 4-unit gap from the shapes they connect.
- Dashed (`stroke-dasharray="6 4"`) means "optional / indirect / later".

## 7. Labels

- Sentence case. No trailing periods. ≤ 6 words.
- Labels sit inside their shape when they fit; otherwise directly beside it, never
  overlapping a line or another label.
- Edge labels sit at the midpoint, on a `paper` background pill so lines don't run
  through text.
- Numbers use the same font; units after a thin space (`5 ms`).
- Every diagram has a caption (outside the SVG, written by the lesson) that states the
  one idea in one sentence.

## 8. SVG technical rules

- Root: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 W H">`, with W ≤ 720,
  H ≤ 480. No fixed `width`/`height` attributes; the page scales it.
- First child: `<rect width="100%" height="100%" fill="#FFFFFF"/>`.
- Set fonts with `font-family="Inter, system-ui, sans-serif"` on the root.
- Include `<title>` with the one-line idea (for accessibility).
- No external references (images, fonts, links), no `foreignObject`.
- Interactivity (optional, only when it truly helps: step-through, slider): a single
  inline `<script>` using plain DOM APIs, no libraries, ≤ 60 lines. Controls are drawn in
  the SVG itself (pill buttons, `blue` fill). The diagram must still make sense in its
  initial state without interaction.

## 9. Mermaid

Use only for purely structural diagrams (simple flowcharts, sequence diagrams, state
machines) that would take longer to hand-build than they are worth. The renderer
applies this palette through Mermaid theme variables, so do not add style directives.
