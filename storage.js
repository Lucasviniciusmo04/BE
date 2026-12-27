/* =========================================================================
   storage.js — persistência (localStorage), dados iniciais e backup JSON
   Exposto em: window.AppStorage

   Formato dos dados (v2 — lista única, sem baralhos):
   {
     version: 2,
     cards: [{ id, front, back, example,
               stage, step, interval, easeFactor, lapses,
               nextReview, lastReview, createdAt }],
     settings: { direction, dailyLimit, notificationsEnabled, notifyTime },
     daily: { date, reviewedToday, notifiedDate }
   }
   ========================================================================= */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'flashenglish.data.v1';
  const SCHEMA_VERSION = 2;
  const { uid, todayISO } = global.Utils;

  const DEFAULT_SETTINGS = Object.freeze({
    direction: 'en-pt', // 'en-pt' | 'pt-en' | 'mixed'
    dailyLimit: 10,
    notifications: {
      morning: { enabled: false, time: '09:00' },
      afternoon: { enabled: false, time: '14:00' },
      evening: { enabled: false, time: '20:00' },
    },
  });

  function createDaily(date = todayISO()) {
    return {
      date,
      reviewedToday: 0,
      goalBonusAwarded: false,
      notifiedPeriods: { morning: false, afternoon: false, evening: false },
    };
  }

  function createStats() {
    return {
      points: 0,
      streak: 0,
      lastGoalDate: null,
    };
  }

  // ---- Fábrica de cartões ------------------------------------------------

  function createCard({ front, back, example = '' }) {
    const now = Date.now();
    return {
      id: uid(),
      front: String(front).trim(),
      back: String(back).trim(),
      example: String(example || '').trim(),
      ...global.SM2.initialState(now),
      createdAt: now,
    };
  }

  // ---- Dados iniciais (5 Phrasal Verbs) ----------------------------------

  function createSeedData() {
    const samples = [
      ['give up', 'desistir', 'Never give up on your dreams, no matter how hard it gets.'],
      ['look forward to', 'estar ansioso por / aguardar com expectativa', "I'm really looking forward to our trip next month."],
      ['run out of', 'ficar sem (algo acabar)', 'We ran out of coffee, so I need to go to the store.'],
      ['figure out', 'descobrir / entender / resolver', 'It took me hours to figure out how this software works.'],
      ['put off', 'adiar', 'Stop putting off your homework and do it now!'],
    ];

    return {
      version: SCHEMA_VERSION,
      cards: samples.map(([front, back, example]) => createCard({ front, back, example })),
      settings: { ...DEFAULT_SETTINGS },
      daily: createDaily(),
      stats: createStats(),
    };
  }

  // ---- Validação / normalização -----------------------------------------

  const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : fallback);
  const VALID_STAGES = new Set(['new', 'learning', 'review', 'relearning']);
  const VALID_DIFFICULTIES = new Set(['facil', 'medio', 'dificil']);
  const VALID_DIRECTIONS = new Set(['en-pt', 'pt-en', 'mixed']);

  function normalizeCard(c) {
    const base = global.SM2.initialState();
    const interval = Math.max(0, num(c.interval, base.interval));
    const lastReview = c.lastReview ? num(c.lastReview, null) : null;

    let stage = VALID_STAGES.has(c.stage) ? c.stage : null;
    if (!stage) {
      if (num(c.repetitions, 0) >= 3 || interval >= 6) stage = 'review';
      else if (lastReview) stage = 'learning';
      else stage = 'new';
    }

    const fallbackStep = stage === 'learning' ? Math.min(2, Math.max(0, num(c.repetitions, 0))) : 0;
    const step = Math.min(2, Math.max(0, num(c.step, fallbackStep)));

    return {
      id: String(c.id || uid()),
      front: String(c.front || '').trim(),
      back: String(c.back || '').trim(),
      example: String(c.example || '').trim(),
      stage,
      step,
      interval,
      easeFactor: Math.max(global.SM2.MIN_EASE, num(c.easeFactor, base.easeFactor)),
      lapses: Math.max(0, num(c.lapses, base.lapses)),
      difficulty: VALID_DIFFICULTIES.has(c.difficulty) ? c.difficulty : null,
      wrongCount: Math.max(0, Math.round(num(c.wrongCount, 0))),
      correctCount: Math.max(0, Math.round(num(c.correctCount, 0))),
      lastWrongAt: c.lastWrongAt ? num(c.lastWrongAt, null) : null,
      lastWrongAnswer: String(c.lastWrongAnswer || ''),
      nextReview: num(c.nextReview, base.nextReview),
      lastReview,
      createdAt: num(c.createdAt, Date.now()),
    };
  }

  const TIME_RE = /^\d{2}:\d{2}$/;

  function normalizePeriod(p, fallback) {
    return {
      enabled: Boolean(p?.enabled),
      time: TIME_RE.test(String(p?.time || '')) ? p.time : fallback.time,
    };
  }

  function normalizeSettings(s = {}) {
    const def = DEFAULT_SETTINGS.notifications;
    const raw = s.notifications || {};
    // Migração suave do formato antigo (notificationsEnabled + notifyTime)
    const legacyMorning = !s.notifications && s.notificationsEnabled
      ? { enabled: true, time: s.notifyTime }
      : raw.morning;

    return {
      direction: VALID_DIRECTIONS.has(s.direction) ? s.direction : DEFAULT_SETTINGS.direction,
      dailyLimit: Math.min(200, Math.max(1, Math.round(num(s.dailyLimit, DEFAULT_SETTINGS.dailyLimit)))),
      notifications: {
        morning: normalizePeriod(legacyMorning, def.morning),
        afternoon: normalizePeriod(raw.afternoon, def.afternoon),
        evening: normalizePeriod(raw.evening, def.evening),
      },
    };
  }

  function normalizeDaily(d = {}) {
    const today = todayISO();
    if (d.date !== today) return createDaily(today);
    const p = d.notifiedPeriods || {};
    return {
      date: today,
      reviewedToday: Math.max(0, Math.round(num(d.reviewedToday, 0))),
      goalBonusAwarded: Boolean(d.goalBonusAwarded),
      notifiedPeriods: {
        morning: Boolean(p.morning),
        afternoon: Boolean(p.afternoon),
        evening: Boolean(p.evening),
      },
    };
  }

  function normalizeStats(st = {}) {
    return {
      points: Math.max(0, Math.round(num(st.points, 0))),
      streak: Math.max(0, Math.round(num(st.streak, 0))),
      lastGoalDate: st.lastGoalDate || null,
    };
  }

  /** Valida e normaliza estado (aceita backups v1 com decks ou v2 direto). */
  function normalizeState(obj) {
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.cards)) {
      throw new Error('Formato inválido: o arquivo precisa conter "cards".');
    }
    const cards = obj.cards.map(normalizeCard).filter((c) => c.front && c.back);
    return {
      version: SCHEMA_VERSION,
      cards,
      settings: normalizeSettings(obj.settings),
      daily: normalizeDaily(obj.daily),
      stats: normalizeStats(obj.stats),
    };
  }

  /** Garante que o contador diário zere ao virar o dia e ajusta streak se pulou dia. */
  function ensureDaily(state) {
    const today = todayISO();
    let changed = false;
    if (!state.stats) {
      state.stats = createStats();
      changed = true;
    }
    if (!state.daily || state.daily.date !== today) {
      state.daily = createDaily(today);
      changed = true;
    }
    if (state.stats.lastGoalDate) {
      const gap = global.Utils.calendarDaysBetween(
        new Date(`${state.stats.lastGoalDate}T12:00:00`).getTime(),
        Date.now()
      );
      if (gap > 1 && state.stats.streak > 0) {
        state.stats.streak = 0;
        changed = true;
      }
    }
    if (changed) save(state);
    return state.daily;
  }

  // ---- API pública ------------------------------------------------------

  function load() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      console.warn('localStorage indisponível:', e);
    }

    if (!raw) {
      const seed = createSeedData();
      save(seed);
      return seed;
    }

    try {
      return normalizeState(JSON.parse(raw));
    } catch (e) {
      console.error('Dados corrompidos no localStorage:', e);
      try { localStorage.setItem(`${STORAGE_KEY}.corrupted.${Date.now()}`, raw); } catch (_) { /* ignora */ }
      const seed = createSeedData();
      save(seed);
      return seed;
    }
  }

  function save(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      console.error('Falha ao salvar:', e);
      return false;
    }
  }

  function toBackupJSON(state) {
    return JSON.stringify({ ...state, app: 'FlashEnglish', exportedAt: new Date().toISOString() }, null, 2);
  }

  function parseBackup(text) {
    let obj;
    try {
      obj = JSON.parse(text);
    } catch (e) {
      throw new Error('O arquivo não é um JSON válido.');
    }
    return normalizeState(obj);
  }

  global.AppStorage = Object.freeze({
    DEFAULT_SETTINGS,
    load,
    save,
    ensureDaily,
    createCard,
    toBackupJSON,
    parseBackup,
  });
})(window);
