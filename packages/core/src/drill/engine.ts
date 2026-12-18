/**
 * Learning engine.
 *
 * Two layers, because math fluency has two kinds of skill:
 *
 *  1. SKILL layer (all 19 skills). EMA accuracy and latency per skill → mastery,
 *     which drives unlocking, the interleaving weights, and the UI bars.
 *
 *  2. RATING layer (Elo, after Klinkenberg, Straatemeier & van der Maas 2011).
 *     One rating θ per unit; one difficulty β per item = structural prior +
 *     a learned delta. Expected score E = logistic(θ − β). Items are chosen so
 *     E ≈ TARGET; both θ and β move by K·(score − E) after each answer.
 *     The score is speed-weighted: wrong → 0; right → 1 − ½·RT/budget, so a
 *     right-but-slow answer is worth ~0.5 and the system only pushes
 *     difficulty up as the learner gets fast.
 *
 *  Retrieval facts (tables, squares, cubes, unit fractions…) also keep a small
 *  per-item record (streak, last RT), so a fact that is demonstrably automatic
 *  is skipped except for maintenance sampling.
 *
 *  Brought into Pluckk from the Drill app unchanged in its rules. It is pure here: state goes in
 *  and comes out, the clock is a parameter, and random draws come from numbers.ts (rand), so the
 *  caller owns storage and a test can fix the sequence.
 */
import { generateItem, typedLength, type Item, type Level } from "./items.js";
import { LEGACY_SKILL, SKILLS, SKILL_BY_ID, type Family, type SkillId } from "./skills.js";
import { evidenceOf, frontier, pickProbe, priorBelief, propagate, PROBES_EARLY, PROBE_SHARE_EARLY, PROBE_SHARE_LATE } from "./belief.js";
import { rand } from "./numbers.js";

export interface SkillState {
  attempts: number;
  correct: number;
  acc: number;      // EMA accuracy, starts 0.5
  speed: number;    // EMA latency ms, 0 = unknown
  streak: number;
  lastSeen: number;
}
export interface Rating { theta: number; n: number }
export interface ItemMemory { delta: number; n: number; streak: number; lastRt: number; lastSeen: number }

export interface EngineState {
  v: 4;
  skills: Record<SkillId, SkillState>;
  ratings: Partial<Record<Family, Rating>>;
  items: Record<string, ItemMemory>;
  /** p(known) per skill — only nodes touched by evidence are stored; others fall back to the prior. */
  beliefs: Record<string, number>;
  probes: number;
}

export interface AttemptLog {
  skillId: SkillId;
  itemKey: string;
  prompt: string;
  answer: string;
  correct: boolean;
  latencyMs: number;
  ts: number;
  review: boolean;
  score: number;      // speed-weighted 0..1
  expected: number;   // E before the update
  theta: number;      // unit rating before the update
  beta: number;       // item difficulty before the update
}

export const TARGET = 0.85;
const CEILING = 0.95;              // items above this expected score carry no information — don't serve
const TYPING_MS_PER_CHAR = 350;
const OUTLIER_FACTOR = 3;          // correct but slower than 3× budget (and > budget + 8 s) = distracted, not evidence
const PROBE_TARGET = 0.6;          // provisional phase aims harder to locate the learner fast
const PROVISIONAL_N = 10;
const logit = (p: number) => Math.log(p / (1 - p));
const ALPHA = 0.25;
const UNLOCK = 0.7;
const MIN_ATTEMPTS = 5;
const K_ITEM = 0.05;
const MAINTENANCE = 0.1;           // share of picks drawn from below target
const AUTOMATIC_STREAK = 5;        // per-item: this many fast-correct in a row = automatic
const CANDIDATES_PER_LEVEL = 4;
const ITEM_CAP = 3000;

const freshSkill = (): SkillState => ({ attempts: 0, correct: 0, acc: 0.5, speed: 0, streak: 0, lastSeen: 0 });
const logistic = (x: number) => 1 / (1 + Math.exp(-x));

