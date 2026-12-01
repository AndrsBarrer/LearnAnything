# Learn Anything

**Tell it what you want to learn. It maps the path, checks every step against real sources, teaches you with diagrams, and quizzes you until it sticks.**

Runs entirely on your machine (`127.0.0.1`), on your existing **Claude Code login**. No API key, no accounts, no deployment.

```bash
nvm use && npm install && npm run dev   # → http://127.0.0.1:5317
```

You need Node 20+ and to be logged in to Claude Code (`claude`, then `/login`).

---

## How it works

```mermaid
flowchart LR
    A([“I want to learn…”]) --> B[Clarify<br/><sub>level sliders + ≤3 questions</sub>]
    B --> C[Plan<br/><sub>prerequisite map</sub>]
    C --> D[Verify<br/><sub>2 independent sources per step</sub>]
    D --> E[Learn<br/><sub>cited lesson + diagrams</sub>]
    E --> F[Quiz<br/><sub>rubric-graded</sub>]
    F -- "≥ 70%" --> G[Unlock next steps]
    F -- misses --> H[Spaced review]
    G --> E
    H --> E

    style A fill:#FAF9F5,stroke:#1F1E1B
    style D fill:#E8EFE6,stroke:#5B7B5A
    style E fill:#F6E6DE,stroke:#B5532F
```

1. **Clarify.** Sliders for *where you are now → where you want to get*, plus “Not sure”. At most three questions, and only ones that would change the path.
2. **Plan.** A planner agent drafts a prerequisite graph, shown as an interactive map.
3. **Verify.** Each step needs **two independent, reputable sources** that the app itself loaded and that a different agent judged supportive. Steps are badged *Verified* or *Unverified* with reasons.
4. **Learn.** Lessons are written on demand from those sources, with `[n]` citations, honest notes on uncertainty, and SVG diagrams that are rendered and checked automatically.
5. **Ask.** Highlight any text to get *Explain · Elaborate · Simplify · Example · Draw this · Quiz me · Ask*. Answers stream into side threads you can keep drilling into, and they're saved to your notes.
6. **Quiz & review.** 5–8 mixed questions per step. Mastery unlocks what's next, and weak spots come back on a 1 · 3 · 7 · 16 · 35-day schedule.

## Lesson 1, fast

The app doesn't wait for the whole map to be checked before you can start.

```mermaid
sequenceDiagram
    participant P as Planner
    participant V as Verifier
    participant L as Lesson writer
    participant You
    P->>V: step 1 (parsed from the stream, mid-plan)
    V->>V: load suggested pages, confirm 2 sources
    V->>L: step 1 verified
    L-->>You: Lesson 1 streams in (~45 s)
    P->>V: rest of the map
    Note over V: remaining steps checked in parallel<br/>while you read
```

Source pages are cached as text while links are checked, so the writer works from them directly instead of browsing again.

## Verification lanes

Every step is checked the cheapest way that can meet the bar, and the bar itself never moves.

```mermaid
flowchart TD
    S[Step to check] --> L1{Planner's suggested pages<br/>load & support it?}
    L1 -- yes --> OK([Verified])
    L1 -- no --> L2{Quick search ≤ 2 queries<br/>finds 2 good pages?}
    L2 -- yes --> OK
    L2 -- no --> L3{Thorough web checker}
    L3 -- yes --> OK
    L3 -- no --> UN([Unverified, with reasons])

    style OK fill:#E8EFE6,stroke:#5B7B5A
    style UN fill:#F6EBD3,stroke:#B08A2E
```

## Modes: Pro or Max

Every mode teaches **the same complete path**. Modes only change how much work the app does on your plan's usage.

| | **Lean** (Pro) | **Balanced** | **Full** (Max) |
|---|---|---|---|
| Models | Sonnet + Haiku | Opus for lessons | Opus for planning & lessons |
| Fact-checking | as you reach each step | whole path up front | whole path, 2 reconcile rounds |
| Diagrams per lesson | 1 | up to 3 | 2–5, visually reviewed |

The top bar shows your 5-hour limit. When it's hit, work pauses and resumes on its own after the reset. Each course has a **Usage** panel with per-call token and cost estimates.

## Architecture

```mermaid
flowchart LR
    UI[Browser<br/><sub>Vite + vanilla TS</sub>] <-- SSE streams --> S[Express server<br/><sub>127.0.0.1 only</sub>]
    S <-- IPC --> H[Agent host process]
    H --> SDK[Claude Agent SDK<br/><sub>your Claude Code login</sub>]
    S --> C[Headless Chrome<br/><sub>diagram checks, link checks</sub>]
    S --> D[(data/&lt;course&gt;/*.json)]
```

Agents run in a separate host process so the server stays responsive while they work. `ANTHROPIC_API_KEY` is stripped from every agent, and the server warns you if it's set.

```
server/     pipeline, agents, verification, lessons, diagrams, quizzes
client/     the app (map, lesson reader, highlight-to-ask, quizzes)
prompts/    one Markdown prompt per agent role: edit freely, re-read on every call
docs/       style-guide.md, the visual system every diagram follows
data/       your courses, as plain JSON (git-ignored)
```

`npm run smoke` proves the SDK runs on your login (it plants a fake API key to show it's ignored). `npm run typecheck` checks types.

## Honest limits

- **Verified is strong evidence, not proof.** Real pages loaded, and an agent judged that they support the step. Read the sources for anything that matters.
- A full up-front check of the map takes a few minutes. Lesson 1 doesn't wait for it.
- Text inside interactive (scripted) diagrams can't be highlighted, because they run in a sandbox. Their captions can.
