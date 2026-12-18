"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __defNormalProp = (obj, key3, value) => key3 in obj ? __defProp(obj, key3, { enumerable: true, configurable: true, writable: true, value }) : obj[key3] = value;
  var __publicField = (obj, key3, value) => __defNormalProp(obj, typeof key3 !== "symbol" ? key3 + "" : key3, value);

  // src/entities.ts
  var MAIN_COMPONENT = "main";
  function componentIdsOf(spec) {
    switch (spec.style) {
      case "qa_bidirectional":
        return ["forward", "reverse"];
      case "cloze_list":
        return spec.prompts.map((_, i) => `p${i}`);
      default:
        return [MAIN_COMPONENT];
    }
  }
  function renderComponent(spec, id) {
    switch (spec.style) {
      case "qa_bidirectional":
        if (id === "forward") return spec.forward;
        if (id === "reverse") return spec.reverse;
        break;
      case "cloze_list": {
        const m = /^p(\d+)$/.exec(id);
        const p = m ? spec.prompts[Number(m[1])] : void 0;
        if (p) return p;
        break;
      }
      default:
        if (id === MAIN_COMPONENT) return { question: spec.question, answer: spec.answer };
    }
    throw new Error(`Component ${id} does not exist on a ${spec.style} card`);
  }
  function componentStyle(spec) {
    if (spec.style === "qa_bidirectional") return "qa";
    if (spec.style === "cloze_list") return "cloze";
    return spec.style;
  }

  // src/scheduler/constants.ts
  var DEFAULT_CONFIG = {
    initialEase: 2.5,
    minimumEase: 1.3,
    easeBonus: { trivial: 0.25, easy: 0.15, good: 0, hard: -0.15, again: -0.2 },
    intervalMultiplier: { hard: 1.2, easy: 1.3, trivial: 2.6 },
    // Intervals for new/first-time cards (days)
    newCardIntervals: { again: 694e-5, hard: 1, good: 3, easy: 7, trivial: 21 },
    // A card in learning or relearning got Again earlier: however easy the retry minutes later
    // feels, it comes back tomorrow (days). Erik, 2026-11-05.
    graduationIntervals: { again: 694e-5, hard: 1, good: 1, easy: 1, trivial: 1 },
    maxIntervalDays: 365
  };
  var MECHANICS_ORBIT = {
    growFromElapsed: true,
    retryDelayMinutes: 10,
    jitterMaxMinutes: 10,
    dueLookaheadHours: 16
  };
  var DEFAULT_MECHANICS = MECHANICS_ORBIT;
  var RATINGS = { AGAIN: "again", HARD: "hard", GOOD: "good", EASY: "easy", TRIVIAL: "trivial" };
  var STATUS = { NEW: "new", LEARNING: "learning", REVIEW: "review", RELEARNING: "relearning", SUSPENDED: "suspended" };
  var SCHEDULER_ID = "sm2-v2";
  var DAY_MS = 24 * 60 * 60 * 1e3;
  var MINUTE_MS = 60 * 1e3;

  // src/queue.ts
  var key = (f2) => f2 ?? "unfiled";
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  function aheadQuotas(folders, size, supply, limit) {
    const quotas = new Map(folders.map((f2) => [f2, 0]));
    const weighted = folders.filter((f2) => limit(f2) > 0 && supply(f2) > 0);
    const weight = (f2) => weighted.length > 0 ? limit(f2) : 1;
    let open = weighted.length > 0 ? weighted : folders.filter((f2) => supply(f2) > 0);
    let left = size;
    while (left > 0 && open.length > 0) {
      const total = open.reduce((s, f2) => s + weight(f2), 0);
      const shares = open.map((f2) => {
        const exact = left * weight(f2) / total;
        const room = supply(f2) - quotas.get(f2);
        return { f: f2, whole: Math.min(Math.floor(exact), room), fraction: exact - Math.floor(exact), room };
      });
      let given = 0;
      for (const s of shares) {
        quotas.set(s.f, quotas.get(s.f) + s.whole);
        given += s.whole;
      }
      for (const s of [...shares].sort((a, b) => b.fraction - a.fraction || weight(b.f) - weight(a.f))) {
        if (given >= left) break;
        if (quotas.get(s.f) < supply(s.f)) {
          quotas.set(s.f, quotas.get(s.f) + 1);
          given++;
        }
      }
      if (given === 0) break;
      left -= given;
      open = open.filter((f2) => quotas.get(f2) < supply(f2));
    }
    return quotas;
  }
  var isUnseen = (c) => !c.status || c.status === "new";
  function onePerCard(rows) {
    const best = /* @__PURE__ */ new Map();
    for (const r of rows) {
      const cur = best.get(r.cardId);
      if (!cur) {
        best.set(r.cardId, r);
        continue;
      }
      const rd = r.dueAt ?? "", cd = cur.dueAt ?? "";
      if (rd < cd || rd === cd && (r.componentId ?? MAIN_COMPONENT) < (cur.componentId ?? MAIN_COMPONENT)) best.set(r.cardId, r);
    }
    return [...best.values()];
  }
  function selectSession(input) {
    const now = input.now ?? /* @__PURE__ */ new Date();
    const lookaheadMs = (input.dueLookaheadHours ?? DEFAULT_MECHANICS.dueLookaheadHours) * 60 * MINUTE_MS;
    const dueCutoff = now.getTime() + lookaheadMs;
    const order = (arr) => input.noShuffle ? arr : shuffle(arr);
    const paused = new Set(input.folders.filter((f2) => f2.isPaused).map((f2) => f2.id));
    const target = input.mode !== "scheduled" ? input.folderId ?? null : void 0;
    const candidates2 = onePerCard(input.candidates.filter((c) => !(c.folderId && paused.has(c.folderId) && c.folderId !== target)));
    const byFolder = /* @__PURE__ */ new Map();
    for (const c of candidates2) {
      let b = byFolder.get(c.folderId);
      if (!b) {
        b = { due: [], fresh: [] };
        byFolder.set(c.folderId, b);
      }
      if (isUnseen(c)) b.fresh.push(c);
      else if (c.dueAt && new Date(c.dueAt).getTime() <= dueCutoff) b.due.push(c);
    }
    for (const b of byFolder.values()) {
      b.due.sort((a, z) => a.dueAt < z.dueAt ? -1 : 1);
      b.fresh.sort((a, z) => a.createdAt < z.createdAt ? -1 : 1);
    }
    const dueTotal = [...byFolder.values()].reduce((s, b) => s + b.due.length, 0);
    const perFolderMeta = {};
    const noteMeta = (f2, dealt2) => {
      const b = byFolder.get(f2) ?? { due: [], fresh: [] };
      perFolderMeta[key(f2)] = { due: b.due.length, new: b.fresh.length, dealt: dealt2 };
    };
    const newBudget = (f2) => {
      const info = f2 ? input.folders.find((x) => x.id === f2) : null;
      const cap2 = info?.newPerDay ?? input.defaultNewPerDay;
      return Math.max(0, cap2 - (input.newReviewedTodayByFolder.get(f2) ?? 0));
    };
    const takeFromFolder = (f2, quota) => {
      const b = byFolder.get(f2);
      if (!b) return [];
      const take = b.due.slice(0, quota);
      if (take.length < quota) take.push(...b.fresh.slice(0, Math.min(quota - take.length, newBudget(f2))));
      b.due = b.due.slice(Math.min(quota, take.length));
      const newTaken = take.filter(isUnseen).length;
      b.fresh = b.fresh.slice(newTaken);
      input.newReviewedTodayByFolder.set(f2, (input.newReviewedTodayByFolder.get(f2) ?? 0) + newTaken);
      return take;
    };
    const finish = (mode, rows, extra) => {
      const dealt2 = rows.map((c) => ({ cardId: c.cardId, componentId: c.componentId ?? MAIN_COMPONENT }));
      return { dealt: dealt2, dealtIds: dealt2.map((d) => d.cardId), meta: { mode, per_folder: perFolderMeta, due_total: dueTotal, ...extra } };
    };
    if (input.mode === "backlog") {
      const f2 = input.folderId ?? null;
      const b = byFolder.get(f2) ?? { due: [], fresh: [] };
      const dealt2 = b.due.slice(0, input.size);
      noteMeta(f2, dealt2.length);
      return finish("backlog", dealt2, { backlog_remaining: b.due.length - dealt2.length });
    }
    if (input.mode === "ahead") {
      const folders = input.folderId !== void 0 ? [input.folderId] : [...byFolder.keys()];
      const quotas = aheadQuotas(folders, input.size, (f2) => byFolder.get(f2)?.fresh.length ?? 0, (f2) => {
        const info = f2 ? input.folders.find((x) => x.id === f2) : null;
        return info?.newPerDay ?? input.defaultNewPerDay;
      });
      const dealt2 = folders.flatMap((f2) => (byFolder.get(f2)?.fresh ?? []).slice(0, quotas.get(f2) ?? 0));
      for (const f2 of folders) noteMeta(f2, quotas.get(f2) ?? 0);
      return finish("ahead", order(dealt2));
    }
    if (input.mode === "focus") {
      const f2 = input.folderId ?? null;
      const dealt2 = takeFromFolder(f2, input.size);
      noteMeta(f2, dealt2.length);
      return finish("focus", order(dealt2));
    }
    let mix = input.mix ?? [];
    if (mix.length === 0) {
      const weighted = input.folders.filter((f2) => !f2.isPaused && (f2.weight ?? 0) > 0);
      mix = weighted.length > 0 ? weighted.map((f2) => ({ folderId: f2.id, pct: f2.weight })) : [...byFolder.keys()].map((f2) => ({ folderId: f2, pct: 1 }));
    }
    mix = mix.filter((m) => !(m.folderId && paused.has(m.folderId)) && m.pct > 0);
    const pctTotal = mix.reduce((s, m) => s + m.pct, 0) || 1;
    const dealt = [];
    const dealtPerFolder = /* @__PURE__ */ new Map();
    let remaining = input.size;
    let active = mix.map((m) => m.folderId);
    const weights = new Map(mix.map((m) => [m.folderId, m.pct / pctTotal]));
    for (let pass = 0; pass < 4 && remaining > 0 && active.length > 0; pass++) {
      const wTotal = active.reduce((s, f2) => s + (weights.get(f2) ?? 0), 0) || 1;
      const stillActive = [];
      const slots = remaining;
      for (const f2 of active) {
        const quota = Math.max(pass === 0 ? 0 : 1, Math.round(slots * (weights.get(f2) ?? 0) / wTotal));
        const take = takeFromFolder(f2, Math.min(quota, remaining));
        dealt.push(...take);
        dealtPerFolder.set(f2, (dealtPerFolder.get(f2) ?? 0) + take.length);
        remaining -= take.length;
        if (take.length >= quota && quota > 0) stillActive.push(f2);
        if (remaining <= 0) break;
      }
      active = stillActive;
    }
    for (const m of mix) noteMeta(m.folderId, dealtPerFolder.get(m.folderId) ?? 0);
    return finish("scheduled", order(dealt));
  }

  // src/scheduler/sm2.ts
  function initialComponentState(now, config = DEFAULT_CONFIG) {
    return {
      status: STATUS.NEW,
      dueAt: now.toISOString(),
      intervalDays: 0,
      easeFactor: config.initialEase,
      stepIndex: 0,
      reviewCount: 0,
      lapseCount: 0,
      streak: 0,
      lastReviewedAt: null
    };
  }
  function jitterMinutes(now, maxMinutes) {
    if (maxMinutes <= 0) return 0;
    return now.getTime() % 1e3 / 1e3 * maxMinutes;
  }
  function computeNext(state, rating, now, config = DEFAULT_CONFIG, mechanics = DEFAULT_MECHANICS) {
    const currentInterval = state.intervalDays;
    const currentEase = state.easeFactor;
    const currentStatus = state.status;
    let newInterval;
    let newEase = currentEase;
    let newStatus;
    const isNewCard = currentStatus === STATUS.NEW || currentInterval === 0;
    const isLearningPhase = currentStatus === STATUS.LEARNING || currentStatus === STATUS.RELEARNING;
    if (isNewCard) {
      newInterval = config.newCardIntervals[rating];
      newStatus = rating === RATINGS.AGAIN ? STATUS.LEARNING : STATUS.REVIEW;
      if (rating === RATINGS.AGAIN) newEase = Math.max(config.minimumEase, currentEase + config.easeBonus.again);
    } else if (isLearningPhase) {
      newInterval = config.graduationIntervals[rating];
      newStatus = rating === RATINGS.AGAIN ? currentStatus : STATUS.REVIEW;
    } else {
      newEase = Math.max(config.minimumEase, currentEase + (config.easeBonus[rating] || 0));
      let base = currentInterval;
      if (mechanics.growFromElapsed && state.lastReviewedAt) {
        const elapsedDays = (now.getTime() - new Date(state.lastReviewedAt).getTime()) / DAY_MS;
        if (elapsedDays > base) base = elapsedDays;
      }
      switch (rating) {
        case RATINGS.AGAIN:
          newInterval = config.newCardIntervals.again;
          newStatus = STATUS.RELEARNING;
          break;
        case RATINGS.HARD:
          newInterval = Math.max(base * config.intervalMultiplier.hard, 1);
          newStatus = STATUS.REVIEW;
          break;
        case RATINGS.GOOD:
          newInterval = Math.max(base * newEase, 1);
          newStatus = STATUS.REVIEW;
          break;
        case RATINGS.EASY:
          newInterval = Math.max(base * newEase * config.intervalMultiplier.easy, 1);
          newStatus = STATUS.REVIEW;
          break;
        case RATINGS.TRIVIAL:
          newInterval = Math.max(base * newEase * config.intervalMultiplier.trivial, 1);
          newStatus = STATUS.REVIEW;
          break;
        default:
          throw new Error(`Unknown rating: ${rating}`);
      }
    }
    newInterval = Math.min(newInterval, config.maxIntervalDays);
    if (rating === RATINGS.AGAIN && mechanics.retryDelayMinutes != null) {
      newInterval = mechanics.retryDelayMinutes * MINUTE_MS / DAY_MS;
    }
    let dueMs = now.getTime() + newInterval * DAY_MS;
    if (newInterval >= 1) dueMs += jitterMinutes(now, mechanics.jitterMaxMinutes) * MINUTE_MS;
    const isAgain = rating === RATINGS.AGAIN;
    return {
      ...state,
      status: newStatus,
      dueAt: new Date(dueMs).toISOString(),
      intervalDays: newInterval,
      easeFactor: newEase,
      reviewCount: state.reviewCount + 1,
      lapseCount: state.lapseCount + (isAgain ? 1 : 0),
      streak: isAgain ? 0 : state.streak + 1,
      lastReviewedAt: now.toISOString()
    };
  }
  function isDue(state, now, mechanics = DEFAULT_MECHANICS) {
    return new Date(state.dueAt).getTime() <= now.getTime() + mechanics.dueLookaheadHours * 60 * MINUTE_MS;
  }
  function getIntervalDisplay(days) {
    if (days < 7e-4) return "<1m";
    const minutes = days * 24 * 60;
    if (minutes < 60) return `${Math.round(minutes)}m`;
    const hours = minutes / 60;
    if (hours < 24) return `${Math.round(hours)}h`;
    if (days < 7) return `${Math.round(days)}d`;
    const weeks = days / 7;
    if (weeks < 4) return `${Math.round(weeks)}w`;
    const months = days / 30;
    if (months < 12) return `${Math.round(months)}mo`;
    return `${(days / 365).toFixed(1)}y`;
  }
  function previewComponent(state, now, config = DEFAULT_CONFIG, mechanics = DEFAULT_MECHANICS) {
    const out = { again: "", hard: "", good: "", easy: "", trivial: "" };
    for (const rating of Object.values(RATINGS)) {
      out[rating] = getIntervalDisplay(computeNext(state, rating, now, config, mechanics).intervalDays);
    }
    return out;
  }

  // src/scheduler/index.ts
  function sm2Scheduler(config = DEFAULT_CONFIG, mechanics = DEFAULT_MECHANICS) {
    return {
      id: SCHEDULER_ID,
      mechanics,
      initial: (now) => initialComponentState(now, config),
      next: (state, rating, now, m) => computeNext(state, rating, now, config, m ?? mechanics),
      preview: (state, now) => previewComponent(state, now, config, mechanics),
      isDue: (state, now) => isDue(state, now, mechanics)
    };
  }
  var defaultScheduler = sm2Scheduler();

  // src/offline.ts
  var key2 = (cardId, componentId) => `${cardId}:${componentId}`;
  function candidates(snap2) {
    const states = new Map(snap2.states.map((s) => [key2(s.cardId, s.componentId), s]));
    const rows = [];
    for (const c of snap2.cards) {
      for (const componentId of componentIdsOf(c.spec)) {
        const s = states.get(key2(c.id, componentId));
        rows.push({ cardId: c.id, componentId, folderId: c.folderId, createdAt: c.createdAt, status: s?.status ?? null, dueAt: s?.dueAt ?? null });
      }
    }
    return rows;
  }
  function moduleSource(use, base) {
    const m = /^(me\/)?([a-z0-9-]+)@(\d+)$/.exec(use);
    if (!m) return null;
    return m[1] ? base ? `${base}/${m[2]}/${m[3]}/index.html` : null : `/modules/${m[2]}/${m[3]}/index.html`;
  }
  function withSources(modules, base) {
    const add = (u) => ({ ...u, src: moduleSource(u.use, base) });
    return {
      ...modules.prompt ? { prompt: modules.prompt.map(add) } : {},
      ...modules.respond ? { respond: add(modules.respond) } : {},
      ...modules.reveal ? { reveal: modules.reveal.map(add) } : {}
    };
  }
  function offlineItem(snap2, cardId, componentId, now) {
    const card = snap2.cards.find((c) => c.id === cardId);
    if (!card) return null;
    const ids = componentIdsOf(card.spec);
    const component = ids.includes(componentId) ? componentId : componentId === MAIN_COMPONENT ? ids[0] : null;
    if (!component) return null;
    const qa = renderComponent(card.spec, component);
    const stateRow = snap2.states.find((s) => s.cardId === cardId && s.componentId === component) ?? null;
    const state = stateRow ?? defaultScheduler.initial(now);
    const spec = card.spec;
    const simple = spec.style !== "qa_bidirectional" && spec.style !== "cloze_list";
    const numeric = simple && spec.answerType === "numeric" ? spec.numeric ?? null : null;
    return {
      card_id: cardId,
      component_id: component,
      component_count: ids.length,
      question: qa.question,
      answer: qa.answer,
      style: componentStyle(spec),
      tags: card.tags,
      image_url: card.imageUrl,
      source_url: card.sourceUrl,
      provenance: card.provenance,
      source_selection: card.provenance?.selection ?? null,
      answer_type: numeric ? "numeric" : "text",
      numeric_answer: numeric?.value ?? null,
      numeric_unit: numeric?.unit ?? null,
      answer_mode: simple ? spec.answerType ?? "text" : "text",
      modules: simple && spec.modules ? withSources(spec.modules, snap2.userModuleBase) : null,
      ..."note" in spec && spec.note ? { note: spec.note } : {},
      folder: card.folderId ? { id: card.folderId, name: card.folderName } : null,
      is_new: !stateRow || stateRow.status === "new",
      previews: defaultScheduler.preview(state, now)
    };
  }
  function dealOffline(snap2, opts, now = /* @__PURE__ */ new Date()) {
    const result = selectSession({
      mode: opts.mode ?? "scheduled",
      size: opts.size ?? snap2.sessionSize,
      folderId: opts.folderId,
      folders: snap2.folders,
      candidates: candidates(snap2),
      newReviewedTodayByFolder: new Map(Object.entries(snap2.newToday).map(([k, v]) => [k === "null" ? null : k, v])),
      defaultNewPerDay: snap2.defaultNewPerDay,
      now
    });
    return result.dealt.map((d) => offlineItem(snap2, d.cardId, d.componentId, now)).filter((x) => x !== null);
  }
  function rateOffline(snap2, cardId, componentId, rating, now = /* @__PURE__ */ new Date()) {
    const card = snap2.cards.find((c) => c.id === cardId);
    if (!card) throw new Error("Card not in the offline copy");
    const i = snap2.states.findIndex((s) => s.cardId === cardId && s.componentId === componentId);
    const before = i >= 0 ? snap2.states[i] : null;
    const next = defaultScheduler.next(before ?? defaultScheduler.initial(now), rating, now, DEFAULT_MECHANICS);
    const row = { ...next, cardId, componentId };
    if (i >= 0) snap2.states[i] = row;
    else snap2.states.push(row);
    if (!before || before.status === "new") {
      const k = card.folderId ?? "null";
      snap2.newToday[k] = (snap2.newToday[k] ?? 0) + 1;
    }
    return { state: row, previews: defaultScheduler.preview(row, now) };
  }
  function offlineToday(snap2, now = /* @__PURE__ */ new Date()) {
    return dealOffline(snap2, { mode: "scheduled", size: 1e3 }, now).reduce(
      (acc, item) => {
        if (item.is_new) acc.learn++;
        else acc.review++;
        return acc;
      },
      { review: 0, learn: 0 }
    );
  }

  // src/drill/priors.ts
  var HARD_FACTS = /* @__PURE__ */ new Set(["6x7", "7x8", "6x8", "6x9", "7x9", "8x9", "4x7", "4x8", "3x8", "3x7"]);
  function mulPrior(a, b) {
    const [x, y] = a <= b ? [a, b] : [b, a];
    if (x === 1 || y === 1) return -3;
    if (x === 10 || y === 10 || x === 20 || y === 20) return -2;
    if (y <= 9) {
      let p2 = -2.2 + 0.12 * (x + y);
      if (x === y) p2 -= 0.5;
      if (x === 2) p2 -= 0.5;
      if (x === 5) p2 -= 0.4;
      if (HARD_FACTS.has(`${x}x${y}`)) p2 += 0.6;
      return p2;
    }
    if (x <= 10 && y >= 21) return 0.6 + 0.1 * (y - 21) + 0.1 * x - (x === 2 || x === 5 ? 0.6 : 0);
    if (x <= 10) {
      let p2 = -0.6 + 0.15 * (y - 11) + 0.08 * x;
      if (x === 2 || x === 5) p2 -= 0.6;
      if (y === 11) p2 -= 0.7;
      if (y === 12 && x <= 6) p2 -= 0.3;
      return p2;
    }
    let p = 1 + 0.1 * (x + y - 22);
    if (x === y) p -= 0.5;
    if (x === 11 || y === 11) p -= 0.6;
    return p;
  }
  function squarePrior(n) {
    if (n <= 10) return -2.2 + 0.1 * n;
    if ([12, 15, 20, 25].includes(n)) return -0.6;
    if (n <= 15) return -0.3 + 0.2 * (n - 11);
    return 0.8 + 0.15 * (n - 16);
  }
  function cubePrior(n) {
    if (n === 10) return -2;
    if (n <= 5) return -1.5 + 0.3 * n;
    if (n <= 10) return 0.2 + 0.25 * (n - 6);
    return 1.5 + 0.2 * (n - 11);
  }
  var UNIT_FRACTION = {
    2: -3,
    4: -2.5,
    5: -2.5,
    10: -3,
    20: -2,
    25: -2,
    3: -1.5,
    6: -1,
    8: -1,
    9: -0.8,
    12: -0.3,
    15: 0,
    16: 0.3,
    7: 0.8,
    11: 0.8,
    13: 1.5,
    14: 1.2,
    17: 2,
    18: 1.2,
    19: 2
  };
  var unitFractionPrior = (d) => UNIT_FRACTION[d] ?? 1;
  var gcd = (a, b) => b ? gcd(b, a % b) : a;
  function fractionPrior(n, d) {
    let p = unitFractionPrior(d) + 0.8 + 0.08 * (n - 2);
    if (gcd(n, d) > 1) p -= 0.3;
    if (n === d - 1) p -= 0.2;
    return p;
  }
  var zerosPrior = (e) => -2.5 + 0.25 * e;
  var wordExpPrior = (scaleIdx, variant) => [-2, -1, -0.3][variant] + 0.2 * scaleIdx;
  var expAddPrior = (a, b) => -2.5 + 0.12 * (a + b) + (a + b >= 10 ? 0.3 : 0);
  var expSubPrior = (a, b) => -2.3 + 0.12 * a + (a === b ? -0.3 : 0);
  var snDigitsPrior = (c, e) => -1.5 + 0.2 * e + (Number.isInteger(c) ? 0 : 0.7);
  var snWordsPrior = (head, scaleIdx) => -1 + 0.2 * scaleIdx + (head >= 10 ? 0.6 : 0) + (head >= 100 ? 0.5 : 0) + (Number.isInteger(head) ? 0 : 0.5);
  var snNormPrior = (c, e) => -0.5 + 0.15 * e + (c >= 100 ? 0.6 : 0) + (c < 1 ? 0.8 : 0);
  var snMulPrior = (a, b, ea, eb) => (a * b >= 10 ? 0.8 : 0) + 0.1 * (ea + eb) + 0.1 * (a + b) - 0.5;
  var snDivPrior = (a, q, ea) => 0.1 * ea + (a >= 10 ? 0.5 : 0) + 0.1 * q - 0.3;
  var magMulPrior = (h1, h2, s1, s2) => 0.5 + 0.3 * ((h1 >= 10 ? 1 : 0) + (h2 >= 10 ? 1 : 0)) + 0.15 * (s1 + s2);
  var magDivPrior = (h2, q, s1) => 0.5 + (h2 >= 10 ? 0.2 : 0) + (q >= 10 ? 0.2 : 0) + 0.15 * s1;
  var pctAnchorPrior = (p, base) => ({ 10: -2.5, 50: -2, 1: -1.5, 5: -1 })[p] + 0.3 * (String(base).length - 2);
  var pctComposePrior = (p, base) => -0.5 + (p % 10 ? 0.8 : 0) + 0.15 * (String(base).length - 2) + (p === 25 || p === 75 ? -0.4 : 0);
  var pctClass = (p) => p === 10 || p === 50 ? 0 : p === 20 || p === 25 || p === 75 ? 1 : p % 5 === 0 ? 2 : 3;
  var PCT_CLASS_PRIOR = [-1.5, -0.8, 0, 0.8];
  var digits = (n) => String(Math.round(n)).length;
  var pctApplyPrior = (p, base) => PCT_CLASS_PRIOR[pctClass(p)] + 0.15 * (digits(base) - 2) + 0.3;
  var pctFindPrior = (p, down) => PCT_CLASS_PRIOR[pctClass(p)] + 0.5 + (down ? 0.4 : 0);
  var pctWhatPrior = (p, whole) => PCT_CLASS_PRIOR[pctClass(p)] + 0.2 + 0.15 * (digits(whole) - 2);
  var pctReversePrior = (p, off) => PCT_CLASS_PRIOR[pctClass(p)] + 1 + (off ? 0.4 : 0);
  var pctChainPrior = (p1, p2, base) => PCT_CLASS_PRIOR[pctClass(p1)] * 0.5 + PCT_CLASS_PRIOR[pctClass(p2)] * 0.5 + 1.3 + 0.1 * (digits(base) - 3);
  var splitPrior = (a, b) => -0.6 + 0.04 * a + 0.12 * b + (a % 10 >= 6 && b >= 6 ? 0.5 : 0) + (a % 10 * b >= 40 ? 0.3 : 0);
  var short5Prior = (a, m) => (m === 5 ? -0.8 : m === 50 ? -0.4 : 0.2) + (a % 2 ? 0.4 : 0) + (m === 25 && a % 4 ? 0.5 : 0) + 0.02 * a;
  var short11Prior = (a, m) => (m === 11 ? -0.6 : 0.2) + (Math.floor(a / 10) + a % 10 >= 10 ? 0.7 : 0) + 0.01 * a;
  var doublePrior = (a, b) => 0.2 + 0.02 * (a + b) + (a % 4 === 0 || b % 4 === 0 ? -0.3 : 0);
  var near100Prior = (a, b) => -0.2 + 0.3 * Math.abs(a - 100) + 0.08 * b + (a > 100 ? 0.2 : 0);
  var divFactsPrior = (q, d) => -2.2 + 0.12 * (q + d) + (d === 2 || d === 5 || d === 10 ? -0.6 : 0) + (q === d ? -0.4 : 0);
  var div1Prior = (q, d) => -0.4 + 0.1 * d + 0.02 * q + (q >= 30 ? 0.3 : 0) + (q % 10 >= 6 ? 0.2 : 0);
  var remPrior = (n, d) => (d === 2 || d === 5 || d === 10 ? -1.5 : d === 3 || d === 9 ? -0.2 : d === 4 ? 0 : 0.6) + 0.15 * (String(n).length - 2);
  var carries = (a, b) => {
    let c = 0, n = 0;
    while (a > 0 || b > 0) {
      c = a % 10 + b % 10 + c >= 10 ? 1 : 0;
      n += c;
      a = Math.floor(a / 10);
      b = Math.floor(b / 10);
    }
    return n;
  };
  var borrows = (a, b) => {
    let c = 0, n = 0;
    while (a > 0 || b > 0) {
      c = a % 10 - b % 10 - c < 0 ? 1 : 0;
      n += c;
      a = Math.floor(a / 10);
      b = Math.floor(b / 10);
    }
    return n;
  };
  var sizeOf = (big, small) => 0.9 * (digits(big) - 2) + (small < 10 ? -0.5 : digits(small) >= 3 ? 0.3 : 0);
  var addPrior = (a, b) => -2.2 + 0.7 * carries(a, b) + sizeOf(Math.max(a, b), Math.min(a, b));
  var subPrior = (a, b) => -1.8 + 0.7 * borrows(a, b) + sizeOf(a, b);
  var simplifyPrior = (g, d) => -0.8 + 0.25 * (g > 5 ? 3 : g - 2) + 0.05 * d;
  var comparePrior = (kind, close) => [-1.2, -0.6, -0.4, 0.6][kind] + (close ? 0.6 : 0);
  var fracOfPrior = (d, qty) => unitFractionPrior(d) * 0.5 + 0.2 + 0.2 * (String(qty).length - 2);
  var fracAddPrior = (kind, sub) => [-0.8, 0.2, 0.9][kind] + (sub ? 0.3 : 0);
  var toDecPrior = (d) => ({ 2: -2.2, 4: -1.5, 5: -2, 10: -2.5, 8: -0.5, 3: -0.8, 6: 0, 20: -0.8, 16: 0.6, 25: -0.6, 9: 0.2, 7: 1.2, 12: 0.5, 15: 0.6 })[d] ?? 1;
  var fromDecPrior = (places, repeating) => -1.2 + 0.5 * places + (repeating ? 1 : 0);
  var scalePrior = (n, div, decimal) => -1.8 + 0.3 * n + (div ? 0.3 : 0) + (decimal ? 0.4 : 0);
  var decPctPrior = (toPct, places) => -1.5 + 0.4 * places + (toPct ? 0 : 0.2);
  var roundPrior = (kind, size) => -1.5 + 0.3 * kind + 0.1 * size;
  var decOpsPrior = (op, places) => [-0.8, -0.4, 0.2][op] + 0.4 * places;
  var pctBigPrior = (p, scaleIdx, decimalHead) => PCT_CLASS_PRIOR[pctClass(p)] + 0.9 + 0.15 * scaleIdx + (decimalHead ? 0.4 : 0);
  var fracSciPrior = (d, needsNormalize) => unitFractionPrior(d) * 0.5 + 1 + (needsNormalize ? 0.6 : 0);
  var chainBigPrior = (p1, p2) => PCT_CLASS_PRIOR[pctClass(p1)] * 0.5 + PCT_CLASS_PRIOR[pctClass(p2)] * 0.5 + 1.6;
  var perCapPrior = (q, e) => 0.8 + (q >= 10 ? 0.4 : 0) + (Number.isInteger(q) ? 0 : 0.5) + 0.05 * e;
  var comparePairPrior = (closeness, mixedForm) => 0.2 + 1.2 * closeness + (mixedForm ? 0.4 : 0);
  var doublingTimePrior = (r) => r === 6 || r === 8 || r === 9 || r === 12 ? -0.4 : r === 7 || r === 10 ? 0 : 0.5;
  var growthPrior = (r, years) => 0.6 + 0.3 * (years - 2) + (r % 10 === 0 ? 0 : 0.4);
  var unitPricePrior = (clean, decimalQty) => -0.2 + (clean ? 0 : 0.8) + (decimalQty ? 0.5 : 0);

  // src/drill/numbers.ts
  var ONES = [
    "",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen"
  ];
  var TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
  var SCALES = [
    { word: "thousand", exp: 3 },
    { word: "million", exp: 6 },
    { word: "billion", exp: 9 },
    { word: "trillion", exp: 12 }
  ];
  function under1000(n) {
    if (n === 0) return "";
    if (n < 20) return ONES[n];
    if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "");
    return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + under1000(n % 100) : "");
  }
  function numberToWords(n) {
    if (n === 0) return "zero";
    if (n < 1e3) return under1000(n);
    for (const { word, exp } of [...SCALES].reverse()) {
      const unit = 10 ** exp;
      if (n >= unit) {
        const head = Math.floor(n / unit);
        const rest = n % unit;
        const headWords = head < 1e3 ? under1000(head) : numberToWords(head);
        return headWords + " " + word + (rest ? " " + numberToWords(rest) : "");
      }
    }
    return String(n);
  }
  function shortWords(coef, exp) {
    const scale = SCALES.find((s) => s.exp === exp);
    const c = Number.isInteger(coef) ? String(coef) : coef.toFixed(1);
    return scale ? `${c} ${scale.word}` : `${c} \xD7 10^${exp}`;
  }
  function toSci(n) {
    if (n === 0) return { c: 0, e: 0 };
    const e = Math.floor(Math.log10(Math.abs(n)));
    let c = n / 10 ** e;
    if (c >= 10) {
      c /= 10;
      return { c, e: e + 1 };
    }
    return { c, e };
  }
  function fmtSci(c, e) {
    const cs = Number.isInteger(c) ? String(c) : c.toFixed(1).replace(/\.0$/, "");
    return `${cs} \xD7 10^${e}`;
  }
  function fmtDigits(n) {
    return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  }
  function toScaleWords(n) {
    for (const { word, exp } of [...SCALES].reverse()) {
      const unit = 10 ** exp;
      if (n >= unit) {
        const head = n / unit;
        const hs = Number.isInteger(head) ? String(head) : head.toFixed(1).replace(/\.0$/, "");
        return `${hs} ${word}`;
      }
    }
    return fmtDigits(n);
  }
  var source = Math.random;
  var rand = () => source();
  var ri = (lo, hi) => Math.floor(rand() * (hi - lo + 1)) + lo;
  var pick = (arr) => arr[Math.floor(rand() * arr.length)];
  function parseValue(raw) {
    let s = raw.trim().toLowerCase().replace(/,/g, "").replace(/×|·|\*/g, "x");
    if (!s) return null;
    let m = s.match(/^(-?[\d.]+)\s*x\s*10\s*\^?\s*(-?\d+)$/);
    if (m) return parseFloat(m[1]) * 10 ** parseInt(m[2], 10);
    m = s.match(/^(-?[\d.]+)\s*e\s*(-?\d+)$/);
    if (m) return parseFloat(m[1]) * 10 ** parseInt(m[2], 10);
    m = s.match(/^10\s*\^\s*(-?\d+)$/);
    if (m) return 10 ** parseInt(m[1], 10);
    m = s.match(/^(-?[\d.]+)\s+(-?\d+)$/);
    if (m) return parseFloat(m[1]) * 10 ** parseInt(m[2], 10);
    const scaleMap = {
      thousand: 3,
      k: 3,
      million: 6,
      m: 6,
      mil: 6,
      billion: 9,
      b: 9,
      bil: 9,
      trillion: 12,
      t: 12,
      tril: 12
    };
    m = s.match(/^(-?[\d.]+)\s*([a-z]+)$/);
    if (m && scaleMap[m[2]] !== void 0) return parseFloat(m[1]) * 10 ** scaleMap[m[2]];
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : null;
  }
  function parseSci(raw) {
    const v = parseValue(raw);
    if (v === null || v <= 0) return null;
    return toSci(v);
  }
  var gcd2 = (a, b) => b ? gcd2(b, a % b) : Math.abs(a);
  function parseFrac(raw) {
    const s = raw.trim().replace(/\s+/g, "");
    const m = s.match(/^(-?\d+)\/(\d+)$/);
    if (m) {
      const n = +m[1], d = +m[2];
      if (!d) return null;
      const g = gcd2(n, d) || 1;
      return [n / g, d / g];
    }
    const v = parseValue(s);
    if (v === null || !Number.isInteger(v)) return null;
    return [v, 1];
  }
  var reduce = (n, d) => {
    const g = gcd2(n, d) || 1;
    return [n / g, d / g];
  };
  var fmtFrac = (n, d) => d === 1 ? String(n) : `${n}/${d}`;

  // src/drill/items.ts
  var intEq = (input, target) => {
    const s = input.trim().toLowerCase().replace(/[\s,]+/g, "");
    const m = s.match(/^(?:10\^|\^|1?e|10e)?(-?\d+)$/);
    return !!m && parseInt(m[1], 10) === target;
  };
  var sciEq = (input, c, e) => {
    const p = parseSci(input);
    if (!p) return false;
    return p.e === e && Math.abs(p.c - c) < 0.06;
  };
  var magEq = (input, target, tol) => {
    const v = parseValue(input);
    if (v === null || v <= 0) return false;
    return Math.abs(Math.log10(v) - Math.log10(target)) <= tol;
  };
  var PCT_TOL = 0.5;
  var pctEq = (input, target) => {
    const v = parseValue(input.replace(/%/g, ""));
    return v !== null && Math.abs(v - target) <= PCT_TOL;
  };
  var fmtPct = (p) => Number.isInteger(p) ? String(p) : p.toFixed(1).replace(/\.0$/, "");
  var r1 = (x) => Math.round(x * 10) / 10;
  var by = (level, l1, l2, l3) => level === 1 ? l1 : level === 2 ? l2 : l3;
  var GENERATORS = {
    // ── Arithmetic ─────────────────────────────────────────────────────────
    // 7 × 8 → 56   (both factors ≤ 12; never ×1 / ×10)
    "ar.mul12": (L) => {
      let x, y;
      do {
        x = by(L, ri(2, 6), ri(2, 9), ri(3, 12));
        y = by(L, ri(2, 9), ri(2, 12), ri(6, 12));
      } while (x === 10 || y === 10);
      return {
        skillId: "ar.mul12",
        key: `mul:${Math.min(x, y)}x${Math.max(x, y)}`,
        prior: mulPrior(x, y),
        prompt: `${x} \xD7 ${y}`,
        answerText: fmtDigits(x * y),
        why: `${x} \xD7 ${y} = ${x * y}`,
        inputMode: "numeric",
        placeholder: "product",
        check: (s) => intEq(s, x * y)
      };
    },
    // 13 × 17 → 221   (at least one factor 13–20)
    "ar.mul20": (L) => {
      let a, b;
      do {
        a = by(L, ri(13, 15), ri(13, 20), ri(13, 20));
        b = by(L, ri(2, 9), ri(2, 12), ri(13, 20));
      } while (b === 10 || a === 20 && b === 10);
      const [x, y] = rand() < 0.5 ? [a, b] : [b, a];
      return {
        skillId: "ar.mul20",
        key: `mul:${Math.min(x, y)}x${Math.max(x, y)}`,
        prior: mulPrior(x, y),
        prompt: `${x} \xD7 ${y}`,
        answerText: fmtDigits(x * y),
        why: x > 10 && y > 10 ? `${x}\xD7${y} = ${x}\xD710 + ${x}\xD7${y - 10} = ${x * 10} + ${x * (y - 10)}` : `${x} \xD7 ${y} = ${x * y}`,
        inputMode: "numeric",
        placeholder: "product",
        check: (s) => intEq(s, x * y)
      };
    },
    // 23 × 7 → 161   (at least one factor 21–25)
    "ar.mul25": (L) => {
      let a, b;
      do {
        a = ri(21, 25);
        b = by(L, ri(2, 9), ri(2, 15), ri(11, 25));
      } while (b === 10 || b === 20);
      const [x, y] = rand() < 0.5 ? [a, b] : [b, a];
      const big = Math.max(x, y), small = Math.min(x, y);
      return {
        skillId: "ar.mul25",
        key: `mul:${small}x${big}`,
        prior: mulPrior(x, y) + 0.4,
        prompt: `${x} \xD7 ${y}`,
        answerText: fmtDigits(x * y),
        why: `${big}\xD7${small} = 20\xD7${small} + ${big - 20}\xD7${small} = ${20 * small} + ${(big - 20) * small}`,
        inputMode: "numeric",
        placeholder: "product",
        check: (s) => intEq(s, x * y)
      };
    },
    // 9² → 81
    "ar.sq12": (L) => {
      const n = by(L, ri(2, 6), ri(2, 9), ri(6, 12));
      return {
        skillId: "ar.sq12",
        key: `sq:${n}`,
        prior: squarePrior(n),
        prompt: `${n}\xB2`,
        answerText: fmtDigits(n * n),
        why: `${n} \xD7 ${n}`,
        inputMode: "numeric",
        placeholder: "value",
        check: (s) => intEq(s, n * n)
      };
    },
    // 17² → 289
    "ar.sq25": (L) => {
      const n = by(L, ri(13, 16), ri(13, 20), ri(16, 25));
      return {
        skillId: "ar.sq25",
        key: `sq:${n}`,
        prior: squarePrior(n),
        prompt: `${n}\xB2`,
        answerText: fmtDigits(n * n),
        why: `(${n - 10}+10)\xB2 = ${(n - 10) ** 2} + ${20 * (n - 10)} + 100`,
        inputMode: "numeric",
        placeholder: "value",
        check: (s) => intEq(s, n * n)
      };
    },
    // 7³ → 343
    "ar.cube10": (L) => {
      const n = by(L, ri(2, 5), ri(2, 8), ri(5, 10));
      return {
        skillId: "ar.cube10",
        key: `cube:${n}`,
        prior: cubePrior(n),
        prompt: `${n}\xB3`,
        answerText: fmtDigits(n ** 3),
        why: `${n}\xB2 = ${n * n}, \xD7 ${n} = ${n ** 3}`,
        inputMode: "numeric",
        placeholder: "value",
        check: (s) => intEq(s, n ** 3)
      };
    },
    // 13³ → 2197
    "ar.cube15": (L) => {
      const n = by(L, ri(11, 12), ri(11, 14), ri(12, 15));
      return {
        skillId: "ar.cube15",
        key: `cube:${n}`,
        prior: cubePrior(n),
        prompt: `${n}\xB3`,
        answerText: fmtDigits(n ** 3),
        why: `${n}\xB2 = ${n * n}, \xD7 ${n} = ${n ** 3}`,
        inputMode: "numeric",
        placeholder: "value",
        check: (s) => intEq(s, n ** 3)
      };
    },
    // ── Fractions → percents ───────────────────────────────────────────────
    // 1/12 → 8.3
    "fr.unit": (L) => {
      const d = pick(by(L, [2, 3, 4, 5, 10], [2, 3, 4, 5, 6, 8, 10, 12, 20], [6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]));
      const p = 100 / d;
      return {
        skillId: "fr.unit",
        key: `fr:1/${d}`,
        prior: unitFractionPrior(d),
        prompt: `1/${d}`,
        sub: `as a percent \xB7 within ${PCT_TOL}`,
        answerText: `${fmtPct(r1(p))}%`,
        why: `100 \xF7 ${d}`,
        inputMode: "decimal",
        placeholder: "%",
        check: (s) => pctEq(s, p)
      };
    },
    // 5/12 → 41.7
    "fr.common": (L) => {
      const d = pick(by(L, [4, 5, 8, 10], [3, 4, 5, 6, 8, 10, 12], [7, 8, 9, 12, 15, 16, 20]));
      const n = ri(2, d - 1);
      const p = 100 * n / d;
      return {
        skillId: "fr.common",
        key: `fr:${n}/${d}`,
        prior: fractionPrior(n, d),
        prompt: `${n}/${d}`,
        sub: `as a percent \xB7 within ${PCT_TOL}`,
        answerText: `${fmtPct(r1(p))}%`,
        why: `1/${d} = ${fmtPct(r1(100 / d))}%, \xD7 ${n}`,
        inputMode: "decimal",
        placeholder: "%",
        check: (s) => pctEq(s, p)
      };
    },
    // ── Powers of ten ──────────────────────────────────────────────────────
    // 1,000,000 → 6
    "pv.zeros": (L) => {
      const e = by(L, ri(2, 6), ri(3, 9), ri(6, 12));
      return {
        skillId: "pv.zeros",
        key: `zeros:${e}`,
        prior: zerosPrior(e),
        prompt: fmtDigits(10 ** e),
        sub: "= 10 ^ ?",
        answerText: `10^${e}`,
        why: `${e} zeros \u2192 10^${e}`,
        inputMode: "numeric",
        placeholder: "exponent",
        check: (s) => intEq(s, e)
      };
    },
    // "billion" → 9
    "pv.word-exp": (L) => {
      const sc = pick(SCALES);
      const variants = [{ p: `one ${sc.word}`, e: sc.exp }, { p: `ten ${sc.word}`, e: sc.exp + 1 }, { p: `a hundred ${sc.word}`, e: sc.exp + 2 }];
      const v = pick(by(L, variants.slice(0, 1), variants.slice(0, 2), variants));
      return {
        skillId: "pv.word-exp",
        key: `wexp:${v.p}`,
        prior: wordExpPrior(SCALES.indexOf(sc), variants.indexOf(v)),
        prompt: v.p,
        sub: "= 10 ^ ?",
        answerText: `10^${v.e}`,
        why: `${sc.word} = 10^${sc.exp}${v.e !== sc.exp ? `, times 10^${v.e - sc.exp}` : ""}`,
        inputMode: "numeric",
        placeholder: "exponent",
        check: (s) => intEq(s, v.e)
      };
    },
    // ── Exponent arithmetic ────────────────────────────────────────────────
    "exp.add": (L) => {
      const [lo, hi] = by(L, [1, 5], [1, 9], [3, 12]);
      const a = ri(lo, hi), b = ri(lo, hi);
      return {
        skillId: "exp.add",
        key: `eadd:${Math.min(a, b)}+${Math.max(a, b)}`,
        prior: expAddPrior(a, b),
        prompt: `10^${a} \xD7 10^${b}`,
        sub: "= 10 ^ ?",
        answerText: `10^${a + b}`,
        why: `${a} + ${b} = ${a + b}`,
        inputMode: "numeric",
        placeholder: "exponent",
        check: (s) => intEq(s, a + b)
      };
    },
    "exp.sub": (L) => {
      const b = by(L, ri(1, 4), ri(1, 9), ri(3, 9));
      const a = b + by(L, ri(1, 4), ri(1, 6), ri(1, 9));
      return {
        skillId: "exp.sub",
        key: `esub:${a}-${b}`,
        prior: expSubPrior(a, b),
        prompt: `10^${a} \xF7 10^${b}`,
        sub: "= 10 ^ ?",
        answerText: `10^${a - b}`,
        why: `${a} \u2212 ${b} = ${a - b}`,
        inputMode: "numeric",
        placeholder: "exponent",
        check: (s) => intEq(s, a - b)
      };
    },
    // 7 × 8 → 56
    "coef.mul": (L) => {
      const [lo, hi] = by(L, [2, 5], [2, 9], [3, 9]);
      const a = ri(lo, hi), b = ri(lo, hi);
      return {
        skillId: "coef.mul",
        key: `mul:${Math.min(a, b)}x${Math.max(a, b)}`,
        prior: mulPrior(a, b),
        prompt: `${a} \xD7 ${b}`,
        answerText: fmtDigits(a * b),
        why: `${a} \xD7 ${b} = ${a * b}`,
        inputMode: "numeric",
        placeholder: "product",
        check: (s) => intEq(s, a * b)
      };
    },
    // ── Scientific notation ────────────────────────────────────────────────
    // 68,000,000 → 6.8 × 10^7
    "sn.digits": (L) => {
      const e = by(L, ri(3, 6), ri(3, 9), ri(6, 12));
      const c = by(L, ri(1, 9), pick([ri(1, 9), ri(10, 99) / 10]), ri(10, 99) / 10);
      return {
        skillId: "sn.digits",
        key: `snd:${c}e${e}`,
        prior: snDigitsPrior(c, e),
        prompt: fmtDigits(c * 10 ** e),
        answerText: fmtSci(c, e),
        why: `leading digit ${Math.floor(c)}, then ${e} more places`,
        inputMode: "text",
        placeholder: "6.8e7",
        check: (s) => sciEq(s, c, e)
      };
    },
    // "sixty-eight million" → 6.8 × 10^7
    "sn.words": (L) => {
      const sc = pick(by(L, SCALES.slice(0, 2), SCALES, SCALES));
      let head;
      do {
        head = by(L, ri(2, 9), pick([ri(2, 9), ri(11, 99)]), pick([ri(11, 99), ri(101, 999), ri(11, 99) / 10]));
      } while (Math.round(head / 10 ** Math.floor(Math.log10(head)) * 10) / 10 >= 10);
      const n = head * 10 ** sc.exp;
      const { c, e } = toSci(n);
      const cRound = r1(c);
      const prompt = Number.isInteger(head) ? numberToWords(n) : shortWords(head, sc.exp);
      return {
        skillId: "sn.words",
        key: `snw:${head}e${sc.exp}`,
        prior: snWordsPrior(head, SCALES.indexOf(sc)),
        prompt,
        answerText: fmtSci(cRound, e),
        why: `${sc.word} = 10^${sc.exp}; ${head} = ${fmtSci(cRound, e - sc.exp)}`,
        inputMode: "text",
        placeholder: "6.8e7",
        check: (s) => sciEq(s, cRound, e)
      };
    },
    // 48 × 10^7 → 4.8 × 10^8
    "sn.norm": (L) => {
      const e = by(L, ri(2, 6), ri(2, 9), ri(4, 11));
      let c, t, tc;
      do {
        c = by(L, ri(10, 99), pick([ri(10, 99), ri(100, 999)]), pick([ri(100, 999), ri(1, 9) / 10]));
        t = toSci(c * 10 ** e);
        tc = r1(t.c);
      } while (tc >= 10);
      return {
        skillId: "sn.norm",
        key: `snn:${c}e${e}`,
        prior: snNormPrior(c, e),
        prompt: fmtSci(c, e),
        answerText: fmtSci(tc, t.e),
        why: `move the point ${t.e - e > 0 ? "left" : "right"} ${Math.abs(t.e - e)} \u2192 exponent ${e} ${t.e - e >= 0 ? "+" : "\u2212"} ${Math.abs(t.e - e)}`,
        inputMode: "text",
        placeholder: "4.8e8",
        check: (s) => sciEq(s, tc, t.e)
      };
    },
    // ── Operating in scientific notation ───────────────────────────────────
    // (6 × 10^7)(3 × 10^3) → 1.8 × 10^11
    "sn.mul": (L) => {
      const [lo, hi] = by(L, [2, 3], [2, 9], [3, 9]);
      const a = ri(lo, hi), b = ri(lo, hi);
      const [elo, ehi] = by(L, [2, 5], [2, 9], [5, 12]);
      const ea = ri(elo, ehi), eb = ri(elo, ehi);
      const t = toSci(a * b * 10 ** (ea + eb));
      const tc = r1(t.c);
      return {
        skillId: "sn.mul",
        key: `snm:${a}e${ea}*${b}e${eb}`,
        prior: snMulPrior(a, b, ea, eb),
        prompt: `(${a} \xD7 10^${ea}) \xD7 (${b} \xD7 10^${eb})`,
        answerText: fmtSci(tc, t.e),
        why: `${a}\xD7${b} = ${a * b}; ${ea}+${eb} = ${ea + eb}${a * b >= 10 ? ` \u2192 renormalize, +1` : ""}`,
        inputMode: "text",
        placeholder: "1.8e11",
        check: (s) => sciEq(s, tc, t.e)
      };
    },
    // (8 × 10^9) ÷ (2 × 10^4) → 4 × 10^5
    "sn.div": (L) => {
      const b = by(L, ri(2, 5), ri(2, 9), ri(2, 9));
      const q = by(L, ri(1, 5), ri(1, 9), ri(2, 9));
      const a = b * q;
      const eb = by(L, ri(1, 3), ri(1, 6), ri(3, 8));
      const ea = eb + by(L, ri(1, 4), ri(1, 8), ri(2, 9));
      const t = toSci(a * 10 ** ea / (b * 10 ** eb));
      const tc = r1(t.c);
      return {
        skillId: "sn.div",
        key: `snv:${a}e${ea}/${b}e${eb}`,
        prior: snDivPrior(a, q, ea),
        prompt: `(${a} \xD7 10^${ea}) \xF7 (${b} \xD7 10^${eb})`,
        answerText: fmtSci(tc, t.e),
        why: `${a}\xF7${b} = ${q}; ${ea}\u2212${eb} = ${ea - eb}${a >= 10 && q < 10 ? ` \u2192 renormalize` : ""}`,
        inputMode: "text",
        placeholder: "4e5",
        check: (s) => sciEq(s, tc, t.e)
      };
    },
    // ── Magnitude estimation ───────────────────────────────────────────────
    // 68 million × 3 thousand → ~2e11   (within 0.3 orders)
    "mag.mul": (L) => {
      const s1 = pick(by(L, SCALES.slice(0, 2), SCALES, SCALES));
      const s2 = pick(by(L, SCALES.slice(0, 1), SCALES.slice(0, 2), SCALES.slice(0, 3)));
      const h1 = by(L, ri(2, 9), pick([ri(2, 9), ri(11, 99)]), ri(11, 99));
      const h2 = by(L, ri(2, 9), pick([ri(2, 9), ri(11, 99)]), ri(11, 99));
      const n = h1 * 10 ** s1.exp * h2 * 10 ** s2.exp;
      const t = toSci(n);
      return {
        skillId: "mag.mul",
        key: `magm:${h1}e${s1.exp}*${h2}e${s2.exp}`,
        prior: magMulPrior(h1, h2, SCALES.indexOf(s1), SCALES.indexOf(s2)),
        prompt: `${h1} ${s1.word} \xD7 ${h2} ${s2.word}`,
        sub: "roughly \xB7 within \xBD an order of magnitude",
        answerText: `\u2248 ${toScaleWords(n)}  (${fmtSci(r1(t.c), t.e)})`,
        why: `${h1}\xD7${h2} \u2248 ${h1 * h2}; 10^${s1.exp}\xD710^${s2.exp} = 10^${s1.exp + s2.exp}`,
        inputMode: "text",
        placeholder: "2e11",
        check: (s) => magEq(s, n, 0.3)
      };
    },
    // 8 billion ÷ 40 thousand → ~2e5
    "mag.div": (L) => {
      const s1 = pick(by(L, SCALES.slice(1, 3), SCALES.slice(1), SCALES.slice(1)));
      const s2 = pick(SCALES.filter((s) => s.exp < s1.exp));
      const h2 = by(L, ri(2, 9), pick([ri(2, 9), ri(2, 9) * 10]), pick([ri(2, 9), ri(2, 9) * 10]));
      const q = by(L, ri(1, 5), pick([ri(1, 9), ri(1, 9) * 10]), pick([ri(2, 9), ri(2, 9) * 10]));
      const h1 = h2 * q;
      const n = h1 * 10 ** s1.exp / (h2 * 10 ** s2.exp);
      const t = toSci(n);
      return {
        skillId: "mag.div",
        key: `magd:${h1}e${s1.exp}/${h2}e${s2.exp}`,
        prior: magDivPrior(h2, q, SCALES.indexOf(s1)),
        prompt: `${h1} ${s1.word} \xF7 ${h2} ${s2.word}`,
        sub: "roughly \xB7 within \xBD an order of magnitude",
        answerText: `\u2248 ${toScaleWords(n)}  (${fmtSci(r1(t.c), t.e)})`,
        why: `${h1}\xF7${h2} = ${q}; 10^${s1.exp}\xF710^${s2.exp} = 10^${s1.exp - s2.exp}`,
        inputMode: "text",
        placeholder: "2e5",
        check: (s) => magEq(s, n, 0.3)
      };
    },
    // ── Percents ───────────────────────────────────────────────────────────
    // 10% of 3,400 → 340
    "pct.anchor": (L) => {
      const p = pick(by(L, [10, 50], [10, 1, 50, 5], [1, 5, 50, 10]));
      const base = pick(by(L, [ri(2, 99) * 10, ri(2, 9) * 100], [ri(2, 99) * 10, ri(2, 99) * 100, ri(2, 9) * 1e3], [ri(11, 99) * 100, ri(11, 99) * 1e3, ri(101, 999) * 10]));
      const ans = p / 100 * base;
      return {
        skillId: "pct.anchor",
        key: `pcta:${p}%${base}`,
        prior: pctAnchorPrior(p, base),
        prompt: `${p}% of ${fmtDigits(base)}`,
        answerText: String(Math.round(ans * 100) / 100),
        why: p === 10 ? "shift one place left" : p === 1 ? "shift two places left" : p === 50 ? "halve it" : "half of 10%",
        inputMode: "decimal",
        placeholder: "value",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) < 0.011;
        }
      };
    },
    // 15% of 80 → 12
    "pct.compose": (L) => {
      const p = pick(by(L, [20, 25, 30, 15], [15, 20, 25, 30, 40, 60, 70, 75, 80, 90], [12, 18, 22, 35, 45, 65, 85, 95]));
      const base = pick(by(L, [ri(2, 20) * 10], [ri(2, 20) * 10, ri(2, 9) * 100], [ri(11, 99) * 10, ri(2, 9) * 100, ri(11, 49) * 100]));
      const ans = p / 100 * base;
      const tens = Math.floor(p / 10) * 10, ones = p - tens;
      return {
        skillId: "pct.compose",
        key: `pctc:${p}%${base}`,
        prior: pctComposePrior(p, base),
        prompt: `${p}% of ${fmtDigits(base)}`,
        answerText: String(Math.round(ans * 100) / 100),
        why: ones ? `${tens}% + ${ones}% \u2192 ${tens / 100 * base} + ${ones / 100 * base}` : `${p / 10} \xD7 (10% = ${base / 10})`,
        inputMode: "decimal",
        placeholder: "value",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) / ans < 5e-3;
        }
      };
    },
    // ── Combinations ───────────────────────────────────────────────────────
    // 15% of 2.4 million → 360,000
    "co.pctbig": (L) => {
      const p = pick(by(L, [10, 20, 25, 50], [5, 10, 15, 20, 25, 30, 40, 75], [5, 12, 15, 18, 30, 35, 40, 60, 85]));
      const sc = pick(by(L, SCALES.slice(0, 2), SCALES.slice(0, 3), SCALES));
      const head = pick(by(L, [ri(2, 9), ri(2, 9) * 10], [ri(2, 9), ri(11, 99), ri(12, 98) / 10], [ri(11, 99), ri(11, 99) / 10, ri(101, 999)]));
      const base = head * 10 ** sc.exp;
      const ans = p / 100 * base;
      return {
        skillId: "co.pctbig",
        key: `cpb:${p}%${head}e${sc.exp}`,
        prior: pctBigPrior(p, SCALES.indexOf(sc), !Number.isInteger(head)),
        prompt: `${p}% of ${shortWords(head, sc.exp)}`,
        sub: "value \xB7 within \xBD%",
        answerText: `${fmtDigits(ans)}  (${toScaleWords(ans)})`,
        why: `10% is ${toScaleWords(base / 10)}; ${p}% = ${p / 10} \xD7 that`,
        inputMode: "text",
        placeholder: "3.6e5 or 360000",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) / ans <= 5e-3;
        }
      };
    },
    // 1/12 of 3 billion → 2.5e8
    "co.fracsci": (L) => {
      const d = pick(by(L, [2, 4, 5, 10], [3, 4, 5, 6, 8, 10, 12], [6, 7, 8, 9, 12, 15, 16]));
      const sc = pick(by(L, SCALES.slice(1, 3), SCALES.slice(1), SCALES.slice(1)));
      const head = pick(by(L, [ri(2, 9)], [ri(2, 9), ri(11, 99)], [ri(2, 9), ri(11, 99), ri(12, 98) / 10]));
      const base = head * 10 ** sc.exp;
      const ans = base / d;
      const t = toSci(ans);
      return {
        skillId: "co.fracsci",
        key: `cfs:1/${d}x${head}e${sc.exp}`,
        prior: fracSciPrior(d, head / d < 1),
        prompt: `1/${d} of ${shortWords(head, sc.exp)}`,
        sub: "in e-notation \xB7 within \xBD%",
        answerText: `${toScaleWords(ans)}  (${Number(t.c.toFixed(3))}e${t.e})`,
        why: `${head} \xF7 ${d} = ${(head / d).toFixed(2)}, \xD7 10^${sc.exp}${head / d < 1 ? " \u2192 renormalize" : ""}`,
        inputMode: "text",
        placeholder: "2.5e8",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) / ans <= 5e-3;
        }
      };
    },
    // 250 thousand up 40%, then down 25% → 262,500
    "co.chainbig": (L) => {
      const ps = by(L, [10, 20, 25, 50], [5, 10, 15, 20, 25, 30, 40, 50], [5, 8, 12, 15, 20, 30, 35, 40, 60]);
      const p1 = pick(ps), p2 = pick(ps);
      const d1 = rand() < 0.5, d2 = rand() < 0.5;
      const sc = pick(SCALES.slice(0, 3));
      const head = pick(by(L, [ri(2, 9), ri(2, 9) * 10], [ri(11, 99), ri(2, 9) * 100], [ri(11, 99), ri(12, 98) / 10, ri(101, 999)]));
      const base = head * 10 ** sc.exp;
      const ans = base * (1 + (d1 ? -p1 : p1) / 100) * (1 + (d2 ? -p2 : p2) / 100);
      return {
        skillId: "co.chainbig",
        key: `ccb:${d1 ? "down" : "up"}${p1},${d2 ? "down" : "up"}${p2}%${head}e${sc.exp}`,
        prior: chainBigPrior(p1, p2),
        prompt: `${shortWords(head, sc.exp)} ${d1 ? "down" : "up"} ${p1}%, then ${d2 ? "down" : "up"} ${p2}%`,
        sub: "final amount \xB7 within \xBD%",
        answerText: `${fmtDigits(Math.round(ans))}  (${toScaleWords(ans)})`,
        why: `\xD7 ${(1 + (d1 ? -p1 : p1) / 100).toFixed(2)} \xD7 ${(1 + (d2 ? -p2 : p2) / 100).toFixed(2)} = \xD7 ${((1 + (d1 ? -p1 : p1) / 100) * (1 + (d2 ? -p2 : p2) / 100)).toFixed(3)}`,
        inputMode: "text",
        placeholder: "2.6e5",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) / ans <= 5e-3;
        }
      };
    },
    // 1.4 × 10^7 ÷ 4.2 × 10^5 → ≈ 33
    "co.percap": (L) => {
      const b = pick(by(L, [ri(1, 9)], [ri(1, 9), ri(11, 99) / 10], [ri(11, 99) / 10, ri(11, 99)]));
      const q = pick(by(L, [ri(2, 9), ri(1, 9) * 10], [ri(2, 9), ri(11, 99), ri(2, 9) * 100], [ri(11, 99), ri(12, 98) / 10 * 10, ri(101, 999)]));
      const eb = by(L, ri(2, 5), ri(3, 7), ri(3, 8));
      const a = b * q;
      const ta = toSci(a * 10 ** eb);
      const ans = q;
      return {
        skillId: "co.percap",
        key: `cpc:${Math.round(ta.c * 100) / 100}e${ta.e}/${b}e${eb}`,
        prior: perCapPrior(q, eb),
        prompt: `${fmtSci(Math.round(ta.c * 100) / 100, ta.e)} \xF7 ${fmtSci(b, eb)}`,
        sub: "roughly",
        answerText: `\u2248 ${fmtDigits(ans)}`,
        why: `${Math.round(ta.c * 100) / 100} \xF7 ${b} \u2248 ${(ta.c / b).toFixed(2)}; 10^${ta.e} \xF7 10^${eb} = 10^${ta.e - eb}`,
        inputMode: "text",
        placeholder: "",
        check: (s) => magEq(s, ans, 0.3)
      };
    },
    // 3.2 billion or 4.5 × 10^8 → 3.2e9
    "co.compare": (L) => {
      const sc1 = pick(SCALES), h1 = pick([ri(2, 9), ri(11, 99) / 10, ri(11, 99)]);
      const v1 = h1 * 10 ** sc1.exp;
      const ratio = pick(by(L, [5, 10, 30, 100], [2, 3, 5, 10, 20], [1.2, 1.5, 2, 3]));
      const bigger2 = rand() < 0.5;
      const v2raw = bigger2 ? v1 * ratio : v1 / ratio;
      const t2 = toSci(v2raw);
      const c2 = Math.round(t2.c * 10) / 10;
      const v2 = c2 * 10 ** t2.e;
      const big = Math.max(v1, v2);
      const closeness = 1 / ratio;
      return {
        skillId: "co.compare",
        key: `ccp:${h1}e${sc1.exp}v${c2}e${t2.e}`,
        prior: comparePairPrior(closeness, true),
        prompt: `${shortWords(h1, sc1.exp)}   or   ${fmtSci(c2, t2.e)}`,
        sub: "which is bigger? type it, any form",
        answerText: `${toScaleWords(big)}  (${fmtSci(toSci(big).c, toSci(big).e)})`,
        why: `${shortWords(h1, sc1.exp)} = ${fmtSci(toSci(v1).c, toSci(v1).e)}`,
        inputMode: "text",
        placeholder: "3.2e9",
        check: (s) => magEq(s, big, 0.02)
      };
    },
    // 7% a year → years to double ≈ 10
    "co.double": (L) => {
      const r = pick(by(L, [6, 8, 9, 12], [3, 4, 6, 7, 8, 9, 10, 12], [2, 3, 5, 7, 11, 14, 15, 18, 24]));
      const ans = 72 / r;
      return {
        skillId: "co.double",
        key: `cdb:${r}`,
        prior: doublingTimePrior(r),
        prompt: `growing ${r}% a year`,
        sub: "years to double \xB7 within 1",
        answerText: `\u2248 ${Number.isInteger(ans) ? ans : ans.toFixed(1)} years`,
        why: `rule of 72: 72 \xF7 ${r}`,
        inputMode: "decimal",
        placeholder: "years",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) <= 1;
        }
      };
    },
    // 1,000 growing 10% a year for 3 years → 1,331
    "co.growth": (L) => {
      const r = pick(by(L, [10, 20, 50], [5, 10, 20, 25, 50], [5, 8, 10, 15, 20, 30]));
      const y = by(L, 2, pick([2, 3]), pick([3, 4, 5]));
      const base = pick(by(L, [100, 1e3, 1e4], [200, 500, 1e3, 2e3, 5e3], [400, 800, 1500, 2500, 12e3]));
      const ans = base * (1 + r / 100) ** y;
      return {
        skillId: "co.growth",
        key: `cgr:${r}%x${y}y${base}`,
        prior: growthPrior(r, y),
        prompt: `${fmtDigits(base)} growing ${r}% a year, for ${y} years`,
        sub: "within 2%",
        answerText: `\u2248 ${fmtDigits(Math.round(ans))}`,
        why: `\xD7 ${(1 + r / 100).toFixed(2)}^${y} \u2248 \xD7 ${((1 + r / 100) ** y).toFixed(3)}`,
        inputMode: "text",
        placeholder: "value",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) / ans <= 0.02;
        }
      };
    },
    // 2.5 kg for $9 → $3.60 per kg
    "co.unitprice": (L) => {
      const decimalQty = rand() < by(L, 0.2, 0.5, 0.7);
      const qty = decimalQty ? pick([1.5, 2.5, 0.5, 0.75, 1.25, 4.5]) : pick(by(L, [2, 4, 5, 10], [3, 4, 6, 8, 12], [6, 7, 8, 9, 12, 16]));
      const per = pick(by(L, [ri(1, 9), ri(1, 9) / 2], [ri(1, 19) / 2, ri(11, 99) / 10], [ri(11, 199) / 10, ri(11, 99) / 4]));
      const total = Math.round(qty * per * 100) / 100;
      const ans = total / qty;
      const clean = Number.isInteger(ans * 100 / 5);
      return {
        skillId: "co.unitprice",
        key: `cup:${total}/${qty}`,
        prior: unitPricePrior(clean, decimalQty),
        prompt: `${qty} ${decimalQty ? "kg" : "items"} for $${total}`,
        sub: `dollars per ${decimalQty ? "kg" : "item"} \xB7 within \xBD%`,
        answerText: String(Math.round(ans * 1e3) / 1e3),
        why: `${total} \xF7 ${qty}`,
        inputMode: "decimal",
        placeholder: "price",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) / ans <= 5e-3;
        }
      };
    },
    // ── Fractions core ─────────────────────────────────────────────────────
    // 12/16 → 3/4
    "fr.simplify": (L) => {
      const [n0, d0] = pick(by(L, [[1, 2], [1, 3], [1, 4], [2, 3], [3, 4], [1, 5], [2, 5]], [[1, 4], [3, 4], [2, 3], [3, 5], [4, 5], [5, 6], [3, 8], [5, 8]], [[3, 8], [5, 8], [7, 8], [5, 12], [7, 12], [4, 9], [7, 10], [9, 16]]));
      const g = pick(by(L, [2, 3, 4, 5], [3, 4, 5, 6, 8], [6, 7, 8, 9, 12]));
      const n = n0 * g, d = d0 * g;
      return {
        skillId: "fr.simplify",
        key: `simp:${n}/${d}`,
        prior: simplifyPrior(g, d0),
        prompt: `${n}/${d}`,
        sub: "in simplest form",
        answerText: `${n0}/${d0}`,
        why: `divide both by ${g}`,
        inputMode: "text",
        placeholder: "3/4",
        check: (s) => {
          const f2 = parseFrac(s);
          return !!f2 && f2[0] === n0 && f2[1] === d0;
        }
      };
    },
    // 3/7 vs 4/9 → 4/9
    "fr.compare": (L) => {
      const kind = pick(by(L, [0, 1, 2], [0, 1, 2, 3], [2, 3, 3]));
      let a, b;
      if (kind === 0) {
        const d = ri(3, 12);
        const x = ri(1, d - 2);
        a = [x, d];
        b = [ri(x + 1, d - 1), d];
      } else if (kind === 1) {
        const n = ri(1, 5);
        const d1 = ri(n + 1, 12);
        let d2 = ri(n + 1, 12);
        if (d2 === d1) d2 = d1 + 1;
        a = [n, d1];
        b = [n, d2];
      } else if (kind === 2) {
        const d1 = ri(2, 15);
        let d2 = ri(2, 15);
        if (d2 === d1) d2 = d1 + 1;
        a = [1, d1];
        b = [1, d2];
      } else {
        do {
          a = [ri(1, 9), ri(2, 12)];
          b = [ri(1, 9), ri(2, 12)];
        } while (a[0] >= a[1] || b[0] >= b[1] || a[0] * b[1] === b[0] * a[1]);
      }
      if (rand() < 0.5) [a, b] = [b, a];
      const big = a[0] * b[1] > b[0] * a[1] ? a : b;
      const close = Math.abs(a[0] / a[1] - b[0] / b[1]) < 0.08;
      return {
        skillId: "fr.compare",
        key: `cmp:${a[0]}/${a[1]}v${b[0]}/${b[1]}`,
        prior: comparePrior(kind, close),
        prompt: `${a[0]}/${a[1]}   or   ${b[0]}/${b[1]}`,
        sub: "which is larger?",
        answerText: `${big[0]}/${big[1]}`,
        why: kind === 0 ? "same denominator: larger numerator" : kind === 1 ? "same numerator: smaller denominator" : `${(a[0] / a[1]).toFixed(3)} vs ${(b[0] / b[1]).toFixed(3)}`,
        inputMode: "text",
        placeholder: "4/9",
        check: (s) => {
          const f2 = parseFrac(s);
          const r = reduce(big[0], big[1]);
          return !!f2 && f2[0] === r[0] && f2[1] === r[1];
        }
      };
    },
    // 3/8 of 640 → 240
    "fr.of": (L) => {
      const d = pick(by(L, [2, 4, 5, 10], [3, 4, 5, 6, 8, 10], [6, 7, 8, 9, 12, 16]));
      const n = ri(1, d - 1);
      const unit = pick(by(L, [ri(2, 9) * 10, ri(2, 9) * 100], [ri(2, 9) * 100, ri(11, 99) * 10], [ri(11, 99) * 100, ri(2, 9) * 1e4, ri(12, 98) * 1e3]));
      const q = unit * d;
      const ans = unit * n;
      return {
        skillId: "fr.of",
        key: `frof:${n}/${d}x${q}`,
        prior: fracOfPrior(d, q),
        prompt: `${n}/${d} of ${fmtDigits(q)}`,
        sub: "value",
        answerText: fmtDigits(ans),
        why: `1/${d} of ${fmtDigits(q)} = ${fmtDigits(unit)}, \xD7 ${n}`,
        inputMode: "text",
        placeholder: "value",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) / ans <= 5e-3;
        }
      };
    },
    // 1/2 + 1/3 → 5/6
    "fr.add": (L) => {
      const kind = pick(by(L, [0, 0, 1], [0, 1, 1, 2], [1, 2, 2]));
      let a, b;
      if (kind === 0) {
        const d = pick([3, 4, 5, 6, 8, 10, 12]);
        a = [ri(1, d - 1), d];
        b = [ri(1, d - 1), d];
      } else if (kind === 1) {
        const d = pick([4, 6, 8, 9, 10, 12]);
        const f2 = pick([2, 3, 4, 6].filter((x) => d % x === 0 && x < d));
        a = [ri(1, f2 - 1), f2];
        b = [ri(1, d - 1), d];
      } else {
        const d1 = pick([2, 3, 4, 5]);
        let d2 = pick([3, 4, 5, 6, 7, 8]);
        if (d2 === d1 || d2 % d1 === 0) d2 = d1 === 5 ? 3 : 5;
        a = [ri(1, d1 - 1), d1];
        b = [ri(1, d2 - 1), d2];
      }
      const sub = rand() < 0.4 && a[0] * b[1] !== b[0] * a[1];
      if (sub && a[0] * b[1] < b[0] * a[1]) [a, b] = [b, a];
      const num = sub ? a[0] * b[1] - b[0] * a[1] : a[0] * b[1] + b[0] * a[1];
      const [rn, rd] = reduce(num, a[1] * b[1]);
      return {
        skillId: "fr.add",
        key: `fradd:${a[0]}/${a[1]}${sub ? "-" : "+"}${b[0]}/${b[1]}`,
        prior: fracAddPrior(kind, sub),
        prompt: `${a[0]}/${a[1]} ${sub ? "\u2212" : "+"} ${b[0]}/${b[1]}`,
        sub: "in simplest form",
        answerText: fmtFrac(rn, rd),
        why: `common denominator ${a[1] * b[1] / (kind === 0 ? a[1] : 1)}`,
        inputMode: "text",
        placeholder: "5/6",
        check: (s) => {
          const f2 = parseFrac(s);
          return !!f2 && f2[0] === rn && f2[1] === rd;
        }
      };
    },
    // 3/8 → 0.375
    "fr.todec": (L) => {
      const d = pick(by(L, [2, 4, 5, 10], [3, 4, 5, 8, 6, 20, 25], [6, 7, 8, 9, 12, 15, 16]));
      const n = ri(1, d - 1);
      const v = n / d;
      return {
        skillId: "fr.todec",
        key: `f2d:${n}/${d}`,
        prior: toDecPrior(d),
        prompt: `${n}/${d}`,
        sub: "as a decimal \xB7 within 0.005",
        answerText: String(Math.round(v * 1e3) / 1e3),
        why: `1/${d} = ${(1 / d).toFixed(3)}, \xD7 ${n}`,
        inputMode: "decimal",
        placeholder: "0.375",
        check: (s) => {
          const x = parseValue(s);
          return x !== null && Math.abs(x - v) <= 5e-3;
        }
      };
    },
    // 0.375 → 3/8
    "fr.fromdec": (L) => {
      const [n, d] = pick(by(L, [[1, 2], [1, 4], [3, 4], [1, 5], [2, 5], [4, 5], [1, 10], [3, 10]], [[1, 8], [3, 8], [5, 8], [7, 8], [1, 20], [3, 20], [1, 25], [3, 25], [1, 3], [2, 3]], [[1, 16], [3, 16], [5, 16], [1, 6], [5, 6], [1, 9], [4, 9], [1, 12], [5, 12], [7, 12]]));
      const v = n / d;
      const repeating = d % 3 === 0;
      const shown = repeating ? v.toFixed(3) + "\u2026" : String(v);
      const places = repeating ? 3 : (String(v).split(".")[1] ?? "").length;
      return {
        skillId: "fr.fromdec",
        key: `d2f:${n}/${d}`,
        prior: fromDecPrior(places, repeating),
        prompt: shown,
        sub: "as a fraction in simplest form",
        answerText: `${n}/${d}`,
        why: repeating ? `repeating \u2192 ninths / thirds / sixths` : `${shown} = ${Math.round(v * 10 ** places)}/${10 ** places}, simplify`,
        inputMode: "text",
        placeholder: "3/8",
        check: (s) => {
          const f2 = parseFrac(s);
          return !!f2 && f2[0] === n && f2[1] === d;
        }
      };
    },
    // ── Decimals & scaling ─────────────────────────────────────────────────
    // 3.47 × 1000 → 3,470   ·   52,000 ÷ 100 → 520
    "dec.scale": (L) => {
      const n = pick(by(L, [1, 2], [1, 2, 3], [2, 3, 4]));
      const div = rand() < 0.5;
      const decimal = rand() < by(L, 0.3, 0.6, 0.8);
      const base = decimal ? ri(11, 999) / pick([10, 100]) : ri(2, 99) * (div ? 10 ** ri(1, 3) : 1);
      const ans = div ? base / 10 ** n : base * 10 ** n;
      return {
        skillId: "dec.scale",
        key: `scale:${base}${div ? "/" : "x"}${10 ** n}`,
        prior: scalePrior(n, div, decimal),
        prompt: `${base.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${div ? "\xF7" : "\xD7"} ${fmtDigits(10 ** n)}`,
        sub: "value",
        answerText: ans.toLocaleString("en-US", { maximumFractionDigits: 7 }),
        why: `move the point ${n} place${n > 1 ? "s" : ""} ${div ? "left" : "right"}`,
        inputMode: "decimal",
        placeholder: "value",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) <= Math.max(1e-6, ans * 1e-6);
        }
      };
    },
    // 0.035 → 3.5%   ·   12.5% → 0.125
    "dec.pct": (L) => {
      const toPct = rand() < 0.5;
      const places = pick(by(L, [1, 2], [2, 3], [3, 4]));
      const pct2 = pick(by(L, [5, 10, 20, 25, 50, 75, 80], [2.5, 7.5, 12.5, 15, 35, 62.5, 4, 8], [0.5, 1.25, 3.75, 0.25, 17.5, 99.5, 0.05]));
      const dec2 = pct2 / 100;
      return {
        skillId: "dec.pct",
        key: toPct ? `d2p:${dec2}` : `p2d:${pct2}`,
        prior: decPctPrior(toPct, places),
        prompt: toPct ? String(dec2) : `${pct2}%`,
        sub: toPct ? "as a percent" : "as a decimal",
        answerText: toPct ? `${pct2}%` : String(dec2),
        why: toPct ? "\xD7 100 (point right two)" : "\xF7 100 (point left two)",
        inputMode: "decimal",
        placeholder: toPct ? "%" : "0.125",
        check: (s) => {
          const v = parseValue(s.replace(/%/g, ""));
          return v !== null && Math.abs(v - (toPct ? pct2 : dec2)) <= (toPct ? 0.01 : 1e-4);
        }
      };
    },
    // 4,371 → nearest 100 → 4,400   ·   3.456 → 1 dp → 3.5
    "dec.round": (L) => {
      const kind = pick(by(L, [0, 1, 3], [0, 1, 2, 3, 4], [1, 2, 3, 4]));
      let n, ans, label;
      if (kind <= 2) {
        const unit = [10, 100, 1e3][kind];
        n = ri(unit * 2, unit * 999);
        ans = Math.round(n / unit) * unit;
        label = `nearest ${fmtDigits(unit)}`;
      } else {
        const dp = kind === 3 ? 1 : 2;
        n = ri(100, 99999) / 10 ** (dp + 1);
        ans = Math.round(n * 10 ** dp) / 10 ** dp;
        label = `${dp} decimal place${dp > 1 ? "s" : ""}`;
      }
      return {
        skillId: "dec.round",
        key: `round:${n}@${kind}`,
        prior: roundPrior(kind, String(Math.round(n)).length),
        prompt: kind <= 2 ? fmtDigits(n) : String(n),
        sub: `to the ${label}`,
        answerText: kind <= 2 ? fmtDigits(ans) : String(ans),
        why: `look at the next digit: ${kind <= 2 ? Math.floor(n % [10, 100, 1e3][kind] / [1, 10, 100][kind]) : String(n).split(".")[1]?.[kind === 3 ? 1 : 2] ?? "0"}`,
        inputMode: "decimal",
        placeholder: "value",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) < 1e-9;
        }
      };
    },
    // 3.4 + 2.75 → 6.15   ·   0.6 × 7 → 4.2
    "dec.ops": (L) => {
      const op = pick(by(L, [0, 0, 2], [0, 1, 2], [1, 2, 2]));
      const places = pick(by(L, [1], [1, 2], [2]));
      const a = ri(1, 99 * 10 ** (places - 1)) / 10 ** places * (op === 2 ? 1 : 1);
      const b = op === 2 ? ri(2, 9) : ri(1, 99 * 10 ** (places - 1)) / 10 ** places;
      const [x, y] = op === 1 && a < b ? [b, a] : [a, b];
      const ans = Math.round((op === 0 ? x + y : op === 1 ? x - y : x * y) * 10 ** (places + 1)) / 10 ** (places + 1);
      const sym = ["+", "\u2212", "\xD7"][op];
      return {
        skillId: "dec.ops",
        key: `dop:${x}${["+", "-", "x"][op]}${y}`,
        prior: decOpsPrior(op, places),
        prompt: `${x} ${sym} ${y}`,
        sub: "value",
        answerText: String(ans),
        why: op === 2 ? `${x * 10 ** places} \xD7 ${y} = ${x * 10 ** places * y}, point back ${places}` : `line up the points`,
        inputMode: "decimal",
        placeholder: "value",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) < 1e-9;
        }
      };
    },
    // ── Multi-digit mental strategies ──────────────────────────────────────
    // 47 × 6 → 282
    // 47 + 38 → 85   ·   468 + 275 → 743
    "ar.add": (L) => {
      const a = by(L, ri(12, 59), ri(25, 99), ri(100, 899));
      const b = by(L, ri(11, 39), ri(15, 99), ri(25, 899));
      const [x, y] = rand() < 0.5 ? [a, b] : [b, a];
      const big = Math.max(a, b), small = Math.min(a, b), round = small - small % 10;
      return {
        skillId: "ar.add",
        key: `add:${small}+${big}`,
        prior: addPrior(a, b),
        prompt: `${x} + ${y}`,
        answerText: fmtDigits(a + b),
        why: small % 10 && round ? `${big} + ${round} = ${big + round}, + ${small % 10} = ${a + b}` : `${big} + ${small} = ${a + b}`,
        inputMode: "numeric",
        placeholder: "sum",
        check: (s) => intEq(s, a + b)
      };
    },
    // 83 − 47 → 36   ·   523 − 178 → 345
    "ar.sub": (L) => {
      const a = by(L, ri(40, 99), ri(50, 99), ri(200, 999));
      const b = by(L, ri(11, Math.min(29, a - 5)), ri(15, a - 6), ri(35, a - 20));
      const round = b - b % 10;
      return {
        skillId: "ar.sub",
        key: `sub:${a}-${b}`,
        prior: subPrior(a, b),
        prompt: `${a} \u2212 ${b}`,
        answerText: fmtDigits(a - b),
        why: b % 10 ? `${a} \u2212 ${round} = ${a - round}, \u2212 ${b % 10} = ${a - b}` : `${a} \u2212 ${b} = ${a - b}`,
        inputMode: "numeric",
        placeholder: "difference",
        check: (s) => intEq(s, a - b)
      };
    },
    "ar.split": (L) => {
      const a = by(L, ri(12, 39), ri(13, 69), ri(23, 99));
      const b = by(L, ri(2, 5), ri(3, 8), ri(6, 9));
      return {
        skillId: "ar.split",
        key: `mul:${Math.min(a, b)}x${Math.max(a, b)}`,
        prior: splitPrior(a, b),
        prompt: `${a} \xD7 ${b}`,
        answerText: fmtDigits(a * b),
        why: `${Math.floor(a / 10) * 10}\xD7${b} + ${a % 10}\xD7${b} = ${Math.floor(a / 10) * 10 * b} + ${a % 10 * b}`,
        inputMode: "numeric",
        placeholder: "product",
        check: (s) => intEq(s, a * b)
      };
    },
    // 46 × 5 → 230  (half, then ×10)   ·  36 × 25 → 900 (quarter, ×100)
    "ar.short5": (L) => {
      const m = pick(by(L, [5], [5, 50], [25, 50, 5]));
      const a = by(L, ri(12, 48) * 2, ri(12, 99), m === 25 ? ri(3, 24) * 4 : ri(12, 199));
      const why = m === 5 ? `half of ${a} = ${a / 2}, \xD7 10` : m === 50 ? `half of ${a} = ${a / 2}, \xD7 100` : `quarter of ${a} = ${a / 4}, \xD7 100`;
      return { skillId: "ar.short5", key: `mul:${Math.min(a, m)}x${Math.max(a, m)}`, prior: short5Prior(a, m), prompt: `${a} \xD7 ${m}`, answerText: fmtDigits(a * m), why, inputMode: "numeric", placeholder: "product", check: (s) => intEq(s, a * m) };
    },
    // 34 × 11 → 374   ·   47 × 101 → 4747
    "ar.short11": (L) => {
      const m = pick(by(L, [11], [11, 11, 101], [11, 101]));
      const a = by(L, ri(12, 45), ri(12, 89), ri(23, 99));
      const why = m === 11 ? `${a}\xD710 + ${a} = ${a * 10} + ${a}` : `${a}\xD7100 + ${a}`;
      return { skillId: "ar.short11", key: `mul:${Math.min(a, m)}x${Math.max(a, m)}`, prior: short11Prior(a, m), prompt: `${a} \xD7 ${m}`, answerText: fmtDigits(a * m), why, inputMode: "numeric", placeholder: "product", check: (s) => intEq(s, a * m) };
    },
    // 16 × 35 → 8 × 70 → 560
    "ar.double": (L) => {
      const a = pick(by(L, [4, 8, 12, 16], [8, 12, 14, 16, 18, 24], [12, 14, 16, 18, 22, 24, 28, 32]));
      const b = pick(by(L, [15, 25, 35, 45], [15, 25, 35, 45, 55, 75], [15, 35, 45, 55, 65, 75, 85, 95]));
      return {
        skillId: "ar.double",
        key: `mul:${Math.min(a, b)}x${Math.max(a, b)}`,
        prior: doublePrior(a, b),
        prompt: `${a} \xD7 ${b}`,
        answerText: fmtDigits(a * b),
        why: `${a / 2} \xD7 ${b * 2}${a % 4 === 0 ? ` = ${a / 4} \xD7 ${b * 4}` : ""}`,
        inputMode: "numeric",
        placeholder: "product",
        check: (s) => intEq(s, a * b)
      };
    },
    // 98 × 7 → 700 − 14 → 686
    "ar.near100": (L) => {
      const a = pick(by(L, [99, 98, 101], [97, 98, 99, 101, 102, 103], [96, 97, 98, 99, 101, 102, 103, 104, 995, 1005].filter((x) => x < 200)));
      const b = by(L, ri(3, 9), ri(4, 12), ri(6, 25));
      return {
        skillId: "ar.near100",
        key: `mul:${Math.min(a, b)}x${Math.max(a, b)}`,
        prior: near100Prior(a, b),
        prompt: `${a} \xD7 ${b}`,
        answerText: fmtDigits(a * b),
        why: `${b}\xD7100 ${a < 100 ? "\u2212" : "+"} ${b}\xD7${Math.abs(100 - a)} = ${100 * b} ${a < 100 ? "\u2212" : "+"} ${b * Math.abs(100 - a)}`,
        inputMode: "numeric",
        placeholder: "product",
        check: (s) => intEq(s, a * b)
      };
    },
    // 72 ÷ 8 → 9
    "ar.divfacts": (L) => {
      const d = by(L, pick([2, 3, 4, 5, 10]), ri(2, 9), ri(6, 12));
      const q = by(L, ri(2, 9), ri(2, 12), ri(6, 12));
      return { skillId: "ar.divfacts", key: `div:${d * q}/${d}`, prior: divFactsPrior(q, d), prompt: `${d * q} \xF7 ${d}`, answerText: String(q), why: `${d} \xD7 ${q} = ${d * q}`, inputMode: "numeric", placeholder: "quotient", check: (s) => intEq(s, q) };
    },
    // 156 ÷ 6 → 26
    "ar.div1": (L) => {
      const d = by(L, ri(2, 5), ri(3, 8), ri(6, 9));
      const q = by(L, ri(11, 24), ri(13, 49), ri(23, 99));
      return {
        skillId: "ar.div1",
        key: `div:${d * q}/${d}`,
        prior: div1Prior(q, d),
        prompt: `${d * q} \xF7 ${d}`,
        answerText: String(q),
        why: `${d}\xD7${Math.floor(q / 10) * 10} = ${d * Math.floor(q / 10) * 10}, leaves ${d * q - d * Math.floor(q / 10) * 10} = ${d}\xD7${q % 10}`,
        inputMode: "numeric",
        placeholder: "quotient",
        check: (s) => intEq(s, q)
      };
    },
    // 4,371 ÷ 9 → remainder 6  (digit sum)
    "ar.rem": (L) => {
      const d = pick(by(L, [2, 5, 10, 3], [3, 4, 9, 5, 6], [3, 4, 6, 7, 8, 9]));
      const n = by(L, ri(20, 999), ri(100, 9999), ri(1e3, 99999));
      const r = n % d;
      const why = d === 3 || d === 9 ? `digit sum ${String(n).split("").reduce((a, c) => a + +c, 0)}` : d === 4 ? `last two digits ${n % 100} \xF7 4` : d === 2 || d === 5 || d === 10 ? "last digit" : d === 6 ? "even and digit sum" : `${n} \u2212 ${d}\xD7${Math.floor(n / d)}`;
      return { skillId: "ar.rem", key: `rem:${n}%${d}`, prior: remPrior(n, d), prompt: `${fmtDigits(n)} \xF7 ${d}`, sub: "remainder", answerText: String(r), why, inputMode: "numeric", placeholder: "remainder", check: (s) => intEq(s, r) };
    },
    // ── Percents: change, reverse, chains ──────────────────────────────────
    // 250,000 up 40% → 350,000
    "pct.apply": (L) => {
      const p = pick(by(L, [10, 20, 25, 50], [5, 10, 15, 20, 25, 30, 40, 50, 75], [5, 12, 15, 18, 30, 35, 40, 60, 70, 80, 90]));
      const base = pick(by(L, [ri(2, 9) * 100, ri(2, 9) * 1e3], [ri(11, 99) * 100, ri(2, 9) * 1e4, ri(12, 99) * 1e3], [ri(11, 99) * 1e4, ri(12, 98) * 1e5, ri(2, 9) * 1e6]));
      const down = rand() < 0.45;
      const ans = base * (1 + (down ? -p : p) / 100);
      return {
        skillId: "pct.apply",
        key: `pctap:${down ? "down" : "up"}${p}%${base}`,
        prior: pctApplyPrior(p, base),
        prompt: `${fmtDigits(base)} ${down ? "down" : "up"} ${p}%`,
        sub: "new amount \xB7 within \xBD%",
        answerText: fmtDigits(ans),
        why: `${p}% of ${fmtDigits(base)} = ${fmtDigits(p / 100 * base)}; ${down ? "subtract" : "add"}`,
        inputMode: "text",
        placeholder: "3.5e5 or 350000",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) / ans <= 5e-3;
        }
      };
    },
    // 80 → 100: up what %? → 25
    "pct.find": (L) => {
      const p = pick(by(L, [10, 20, 25, 50, 100], [5, 10, 15, 20, 25, 30, 40, 50, 75, 100], [5, 12, 15, 30, 35, 40, 60, 80, 90, 150, 200]));
      const down = rand() < 0.45 && p < 100;
      const base = pick(by(L, [20, 40, 50, 80, 100, 200, 400, 500], [60, 80, 120, 150, 200, 250, 300, 400, 800, 1200], [120, 160, 240, 250, 350, 640, 750, 1500, 2400, 3500]));
      const next = Math.round(base * (1 + (down ? -p : p) / 100) * 100) / 100;
      return {
        skillId: "pct.find",
        key: `pctf:${down ? "down" : "up"}${p}%${base}`,
        prior: pctFindPrior(p, down),
        prompt: `${fmtDigits(base)} \u2192 ${fmtDigits(next)}`,
        sub: `${down ? "down" : "up"} what percent? \xB7 within \xBD point`,
        answerText: `${p}%`,
        why: `change ${fmtDigits(Math.abs(next - base))} \xF7 original ${fmtDigits(base)}`,
        inputMode: "decimal",
        placeholder: "%",
        check: (s) => {
          const v = parseValue(s.replace(/%/g, ""));
          return v !== null && Math.abs(v - p) <= 0.5;
        }
      };
    },
    // 30 of 50 → 60%
    "pct.what": (L) => {
      const whole = pick(by(L, [20, 25, 40, 50, 100, 200], [25, 40, 50, 80, 200, 250, 400, 500], [60, 75, 120, 150, 250, 300, 400, 600, 750, 1200, 2500]));
      let p;
      do {
        p = pick(by(L, [10, 20, 25, 50, 75], [4, 5, 8, 10, 15, 20, 25, 30, 40, 60, 75, 80], [2, 4, 6, 8, 12, 15, 18, 30, 35, 45, 55, 65, 85, 95]));
      } while (whole * p % 100 !== 0);
      const part = whole * p / 100;
      return {
        skillId: "pct.what",
        key: `pctw:${part}of${whole}`,
        prior: pctWhatPrior(p, whole),
        prompt: `${fmtDigits(part)} of ${fmtDigits(whole)}`,
        sub: "as a percent \xB7 within \xBD point",
        answerText: `${p}%`,
        why: `${fmtDigits(part)} \xF7 ${fmtDigits(whole)}; 1% of ${fmtDigits(whole)} is ${whole / 100}`,
        inputMode: "decimal",
        placeholder: "%",
        check: (s) => {
          const v = parseValue(s.replace(/%/g, ""));
          return v !== null && Math.abs(v - p) <= 0.5;
        }
      };
    },
    // After 20% off, 160. Original? → 200   ·   30 is 15% of what? → 200
    "pct.reverse": (L) => {
      const off = rand() < 0.5;
      const p = pick(by(L, [10, 20, 25, 50], [5, 10, 15, 20, 25, 30, 40, 50, 75], [5, 12, 15, 30, 35, 40, 60, 70, 80, 90]));
      const whole = pick(by(L, [20, 40, 50, 80, 100, 200, 400, 500], [60, 80, 120, 150, 200, 250, 300, 400, 800, 1200, 2e3], [160, 240, 250, 350, 640, 750, 1500, 2400, 3500, 12e3]));
      const given = off ? whole * (1 - p / 100) : whole * p / 100;
      return {
        skillId: "pct.reverse",
        key: `pctr:${off ? "off" : "is"}${p}%${whole}`,
        prior: pctReversePrior(p, off),
        prompt: off ? `after ${p}% off: ${fmtDigits(given)}` : `${fmtDigits(given)} is ${p}% of\u2026`,
        sub: off ? "original price \xB7 within \xBD%" : "the whole \xB7 within \xBD%",
        answerText: fmtDigits(whole),
        why: off ? `${fmtDigits(given)} is ${100 - p}% \u2192 \xF7 ${(100 - p) / 100}` : `${fmtDigits(given)} \xF7 ${p / 100}`,
        inputMode: "text",
        placeholder: "value",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - whole) / whole <= 5e-3;
        }
      };
    },
    // 250 up 40%, then down 25% → 262.5   ·   40% off, then 8% tax on 250 → 162
    "pct.chain": (L) => {
      const base = pick(by(L, [100, 200, 400, 500, 1e3], [80, 120, 150, 200, 250, 300, 400, 600, 800], [240, 350, 450, 640, 750, 1200, 1500, 2500, 12e3]));
      const ps = by(L, [10, 20, 25, 50], [5, 10, 15, 20, 25, 30, 40, 50], [5, 8, 12, 15, 20, 30, 35, 40, 60]);
      const tax = rand() < 0.35;
      const p1 = pick(ps), p2 = tax ? pick([5, 8, 10]) : pick(ps);
      const d1 = tax ? true : rand() < 0.5, d2 = tax ? false : rand() < 0.5;
      const ans = base * (1 + (d1 ? -p1 : p1) / 100) * (1 + (d2 ? -p2 : p2) / 100);
      const step = (d, p) => tax && !d ? `${p}% tax` : `${d ? "down" : "up"} ${p}%`;
      const prompt = tax ? `${fmtDigits(base)}: ${p1}% off, then ${p2}% tax` : `${fmtDigits(base)} ${step(d1, p1)}, then ${step(d2, p2)}`;
      return {
        skillId: "pct.chain",
        key: `pctch:${d1 ? "down" : "up"}${p1},${d2 ? "down" : "up"}${p2}%${base}`,
        prior: pctChainPrior(p1, p2, base),
        prompt,
        sub: "final amount \xB7 within \xBD%",
        answerText: (Math.round(ans * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 }),
        why: `\xD7 ${(1 + (d1 ? -p1 : p1) / 100).toFixed(2)} \xD7 ${(1 + (d2 ? -p2 : p2) / 100).toFixed(2)} = \xD7 ${((1 + (d1 ? -p1 : p1) / 100) * (1 + (d2 ? -p2 : p2) / 100)).toFixed(3)}`,
        inputMode: "text",
        placeholder: "value",
        check: (s) => {
          const v = parseValue(s);
          return v !== null && Math.abs(v - ans) / ans <= 5e-3;
        }
      };
    }
  };
  function typedLength(item) {
    const primary = item.answerText.replace(/^≈\s*/, "").split("  (")[0].trim();
    return primary.replace(/\s*×\s*10\^/g, "e").replace(/^10\^/, "").replace(/[%,\s]/g, "").length;
  }
  function generateItem(skillId, level = 1) {
    return { ...GENERATORS[skillId](level), level };
  }

  // src/drill/skills.ts
  var META = {
    "ar.mul12": { level: 2, tier: "onramp", kc: ["mul-facts"] },
    // Whole-number addition and subtraction: not in Drill; added for Pluckk (2026-12-18). Core, with no
    // prerequisites, so they are in the rotation from the first problem.
    "ar.add": { level: 3, tier: "core", kc: ["add-partials"] },
    "ar.sub": { level: 3, tier: "core", kc: ["add-partials", "compensation"] },
    "ar.split": { level: 4, tier: "core", kc: ["mul-facts", "distributive-split", "add-partials"] },
    "ar.short5": { level: 4, tier: "core", kc: ["halving", "powers-of-ten"] },
    "ar.short11": { level: 4, tier: "core", kc: ["distributive-split", "add-partials"] },
    "ar.double": { level: 4, tier: "core", kc: ["halving", "doubling", "mul-facts"] },
    "ar.near100": { level: 4, tier: "core", kc: ["near-multiple-of-ten", "compensation"] },
    "ar.divfacts": { level: 2, tier: "onramp", kc: ["div-facts"] },
    "ar.div1": { level: 4, tier: "core", kc: ["div-facts", "distributive-split"] },
    "ar.rem": { level: 4, tier: "core", kc: ["div-facts", "divisibility"] },
    "ar.mul20": { level: 4, tier: "core", kc: ["mul-facts", "distributive-split"] },
    "ar.mul25": { level: 4, tier: "core", kc: ["distributive-split", "near-multiple-of-ten"] },
    "ar.sq12": { level: 2, tier: "onramp", kc: ["squares"] },
    "ar.sq25": { level: 4, tier: "core", kc: ["squares", "distributive-split"] },
    "ar.cube10": { level: 4, tier: "core", kc: ["cubes", "mul-facts"] },
    "ar.cube15": { level: 4, tier: "core", kc: ["cubes", "distributive-split"] },
    "fr.unit": { level: 5, tier: "core", kc: ["unit-fraction-percent", "division-by-small"] },
    "fr.simplify": { level: 5, tier: "core", kc: ["common-factor", "div-facts"] },
    "fr.compare": { level: 5, tier: "core", kc: ["fraction-magnitude", "common-denominator"] },
    "fr.of": { level: 5, tier: "core", kc: ["division-by-small", "scale-by-numerator"] },
    "fr.add": { level: 5, tier: "core", kc: ["common-denominator", "add-partials", "common-factor"] },
    "fr.todec": { level: 5, tier: "core", kc: ["fraction-decimal", "unit-fraction-percent"] },
    "fr.fromdec": { level: 5, tier: "core", kc: ["fraction-decimal", "common-factor"] },
    "dec.scale": { level: 5, tier: "core", kc: ["powers-of-ten", "decimal-shift"] },
    "dec.pct": { level: 5, tier: "core", kc: ["decimal-shift", "percent-anchor"] },
    "dec.round": { level: 5, tier: "core", kc: ["rounding"] },
    "dec.ops": { level: 5, tier: "core", kc: ["add-partials", "mul-facts", "decimal-shift"] },
    "fr.common": { level: 5, tier: "core", kc: ["unit-fraction-percent", "scale-by-numerator"] },
    "pv.zeros": { level: 3, tier: "onramp", kc: ["powers-of-ten"] },
    "pv.word-exp": { level: 3, tier: "onramp", kc: ["powers-of-ten", "scale-words"] },
    "exp.add": { level: 7, tier: "core", kc: ["exponent-add"] },
    "exp.sub": { level: 7, tier: "core", kc: ["exponent-subtract"] },
    "coef.mul": { level: 2, tier: "onramp", kc: ["mul-facts"] },
    "sn.digits": { level: 7, tier: "core", kc: ["powers-of-ten", "normalize"] },
    "sn.words": { level: 7, tier: "core", kc: ["scale-words", "normalize"] },
    "sn.norm": { level: 7, tier: "core", kc: ["normalize", "exponent-add"] },
    "sn.mul": { level: 7, tier: "core", kc: ["mul-facts", "exponent-add", "normalize"] },
    "sn.div": { level: 7, tier: "core", kc: ["division-by-small", "exponent-subtract", "normalize"] },
    "mag.mul": { level: 7, tier: "core", kc: ["scale-words", "mul-facts", "exponent-add", "normalize"] },
    "mag.div": { level: 7, tier: "core", kc: ["scale-words", "division-by-small", "exponent-subtract"] },
    "pct.anchor": { level: 5, tier: "core", kc: ["percent-anchor", "powers-of-ten"] },
    "pct.compose": { level: 5, tier: "core", kc: ["percent-anchor", "percent-compose"] },
    "pct.apply": { level: 6, tier: "core", kc: ["percent-compose", "percent-change"] },
    "co.pctbig": { level: 7, tier: "combo", kc: ["percent-anchor", "percent-compose", "scale-words", "normalize"] },
    "co.fracsci": { level: 7, tier: "combo", kc: ["unit-fraction-percent", "division-by-small", "scale-words", "normalize"] },
    "co.chainbig": { level: 7, tier: "combo", kc: ["percent-change", "successive-change", "scale-words"] },
    "co.percap": { level: 7, tier: "combo", kc: ["division-by-small", "exponent-subtract", "normalize", "scale-words"] },
    "co.compare": { level: 7, tier: "combo", kc: ["scale-words", "normalize", "fraction-magnitude"] },
    "co.double": { level: 7, tier: "combo", kc: ["rule-of-72", "division-by-small"] },
    "co.growth": { level: 7, tier: "combo", kc: ["percent-change", "successive-change", "rule-of-72"] },
    "co.unitprice": { level: 6, tier: "combo", kc: ["division-by-small", "decimal-shift", "rounding"] },
    "pct.find": { level: 6, tier: "core", kc: ["percent-change", "ratio-to-percent"] },
    "pct.what": { level: 6, tier: "core", kc: ["ratio-to-percent", "unit-fraction-percent"] },
    "pct.reverse": { level: 6, tier: "core", kc: ["percent-reverse", "division-by-small"] },
    "pct.chain": { level: 6, tier: "core", kc: ["percent-change", "successive-change"] }
  };
  var withMeta = (skills) => skills.map((s) => ({ ...s, ...META[s.id] }));
  var SKILLS = withMeta([
    // ── Arithmetic fluency ────────────────────────────────────────────────
    {
      id: "ar.mul12",
      family: "arithmetic",
      group: "Times tables",
      name: "0\u201312",
      ask: "product",
      prereqs: [],
      ccss: ["3.OA.C.7"],
      targetMs: 3e3
    },
    {
      id: "ar.mul20",
      family: "arithmetic",
      group: "Times tables",
      name: "13\u201320",
      ask: "product",
      prereqs: ["ar.mul12"],
      ccss: ["3.OA.C.7+"],
      targetMs: 5e3
    },
    {
      id: "ar.mul25",
      family: "arithmetic",
      group: "Times tables",
      name: "21\u201325",
      ask: "product",
      prereqs: ["ar.mul20"],
      ccss: ["3.OA.C.7+"],
      targetMs: 6e3
    },
    {
      id: "ar.sq12",
      family: "arithmetic",
      group: "Squares",
      name: "0\u201312",
      ask: "value",
      prereqs: [],
      ccss: ["8.EE.A.2"],
      targetMs: 3e3
    },
    {
      id: "ar.sq25",
      family: "arithmetic",
      group: "Squares",
      name: "13\u201325",
      ask: "value",
      prereqs: ["ar.sq12"],
      ccss: ["8.EE.A.2"],
      targetMs: 4500
    },
    {
      id: "ar.cube10",
      family: "arithmetic",
      group: "Cubes",
      name: "0\u201310",
      ask: "value",
      prereqs: ["ar.sq12"],
      ccss: ["8.EE.A.2"],
      targetMs: 4e3
    },
    {
      id: "ar.cube15",
      family: "arithmetic",
      group: "Cubes",
      name: "11\u201315",
      ask: "value",
      prereqs: ["ar.cube10", "ar.sq25"],
      ccss: ["8.EE.A.2"],
      targetMs: 6e3
    },
    {
      id: "ar.add",
      family: "arithmetic",
      group: "Addition & subtraction",
      name: "Addition",
      ask: "sum",
      prereqs: [],
      ccss: ["2.NBT.B.5", "3.NBT.A.2"],
      targetMs: 5e3
    },
    {
      id: "ar.sub",
      family: "arithmetic",
      group: "Addition & subtraction",
      name: "Subtraction",
      ask: "difference",
      prereqs: [],
      ccss: ["2.NBT.B.5", "3.NBT.A.2"],
      targetMs: 6e3
    },
    {
      id: "ar.split",
      family: "arithmetic",
      group: "Two-digit \xD7 one-digit",
      name: "Two-digit \xD7 one-digit",
      ask: "product",
      prereqs: ["ar.mul12"],
      ccss: ["4.NBT.B.5"],
      targetMs: 6e3
    },
    {
      id: "ar.short5",
      family: "arithmetic",
      group: "Shortcuts",
      name: "\xD75, \xD725, \xD750",
      ask: "product",
      prereqs: ["ar.mul12"],
      ccss: ["4.NBT.B.5"],
      targetMs: 5e3
    },
    {
      id: "ar.short11",
      family: "arithmetic",
      group: "Shortcuts",
      name: "\xD711, \xD7101",
      ask: "product",
      prereqs: ["ar.mul12"],
      ccss: ["4.NBT.B.5"],
      targetMs: 5e3
    },
    {
      id: "ar.double",
      family: "arithmetic",
      group: "Doubling & halving",
      name: "Doubling & halving",
      ask: "product",
      prereqs: ["ar.mul12"],
      ccss: ["4.NBT.B.5"],
      targetMs: 6e3
    },
    {
      id: "ar.near100",
      family: "arithmetic",
      group: "Near 100",
      name: "Near 100",
      ask: "product",
      prereqs: ["ar.mul12"],
      ccss: ["4.NBT.B.5"],
      targetMs: 6e3
    },
    {
      id: "ar.divfacts",
      family: "arithmetic",
      group: "Division",
      name: "Facts within tables",
      ask: "quotient",
      prereqs: ["ar.mul12"],
      ccss: ["3.OA.C.7"],
      targetMs: 3e3
    },
    {
      id: "ar.div1",
      family: "arithmetic",
      group: "Division",
      name: "By one digit",
      ask: "quotient",
      prereqs: ["ar.divfacts"],
      ccss: ["4.NBT.B.6"],
      targetMs: 6e3
    },
    {
      id: "ar.rem",
      family: "arithmetic",
      group: "Remainders",
      name: "Remainders",
      retired: true,
      // retired 2026-09-06 (Erik: remove this question type)
      ask: "remainder",
      prereqs: ["ar.divfacts"],
      ccss: ["4.OA.B.4"],
      targetMs: 6e3
    },
    // ── Fractions → percents ──────────────────────────────────────────────
    {
      id: "fr.unit",
      family: "fractions",
      name: "Unit fraction \u2192 %",
      ask: "as a percent",
      prereqs: [],
      ccss: ["7.NS.A.2d", "6.RP.A.3c"],
      targetMs: 5e3
    },
    {
      id: "fr.common",
      family: "fractions",
      name: "Fraction \u2192 %",
      ask: "as a percent",
      prereqs: ["fr.unit"],
      ccss: ["7.NS.A.2d", "6.RP.A.3c"],
      targetMs: 8e3
    },
    {
      id: "fr.simplify",
      family: "fractions",
      group: "Simplest form",
      name: "Simplest form",
      ask: "in simplest form",
      prereqs: ["ar.divfacts"],
      ccss: ["4.NF.A.1"],
      targetMs: 6e3
    },
    {
      id: "fr.compare",
      family: "fractions",
      group: "Compare",
      name: "Compare",
      ask: "the larger one",
      prereqs: ["fr.unit"],
      ccss: ["4.NF.A.2"],
      targetMs: 6e3
    },
    {
      id: "fr.of",
      family: "fractions",
      group: "Fraction of a quantity",
      name: "Fraction of a quantity",
      ask: "value",
      prereqs: ["ar.divfacts", "fr.unit"],
      ccss: ["4.NF.B.4", "5.NF.B.4"],
      targetMs: 7e3
    },
    {
      id: "fr.add",
      family: "fractions",
      group: "Add & subtract",
      name: "Add & subtract",
      ask: "in simplest form",
      prereqs: ["fr.simplify"],
      ccss: ["4.NF.B.3", "5.NF.A.1"],
      targetMs: 9e3
    },
    {
      id: "fr.todec",
      family: "fractions",
      group: "Fraction \u2194 decimal",
      name: "Fraction \u2192 decimal",
      ask: "as a decimal",
      prereqs: ["fr.unit"],
      ccss: ["4.NF.C.6", "7.NS.A.2d"],
      targetMs: 6e3
    },
    {
      id: "fr.fromdec",
      family: "fractions",
      group: "Fraction \u2194 decimal",
      name: "Decimal \u2192 fraction",
      ask: "in simplest form",
      prereqs: ["fr.simplify", "fr.todec"],
      ccss: ["4.NF.C.6"],
      targetMs: 6e3
    },
    // ── Decimals & scaling ─────────────────────────────────────────────────
    {
      id: "dec.scale",
      family: "decimals",
      group: "\xD7\xF7 by powers of ten",
      name: "\xD7\xF7 by powers of ten",
      ask: "value",
      prereqs: ["pv.zeros"],
      ccss: ["5.NBT.A.2"],
      targetMs: 5e3
    },
    {
      id: "dec.pct",
      family: "decimals",
      group: "Decimal \u2194 percent",
      name: "Decimal \u2194 percent",
      ask: "convert",
      prereqs: ["dec.scale"],
      ccss: ["6.RP.A.3c"],
      targetMs: 4500
    },
    {
      id: "dec.round",
      family: "decimals",
      group: "Rounding",
      name: "Rounding",
      ask: "rounded",
      prereqs: ["pv.zeros"],
      ccss: ["4.NBT.A.3", "5.NBT.A.4"],
      targetMs: 5e3
    },
    {
      id: "dec.ops",
      family: "decimals",
      group: "Decimal arithmetic",
      name: "Decimal arithmetic",
      ask: "value",
      prereqs: ["dec.scale", "ar.mul12"],
      ccss: ["5.NBT.B.7"],
      targetMs: 7e3
    },
    // ── Combinations ───────────────────────────────────────────────────────
    {
      id: "co.pctbig",
      family: "combo",
      group: "Percent of a big number",
      name: "Percent of a big number",
      ask: "value \xB7 within \xBD%",
      prereqs: ["pct.compose", "sn.words"],
      ccss: ["7.RP.A.3", "8.EE.A.3"],
      targetMs: 1e4
    },
    {
      id: "co.fracsci",
      family: "combo",
      group: "Fraction of a big number",
      name: "Fraction of a big number",
      ask: "in e-notation \xB7 within \xBD%",
      prereqs: ["fr.of", "sn.words"],
      ccss: ["5.NF.B.4", "8.EE.A.3"],
      targetMs: 1e4
    },
    {
      id: "co.chainbig",
      family: "combo",
      group: "Successive changes",
      name: "Successive changes",
      ask: "final amount \xB7 within \xBD%",
      prereqs: ["pct.chain", "sn.words"],
      ccss: ["7.RP.A.3"],
      targetMs: 14e3
    },
    {
      id: "co.percap",
      family: "combo",
      group: "Divide big numbers",
      name: "Divide big numbers",
      ask: "roughly \xB7 within \xBD an order",
      prereqs: ["sn.div", "mag.div"],
      ccss: ["8.EE.A.4"],
      targetMs: 12e3
    },
    {
      id: "co.compare",
      family: "combo",
      group: "Which is bigger",
      name: "Which is bigger",
      ask: "type the larger, any form",
      prereqs: ["sn.words", "sn.digits"],
      ccss: ["8.EE.A.3"],
      targetMs: 8e3
    },
    {
      id: "co.double",
      family: "combo",
      group: "Growth",
      name: "Years to double",
      ask: "years \xB7 within 1",
      prereqs: ["ar.divfacts"],
      ccss: ["F-LE"],
      targetMs: 7e3
    },
    {
      id: "co.growth",
      family: "combo",
      group: "Growth",
      name: "Compound growth",
      ask: "within 2%",
      prereqs: ["pct.chain", "co.double"],
      ccss: ["7.RP.A.3", "F-LE"],
      targetMs: 14e3
    },
    {
      id: "co.unitprice",
      family: "combo",
      group: "Unit price",
      name: "Unit price",
      ask: "per unit \xB7 within \xBD%",
      prereqs: ["ar.div1", "dec.ops"],
      ccss: ["6.RP.A.3b"],
      targetMs: 9e3
    },
    // ── Place value & powers of ten ────────────────────────────────────────
    {
      id: "pv.zeros",
      family: "place-value",
      name: "Count the zeros",
      ask: "power of ten",
      prereqs: [],
      ccss: ["5.NBT.A.2"],
      targetMs: 4e3
    },
    {
      id: "pv.word-exp",
      family: "place-value",
      name: "Word \u2192 power of ten",
      ask: "exponent",
      prereqs: [],
      ccss: ["4.NBT.A.2", "5.NBT.A.2"],
      targetMs: 3500
    },
    // ── Integer exponents ──────────────────────────────────────────────────
    {
      id: "exp.add",
      family: "exponents",
      name: "Add exponents",
      ask: "exponent of the product",
      prereqs: [],
      ccss: ["8.EE.A.1"],
      targetMs: 4e3
    },
    {
      id: "exp.sub",
      family: "exponents",
      name: "Subtract exponents",
      ask: "exponent of the quotient",
      prereqs: [],
      ccss: ["8.EE.A.1"],
      targetMs: 4e3
    },
    {
      id: "coef.mul",
      family: "exponents",
      name: "Coefficient facts",
      ask: "product",
      prereqs: [],
      ccss: ["3.OA.C.7"],
      targetMs: 3e3
    },
    // ── Scientific notation ───────────────────────────────────────────────
    {
      id: "sn.digits",
      family: "scientific",
      name: "Digits \u2192 scientific",
      ask: "as a \xD7 10^b",
      prereqs: ["pv.zeros"],
      ccss: ["8.EE.A.3"],
      targetMs: 6e3
    },
    {
      id: "sn.words",
      family: "scientific",
      name: "Words \u2192 scientific",
      ask: "as a \xD7 10^b",
      prereqs: ["pv.word-exp", "sn.digits"],
      ccss: ["8.EE.A.3"],
      targetMs: 6e3
    },
    {
      id: "sn.norm",
      family: "scientific",
      name: "Renormalize",
      ask: "as a \xD7 10^b with 1 \u2264 a < 10",
      prereqs: ["sn.digits", "exp.add"],
      ccss: ["8.EE.A.4"],
      targetMs: 7e3
    },
    {
      id: "sn.mul",
      family: "operations",
      name: "Multiply in scientific",
      ask: "as a \xD7 10^b",
      prereqs: ["coef.mul", "exp.add", "sn.norm"],
      ccss: ["8.EE.A.4"],
      targetMs: 1e4
    },
    {
      id: "sn.div",
      family: "operations",
      name: "Divide in scientific",
      ask: "as a \xD7 10^b",
      prereqs: ["exp.sub", "sn.norm"],
      ccss: ["8.EE.A.4"],
      targetMs: 1e4
    },
    // ── Magnitude estimation (the payoff) ─────────────────────────────────
    {
      id: "mag.mul",
      family: "magnitude",
      name: "Magnitude of a product",
      ask: "roughly, e-notation",
      prereqs: ["sn.words", "sn.mul"],
      ccss: ["8.EE.A.3", "8.EE.A.4"],
      targetMs: 14e3
    },
    {
      id: "mag.div",
      family: "magnitude",
      name: "Magnitude of a quotient",
      ask: "roughly, e-notation",
      prereqs: ["sn.div"],
      ccss: ["8.EE.A.3", "8.EE.A.4"],
      targetMs: 14e3
    },
    // ── Percents ──────────────────────────────────────────────────────────
    {
      id: "pct.anchor",
      family: "percents",
      name: "10% and 1% anchors",
      ask: "value",
      prereqs: [],
      ccss: ["6.RP.A.3c"],
      targetMs: 6e3
    },
    {
      id: "pct.compose",
      family: "percents",
      name: "Compose percents",
      ask: "value",
      prereqs: ["pct.anchor"],
      ccss: ["6.RP.A.3c", "7.EE.B.3"],
      targetMs: 1e4
    },
    {
      id: "pct.apply",
      family: "percents",
      group: "Apply a change",
      name: "Apply a change",
      ask: "new amount",
      prereqs: ["pct.compose"],
      ccss: ["7.RP.A.3"],
      targetMs: 9e3
    },
    {
      id: "pct.find",
      family: "percents",
      group: "Find the change",
      name: "Find the change",
      ask: "% change",
      prereqs: ["pct.compose", "fr.common"],
      ccss: ["7.RP.A.3"],
      targetMs: 9e3
    },
    {
      id: "pct.what",
      family: "percents",
      group: "What percent",
      name: "What percent",
      ask: "as a percent",
      prereqs: ["fr.common"],
      ccss: ["6.RP.A.3c"],
      targetMs: 7e3
    },
    {
      id: "pct.reverse",
      family: "percents",
      group: "Reverse percent",
      name: "Reverse percent",
      ask: "the whole",
      prereqs: ["pct.anchor", "pct.what"],
      ccss: ["7.RP.A.3"],
      targetMs: 1e4
    },
    {
      id: "pct.chain",
      family: "percents",
      group: "Chained changes",
      name: "Chained changes",
      ask: "final amount",
      prereqs: ["pct.apply"],
      ccss: ["7.RP.A.3"],
      targetMs: 14e3
    }
  ]);
  var SKILL_BY_ID = Object.fromEntries(
    SKILLS.map((s) => [s.id, s])
  );
  var FAMILY_LABEL = {
    arithmetic: "Arithmetic",
    "place-value": "Powers of ten",
    exponents: "Exponent arithmetic",
    scientific: "Scientific notation",
    operations: "Operating in scientific notation",
    magnitude: "Magnitude estimation",
    combo: "Combinations",
    fractions: "Fractions",
    decimals: "Decimals & scaling",
    percents: "Percents"
  };
  var ACTIVE_SKILLS = SKILLS.filter((s) => !s.retired);
  var LEGACY_SKILL = { "ar.sq": "ar.sq12", "ar.cube": "ar.cube10" };

  // src/drill/belief.ts
  var DAMP = 0.6;
  var POS = 0.5;
  var SLOW = 0.2;
  var NEG = 0.5;
  var PROBE_SHARE_EARLY = 0.15;
  var PROBE_SHARE_LATE = 0.05;
  var PROBES_EARLY = 60;
  var logistic = (x) => 1 / (1 + Math.exp(-x));
  var parents = new Map(SKILLS.map((s) => [s.id, s.prereqs]));
  var children = new Map(SKILLS.map((s) => [s.id, []]));
  for (const s of SKILLS) for (const p of s.prereqs) children.get(p).push(s.id);
  function reach(id, dir) {
    const out = /* @__PURE__ */ new Map();
    const q = [[id, 0]];
    while (q.length) {
      const [cur, d] = q.shift();
      for (const n of (dir === "up" ? parents : children).get(cur) ?? []) {
        if (!out.has(n) || out.get(n) > d + 1) {
          out.set(n, d + 1);
          q.push([n, d + 1]);
        }
      }
    }
    return out;
  }
  var ancestors = (id) => reach(id, "up");
  var descendants = (id) => reach(id, "down");
  function frontier(obs) {
    let f2 = 3;
    for (const s of SKILLS) {
      const o = obs(s.id);
      if (o.attempts >= 3 && o.mastery >= 0.7) f2 = Math.max(f2, s.level);
    }
    return f2;
  }
  function priorBelief(id, obs, front) {
    const o = obs(id);
    if (o.attempts >= 3) return o.mastery >= 0.7 ? 0.9 : o.mastery >= 0.4 ? 0.6 : 0.3;
    if (o.attempts > 0) return 0.5 + 0.3 * (o.mastery - 0.5);
    return logistic(1.2 - 0.7 * (SKILL_BY_ID[id].level - front));
  }
  function propagate(beliefs, get, id, ev) {
    const out = { ...beliefs };
    const bump = (n, d) => {
      const b = out[n] ?? get(n);
      const k = DAMP ** d;
      out[n] = ev === "neg" ? b * (1 - NEG * k) : b + (ev === "pos" ? POS : SLOW) * k * (1 - b);
    };
    bump(id, 0);
    if (ev === "neg") for (const [n, d] of descendants(id)) bump(n, d);
    else for (const [n, d] of ancestors(id)) bump(n, d);
    return out;
  }
  var evidenceOf = (correct, score) => !correct ? "neg" : score >= 0.6 ? "pos" : "slow";
  function pickProbe(get, exclude) {
    const cands = SKILLS.filter((s) => s.id !== exclude && !s.retired).map((s) => {
      const b = get(s.id);
      const u = 1 - 2 * Math.abs(b - 0.5);
      const r = ancestors(s.id).size + descendants(s.id).size;
      return { id: s.id, w: u > 0.2 ? u * (1 + r / 10) : 0 };
    }).filter((c) => c.w > 0);
    if (!cands.length) return null;
    const total = cands.reduce((a, c) => a + c.w, 0);
    let x = rand() * total;
    for (const c of cands) {
      x -= c.w;
      if (x <= 0) return c.id;
    }
    return cands[cands.length - 1].id;
  }

  // src/drill/engine.ts
  var TARGET = 0.85;
  var CEILING = 0.95;
  var TYPING_MS_PER_CHAR = 350;
  var OUTLIER_FACTOR = 3;
  var PROBE_TARGET = 0.6;
  var PROVISIONAL_N = 10;
  var logit = (p) => Math.log(p / (1 - p));
  var ALPHA = 0.25;
  var UNLOCK = 0.7;
  var MIN_ATTEMPTS = 5;
  var K_ITEM = 0.05;
  var MAINTENANCE = 0.1;
  var AUTOMATIC_STREAK = 5;
  var CANDIDATES_PER_LEVEL = 4;
  var ITEM_CAP = 3e3;
  var freshSkill = () => ({ attempts: 0, correct: 0, acc: 0.5, speed: 0, streak: 0, lastSeen: 0 });
  var logistic2 = (x) => 1 / (1 + Math.exp(-x));
  function emptyState() {
    return { v: 4, skills: Object.fromEntries(SKILLS.map((s) => [s.id, freshSkill()])), ratings: {}, items: {}, beliefs: {}, probes: 0 };
  }
  function migrateSkills(sk) {
    const out = { ...sk };
    for (const [oldId, newId] of Object.entries(LEGACY_SKILL)) {
      if (out[oldId] && !out[newId]?.attempts) out[newId] = out[oldId];
      delete out[oldId];
    }
    return out;
  }
  function normalize(raw) {
    const base = emptyState();
    if (!raw || typeof raw !== "object") return base;
    const r = raw;
    if ((r.v === 4 || r.v === 3) && r.skills) {
      const st = r;
      return { v: 4, skills: { ...base.skills, ...migrateSkills(st.skills) }, ratings: st.ratings ?? {}, items: st.items ?? {}, beliefs: st.beliefs ?? {}, probes: st.probes ?? 0 };
    }
    if (r.v === 2 && r.skills) {
      const st = r;
      return { v: 4, skills: { ...base.skills, ...migrateSkills(st.skills) }, ratings: {}, items: {}, beliefs: {}, probes: 0 };
    }
    const v1 = migrateSkills(r);
    for (const s of SKILLS) if (v1[s.id] && typeof v1[s.id] === "object") base.skills[s.id] = { ...freshSkill(), ...v1[s.id] };
    return base;
  }
  function mastery(id, s) {
    if (s.attempts === 0) return 0;
    const target = SKILL_BY_ID[id].targetMs;
    const speedFactor = s.speed === 0 ? 1 : Math.min(1, target / s.speed) ** 0.5;
    return Math.max(0, Math.min(1, s.acc * (0.6 + 0.4 * speedFactor)));
  }
  var obsOf = (state) => (id) => ({ attempts: state.skills[id].attempts, mastery: mastery(id, state.skills[id]) });
  var frontierOf = (state) => frontier(obsOf(state));
  function beliefOf(state, id) {
    const b = state.beliefs?.[id];
    return b !== void 0 ? b : priorBelief(id, obsOf(state), frontierOf(state));
  }
  function isUnlocked(id, state) {
    return SKILL_BY_ID[id].prereqs.every((p) => {
      const ps = state.skills[p];
      return ps.attempts >= MIN_ATTEMPTS && mastery(p, ps) >= UNLOCK;
    });
  }
  function nextSkill(state, lastId, pool, now = Date.now()) {
    const get = (id) => beliefOf(state, id);
    if (!pool) {
      const share = (state.probes ?? 0) < PROBES_EARLY ? PROBE_SHARE_EARLY : PROBE_SHARE_LATE;
      if (rand() < share) {
        const p = pickProbe(get, lastId);
        if (p) return { id: p, probe: true };
      }
    }
    const eligible = pool ? SKILLS.filter((s) => pool.includes(s.id) && !s.retired) : SKILLS.filter((s) => {
      if (s.retired) return false;
      const b = get(s.id);
      if (s.tier === "onramp") return b < 0.6;
      if (b < 0.2 && s.prereqs.some((p) => get(p) < 0.5)) return false;
      return isUnlocked(s.id, state) || b >= 0.5;
    });
    const candidates2 = eligible.length > 1 ? eligible.filter((s) => s.id !== lastId) : eligible;
    const weighted = candidates2.map((s) => {
      const st = state.skills[s.id];
      const m = mastery(s.id, st);
      const novelty = st.attempts === 0 ? 0.6 : 0;
      const staleness = st.lastSeen === 0 ? 0 : Math.min(1, (now - st.lastSeen) / (6 * 36e5));
      const b = get(s.id);
      const zone = pool ? 1 : b >= 0.4 && b <= 0.8 ? 1.5 : b > 0.95 ? 0.5 : 1;
      return { id: s.id, w: (0.15 + 1.6 * (1 - m) + novelty + 0.5 * staleness) * zone };
    });
    if (!weighted.length) return { id: SKILLS[0].id, probe: false };
    const total = weighted.reduce((a, b) => a + b.w, 0);
    let r = rand() * total;
    for (const { id, w } of weighted) {
      r -= w;
      if (r <= 0) return { id, probe: false };
    }
    return { id: weighted[weighted.length - 1].id, probe: false };
  }
  var ratingOf = (state, fam) => state.ratings[fam] ?? { theta: 0, n: 0 };
  var betaOf = (state, item) => item.prior + (state.items[item.key]?.delta ?? 0);
  var expectedScore = (state, item) => logistic2(ratingOf(state, SKILL_BY_ID[item.skillId].family).theta - betaOf(state, item));
  function isAutomatic(state, item) {
    const m = state.items[item.key];
    if (!m) return false;
    return m.streak >= AUTOMATIC_STREAK && m.lastRt > 0 && m.lastRt <= 0.6 * budgetFor(item);
  }
  function budgetFor(item) {
    return SKILL_BY_ID[item.skillId].targetMs + TYPING_MS_PER_CHAR * typedLength(item);
  }
  function isOutlier(item, correct, latencyMs) {
    const b = budgetFor(item);
    return correct && latencyMs > Math.max(OUTLIER_FACTOR * b, b + 8e3);
  }
  function scoreOf(item, correct, latencyMs) {
    if (!correct) return 0;
    return Math.max(0, Math.min(1, 1 - 0.5 * (latencyMs / budgetFor(item))));
  }
  function pickItem(state, skillId) {
    const fam = SKILL_BY_ID[skillId].family;
    const rating = ratingOf(state, fam);
    const target = rating.theta - logit(rating.n < PROVISIONAL_N ? PROBE_TARGET : TARGET);
    const all = [];
    for (const L of [1, 2, 3]) for (let i = 0; i < CANDIDATES_PER_LEVEL; i++) all.push(generateItem(skillId, L));
    const maintenance = rand() < MAINTENANCE;
    const informative = all.filter((it) => expectedScore(state, it) < CEILING);
    let cands = (informative.length ? informative : all).filter((it) => maintenance || !isAutomatic(state, it));
    if (cands.length === 0) cands = informative.length ? informative : all;
    if (maintenance) {
      const easier = cands.filter((it) => betaOf(state, it) < target);
      if (easier.length) cands = easier;
    }
    const ws = cands.map((it) => Math.exp(-Math.abs(betaOf(state, it) - target) / 0.4));
    const total = ws.reduce((a, b) => a + b, 0);
    let r = rand() * total;
    for (let i = 0; i < cands.length; i++) {
      r -= ws[i];
      if (r <= 0) return cands[i];
    }
    return cands[cands.length - 1];
  }
  function record(state, item, correct, latencyMs, probe = false, now = Date.now()) {
    const id = item.skillId;
    const fam = SKILL_BY_ID[id].family;
    if (isOutlier(item, correct, latencyMs)) {
      const r = ratingOf(state, fam);
      const b = betaOf(state, item);
      return { state, score: 0, expected: logistic2(r.theta - b), theta: r.theta, beta: b, ignored: true };
    }
    const s = { ...state.skills[id] };
    s.attempts += 1;
    if (correct) s.correct += 1;
    s.acc = s.acc + ALPHA * ((correct ? 1 : 0) - s.acc);
    s.speed = s.speed === 0 ? latencyMs : s.speed + ALPHA * (latencyMs - s.speed);
    s.streak = correct ? s.streak + 1 : 0;
    s.lastSeen = now;
    const rating = ratingOf(state, fam);
    const beta = betaOf(state, item);
    const expected = logistic2(rating.theta - beta);
    const score = scoreOf(item, correct, latencyMs);
    const kUser = rating.n < PROVISIONAL_N ? 0.6 : rating.n < 40 ? 0.25 : 0.12;
    const theta = rating.theta + kUser * (score - expected);
    const mem = state.items[item.key] ?? { delta: 0, n: 0, streak: 0, lastRt: 0, lastSeen: 0 };
    const fast = correct && latencyMs <= 0.6 * budgetFor(item);
    const items = {
      ...state.items,
      [item.key]: { delta: mem.delta - K_ITEM * (score - expected), n: mem.n + 1, streak: fast ? mem.streak + 1 : 0, lastRt: latencyMs, lastSeen: now }
    };
    const keys = Object.keys(items);
    if (keys.length > ITEM_CAP) for (const k of keys.sort((a, b) => items[a].lastSeen - items[b].lastSeen).slice(0, keys.length - ITEM_CAP)) delete items[k];
    const beliefs = propagate(state.beliefs ?? {}, (n) => beliefOf(state, n), id, evidenceOf(correct, score));
    return {
      state: { ...state, skills: { ...state.skills, [id]: s }, ratings: { ...state.ratings, [fam]: { theta, n: rating.n + 1 } }, items, beliefs, probes: (state.probes ?? 0) + (probe ? 1 : 0) },
      score,
      expected,
      theta: rating.theta,
      beta,
      ignored: false
    };
  }

  // src/drill/percentSteps.ts
  var SCALE = { 3: "thousand", 6: "million", 9: "billion", 12: "trillion", 15: "quadrillion" };
  var trim = (v, places = 2) => String(Math.round(v * 10 ** places) / 10 ** places);
  var say = (v) => {
    if (v < 1e6) return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
    const e = Math.floor(Math.log10(v));
    const sc = Math.min(15, Math.floor(e / 3) * 3);
    return `${trim(v / 10 ** sc, 2)} ${SCALE[sc]}`;
  };
  function plan(p) {
    if (p >= 100) return [{ kind: "whole", n: 1, sign: 1 }, ...p > 100 ? plan(p - 100) : []];
    if (p === 50) return [{ kind: "half", n: 5, sign: 1 }];
    if (p === 25) return [{ kind: "quarter", n: 2.5, sign: 1 }];
    if (p === 75) return [{ kind: "half", n: 5, sign: 1 }, { kind: "quarter", n: 2.5, sign: 1 }];
    const tens = Math.floor(p / 10), ones = p % 10;
    const a = [];
    if (tens) a.push({ kind: "tenths", n: tens, sign: 1 });
    if (ones >= 5) a.push({ kind: "five", n: 0.5, sign: 1 });
    if (ones % 5) a.push({ kind: "ones", n: ones % 5, sign: 1 });
    if (ones >= 8) {
      const b = [{ kind: "tenths", n: tens + 1, sign: 1 }, { kind: "ones", n: 10 - ones, sign: -1 }];
      if (b.length <= a.length) return b;
    }
    return a;
  }
  function percentSentences(key3) {
    let m;
    const build = (p, base) => {
      const ps = plan(p);
      const T = base / 10, P = p / 100 * base;
      if (ps.length === 1 && ps[0].kind === "half") return `Half of ${say(base)} is ${say(P)}.`;
      if (ps.length === 1 && ps[0].kind === "quarter") return `A quarter of ${say(base)} is ${say(P)}.`;
      if (ps.length === 1 && ps[0].kind === "tenths" && ps[0].n === 1) return `10% of ${say(base)} is ${say(T)}.`;
      if (ps.length === 1 && ps[0].kind === "tenths") return `10% of ${say(base)} is ${say(T)}, so ${p}% is ${say(P)}.`;
      if (ps.length === 1 && ps[0].kind === "five") return `10% of ${say(base)} is ${say(T)}; 5% is half: ${say(P)}.`;
      if (ps.length === 1 && ps[0].kind === "ones") return `1% of ${say(base)} is ${say(base / 100)}${ps[0].n > 1 ? `, so ${p}% is ${say(P)}` : ""}.`;
      if (ps.length === 2 && ps[1].kind === "ones" && ps[1].sign === -1) return `${ps[0].n * 10}% of ${say(base)} is ${say(ps[0].n * T)}; take off ${ps[1].n}%: ${say(P)}.`;
      if (ps[0].kind === "half") return `Half is ${say(base / 2)}, a quarter is ${say(base / 4)}: ${say(P)}.`;
      if (ps[0].kind === "whole") return `All of it, then ${p - 100}% more: ${say(P)}.`;
      return `10% of ${say(base)} is ${say(T)}; ${p}% is ${say(P)}.`;
    };
    if (m = key3.match(/^pctap:(up|down)(\d+)%(\d+)$/)) {
      const p = +m[2], base = +m[3], down = m[1] === "down";
      const P = p / 100 * base;
      return [build(p, base), down ? `Take it off: ${say(base - P)}.` : `Add it on: ${say(base + P)}.`];
    }
    if (m = key3.match(/^(?:pctch|ccb):(up|down)(\d+),(up|down)(\d+)%([\d.]+)(?:e(\d+))?$/)) {
      const base = +m[5] * 10 ** +(m[6] ?? 0);
      const p1 = +m[2], p2 = +m[4], d1 = m[1] === "down", d2 = m[3] === "down";
      const y1 = base * (1 + (d1 ? -p1 : p1) / 100), y2 = y1 * (1 + (d2 ? -p2 : p2) / 100);
      return [`${build(p1, base).replace(/\.$/, "")}: ${d1 ? "down" : "up"} to ${say(y1)}.`, `${build(p2, y1).replace(/\.$/, "")}: ${d2 ? "down" : "up"} to ${say(y2)}.`];
    }
    if (m = key3.match(/^cpb:(\d+)%([\d.]+)e(\d+)$/)) return [build(+m[1], +m[2] * 10 ** +m[3])];
    if (m = key3.match(/^cgr:(\d+)%x(\d+)y(\d+)$/)) {
      const r = +m[1], y = +m[2];
      let a = +m[3];
      const seq = [say(a)];
      for (let i = 0; i < y; i++) {
        a *= 1 + r / 100;
        seq.push(say(a));
      }
      return [`${r}% of ${seq[0]} is ${say(r / 100 * +m[3])}: ${seq[0]} \u2192 ${seq[1]}.`, `Each year again: ${seq.slice(1).join(" \u2192 ")}.`];
    }
    return null;
  }

  // src/drill/sentences.ts
  var WORDS = ["", "", "twos", "threes", "fours", "fives", "sixes", "sevens", "eights", "nines", "tens", "elevens", "twelves"];
  var times = (n) => WORDS[n] ?? `${n}s`;
  var f = (n) => (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
  var cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  var dec = (v, places = 4) => String(Math.round(v * 10 ** places) / 10 ** places);
  var pct = (v) => `${dec(v, 1)}%`;
  var SCALE2 = { 3: "thousand", 6: "million", 9: "billion", 12: "trillion", 15: "quadrillion" };
  var PLACE = ["", "tenths", "hundredths", "thousandths", "ten-thousandths"];
  var say2 = (v) => {
    if (v < 1e3) return dec(v, 2);
    const e = Math.floor(Math.log10(v));
    const sc = Math.min(15, Math.floor(e / 3) * 3);
    return `${dec(v / 10 ** sc, 2)} ${SCALE2[sc]}`;
  };
  var gcd3 = (a, b) => b ? gcd3(b, a % b) : a;
  var norm = (c, e) => {
    let cc = c, ee = e;
    while (cc >= 10) {
      cc /= 10;
      ee++;
    }
    while (cc > 0 && cc < 1) {
      cc *= 10;
      ee--;
    }
    return [Math.round(cc * 100) / 100, ee];
  };
  var prod = (a, b) => b <= 12 ? `${a} ${times(b)}` : a <= 12 ? `${b} ${times(a)}` : `${a} \xD7 ${b}`;
  function sentencesFor(item) {
    const k = item.key;
    const ps = percentSentences(k);
    if (ps) return ps;
    let m;
    const id = item.skillId;
    if (m = k.match(/^mul:(\d+)x(\d+)$/)) {
      const lo = +m[1], hi = +m[2];
      switch (id) {
        case "ar.mul12":
        case "coef.mul":
          return [`${prod(hi, lo)} is ${f(lo * hi)}.`];
        case "ar.mul20":
          return lo > 10 ? [`${hi} tens is ${f(hi * 10)}.`, `${hi} ${times(lo - 10)} more is ${f(hi * (lo - 10))}.`] : [`${prod(hi, lo)} is ${f(lo * hi)}.`];
        case "ar.mul25":
          return [`20 ${lo <= 12 ? times(lo) : `\xD7 ${lo}`} is ${f(20 * lo)}.`, `${lo <= 12 ? `${hi - 20} more ${times(lo)}` : `${hi - 20} \xD7 ${lo} more`} is ${f((hi - 20) * lo)}.`];
        case "ar.split": {
          const tens = Math.floor(hi / 10) * 10, ones = hi % 10;
          return [`${tens} ${times(lo)} is ${f(tens * lo)}.`, ...ones ? [`${ones} more ${times(lo)} is ${f(ones * lo)}.`] : []];
        }
        case "ar.short5": {
          const mm = [5, 25, 50].includes(lo) ? lo : hi, a = mm === lo ? hi : lo;
          return mm === 5 ? [`Half of ${a} is ${f(a / 2)}.`, `Ten times that: ${f(a * 5)}.`] : mm === 50 ? [`Half of ${a} is ${f(a / 2)}.`, `A hundred times that.`] : [`A quarter of ${a} is ${f(a / 4)}.`, `A hundred times that.`];
        }
        case "ar.short11": {
          const mm = lo === 11 || lo === 101 ? lo : hi, a = mm === lo ? hi : lo;
          return mm === 11 ? [`${a} tens is ${f(a * 10)}.`, `One more ${a} makes ${f(a * 11)}.`] : [`${a} hundreds is ${f(a * 100)}.`, `One more ${a} makes ${f(a * 101)}.`];
        }
        case "ar.double": {
          const a = lo % 2 === 0 ? lo : hi, b = a === lo ? hi : lo;
          return [`Halve ${a}, double ${b}: ${a / 2} \xD7 ${b * 2}.`, a / 2 % 2 === 0 ? `Again: ${a / 4} \xD7 ${b * 4} is ${f(a * b)}.` : `${a / 2} \xD7 ${b * 2} is ${f(a * b)}.`];
        }
        case "ar.near100": {
          const d = Math.abs(100 - hi);
          return [`${lo} hundreds is ${f(100 * lo)}.`, d === 1 ? `${hi < 100 ? "Take away one" : "Add one more"} ${lo}.` : `${hi < 100 ? "Take away" : "Add"} ${lo} ${times(d)}: ${f(lo * d)}.`];
        }
      }
    }
    if (m = k.match(/^add:(\d+)\+(\d+)$/)) {
      const small = +m[1], big = +m[2], round = small - small % 10, ones = small % 10;
      return round && ones ? [`${f(big)} + ${round} is ${f(big + round)}.`, `${ones} more is ${f(big + small)}.`] : [`${f(big)} + ${small} is ${f(big + small)}.`];
    }
    if (m = k.match(/^sub:(\d+)-(\d+)$/)) {
      const a = +m[1], b = +m[2], round = b - b % 10, ones = b % 10;
      return round && ones ? [`${f(a)} \u2212 ${round} is ${f(a - round)}.`, `Take ${ones} more: ${f(a - b)}.`] : [`${f(a)} \u2212 ${b} is ${f(a - b)}.`];
    }
    if (m = k.match(/^sq:(\d+)$/)) {
      const n = +m[1];
      return n <= 12 ? [`${n} ${times(n)} is ${n * n}.`] : [`${n}\xB2 is (${n - 10} + 10)\xB2.`, `${(n - 10) ** 2} + ${20 * (n - 10)} + 100 is ${n * n}.`];
    }
    if (m = k.match(/^cube:(\d+)$/)) {
      const n = +m[1], sq = n * n;
      const tens = Math.floor(sq / 10) * 10, ones = sq % 10;
      return n <= 10 ? [`${n} squared is ${sq}.`, `${sq} \xD7 ${n} is ${f(n ** 3)}.`] : [`${n} squared is ${sq}.`, `${sq} \xD7 ${n}: ${tens} \xD7 ${n} is ${f(tens * n)}, ${ones} \xD7 ${n} is ${ones * n} \u2014 ${f(n ** 3)}.`];
    }
    if (m = k.match(/^div:(\d+)\/(\d+)$/)) {
      const n = +m[1], d = +m[2], q = n / d;
      if (id === "ar.divfacts") return [`${prod(d, q)} is ${n}, so ${n} \xF7 ${d} is ${q}.`];
      if (d === 2) return [`Half of ${n} is ${q}.`];
      if (d === 4) return [`Half of ${n} is ${n / 2}.`, `Half again: ${q}.`];
      if (d === 8) return [`Half of ${n} is ${n / 2}, half again is ${n / 4}.`, `Half once more: ${q}.`];
      if (d === 5) return [`Dividing by 5 is doubling, then \xF7 10.`, `${n} \xD7 2 is ${2 * n}; \xF7 10 is ${q}.`];
      const tens = Math.floor(q / 10) * 10, ones = q % 10;
      return [`${d} \xD7 ${tens} is ${f(d * tens)}, leaving ${f(n - d * tens)}.`, `${f(n - d * tens)} is ${d} \xD7 ${ones}, so ${tens} + ${ones} = ${q}.`];
    }
    if (m = k.match(/^rem:(\d+)%(\d+)$/)) {
      const n = +m[1], d = +m[2], r = n % d, sum = String(n).split("").reduce((a, c) => a + +c, 0);
      if (d === 3 || d === 9) return [`The digits add to ${sum}.`, `${sum} \xF7 ${d} leaves ${r}.`];
      if (d === 4) return [`Only the last two digits matter: ${n % 100}.`, `${n % 100} \xF7 4 leaves ${r}.`];
      if (d === 2 || d === 5 || d === 10) return [`Only the last digit matters: ${n % 10}.`, d === 10 ? `So the remainder is ${r}.` : `${n % 10} \xF7 ${d} leaves ${r}.`];
      if (d === 6) return [`Even, and the digits add to ${sum}.`, `${sum} \xF7 3 leaves ${sum % 3}, so \xF7 6 leaves ${r}.`];
      const q = Math.floor(n / d);
      return [`${d} \xD7 ${q} is ${f(d * q)}.`, `${f(n)} \u2212 ${f(d * q)} leaves ${r}.`];
    }
    if (m = k.match(/^pcta:(\d+)%(\d+)$/)) {
      const p = +m[1], base = +m[2];
      if (p === 10) return [`10% of ${f(base)} is ${f(base / 10)}.`];
      if (p === 1) return [`1% of ${f(base)} is ${f(base / 100)}.`];
      if (p === 50) return [`Half of ${f(base)} is ${f(base / 2)}.`];
      return [`10% of ${f(base)} is ${f(base / 10)}.`, `Half of that.`];
    }
    if (m = k.match(/^pctc:(\d+)%(\d+)$/)) {
      const p = +m[1], base = +m[2], tens = Math.floor(p / 10) * 10, ones = p - tens;
      return ones ? [`${tens}% of ${f(base)} is ${f(tens / 100 * base)}.`, `${ones}% is ${f(ones / 100 * base)} more.`] : [`10% of ${f(base)} is ${f(base / 10)}.`, `${p / 10} of those.`];
    }
    if (m = k.match(/^pctap:(up|down)(\d+)%(\d+)$/)) {
      const p = +m[2], base = +m[3];
      return [`${p}% of ${f(base)} is ${f(p / 100 * base)}.`, m[1] === "down" ? "Take it off." : "Add it on."];
    }
    if (m = k.match(/^pctf:(up|down)(\d+)%(\d+)$/)) {
      const p = +m[2], base = +m[3], change = p / 100 * base;
      return [`The change is ${f(change)}.`, `${f(change)} \xF7 ${f(base)} is ${p}%.`];
    }
    if (m = k.match(/^pctw:(\d+)of(\d+)$/)) {
      const part = +m[1], whole = +m[2];
      return [`1% of ${f(whole)} is ${f(whole / 100)}.`, `${f(part)} \xF7 ${f(whole / 100)} is ${f(100 * part / whole)}%.`];
    }
    if (m = k.match(/^pctr:(off|is)(\d+)%(\d+)$/)) {
      const p = +m[2], whole = +m[3];
      if (m[1] === "off") {
        const given2 = whole * (1 - p / 100);
        return [`${f(given2)} is ${100 - p}% of the original.`, `${f(given2)} \xF7 ${(100 - p) / 100} is ${f(whole)}.`];
      }
      const given = whole * p / 100;
      return [`${f(given)} is ${p}%, so 1% is ${f(given / p)}.`, `A hundred of those: ${f(whole)}.`];
    }
    if (m = k.match(/^pctch:(up|down)(\d+),(up|down)(\d+)%(\d+)$/)) {
      const d1 = m[1] === "down", p1 = +m[2], d2 = m[3] === "down", p2 = +m[4], base = +m[5];
      const f1 = 1 + (d1 ? -p1 : p1) / 100, f2 = 1 + (d2 ? -p2 : p2) / 100;
      return [`${d1 ? "Down" : "Up"} ${p1}% is \xD7 ${f1.toFixed(2)}: ${f(base * f1)}.`, `${d2 ? "Down" : "Up"} ${p2}% is \xD7 ${f2.toFixed(2)}: ${f(base * f1 * f2)}.`];
    }
    if (m = k.match(/^fr:(\d+)\/(\d+)$/)) {
      const a = +m[1], b = +m[2];
      return a === 1 ? [`100 \xF7 ${b} is ${dec(100 / b, 1)}.`] : [`1/${b} is ${pct(100 / b)}.`, `${a} of them: ${pct(100 * a / b)}.`];
    }
    if (m = k.match(/^simp:(\d+)\/(\d+)$/)) {
      const a = +m[1], b = +m[2], g = gcd3(a, b);
      return [`${a} and ${b} both divide by ${g}.`, `${a / g} over ${b / g}.`];
    }
    if (m = k.match(/^cmp:(\d+)\/(\d+)v(\d+)\/(\d+)$/)) {
      const [a, b, c, d] = [+m[1], +m[2], +m[3], +m[4]];
      return [`${a}/${b} is about ${dec(a / b, 2)}.`, `${c}/${d} is about ${dec(c / d, 2)}.`];
    }
    if (m = k.match(/^frof:(\d+)\/(\d+)x(\d+)$/)) {
      const a = +m[1], b = +m[2], n = +m[3];
      return a === 1 ? [`${f(n)} \xF7 ${b} is ${f(n / b)}.`] : [`1/${b} of ${f(n)} is ${f(n / b)}.`, `${a} of them: ${f(a * n / b)}.`];
    }
    if (m = k.match(/^fradd:(\d+)\/(\d+)([+-])(\d+)\/(\d+)$/)) {
      const [a, b, c, d] = [+m[1], +m[2], +m[4], +m[5]];
      const L = b * d / gcd3(b, d);
      const x = a * L / b, y = c * L / d;
      return [`In ${L}ths: ${x}/${L} ${m[3] === "-" ? "\u2212" : "+"} ${y}/${L}.`, `${m[3] === "-" ? x - y : x + y}/${L}${gcd3(m[3] === "-" ? x - y : x + y, L) > 1 ? ", then simplify" : ""}.`];
    }
    if (m = k.match(/^f2d:(\d+)\/(\d+)$/)) {
      const a = +m[1], b = +m[2];
      return a === 1 ? [`1 \xF7 ${b} is ${dec(1 / b)}.`] : [`1/${b} is ${dec(1 / b)}.`, `${a} of them: ${dec(a / b)}.`];
    }
    if (m = k.match(/^d2f:(\d+)\/(\d+)$/)) {
      const a = +m[1], b = +m[2];
      if (b % 3 === 0) return [`A repeating decimal: think ${b}ths.`, `${dec(a / b, 3)}\u2026 is ${a}/${b}.`];
      const v = a / b, places = (String(v).split(".")[1] ?? "").length;
      const num = Math.round(v * 10 ** places), den = 10 ** places;
      return [`${v} is ${num} ${PLACE[places] ?? `parts in ${f(den)}`}.`, `${num}/${f(den)} divides by ${gcd3(num, den)}.`];
    }
    if (m = k.match(/^scale:([\d.]+)([x/])(\d+)$/)) {
      const n = Math.log10(+m[3]);
      return [`${m[2] === "x" ? "\xD7" : "\xF7"} ${f(+m[3])} moves the point ${n} place${n > 1 ? "s" : ""} ${m[2] === "x" ? "right" : "left"}.`];
    }
    if (m = k.match(/^d2p:([\d.]+)$/)) {
      const v = +m[1];
      return [`Percent is hundredths.`, `${v} is ${dec(v * 100, 2)} hundredths.`];
    }
    if (m = k.match(/^p2d:([\d.]+)$/)) {
      const v = +m[1];
      return [`${v}% is ${v} hundredths.`, `${v} \xF7 100 is ${dec(v / 100, 4)}.`];
    }
    if (m = k.match(/^round:([\d.]+)@(\d)$/)) {
      const n = +m[1], kind = +m[2];
      if (kind <= 2) {
        const unit = [10, 100, 1e3][kind];
        const d2 = Math.floor(n % unit / (unit / 10));
        return [`The next digit is ${d2}.`, d2 >= 5 ? `5 or more: round up to ${f(Math.ceil(n / unit) * unit)}.` : `Under 5: round down to ${f(Math.floor(n / unit) * unit)}.`];
      }
      const dp = kind === 3 ? 1 : 2;
      const d = +(String(n).split(".")[1]?.[dp] ?? "0");
      const ans = Math.round(n * 10 ** dp) / 10 ** dp;
      return [`The next digit is ${d}.`, d >= 5 ? `5 or more: round up to ${ans}.` : `Under 5: round down to ${ans}.`];
    }
    if (m = k.match(/^dop:([\d.]+)([+x-])([\d.]+)$/)) {
      const x = +m[1], y = +m[3];
      if (m[2] === "x") {
        const p2 = (String(x).split(".")[1] ?? "").length;
        return [`${Math.round(x * 10 ** p2)} \xD7 ${y} is ${Math.round(x * 10 ** p2) * y}.`, `Put the point back ${p2} place${p2 > 1 ? "s" : ""}.`];
      }
      const p = Math.max((String(x).split(".")[1] ?? "").length, (String(y).split(".")[1] ?? "").length);
      return [`Line up the points: ${x.toFixed(p)} ${m[2] === "+" ? "+" : "\u2212"} ${y.toFixed(p)}.`];
    }
    if (m = k.match(/^zeros:(\d+)$/)) return [`Count the zeros: ${m[1]}.`];
    if (m = k.match(/^wexp:(.+)$/)) {
      const ws = m[1].split(" ");
      const scale = ws[ws.length - 1];
      const e = { thousand: 3, million: 6, billion: 9, trillion: 12 }[scale] ?? 0;
      const pre = ws.slice(0, -1).join(" ");
      const pe = { one: 0, ten: 1, hundred: 2, "one hundred": 2 }[pre] ?? 0;
      return pe ? [`A ${scale} is 10^${e}.`, `${cap(pre)} of them: 10^${e} \xD7 10^${pe} is 10^${e + pe}.`] : [`A ${scale} is 10^${e}.`];
    }
    if (m = k.match(/^eadd:(\d+)\+(\d+)$/)) return [`Multiplying powers of ten adds the exponents.`, `${m[1]} + ${m[2]} is ${+m[1] + +m[2]}.`];
    if (m = k.match(/^esub:(\d+)-(\d+)$/)) return [`Dividing powers of ten subtracts the exponents.`, `${m[1]} \u2212 ${m[2]} is ${+m[1] - +m[2]}.`];
    if (m = k.match(/^snd:([\d.]+)e(\d+)$/)) return [`The point goes after the first digit: ${m[1]}.`, `It moved ${m[2]} places, so \xD7 10^${m[2]}.`];
    if (m = k.match(/^snw:([\d.]+)e(\d+)$/)) {
      const c = +m[1], e = +m[2];
      const [cc, ee] = norm(c, e);
      return c >= 10 ? [`${SCALE2[e] ? cap(SCALE2[e]) : "That scale"} is 10^${e}.`, `${c} is ${cc} \xD7 10^${ee - e}, so ${cc} \xD7 10^${ee}.`] : [`${cap(SCALE2[e] ?? "the scale")} is 10^${e}.`, `${c} of them: ${c} \xD7 10^${e}.`];
    }
    if (m = k.match(/^snn:([\d.]+)e(\d+)$/)) {
      const c = +m[1], e = +m[2];
      const [cc, ee] = norm(c, e);
      const d = ee - e;
      return [`Move the point ${Math.abs(d)} place${Math.abs(d) > 1 ? "s" : ""} ${d > 0 ? "left" : "right"}: ${c} \u2192 ${cc}.`, `Each place ${d > 0 ? "adds" : "takes"} one: 10^${e} \u2192 10^${ee}.`];
    }
    if (m = k.match(/^snm:([\d.]+)e(\d+)\*([\d.]+)e(\d+)$/)) {
      const [a, n, b, mm] = [+m[1], +m[2], +m[3], +m[4]];
      const ab = Math.round(a * b * 100) / 100;
      const [cc, ee] = norm(ab, n + mm);
      return [`${a} \xD7 ${b} is ${ab}; ${n} + ${mm} is ${n + mm}.`, ...ab >= 10 ? [`${ab} \xD7 10^${n + mm} is ${cc} \xD7 10^${ee}.`] : []];
    }
    if (m = k.match(/^snv:([\d.]+)e(\d+)\/([\d.]+)e(\d+)$/)) {
      const [a, n, b, mm] = [+m[1], +m[2], +m[3], +m[4]];
      const q = Math.round(a / b * 100) / 100;
      const [cc, ee] = norm(q, n - mm);
      return [`${a} \xF7 ${b} is ${q}; ${n} \u2212 ${mm} is ${n - mm}.`, ...q >= 10 || q < 1 ? [`${q} \xD7 10^${n - mm} is ${cc} \xD7 10^${ee}.`] : []];
    }
    if (m = k.match(/^magm:([\d.]+)e(\d+)\*([\d.]+)e(\d+)$/)) {
      const [a, n, b, mm] = [+m[1], +m[2], +m[3], +m[4]];
      return [`${a} \xD7 ${b} is ${f(a * b)}.`, `${SCALE2[n] ?? `10^${n}`} \xD7 ${SCALE2[mm] ?? `10^${mm}`} is ${SCALE2[n + mm] ?? `10^${n + mm}`}.`];
    }
    if (m = k.match(/^magd:([\d.]+)e(\d+)\/([\d.]+)e(\d+)$/)) {
      const [a, n, b, mm] = [+m[1], +m[2], +m[3], +m[4]];
      return [`${a} \xF7 ${b} is ${dec(a / b, 2)}.`, n === mm ? `The ${SCALE2[n]}s cancel.` : `${SCALE2[n] ?? `10^${n}`} \xF7 ${SCALE2[mm] ?? `10^${mm}`} is ${SCALE2[n - mm] ?? `10^${n - mm}`}.`];
    }
    if (m = k.match(/^cpb:(\d+)%([\d.]+)e(\d+)$/)) {
      const p = +m[1], base = +m[2] * 10 ** +m[3], ten = base / 10, ans = p / 100 * base;
      if (p === 10) return [`10% of ${say2(base)} is ${say2(ten)}.`];
      if (p === 5) return [`10% of ${say2(base)} is ${say2(ten)}.`, `Half of that: ${say2(ans)}.`];
      if (p === 50) return [`Half of ${say2(base)} is ${say2(ans)}.`];
      if (p === 25) return [`A quarter of ${say2(base)} is ${say2(ans)}.`];
      if (p === 15) return [`10% is ${say2(ten)}; 5% is ${say2(ten / 2)}.`, `Together: ${say2(ans)}.`];
      if (p % 10 === 0) return [`10% of ${say2(base)} is ${say2(ten)}.`, `${p / 10} of those: ${say2(ans)}.`];
      return [`10% of ${say2(base)} is ${say2(ten)}.`, `${p}% is ${p / 10} of those: ${say2(ans)}.`];
    }
    if (m = k.match(/^cfs:(\d+)\/(\d+)x([\d.]+)e(\d+)$/)) {
      const a = +m[1], b = +m[2], c = +m[3], e = +m[4];
      const unit = c / b;
      return a === 1 ? [`${c} \xF7 ${b} is ${dec(unit, 3)}.`, `Keep the ${SCALE2[e] ?? `10^${e}`}s: ${say2(unit * 10 ** e)}.`] : [`1/${b} of ${c} ${SCALE2[e] ?? `\xD7 10^${e}`} is ${say2(unit * 10 ** e)}.`, `${a} of them: ${say2(a * unit * 10 ** e)}.`];
    }
    if (m = k.match(/^ccb:(up|down)(\d+),(up|down)(\d+)%([\d.]+)e(\d+)$/)) {
      const d1 = m[1] === "down", p1 = +m[2], d2 = m[3] === "down", p2 = +m[4], base = +m[5] * 10 ** +m[6];
      const f1 = 1 + (d1 ? -p1 : p1) / 100, f2 = 1 + (d2 ? -p2 : p2) / 100;
      return [`${d1 ? "Down" : "Up"} ${p1}% is \xD7 ${f1.toFixed(2)}: ${say2(base * f1)}.`, `${d2 ? "Down" : "Up"} ${p2}% is \xD7 ${f2.toFixed(2)}: ${say2(base * f1 * f2)}.`];
    }
    if (m = k.match(/^cpc:([\d.]+)e(\d+)\/([\d.]+)e(\d+)$/)) {
      const [a, n, b, mm] = [+m[1], +m[2], +m[3], +m[4]];
      return [`${a} \xF7 ${b} is about ${dec(a / b, 2)}.`, `10^${n} \xF7 10^${mm} is 10^${n - mm}: \xD7 ${f(10 ** (n - mm))}.`];
    }
    if (m = k.match(/^ccp:([\d.]+)e(\d+)v([\d.]+)e(\d+)$/)) {
      const [a, n, b, mm] = [+m[1], +m[2], +m[3], +m[4]];
      const [ca, ea] = norm(a, n);
      return [`${a} ${SCALE2[n] ?? `\xD7 10^${n}`} is ${ca} \xD7 10^${ea}.`, ea === mm ? `Same exponent \u2014 compare ${ca} with ${b}.` : `10^${ea} against 10^${mm}: the bigger exponent wins.`];
    }
    if (m = k.match(/^cdb:(\d+)$/)) {
      const r = +m[1];
      return [`Doubling takes about 72 \xF7 rate years.`, `72 \xF7 ${r} is ${dec(72 / r, 1)}.`];
    }
    if (m = k.match(/^cgr:(\d+)%x(\d+)y(\d+)$/)) {
      const r = +m[1], y = +m[2], base = +m[3];
      const g = 1 + r / 100;
      return [`Each year is \xD7 ${g.toFixed(2)}.`, `${y} years: \xD7 ${dec(g ** y, 3)}, so ${f(base)} \u2192 ${f(base * g ** y)}.`];
    }
    if (m = k.match(/^cup:([\d.]+)\/([\d.]+)$/)) {
      const t = +m[1], q = +m[2];
      return [`$${t} shared by ${q}: ${dec(t / q, 2)} each.`];
    }
    return [cap(item.why.replace(/\.?\s*$/, "."))];
  }

  // src/drill/session.ts
  var REVIEW_GAP = 2;
  var DrillSession = class {
    /** `raw` is a stored engine state (any version), or nothing for a fresh start. */
    constructor(raw) {
      __publicField(this, "state");
      __publicField(this, "item", null);
      __publicField(this, "seq", 0);
      __publicField(this, "answered", 0);
      __publicField(this, "lastSkill", null);
      __publicField(this, "isReview", false);
      __publicField(this, "isProbe", false);
      __publicField(this, "reviews", []);
      this.state = normalize(raw);
    }
    get engineState() {
      return this.state;
    }
    /** The next problem: a missed one whose turn has come, otherwise the engine's pick. */
    next(now = Date.now()) {
      const due = this.reviews.find((r) => r.due <= this.answered);
      if (due) {
        this.reviews = this.reviews.filter((r) => r !== due);
        this.item = due.item;
        this.isReview = true;
        this.isProbe = false;
      } else {
        const { id, probe } = nextSkill(this.state, this.lastSkill, void 0, now);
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
        skill: skill.group && skill.group !== skill.name ? `${skill.group} \xB7 ${skill.name}` : skill.name,
        family: FAMILY_LABEL[skill.family],
        prompt: item.prompt,
        sub: item.sub ?? null,
        placeholder: item.placeholder,
        inputMode: item.inputMode,
        budgetMs: budgetFor(item),
        review: this.isReview
      };
    }
    /** Check the typed answer to the problem on screen and update the engine. Null if there is none. */
    answer(text, latencyMs, now = Date.now()) {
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
          skillId: item.skillId,
          itemKey: item.key,
          prompt: item.prompt,
          answer: text,
          correct,
          latencyMs,
          ts: now,
          review: this.isReview,
          probe: this.isProbe,
          ignored: res.ignored,
          score: res.score,
          expected: res.expected,
          theta: res.theta,
          beta: res.beta
        },
        state: this.state
      };
    }
  };

  // src/offline-bundle.ts
  var snap = null;
  var drill = null;
  var need = () => {
    if (!snap) throw new Error("No offline copy loaded");
    return snap;
  };
  var api = {
    load(json) {
      snap = JSON.parse(json);
      return snap.cards.length;
    },
    deal(opts, now) {
      return JSON.stringify(dealOffline(need(), JSON.parse(opts), new Date(now)));
    },
    rate(cardId, componentId, rating, now) {
      return JSON.stringify(rateOffline(need(), cardId, componentId, rating, new Date(now)));
    },
    today(now) {
      return JSON.stringify(offlineToday(need(), new Date(now)));
    },
    // Arithmetic (the Drill engine). It needs no snapshot: its state is one JSON document the app
    // stores. A problem's answer check is a function, so the problem on screen stays in here.
    drillLoad(stateJson) {
      drill = new DrillSession(stateJson ? JSON.parse(stateJson) : null);
      return Object.values(drill.engineState.skills).reduce((n, s) => n + s.attempts, 0);
    },
    drillNext(nowMs) {
      return JSON.stringify((drill ?? (drill = new DrillSession())).next(nowMs));
    },
    drillAnswer(text, latencyMs, nowMs) {
      return JSON.stringify(drill ? drill.answer(text, latencyMs, nowMs) : null);
    }
  };
  globalThis.PluckkCore = api;
})();