export function emptyState(): EngineState {
  return { v: 4, skills: Object.fromEntries(SKILLS.map((s) => [s.id, freshSkill()])) as Record<SkillId, SkillState>, ratings: {}, items: {}, beliefs: {}, probes: 0 };
}

/** Accept v1 (flat per-skill map) or v2 snapshots. */
function migrateSkills(sk: Record<string, SkillState>): Record<string, SkillState> {
  const out: Record<string, SkillState> = { ...sk };
  for (const [oldId, newId] of Object.entries(LEGACY_SKILL)) {
    if (out[oldId] && !(out[newId]?.attempts)) out[newId] = out[oldId];
    delete out[oldId];
  }
  return out;
}

export function normalize(raw: unknown): EngineState {
  const base = emptyState();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  if ((r.v === 4 || r.v === 3) && r.skills) {
    const st = r as unknown as EngineState;
    return { v: 4, skills: { ...base.skills, ...migrateSkills(st.skills as Record<string, SkillState>) } as Record<SkillId, SkillState>, ratings: st.ratings ?? {}, items: st.items ?? {}, beliefs: st.beliefs ?? {}, probes: st.probes ?? 0 };
  }
  if (r.v === 2 && r.skills) {
    // v2 ratings were deflated by miscalibrated time budgets — keep skill EMAs, restart ratings.
    const st = r as unknown as EngineState;
    return { v: 4, skills: { ...base.skills, ...migrateSkills(st.skills as Record<string, SkillState>) } as Record<SkillId, SkillState>, ratings: {}, items: {}, beliefs: {}, probes: 0 };
  }
  // v1: keys are skill ids (possibly legacy ones)
  const v1 = migrateSkills(r as Record<string, SkillState>);
  for (const s of SKILLS) if (v1[s.id] && typeof v1[s.id] === "object") base.skills[s.id] = { ...freshSkill(), ...v1[s.id] };
  return base;
}

export const totalAttempts = (st: EngineState) => Object.values(st.skills).reduce((a, s) => a + s.attempts, 0);

// ── Skill layer ────────────────────────────────────────────────────────────

/** 0..1. Accuracy, discounted while slower than the skill's target. */
export function mastery(id: SkillId, s: SkillState): number {
  if (s.attempts === 0) return 0;
  const target = SKILL_BY_ID[id].targetMs;
  const speedFactor = s.speed === 0 ? 1 : Math.min(1, target / s.speed) ** 0.5;
  return Math.max(0, Math.min(1, s.acc * (0.6 + 0.4 * speedFactor)));
}

// ── Belief layer ───────────────────────────────────────────────────────────
const obsOf = (state: EngineState) => (id: SkillId) => ({ attempts: state.skills[id].attempts, mastery: mastery(id, state.skills[id]) });
export const frontierOf = (state: EngineState) => frontier(obsOf(state));
/** p(known): stored value if evidence has touched this node, else the prior from the observed frontier. */
export function beliefOf(state: EngineState, id: SkillId): number {
  const b = state.beliefs?.[id];
  return b !== undefined ? b : priorBelief(id, obsOf(state), frontierOf(state));
}
export const isInferred = (state: EngineState, id: SkillId) => state.skills[id].attempts === 0 && beliefOf(state, id) >= 0.5;

export function isUnlocked(id: SkillId, state: EngineState): boolean {
  return SKILL_BY_ID[id].prereqs.every((p) => {
    const ps = state.skills[p];
    return ps.attempts >= MIN_ATTEMPTS && mastery(p, ps) >= UNLOCK;
  });
}

export interface Pick { id: SkillId; probe: boolean }

/**
 * Pick the next skill. Focused plans draw from the pool. Mixed practice:
 *  - sometimes a silent probe at the belief fringe (15% until 60 probes, then 5%)
 *  - otherwise an interleaved weighted draw over skills that are unlocked or
 *    believed known, weighted toward the 0.4–0.8 belief zone; on-ramp skills
 *    only appear when believed shaky.
 */
