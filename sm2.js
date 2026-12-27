/* =========================================================================
   sm2.js — Repetição Espaçada: 3 dias iniciais + SM-2 exponencial
   Classificação automática em 3 níveis: 'facil' | 'medio' | 'dificil'
   Exposto em: window.SM2 (módulo puro, sem DOM nem localStorage)
   ========================================================================= */
(function (global) {
  'use strict';

  const LEARNING_STEPS = Object.freeze([1, 1, 1]); // 3 dias seguidos
  const DEFAULT_EASE = 2.5;
  const MIN_EASE = 1.3;
  const RELEARN_MINUTES = 10;
  const HARD_MULTIPLIER = 1.2;

  const Difficulty = Object.freeze({ EASY: 'facil', MEDIUM: 'medio', HARD: 'dificil' });
  const round2 = (n) => Math.round(n * 100) / 100;

  /** Estado de agendamento inicial de um cartão novo. */
  function initialState(now = Date.now()) {
    return {
      stage: 'new',             // 'new' | 'learning' | 'review' | 'relearning'
      step: 0,                  // 0, 1 ou 2 na fase de 3 dias
      interval: 0,              // intervalo atual em dias
      easeFactor: DEFAULT_EASE,
      lapses: 0,
      difficulty: null,         // 'facil' | 'medio' | 'dificil' | null
      wrongCount: 0,            // total de erros
      correctCount: 0,          // total de acertos
      lastWrongAt: null,        // timestamp do último erro
      lastWrongAnswer: '',      // última resposta errada digitada
      nextReview: now,
      lastReview: null,
    };
  }

  /**
   * Calcula o próximo agendamento a partir da classificação automática.
   * Função pura: não altera o objeto original.
   *
   * @param {object} card
   * @param {'facil'|'medio'|'dificil'} difficulty
   * @param {number} now
   */
  function calculateNextReview(card, difficulty, now = Date.now()) {
    if (![Difficulty.EASY, Difficulty.MEDIUM, Difficulty.HARD].includes(difficulty)) {
      throw new Error(`Dificuldade inválida: ${difficulty}`);
    }

    const stage = card.stage || 'new';
    const step = card.step || 0;
    const prevInterval = card.interval || 0;
    const easeFactor = card.easeFactor || DEFAULT_EASE;
    const lapses = card.lapses || 0;

    // ---- Difícil (errou) -------------------------------------------------
    if (difficulty === Difficulty.HARD) {
      const wasReview = stage === 'review';
      return {
        stage: wasReview || stage === 'relearning' ? 'relearning' : 'learning',
        step: 0,
        interval: 0,
        easeFactor: Math.max(MIN_EASE, round2(easeFactor - 0.2)),
        lapses: wasReview ? lapses + 1 : lapses,
        difficulty,
        nextReview: now + RELEARN_MINUTES * 60 * 1000,
        lastReview: now,
      };
    }

    // ---- Médio (acertou com ressalva) ------------------------------------
    if (difficulty === Difficulty.MEDIUM) {
      if (stage === 'review') {
        const nextEase = Math.max(MIN_EASE, round2(easeFactor - 0.1));
        const interval = Math.max(1, Math.round(prevInterval * HARD_MULTIPLIER));
        return {
          stage: 'review',
          step: 0,
          interval,
          easeFactor: nextEase,
          lapses,
          difficulty,
          nextReview: global.Utils.addDays(now, interval),
          lastReview: now,
        };
      }

      // Fase de 3 dias: mantém o step atual e agenda para +1 dia
      return {
        stage: stage === 'relearning' ? 'relearning' : 'learning',
        step,
        interval: 1,
        easeFactor,
        lapses,
        difficulty,
        nextReview: global.Utils.addDays(now, 1),
        lastReview: now,
      };
    }

    // ---- Fácil (acertou limpo) -------------------------------------------
    if (stage === 'review') {
      const nextEase = round2(easeFactor + 0.1);
      const interval = Math.max(1, Math.round(prevInterval * nextEase));
      return {
        stage: 'review',
        step: 0,
        interval,
        easeFactor: nextEase,
        lapses,
        difficulty,
        nextReview: global.Utils.addDays(now, interval),
        lastReview: now,
      };
    }

    // Fase de 3 dias: avança step + 1
    const nextStep = step + 1;
    if (nextStep < LEARNING_STEPS.length) {
      return {
        stage: stage === 'relearning' ? 'relearning' : 'learning',
        step: nextStep,
        interval: 1,
        easeFactor,
        lapses,
        difficulty,
        nextReview: global.Utils.addDays(now, 1),
        lastReview: now,
      };
    }

    // Concluiu os 3 dias seguidos → promove para "review"
    const graduateInterval = card.difficulty === Difficulty.EASY ? 10 : 7;
    return {
      stage: 'review',
      step: 0,
      interval: graduateInterval,
      easeFactor,
      lapses,
      difficulty,
      nextReview: global.Utils.addDays(now, graduateInterval),
      lastReview: now,
    };
  }

  /** Rótulo discreto do progresso na fase inicial ou estado consolidado. */
  function stageLabel(card) {
    if (card.stage === 'review') return 'Consolidado';
    const day = Math.min(LEARNING_STEPS.length, (card.step || 0) + 1);
    return `Dia ${day}/${LEARNING_STEPS.length}`;
  }

  function isDue(card, now = Date.now()) {
    return card.nextReview <= now;
  }

  function isNew(card) {
    return card.stage === 'new' || !card.lastReview;
  }

  global.SM2 = Object.freeze({
    Difficulty,
    LEARNING_STEPS,
    DEFAULT_EASE,
    MIN_EASE,
    initialState,
    calculateNextReview,
    stageLabel,
    isDue,
    isNew,
  });
})(window);
