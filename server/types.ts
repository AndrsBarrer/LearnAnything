export type Verification = 'verified' | 'needs-change' | 'unverified' | 'pending';

export interface Source {
  url: string;
  title: string;
  publisher?: string;
  kind: 'official-docs' | 'university' | 'textbook' | 'reference' | 'other';
  supports: string;
  fetchOk?: boolean;
  httpStatus?: number;
  checkedAt?: string;
}

export interface TreeNode {
  id: string;
  title: string;
  summary: string;
  prerequisites: string[];
  estimatedMinutes: number;
  difficulty: number;
  keyConcepts: string[];
  isGoal?: boolean;
  plannerNote?: string;
  candidateSources?: string[];   // planner-suggested references (checked when the step is reached)
  verification: {
    status: Verification;
    notes: string[];
    round: number;
    droppedSources?: { url: string; reason: string }[];
    corrections?: string[];   // checker's requested changes (for needs-change), passed to the lesson writer
    exists?: boolean;         // checker's judgement that this is a real topic in the field
  };
  sources: Source[];
}

export interface Tree {
  title: string;
  goalStatement: string;
  nodes: TreeNode[];
  edges: { from: string; to: string }[];
  stage: 'draft' | 'validating' | 'validated';
  firstStepSources?: string[];   // planner's candidate references for step 1 (checked, never trusted)
  validation?: {
    mode?: 'upfront' | 'on-demand';  // on-demand: each step is checked when the learner reaches it
    rounds: number;
    changeLog: string[];
    finishedAt?: string;
    removedIds: string[];
  };
}

export interface ProfileDim { id: string; label: string; description?: string; levels: string[]; now: number; goal: number; unsure?: boolean; note?: string }
export interface LearnerProfile {
  dims: ProfileDim[];
  style: { rigor: number; handsOn: number }; // 0..4: intuitive→rigorous, concepts→hands-on
}

export interface CourseMeta {
  slug: string;
  topic: string;
  level?: string;
  goal?: string;
  timeAvailable?: string;
  clarifications?: { question: string; answer: string }[];
  profile?: LearnerProfile;
  mode?: 'lean' | 'balanced' | 'full';
  /** Linked shared-library entry: 'source' published it, 'copy' was created from it. */
  library?: { id: string; role: 'source' | 'copy' };
  createdAt: string;
  updatedAt: string;
}

export type NodeState = 'locked' | 'available' | 'in-progress' | 'mastered';

export interface Progress {
  nodes: Record<string, { state: NodeState; startedAt?: string; masteredAt?: string; bestScore?: number }>;
  concepts: Record<string, ConceptRecord>;   // key: `${nodeId}::${concept}`
}

export interface ConceptRecord {
  nodeId: string;
  concept: string;
  correct: number;
  wrong: number;
  box: number;            // Leitner box 0-4
  due: string;            // ISO date
  lastSeen: string;
}

export interface Visual {
  key: string;
  idea: string;
  content: string;
  kind: 'svg' | 'svg-interactive' | 'mermaid';
  caption: string;
  file?: string;           // diagrams/<file>.svg once rendered
  status: 'pending' | 'ready' | 'failed';
  review?: { passes: number; issues: string[]; finalIssues: string[] };
  error?: string;
}

export interface Lesson {
  nodeId: string;
  markdown: string;
  visuals: Visual[];
  sourcesUsed: string[];
  createdAt: string;
}

export interface QuizQuestion {
  id: string;
  type: 'mcq' | 'short' | 'predict';
  concept: string;
  question: string;
  options?: string[];
  correctIndex?: number;
  rubric?: string;
  modelAnswer?: string;
  explanation: string;
  source: { section: string; url?: string };
  nodeId?: string;          // set for review quizzes spanning nodes
}

export interface Quiz { id: string; nodeId: string | null; kind: 'node' | 'selection' | 'review'; questions: QuizQuestion[]; createdAt: string; selection?: string }

export interface QuizAttempt {
  quizId: string;
  nodeId: string | null;
  kind: Quiz['kind'];
  at: string;
  score: number;            // 0..1
  passed: boolean;
  answers: { id: string; answer: string | number; score: number; feedback: string; concept: string; nodeId?: string }[];
  weakConcepts: string[];
}

export interface ThreadMessage { role: 'user' | 'assistant'; content: string; action?: string; at: string; diagram?: string; quizId?: string }
export interface Thread {
  id: string;
  nodeId: string;
  parentId?: string;
  action: string;
  selection: string;
  context: string;
  origin: string;            // where the selection came from
  messages: ThreadMessage[];
  createdAt: string;
}

export interface Note { id: string; threadId: string; action: string; selection: string; content: string; at: string }
