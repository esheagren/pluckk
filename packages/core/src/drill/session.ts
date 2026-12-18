// One run of arithmetic problems: which problem is on screen, the short in-session review of
// misses, and the engine state as it changes. This is what Drill's trainer screen did around the
// engine, without the screen. The caller shows the problem, times the answer and stores the state.
import { budgetFor, normalize, nextSkill, pickItem, record, type AttemptLog, type EngineState } from './engine.js';
import type { Item } from './items.js';
import { sentencesFor } from './sentences.js';
import { FAMILY_LABEL, SKILL_BY_ID, type SkillId } from './skills.js';

/** A missed problem comes back after this many others. */
export const REVIEW_GAP = 2;

export interface DrillProblem {
  /** Counts up through the session; an answer names the problem it is for. */
  seq: number;
  skillId: SkillId;
  /** "Times tables · 13–20" */
  skill: string;
  family: string;
  prompt: string;
  /** Small text under the prompt ("as a percent · within ½ point"), or null. */
  sub: string | null;
  placeholder: string;
  inputMode: Item['inputMode'];
  /** Think time plus typing time; a correct answer slower than this counts as slow. */
  budgetMs: number;
  /** A problem missed earlier in this session, back again. */
  review: boolean;
}

/** One answered problem, as Drill logs it. */
export interface DrillAttempt extends AttemptLog { probe: boolean; ignored: boolean }

export interface DrillOutcome {
  correct: boolean;
  /** Right, but over the time budget. */
  slow: boolean;
  /** Right, but so slow it was left out of the model (an interruption, not a measure). */
  ignored: boolean;
  answerText: string;
  /** One line of working from the generator. */
  why: string;
  /** The move in this problem's own numbers, one or two sentences. */
  lines: string[];
  attempt: DrillAttempt;
  /** The engine state after this answer, to be stored. */
  state: EngineState;
}

export class DrillSession {
  private state: EngineState;
  private item: Item | null = null;
  private seq = 0;
  private answered = 0;
  private lastSkill: SkillId | null = null;
  private isReview = false;
  private isProbe = false;
  private reviews: Array<{ item: Item; due: number }> = [];

  /** `raw` is a stored engine state (any version), or nothing for a fresh start. */
  constructor(raw?: unknown) { this.state = normalize(raw); }

  get engineState(): EngineState { return this.state; }

  /** The next problem: a missed one whose turn has come, otherwise the engine's pick. */
  next(now: number = Date.now()): DrillProblem {
    const due = this.reviews.find((r) => r.due <= this.answered);
    if (due) {
      this.reviews = this.reviews.filter((r) => r !== due);
      this.item = due.item;
      this.isReview = true;
      this.isProbe = false;
    } else {
      const { id, probe } = nextSkill(this.state, this.lastSkill, undefined, now);
      this.item = pickItem(this.state, id);
      this.isReview = false;
      this.isProbe = probe;
    }
    const item = this.item;
    this.lastSkill = item.skillId;
    this.seq += 1;
    const skill = SKILL_BY_ID[item.skillId];
    return {
      seq: this.seq,
      skillId: item.skillId,
      skill: skill.group && skill.group !== skill.name ? `${skill.group} · ${skill.name}` : skill.name,
      family: FAMILY_LABEL[skill.family],
      prompt: item.prompt,
      sub: item.sub ?? null,
      placeholder: item.placeholder,
      inputMode: item.inputMode,
      budgetMs: budgetFor(item),
      review: this.isReview,
    };
  }

  /** Check the typed answer to the problem on screen and update the engine. Null if there is none. */
  answer(text: string, latencyMs: number, now: number = Date.now()): DrillOutcome | null {
    const item = this.item;
    if (!item) return null;
    this.item = null;
    const correct = item.check(text);
    const res = record(this.state, item, correct, latencyMs, this.isProbe, now);
    this.state = res.state;
    if (!correct) this.reviews.push({ item, due: this.answered + 1 + REVIEW_GAP });
    this.answered += 1;
    return {
      correct,
      slow: correct && latencyMs > budgetFor(item) && !res.ignored,
      ignored: res.ignored,
      answerText: item.answerText,
      why: item.why,
      lines: sentencesFor(item),
      attempt: {
        skillId: item.skillId, itemKey: item.key, prompt: item.prompt, answer: text, correct, latencyMs, ts: now,
        review: this.isReview, probe: this.isProbe, ignored: res.ignored,
        score: res.score, expected: res.expected, theta: res.theta, beta: res.beta,
      },
      state: this.state,
    };
  }
}
