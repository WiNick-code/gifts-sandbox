// Аналитика просмотров: события публичной страницы → сводка для личного кабинета.
//
// Время считает не клиент, а эта функция — по соседним heartbeat с пределом на интервал:
// вкладка в фоне (сигналов нет) или подделанная метка времени минут не добавляют.
// «Открыл» здесь — прошедший гейт: события шлёт только разблокированная страница.

import type { AnalyticsEvent, AnalyticsSummary, SessionSummary } from './types.ts';

export const HEARTBEAT_SECONDS = 15;
export const MAX_GAP_MS = 45000; // сигнал раз в 15 с; пропуски длиннее трёх сигналов временем не считаются
export const MAX_SESSION_SECONDS = 4 * 3600; // потолок одной сессии — от накрутки

const time = (iso: unknown): number => {
  const t = Date.parse(String(iso));
  return Number.isNaN(t) ? 0 : t;
};
const iso = (t: number): string => (t ? new Date(t).toISOString() : '');

const sorted = (events: AnalyticsEvent[]): AnalyticsEvent[] =>
  [...events].filter((e) => e && typeof e === 'object' && time(e.at) > 0).sort((a, b) => time(a.at) - time(b.at));

export function summarizeSession(sessionId: string, raw: AnalyticsEvent[]): SessionSummary | null {
  const events = sorted(raw);
  if (!events.length) return null;
  const start = events.find((e) => e.t === 'start');
  const startedAt = time(events[0].at);
  const endedAt = time(events[events.length - 1].at);
  const itemSeconds = new Map<number, number>();
  let seconds = 0;
  let lastAt = 0;
  let currentItem: number | null = null;
  let maxItem: number | null = null;
  const cta: SessionSummary['cta'] = [];
  const downloads: string[] = [];

  const add = (ms: number): void => {
    if (ms <= 0) return;
    const s = ms / 1000;
    seconds += s;
    if (currentItem != null) itemSeconds.set(currentItem, (itemSeconds.get(currentItem) ?? 0) + s);
  };

  for (const e of events) {
    const at = time(e.at);
    if (e.t === 'hb') {
      add(lastAt ? Math.min(at - lastAt, MAX_GAP_MS) : 0);
      currentItem = typeof e.item === 'number' ? e.item : currentItem;
    } else if (e.t === 'item') {
      add(lastAt ? Math.min(at - lastAt, MAX_GAP_MS) : 0);
      currentItem = e.item;
    } else if (e.t === 'cta') {
      cta.push({ action: e.action, at: e.at, comment: e.comment ?? '', name: e.name ?? '', email: e.email ?? '' });
    } else if (e.t === 'download') {
      downloads.push(e.format);
    }
    if (currentItem != null && (maxItem == null || currentItem > maxItem)) maxItem = currentItem;
    lastAt = at;
  }
  seconds = Math.min(seconds, MAX_SESSION_SECONDS);
  return {
    sessionId,
    viewer: start?.viewer ?? null,
    startedAt: iso(startedAt),
    endedAt: iso(endedAt),
    seconds: Math.round(seconds),
    maxItem,
    items: [...itemSeconds.entries()]
      .map(([item, s]) => ({ item, seconds: Math.round(s) }))
      .sort((a, b) => a.item - b.item),
    cta: cta.sort((a, b) => time(b.at) - time(a.at)),
    downloads,
  };
}

export function summarizeEvents(eventsBySession: Record<string, AnalyticsEvent[]>): AnalyticsSummary {
  const sessions = Object.entries(eventsBySession)
    .map(([id, events]) => summarizeSession(id, events))
    .filter((s): s is SessionSummary => s != null)
    .sort((a, b) => time(b.startedAt) - time(a.startedAt));
  const viewers = new Set(sessions.map((s) => s.viewer?.toLowerCase().trim()).filter((v): v is string => Boolean(v)));
  const maxes = sessions.map((s) => s.maxItem).filter((m): m is number => m != null);
  return {
    sessions,
    views: sessions.length,
    uniqueViewers: viewers.size || sessions.length,
    totalSeconds: sessions.reduce((acc, s) => acc + s.seconds, 0),
    maxItem: maxes.length ? Math.max(...maxes) : null,
    lastViewedAt: sessions[0]?.startedAt ?? null,
    cta: sessions
      .flatMap((s) => s.cta)
      .sort((a, b) => time(b.at) - time(a.at)),
  };
}

// «4 мин 12 с» — для списка просмотров в кабинете.
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h} ч ${m} мин`;
  return m ? `${m} мин ${sec} с` : `${sec} с`;
}
