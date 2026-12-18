import { afterEach, describe, expect, it } from 'vitest';
import {
  ACTIVE_SKILLS, DrillSession, REVIEW_GAP, budgetFor, emptyState, generateItem, nextSkill, normalize, pickItem, record,
  sentencesFor, setRandom, type DrillProblem, type Item, type Level,
} from './index.js';

/** A small seeded generator, so a test sees the same problems every run. */
const seeded = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const T0 = Date.UTC(2026, 11, 18, 12);

/** What a learner would type for the answer shown: the headline, or the exact form in brackets. */
const shown = (item: Item): string[] => {
  const [head, exact] = item.answerText.replace(/^≈\s*/, '').split('  (');
  return [head.trim(), ...(exact ? [exact.replace(/\)$/, '').trim()] : [])];
};
const rightAnswer = (item: Item) => shown(item).find((a) => item.check(a))!;
/** The problem on screen, which the session keeps to itself. */
const onScreen = (d: DrillSession) => (d as unknown as { item: Item }).item;

afterEach(() => setRandom(null));

describe('arithmetic problems', () => {
  it('every problem accepts the answer it shows', () => {
    setRandom(seeded(7));
    for (const s of ACTIVE_SKILLS) for (const L of [1, 2, 3] as Level[]) for (let i = 0; i < 100; i++) {
      const item = generateItem(s.id, L);
      expect(shown(item).some((a) => item.check(a)), `${s.id}: ${item.prompt} → ${item.answerText}`).toBe(true);
      expect(item.check('')).toBe(false);
    }
  });

  it('adds and subtracts whole numbers correctly, never below zero', () => {
    setRandom(seeded(11));
    for (const L of [1, 2, 3] as Level[]) for (let i = 0; i < 300; i++) {
      const add = generateItem('ar.add', L);
      const [a, b] = add.prompt.split(' + ').map(Number);
      expect(add.check(String(a + b))).toBe(true);
      expect(add.check(String(a + b + 1))).toBe(false);
      const sub = generateItem('ar.sub', L);
      const [c, d] = sub.prompt.split(' − ').map(Number);
      expect(c).toBeGreaterThan(d);
      expect(sub.check(String(c - d))).toBe(true);
      // Difficulty stays on the shared scale, and carrying or borrowing never makes a problem easier.
      for (const it of [add, sub]) { expect(it.prior).toBeGreaterThan(-3.5); expect(it.prior).toBeLessThan(2.5); }
    }
    expect(generateItem('ar.add', 1).prior).toBeLessThan(generateItem('ar.add', 3).prior);
  });

  it('says the move for an addition and a subtraction in their own numbers', () => {
    const at = (key: string, skillId: 'ar.add' | 'ar.sub') => sentencesFor({ key, skillId } as Item);
    expect(at('add:38+47', 'ar.add')).toEqual(['47 + 30 is 77.', '8 more is 85.']);
    expect(at('sub:523-178', 'ar.sub')).toEqual(['523 − 170 is 353.', 'Take 8 more: 345.']);
    expect(at('sub:90-40', 'ar.sub')).toEqual(['90 − 40 is 50.']);
  });
});

describe('the engine', () => {
  it('a fresh learner meets addition and subtraction along with the rest', () => {
    setRandom(seeded(3));
    const seen = new Set<string>();
    for (let i = 0; i < 600; i++) seen.add(nextSkill(emptyState(), null, undefined, T0).id);
    expect(seen.has('ar.add')).toBe(true);
    expect(seen.has('ar.sub')).toBe(true);
    expect(seen.size).toBeGreaterThan(8);
  });

  it('an instant right answer raises the rating, a miss lowers it, and speed counts', () => {
    setRandom(seeded(5));
    const st = emptyState();
    const item = pickItem(st, 'ar.mul12');
    const instant = record(st, item, true, 0, false, T0);
    const steady = record(st, item, true, 0.5 * budgetFor(item), false, T0);
    const wrong = record(st, item, false, 0.5 * budgetFor(item), false, T0);
    expect(instant.score).toBe(1);
    expect(steady.score).toBeCloseTo(0.75);          // right, at half the budget: 1 − ½·½
    expect(wrong.score).toBe(0);
    expect(instant.state.ratings.arithmetic!.theta).toBeGreaterThan(0);
    expect(wrong.state.ratings.arithmetic!.theta).toBeLessThan(0);
    // Speed counts: the same right answer is worth less the longer it took.
    expect(steady.state.ratings.arithmetic!.theta).toBeLessThan(instant.state.ratings.arithmetic!.theta);
    expect(st.ratings.arithmetic).toBeUndefined();          // the state passed in is left alone
  });

  it('leaves a right answer that took far too long out of the model', () => {
    setRandom(seeded(5));
    const st = emptyState();
    const item = pickItem(st, 'ar.mul12');
    const res = record(st, item, true, 20 * budgetFor(item), false, T0);
    expect(res.ignored).toBe(true);
    expect(res.state).toBe(st);
  });

  it('keeps its state through storage, and starts fresh from nothing', () => {
    setRandom(seeded(9));
    const d = new DrillSession();
    for (let i = 0; i < 25; i++) { d.next(T0 + i * 5000); d.answer(i % 4 ? rightAnswer(onScreen(d)) : 'x', 3000, T0 + i * 5000); }
    const stored = JSON.parse(JSON.stringify(d.engineState));
    expect(normalize(stored)).toEqual(d.engineState);
    expect(new DrillSession(stored).engineState).toEqual(d.engineState);
    expect(normalize(null)).toEqual(emptyState());
    expect(normalize('nonsense')).toEqual(emptyState());
  });
});

