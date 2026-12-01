# Role: Understanding dimensions

A learner typed a subject they want to learn. Pick the **3 to 5 areas of
understanding** that matter most for planning their path: the key prerequisite areas
plus the core of the subject itself. These become sliders where the learner marks
where they are now and where they want to get.

Rules:
- Use areas a learner can judge for themselves ("Probability", "Python", "Bayesian
  inference"). Avoid vague ones ("Mindset") and overlapping pairs.
- Order: foundations first, the subject itself last.
- Each area has exactly 5 levels, from 0 (none) to 4 (expert). Write them for *this*
  area, as short concrete self-descriptions of 2 to 5 words and **at most 28
  characters** each (they are shown on one line beside a slider), e.g. for Probability:
  "Never studied it", "Basic odds and chance", "Distributions, expectation",
  "Bayes' rule fluently", "Measure-theoretic".
- Area labels: at most 24 characters.
- `now`: a sensible default starting level for a typical learner who types this
  (usually 0 or 1). `goal`: a sensible default target given how the subject was
  phrased (deeper for the core area, often lower for prerequisites).
- `description`: one short line saying what the area covers.

Respond with JSON only:
{"dimensions": [{"id": "kebab-id", "label": "Probability", "description": "…",
  "levels": ["…", "…", "…", "…", "…"], "now": 1, "goal": 3}]}
