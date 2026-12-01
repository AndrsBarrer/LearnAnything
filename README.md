<div align="center">

<img src="client/public/icon.svg" width="96" height="96" alt="Learn Anything">

# Learn Anything

**A private tutor that checks its facts.**

Name a topic. It maps the path, verifies every step against real sources,<br>
teaches you with cited lessons and diagrams, and quizzes you until it sticks.

<sub>Runs on your machine &nbsp;·&nbsp; Uses your Claude Code login &nbsp;·&nbsp; No API key, no account, nothing deployed</sub>

<br>

[Get started](#get-started) &nbsp;·&nbsp; [How it works](#how-it-works) &nbsp;·&nbsp; [Verification](#verification) &nbsp;·&nbsp; [Modes](#modes) &nbsp;·&nbsp; [Architecture](#architecture)

</div>

<br>

## Get started

You need **Node 20+**, **Chrome or Chromium**, and a **Claude Code login** (`claude`, then `/login`).

```bash
nvm use && npm install && npm run dev
```

Then open **http://127.0.0.1:5317**. Everything stays on `127.0.0.1`.

### As a desktop app

On Linux, add it to your app menu:

```bash
npm run app:install
```

**Learn Anything** then opens in its own window, with no tabs or address bar. It starts the server when you open it and stops it when you close the last window. A server you started yourself is left running. To remove it from the menu, run `npm run app:uninstall`.

On macOS or Windows, run `npm run dev`, then in Chrome choose **⋮ → Cast, save, and share → Install page as app**.

<br>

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

    style A fill:#FAF9F5,stroke:#1F1E1B,color:#1F1E1B
    style D fill:#E8EFE6,stroke:#5B7B5A,color:#1F1E1B
    style E fill:#F6E6DE,stroke:#B5532F,color:#1F1E1B
```

**1 · Clarify.** Two sliders, *where you are now* and *where you want to get*, each with a “Not sure”. It asks at most three questions, and only ones that would change the path.

**2 · Plan.** A planner agent drafts a prerequisite graph, shown as an interactive map.

**3 · Verify.** Every step needs **two independent, reputable sources**. The app loads them itself, and a different agent judges whether they support the step. Each step is badged *Verified* or *Unverified*, with reasons.

**4 · Learn.** Lessons are written on demand from those sources. They carry `[n]` citations, say plainly where things are uncertain, and include SVG diagrams that are rendered and checked automatically.

**5 · Ask.** Highlight any text for *Explain · Elaborate · Simplify · Example · Draw this · Quiz me · Ask*. Answers stream into side threads you can keep drilling into, and they're saved to your notes.

**6 · Quiz & review.** Each step ends with 5–8 mixed questions. Mastery unlocks what comes next, and weak spots come back on a 1 · 3 · 7 · 16 · 35-day schedule.

### Lesson one, without the wait

You can start before the whole map has been checked.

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

Source pages are cached as text while their links are checked, so the writer works from them directly instead of browsing again.

<br>

## Verification

Each step is checked the cheapest way that can meet the bar, and the bar itself never moves.

```mermaid
flowchart TD
    S[Step to check] --> L1{Planner's suggested pages<br/>load & support it?}
    L1 -- yes --> OK([Verified])
    L1 -- no --> L2{Quick search ≤ 2 queries<br/>finds 2 good pages?}
    L2 -- yes --> OK
    L2 -- no --> L3{Thorough web checker}
    L3 -- yes --> OK
    L3 -- no --> UN([Unverified, with reasons])

    style OK fill:#E8EFE6,stroke:#5B7B5A,color:#1F1E1B
    style UN fill:#F6EBD3,stroke:#B08A2E,color:#1F1E1B
```

<br>

## Modes

Every mode teaches **the same complete path**. Modes only change how much work the app spends from your plan's usage.

| | **Lean** · Pro | **Balanced** | **Full** · Max |
|:--|:--|:--|:--|
| **Models** | Sonnet + Haiku | Opus for lessons | Opus for planning & lessons |
| **Fact-checking** | as you reach each step | whole path up front | whole path, 2 reconcile rounds |
| **Diagrams per lesson** | 1 | up to 3 | 2–5, visually reviewed |

The top bar shows your 5-hour limit. When you hit it, work pauses and resumes on its own after the reset. Each course has a **Usage** panel with estimated tokens and cost per call.

<br>

## Architecture

```mermaid
flowchart LR
    UI[Browser<br/><sub>Vite + vanilla TS</sub>] <-- SSE streams --> S[Express server<br/><sub>127.0.0.1 only</sub>]
    S <-- IPC --> H[Agent host process]
    H --> SDK[Claude Agent SDK<br/><sub>your Claude Code login</sub>]
    S --> C[Headless Chrome<br/><sub>diagram checks, link checks</sub>]
    S --> D[(data/&lt;course&gt;/*.json)]
```

Agents run in a separate host process, so the server stays responsive while they work. `ANTHROPIC_API_KEY` is removed from every agent's environment, and the server warns you if it's set.

```
server/     pipeline, agents, verification, lessons, diagrams, quizzes
client/     the app: map, lesson reader, highlight-to-ask, quizzes
prompts/    one Markdown prompt per agent role, re-read on every call: edit freely
docs/       style-guide.md, the visual system every diagram follows
scripts/    desktop launcher, menu installer, Node check, smoke test
data/       your courses, as plain JSON (git-ignored)
```

### Commands

| Command | What it does |
|:--|:--|
| `npm run dev` | Start the server at `127.0.0.1:5317` |
| `npm run app` | Open in its own window, starting the server if needed |
| `npm run app:install` | Add to the Linux app menu (`app:uninstall` removes it) |
| `npm run smoke` | Prove the SDK runs on your login. It plants a fake API key to show it's ignored. |
| `npm run typecheck` | Check types |

### Configuration

| Setting | What it does |
|:--|:--|
| `LEARN_PORT` | Port to serve on. Default `5317`. |
| `LEARN_CHROME` | Path to Chrome or Chromium, used to render diagrams and to open the app window. |
| `config.local.json` | Override any agent's model, for example `{"models": {"lesson": "claude-sonnet-5-5"}}`, or set `validatorConcurrency`. Git-ignored. |

<br>

## Honest limits

- **Verified is strong evidence, not proof.** Real pages were loaded, and an agent judged that they support the step. Read the sources for anything that matters.
- **Checking the whole map up front takes a few minutes.** Lesson 1 doesn't wait for it.
- **Interactive diagrams run in a sandbox**, so you can't highlight the text inside them. Their captions can be highlighted.

<br>

<div align="center">
<sub>Built on the Claude Agent SDK. Your courses stay on your machine, as plain JSON in <code>data/</code>.</sub>
</div>