export function nextSkill(state: EngineState, lastId: SkillId | null, pool?: SkillId[], now: number = Date.now()): Pick {
  const get = (id: SkillId) => beliefOf(state, id);
  if (!pool) {
    const share = (state.probes ?? 0) < PROBES_EARLY ? PROBE_SHARE_EARLY : PROBE_SHARE_LATE;
    if (rand() < share) { const p = pickProbe(get, lastId); if (p) return { id: p, probe: true }; }
  }
  const eligible = pool
    ? SKILLS.filter((s) => pool.includes(s.id) && !s.retired)
    : SKILLS.filter((s) => {
      if (s.retired) return false;
        const b = get(s.id);
        if (s.tier === "onramp") return b < 0.6;                         // only when shaky
        if (b < 0.2 && s.prereqs.some((p) => get(p) < 0.5)) return false; // wait for prerequisites
        return isUnlocked(s.id, state) || b >= 0.5;
      });
  const candidates = eligible.length > 1 ? eligible.filter((s) => s.id !== lastId) : eligible;
  const weighted = candidates.map((s) => {
    const st = state.skills[s.id];
    const m = mastery(s.id, st);
    const novelty = st.attempts === 0 ? 0.6 : 0;
    const staleness = st.lastSeen === 0 ? 0 : Math.min(1, (now - st.lastSeen) / (6 * 3600e3));
    const b = get(s.id);
    const zone = pool ? 1 : b >= 0.4 && b <= 0.8 ? 1.5 : b > 0.95 ? 0.5 : 1;
    return { id: s.id, w: (0.15 + 1.6 * (1 - m) + novelty + 0.5 * staleness) * zone };
  });
  if (!weighted.length) return { id: SKILLS[0].id, probe: false };
  const total = weighted.reduce((a, b) => a + b.w, 0);
  let r = rand() * total;
  for (const { id, w } of weighted) { r -= w; if (r <= 0) return { id, probe: false }; }
  return { id: weighted[weighted.length - 1].id, probe: false };
}

// ── Rating layer ───────────────────────────────────────────────────────────

export const ratingOf = (state: EngineState, fam: Family): Rating => state.ratings[fam] ?? { theta: 0, n: 0 };
export const betaOf = (state: EngineState, item: Item) => item.prior + (state.items[item.key]?.delta ?? 0);
export const expectedScore = (state: EngineState, item: Item) => logistic(ratingOf(state, SKILL_BY_ID[item.skillId].family).theta - betaOf(state, item));

function isAutomatic(state: EngineState, item: Item): boolean {
  const m = state.items[item.key];
  if (!m) return false;
  return m.streak >= AUTOMATIC_STREAK && m.lastRt > 0 && m.lastRt <= 0.6 * budgetFor(item);
}

/** Full time budget for an item: skill think-time + typing time for the answer. */
export function budgetFor(item: Item): number {
  return SKILL_BY_ID[item.skillId].targetMs + TYPING_MS_PER_CHAR * typedLength(item);
}

/** A correct answer so slow it can't be a measure of fluency (interruption, distraction). */
export function isOutlier(item: Item, correct: boolean, latencyMs: number): boolean {
  const b = budgetFor(item);
  return correct && latencyMs > Math.max(OUTLIER_FACTOR * b, b + 8000);
}

/** Speed-weighted outcome: wrong → 0; right → 1 − ½·RT/budget (floored at 0). */
export function scoreOf(item: Item, correct: boolean, latencyMs: number): number {
  if (!correct) return 0;
  return Math.max(0, Math.min(1, 1 - 0.5 * (latencyMs / budgetFor(item))));
}

/**
 * Choose an item for `skillId` whose difficulty sits where the learner's expected
 * score ≈ TARGET. Draws candidates across the skill's whole range, skips facts
 * already automatic, and sometimes (MAINTENANCE) samples easier for retention.
 */
