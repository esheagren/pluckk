// Entry for the Mac app's copy of the engine (JavaScriptCore). The snapshot is loaded once and kept
// here; deal/rate/today take and return JSON strings.
import { dealOffline, offlineToday, rateOffline, type Snapshot } from './offline.js';
import type { Rating } from './entities.js';
import { DrillSession } from './drill/session.js';

let snap: Snapshot | null = null;
let drill: DrillSession | null = null;
const need = () => { if (!snap) throw new Error('No offline copy loaded'); return snap; };

const api = {
  load(json: string): number { snap = JSON.parse(json) as Snapshot; return snap.cards.length; },
  deal(opts: string, now: string): string { return JSON.stringify(dealOffline(need(), JSON.parse(opts), new Date(now))); },
  rate(cardId: string, componentId: string, rating: string, now: string): string {
    return JSON.stringify(rateOffline(need(), cardId, componentId, rating as Rating, new Date(now)));
  },
  today(now: string): string { return JSON.stringify(offlineToday(need(), new Date(now))); },

  // Arithmetic (the Drill engine). It needs no snapshot: its state is one JSON document the app
  // stores. A problem's answer check is a function, so the problem on screen stays in here.
  drillLoad(stateJson: string): number {
    drill = new DrillSession(stateJson ? JSON.parse(stateJson) : null);
    return Object.values(drill.engineState.skills).reduce((n, s) => n + s.attempts, 0);
  },
  drillNext(nowMs: number): string { return JSON.stringify((drill ??= new DrillSession()).next(nowMs)); },
  drillAnswer(text: string, latencyMs: number, nowMs: number): string {
    return JSON.stringify(drill ? drill.answer(text, latencyMs, nowMs) : null);
  },
};
(globalThis as unknown as { PluckkCore: typeof api }).PluckkCore = api;