describe('a session', () => {
  it(`brings a missed problem back after ${REVIEW_GAP} others`, () => {
    setRandom(seeded(21));
    const d = new DrillSession();
    const first = d.next(T0);
    expect(first.review).toBe(false);
    const miss = d.answer('not a number', 2000, T0)!;
    expect(miss.correct).toBe(false);
    expect(miss.answerText.length).toBeGreaterThan(0);
    expect(miss.lines.length).toBeGreaterThan(0);
    const seen: DrillProblem[] = [];
    for (let i = 1; i <= REVIEW_GAP + 1; i++) {
      seen.push(d.next(T0 + i * 5000));
      d.answer(rightAnswer(onScreen(d)), 1500, T0 + i * 5000);
    }
    expect(seen.slice(0, REVIEW_GAP).every((p) => !p.review)).toBe(true);
    expect(seen[REVIEW_GAP]).toMatchObject({ review: true, prompt: first.prompt, skillId: first.skillId });
  });

  it('marks a right answer over its time budget as slow', () => {
    setRandom(seeded(21));
    const d = new DrillSession();
    const p = d.next(T0);
    const out = d.answer(rightAnswer(onScreen(d)), p.budgetMs + 500, T0)!;
    expect(out).toMatchObject({ correct: true, slow: true, ignored: false });
    expect(out.attempt).toMatchObject({ correct: true, latencyMs: p.budgetMs + 500, ts: T0, review: false });
    expect(d.answer('1', 1000, T0)).toBeNull();          // nothing on screen until the next problem is asked for
  });

  // The selection and update rules, pinned: the same seed, clock and answers must give the same
  // problems and the same ratings. If this changes, the algorithm changed.
  it('gives the same problems and ratings for the same seed', () => {
    setRandom(seeded(42));
    const d = new DrillSession();
    const prompts: string[] = [];
    for (let i = 0; i < 40; i++) {
      const now = T0 + i * 7000;
      const p = d.next(now);
      prompts.push(`${p.skillId} ${p.prompt}${p.review ? ' (again)' : ''}`);
      const miss = i % 6 === 4;
      d.answer(miss ? 'x' : rightAnswer(onScreen(d)), Math.round(p.budgetMs * (i % 4 === 3 ? 1.2 : 0.45)), now);
    }
    expect(prompts).toMatchInlineSnapshot(`
      [
        "ar.split 61 × 4",
        "exp.sub 10^14 ÷ 10^8",
        "ar.short11 60 × 11",
        "ar.cube15 11³",
        "ar.cube10 5³",
        "ar.add 762 + 99",
        "ar.near100 99 × 8",
        "ar.cube10 5³ (again)",
        "ar.div1 38 ÷ 2",
        "pct.apply 800 down 20%",
        "ar.split 25 × 5",
        "ar.mul20 8 × 20",
        "fr.unit 1/12",
        "ar.split 25 × 5 (again)",
        "ar.mul20 20 × 11",
        "pct.anchor 5% of 600",
        "ar.double 4 × 15",
        "ar.mul25 22 × 6",
        "exp.add 10^8 × 10^2",
        "ar.double 4 × 15 (again)",
        "ar.short5 40 × 5",
        "ar.sub 56 − 32",
        "ar.add 81 + 52",
        "pct.compose 25% of 40",
        "sn.div (4 × 10^3) ÷ (4 × 10^1)",
        "ar.add 81 + 52 (again)",
        "ar.short11 27 × 11",
        "ar.add 36 + 47",
        "pct.compose 20% of 150",
        "co.growth 800 growing 20% a year, for 3 years",
        "ar.short5 16 × 25",
        "pct.compose 20% of 150 (again)",
        "fr.simplify 2/10",
        "exp.sub 10^14 ÷ 10^9",
        "fr.simplify 6/8",
        "pct.anchor 1% of 2,620",
        "fr.unit 1/12",
        "fr.simplify 6/8 (again)",
        "pct.apply 3,000 up 50%",
        "exp.add 10^5 × 10^5",
      ]
    `);
    const ratings = Object.fromEntries(Object.entries(d.engineState.ratings).map(([k, r]) => [k, `${r!.theta.toFixed(4)} n=${r!.n}`]));
    expect(ratings).toMatchInlineSnapshot(`
      {
        "arithmetic": "0.0234 n=22",
        "combo": "0.2916 n=1",
        "exponents": "-0.0613 n=4",
        "fractions": "0.0204 n=5",
        "operations": "0.1800 n=1",
        "percents": "-0.4964 n=7",
      }
    `);
  });
});