export function pickItem(state: EngineState, skillId: SkillId): Item {
  const fam = SKILL_BY_ID[skillId].family;
  const rating = ratingOf(state, fam);
  const target = rating.theta - logit(rating.n < PROVISIONAL_N ? PROBE_TARGET : TARGET);
  const all: Item[] = [];
  for (const L of [1, 2, 3] as Level[]) for (let i = 0; i < CANDIDATES_PER_LEVEL; i++) all.push(generateItem(skillId, L));
  const maintenance = rand() < MAINTENANCE;
  const informative = all.filter((it) => expectedScore(state, it) < CEILING);
  let cands = (informative.length ? informative : all).filter((it) => maintenance || !isAutomatic(state, it));
  if (cands.length === 0) cands = informative.length ? informative : all;
  if (maintenance) {
    const easier = cands.filter((it) => betaOf(state, it) < target);
    if (easier.length) cands = easier;
  }
  // Softmax on closeness to target (temperature 0.4 logits) keeps variety without drifting.
  const ws = cands.map((it) => Math.exp(-Math.abs(betaOf(state, it) - target) / 0.4));
  const total = ws.reduce((a, b) => a + b, 0);
  let r = rand() * total;
  for (let i = 0; i < cands.length; i++) { r -= ws[i]; if (r <= 0) return cands[i]; }
  return cands[cands.length - 1];
}

export interface RecordResult { state: EngineState; score: number; expected: number; theta: number; beta: number; ignored: boolean }

export function record(state: EngineState, item: Item, correct: boolean, latencyMs: number, probe = false, now: number = Date.now()): RecordResult {
  const id = item.skillId;
  const fam = SKILL_BY_ID[id].family;

  // Distraction policy: a correct answer far outside the budget is logged but teaches the model nothing.
  if (isOutlier(item, correct, latencyMs)) {
    const r = ratingOf(state, fam);
    const b = betaOf(state, item);
    return { state, score: 0, expected: logistic(r.theta - b), theta: r.theta, beta: b, ignored: true };
  }

  // Skill EMA
  const s = { ...state.skills[id] };
  s.attempts += 1;
  if (correct) s.correct += 1;
  s.acc = s.acc + ALPHA * ((correct ? 1 : 0) - s.acc);
  s.speed = s.speed === 0 ? latencyMs : s.speed + ALPHA * (latencyMs - s.speed);
  s.streak = correct ? s.streak + 1 : 0;
  s.lastSeen = now;

  // Elo
  const rating = ratingOf(state, fam);
  const beta = betaOf(state, item);
  const expected = logistic(rating.theta - beta);
  const score = scoreOf(item, correct, latencyMs);
  const kUser = rating.n < PROVISIONAL_N ? 0.6 : rating.n < 40 ? 0.25 : 0.12;   // provisional → settle
  const theta = rating.theta + kUser * (score - expected);

  const mem = state.items[item.key] ?? { delta: 0, n: 0, streak: 0, lastRt: 0, lastSeen: 0 };
  const fast = correct && latencyMs <= 0.6 * budgetFor(item);
  const items = {
    ...state.items,
    [item.key]: { delta: mem.delta - K_ITEM * (score - expected), n: mem.n + 1, streak: fast ? mem.streak + 1 : 0, lastRt: latencyMs, lastSeen: now },
  };
  // Bound the item memory: drop the least-recently-seen.
  const keys = Object.keys(items);
  if (keys.length > ITEM_CAP) for (const k of keys.sort((a, b) => items[a].lastSeen - items[b].lastSeen).slice(0, keys.length - ITEM_CAP)) delete items[k];

  // Belief propagation over the prerequisite graph.
  const beliefs = propagate(state.beliefs ?? {}, (n) => beliefOf(state, n), id, evidenceOf(correct, score));

  return {
    state: { ...state, skills: { ...state.skills, [id]: s }, ratings: { ...state.ratings, [fam]: { theta, n: rating.n + 1 } }, items, beliefs, probes: (state.probes ?? 0) + (probe ? 1 : 0) },
    score, expected, theta: rating.theta, beta, ignored: false,
  };
}
