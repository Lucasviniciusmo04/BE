/* =========================================================================
   app.js — Interface minimalista centrada no post-it principal
   Depende de: Utils, SM2, AppStorage, TTS
   ========================================================================= */
(function () {
  'use strict';

  const { escapeHtml: esc, formatDueLabel, todayISO, plural } = window.Utils;
  const { Difficulty } = window.SM2;
  const THEME_KEY = 'flashenglish.theme';

  // ======================================================================
  // Estado
  // ======================================================================
  let state = AppStorage.load();
  AppStorage.ensureDaily(state);

  const ui = {
    infinite: false,    // false = limite diário | true = Modo Infinito
    wrongOnly: false,   // filtro do Modo Infinito para treinar apenas erradas
    currentId: null,    // cartão em estudo agora
    lastCardId: null,   // evita repetir o mesmo cartão no Modo Infinito
    dir: 'en-pt',       // direção efetiva do cartão atual ('en-pt' | 'pt-en')
    revealed: false,    // false = frente (digitação) | true = verso (resultado)
    typed: '',          // resposta digitada pelo usuário
    usedHint: false,    // clicou no áudio da frente antes de verificar
    isCorrect: null,    // boolean após verificar
    difficulty: null,   // 'facil' | 'medio' | 'dificil'
    lastPoints: 0,      // pontos ganhos na última verificação
    statsFilter: 'wrong', // 'wrong' | 'all' no painel de estatísticas
    modalOpen: false,
    search: '',
  };

  const $app = document.getElementById('app');
  const $modalRoot = document.getElementById('modal-root');
  const $toastRoot = document.getElementById('toast-root');
  const $importInput = document.getElementById('import-input');

  function persist() {
    if (!AppStorage.save(state)) {
      toast('Não foi possível salvar. Exporte um backup!', 'error');
    }
  }

  // ---- Seletores e sorteio -----------------------------------------------
  const getCard = (id) => state.cards.find((c) => c.id === id);

  function stageRank(card) {
    if (card.stage === 'relearning' || card.stage === 'learning') return 0;
    if (card.stage === 'review') return 1;
    return 2; // 'new'
  }

  /** Ordena pendentes: relearning/learning → review mais atrasados → new. */
  function dueCards(now = Date.now()) {
    return state.cards
      .filter((c) => SM2.isDue(c, now))
      .sort((a, b) => stageRank(a) - stageRank(b) || a.nextReview - b.nextReview);
  }

  function dailyRemaining() {
    AppStorage.ensureDaily(state);
    return Math.max(0, state.settings.dailyLimit - state.daily.reviewedToday);
  }

  /** Sorteia um cartão no Modo Infinito priorizando lapses > 0 e menor easeFactor. */
  function pickInfiniteCard(excludeId = null) {
    let all = ui.wrongOnly ? state.cards.filter((c) => (c.wrongCount || 0) > 0) : state.cards;
    if (!all.length) {
      ui.wrongOnly = false;
      all = state.cards;
    }
    if (!all.length) return null;
    const pool = all.length > 1 && excludeId ? all.filter((c) => c.id !== excludeId) : all;

    const weights = pool.map((c) => {
      const lapses = (c.lapses || 0) + (c.wrongCount || 0);
      const easePenalty = Math.max(0, 2.5 - (c.easeFactor || 2.5));
      return 1 + lapses * 3 + easePenalty * 4;
    });

    let target = Math.random() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < pool.length; i++) {
      target -= weights[i];
      if (target <= 0) return pool[i].id;
    }
    return pool[pool.length - 1].id;
  }

  function resolveDirection() {
    const pref = state.settings.direction;
    if (pref === 'mixed') return Math.random() < 0.5 ? 'en-pt' : 'pt-en';
    return pref;
  }

  /** Prepara o próximo cartão para exibição (diário ou infinito). */
  function loadNextCard() {
    ui.revealed = false;
    ui.typed = '';
    ui.usedHint = false;
    ui.isCorrect = null;
    ui.difficulty = null;
    ui.lastPoints = 0;

    if (ui.infinite) {
      ui.currentId = pickInfiniteCard(ui.lastCardId);
    } else if (dailyRemaining() <= 0) {
      ui.currentId = null;
    } else {
      const due = dueCards();
      ui.currentId = due.length ? due[0].id : null;
    }

    ui.dir = resolveDirection();
  }

  // ======================================================================
  // Validação tolerante da resposta digitada
  // ======================================================================
  function normalizeText(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[.,!?;:"'()\-–—]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      let prev = dp[0];
      dp[0] = i;
      for (let j = 1; j <= n; j++) {
        const tmp = dp[j];
        dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
        prev = tmp;
      }
    }
    return dp[n];
  }

  /** Valida a resposta digitada e informa se foi exata ou aproximada. */
  function checkAnswer(typedRaw, expectedRaw) {
    const typed = normalizeText(typedRaw);
    if (!typed) return { matched: false, exact: false };

    // Aceita sinônimos separados por "/", "," ou ";" (ex.: "descobrir / entender")
    const candidates = [expectedRaw, ...String(expectedRaw || '').split(/[/,;]+/)]
      .map(normalizeText)
      .filter(Boolean);

    if (candidates.some((target) => typed === target)) {
      return { matched: true, exact: true };
    }

    const approx = candidates.some((target) => {
      const maxDist = target.length >= 8 ? 2 : target.length >= 4 ? 1 : 0;
      return levenshtein(typed, target) <= maxDist;
    });
    return { matched: approx, exact: false };
  }

  /** Classifica automaticamente em Fácil, Médio ou Difícil. */
  function classifyAnswer(card, result, usedHint) {
    if (!result.matched) return Difficulty.HARD;
    if ((card.lapses || 0) > 0 || card.stage === 'relearning' || usedHint || !result.exact) {
      return Difficulty.MEDIUM;
    }
    return Difficulty.EASY;
  }

  // ======================================================================
  // Ícones e classes reutilizáveis
  // ======================================================================
  const ICONS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    chart: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    infinity: '<path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
    volume: '<path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  };
  const icon = (name, cls = 'h-5 w-5') =>
    `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

  const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-950';
  const BTN = `inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS}`;
  const BTN_PRIMARY = `${BTN} bg-indigo-600 text-white shadow-sm shadow-indigo-600/20 hover:bg-indigo-500`;
  const BTN_SECONDARY = `${BTN} border border-slate-200 bg-white hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800`;
  const BTN_DANGER = `${BTN} bg-rose-600 text-white hover:bg-rose-500`;
  const ICON_BTN = `inline-flex items-center justify-center rounded-lg p-2 text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white ${FOCUS}`;
  const INPUT = 'w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 dark:border-slate-700 dark:bg-slate-950 dark:placeholder:text-slate-600';

  const DIFFICULTY_META = Object.freeze({
    [Difficulty.EASY]: { label: 'Fácil', postitCls: 'bg-emerald-600/15 text-emerald-800', listCls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
    [Difficulty.MEDIUM]: { label: 'Médio', postitCls: 'bg-amber-600/15 text-amber-800', listCls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
    [Difficulty.HARD]: { label: 'Difícil', postitCls: 'bg-rose-600/15 text-rose-800', listCls: 'bg-rose-500/10 text-rose-600 dark:text-rose-400' },
  });

  function difficultyBadge(level, variant = 'list') {
    const meta = DIFFICULTY_META[level];
    if (!meta) return '';
    const cls = variant === 'postit' ? meta.postitCls : meta.listCls;
    return `<span class="rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${cls}">${meta.label}</span>`;
  }

  function speakBtn(cardId, field, title, extra = '', base = ICON_BTN) {
    if (!TTS.supported) return '';
    return `<button type="button" data-action="speak" data-id="${cardId}" data-field="${field}" title="${title}" aria-label="${title}" class="${base} ${extra}">${icon('volume', 'h-[18px] w-[18px]')}</button>`;
  }

  // ======================================================================
  // Renderização principal (barra mínima + post-it centralizado)
  // ======================================================================
  function render() {
    AppStorage.ensureDaily(state);

    // Se o cartão atual foi excluído ou ainda não foi escolhido, carrega o próximo
    if (ui.currentId && !getCard(ui.currentId)) {
      loadNextCard();
    } else if (!ui.currentId && !ui.revealed) {
      loadNextCard();
    }

    const card = ui.currentId ? getCard(ui.currentId) : null;

    $app.innerHTML = `
      ${renderTopBar()}
      <div class="flex flex-1 flex-col items-center justify-center py-4">
        ${card ? renderCardStage(card) : renderEmptyOrDone()}
      </div>
    `;

    // Foca o campo de resposta automaticamente quando estiver na frente do post-it
    if (card && !ui.revealed && !ui.modalOpen) {
      document.getElementById('answer-input')?.focus();
    }
  }

  function renderTopBar() {
    const limit = state.settings.dailyLimit;
    const reviewed = Math.min(limit, state.daily.reviewedToday);
    const pct = limit ? Math.round((reviewed / limit) * 100) : 0;
    const { points, streak } = state.stats;

    const scorePill = `<span class="text-xs font-medium tabular-nums text-slate-400 dark:text-slate-500" title="Pontuação total e sequência de dias">${points} pts · 🔥 ${streak}</span>`;

    const leftStatus = ui.infinite
      ? `<div class="flex items-center gap-2">
           <span class="rounded-full bg-indigo-500/15 px-2.5 py-1 text-xs font-medium text-indigo-600 dark:text-indigo-400">${ui.wrongOnly ? 'Só erradas' : 'Modo Infinito'}</span>
           <button data-action="toggle-infinite" class="rounded-full px-2 py-1 text-xs font-medium text-slate-500 transition hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 ${FOCUS}">Encerrar</button>
           <span class="hidden sm:inline">${scorePill}</span>
         </div>`
      : `<div class="flex items-center gap-2.5 text-slate-400 dark:text-slate-500">
           <span class="text-xs font-medium tabular-nums">${reviewed}/${limit}</span>
           <div class="h-1 w-14 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800 sm:w-20" title="Meta diária">
             <div class="h-full rounded-full bg-indigo-500 transition-[width] duration-300" style="width:${pct}%"></div>
           </div>
           ${scorePill}
         </div>`;

    return `
      <header class="flex h-11 items-center justify-between gap-2">
        ${leftStatus}
        <nav class="flex items-center gap-0.5">
          <button data-action="new-card" title="Novo card" aria-label="Novo card" class="${ICON_BTN}">${icon('plus', 'h-5 w-5')}</button>
          <button data-action="open-stats" title="Palavras erradas e estatísticas" aria-label="Estatísticas" class="${ICON_BTN}">${icon('chart', 'h-5 w-5')}</button>
          <button data-action="manage-cards" title="Lista de cards (${state.cards.length})" aria-label="Gerenciar cards" class="${ICON_BTN}">${icon('list', 'h-5 w-5')}</button>
          <button data-action="toggle-infinite" title="${ui.infinite ? 'Voltar ao modo diário' : 'Modo Infinito'}" aria-label="Alternar Modo Infinito"
            class="${ICON_BTN} ${ui.infinite ? '!bg-indigo-500/15 !text-indigo-600 dark:!text-indigo-400' : ''}">${icon('infinity', 'h-5 w-5')}</button>
          <button data-action="open-settings" title="Configurações" aria-label="Configurações" class="${ICON_BTN}">${icon('settings', 'h-5 w-5')}</button>
        </nav>
      </header>`;
  }

  function renderCardStage(card) {
    return `
      <div class="fade-in flex w-full max-w-[23rem] flex-col items-center gap-6">
        ${flipCard(card)}
        <div id="study-controls" class="flex min-h-[3.5rem] w-full items-start justify-center">
          ${ui.revealed ? nextButton() : ''}
        </div>
      </div>`;
  }

  /** Post-it com dobra no canto, digitação na frente e resultado no verso. */
  function flipCard(card) {
    const face = 'postit flip-face flex min-h-[22rem] w-full flex-col items-center justify-center px-6 py-8 text-center sm:px-8';
    const speak = (field, title, extra = '') => speakBtn(card.id, field, title, extra, 'postit-icon-btn');

    const promptText = ui.dir === 'pt-en' ? card.back : card.front;
    const answerText = ui.dir === 'pt-en' ? card.front : card.back;
    const showFrontAudio = ui.dir === 'en-pt';

    const feedbackBadge = ui.isCorrect
      ? '<span class="inline-flex items-center gap-1 rounded-full bg-emerald-600/15 px-3 py-0.5 text-xs font-semibold text-emerald-800">Acertou</span>'
      : '<span class="inline-flex items-center gap-1 rounded-full bg-rose-600/15 px-3 py-0.5 text-xs font-semibold text-rose-800">Errou</span>';

    return `
      <div class="flip-scene w-full">
        <div id="flip-card" class="flip-card ${ui.revealed ? 'is-flipped' : ''}">
          <!-- Frente: palavra/expressão + áudio discreto + campo de digitação -->
          <div class="${face} flip-front">
            <div class="flex items-center justify-center gap-1">
              <p class="break-words text-2xl font-semibold leading-tight sm:text-3xl">${esc(promptText)}</p>
              ${showFrontAudio ? speak('front', 'Ouvir pronúncia', 'shrink-0') : ''}
            </div>

            <form id="answer-form" class="mt-7 w-full space-y-2.5">
              <input id="answer-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false"
                value="${esc(ui.typed)}"
                placeholder="${ui.dir === 'pt-en' ? 'Digite em inglês…' : 'Digite a tradução…'}"
                class="w-full rounded-lg border border-amber-900/15 bg-white/70 px-3.5 py-2.5 text-center text-base text-[#3d3826] placeholder:text-[#3d3826]/40 focus:border-amber-900/40 focus:outline-none focus:ring-2 focus:ring-amber-900/15" />
              <button type="submit"
                class="w-full rounded-lg bg-[#3d3826] px-4 py-2.5 text-sm font-semibold text-[#fff8c6] transition hover:bg-[#2b271a] active:scale-[.98] ${FOCUS}">
                Verificar <kbd class="ml-1 hidden border-current/40 sm:inline-block">Enter</kbd>
              </button>
            </form>
          </div>

          <!-- Verso: feedback imediato + selo automático + pontos + resposta oficial -->
          <div class="${face} postit-back flip-back">
            ${ui.revealed ? `
              <div class="flex flex-wrap items-center justify-center gap-2">
                ${feedbackBadge}
                ${difficultyBadge(ui.difficulty, 'postit')}
                ${ui.lastPoints > 0 ? `<span class="text-xs font-semibold tabular-nums text-emerald-800/80">+${ui.lastPoints} pts</span>` : ''}
              </div>` : ''}

            ${ui.revealed && !ui.isCorrect && ui.typed.trim() ? `
              <p class="mt-2 text-xs line-through opacity-55">${esc(ui.typed.trim())}</p>
            ` : ''}

            <div class="mt-3 flex items-center justify-center gap-1 text-sm font-medium opacity-60">
              <span class="break-words">${esc(card.front)}</span>
              ${speak('front', 'Ouvir pronúncia', '!p-1.5')}
            </div>

            <p class="mt-1.5 break-words text-2xl font-semibold leading-tight sm:text-3xl">${esc(answerText)}</p>

            ${card.example ? `
              <div class="mt-5 flex items-start justify-center gap-1">
                <p class="break-words text-[14px] italic leading-relaxed opacity-75">“${esc(card.example)}”</p>
                ${speak('example', 'Ouvir frase de exemplo', '!p-1.5 shrink-0')}
              </div>` : ''}

            <span class="mt-5 text-[11px] font-medium tracking-wide opacity-45">${SM2.stageLabel(card)}</span>
          </div>
        </div>
      </div>`;
  }

  function nextButton() {
    return `
      <button data-action="next" class="fade-in ${BTN_PRIMARY} w-full py-3.5 text-base">
        Próximo <kbd class="ml-1 hidden border-current/40 sm:inline-block">Enter</kbd>
      </button>`;
  }

  function renderEmptyOrDone() {
    if (!state.cards.length) {
      return `
        <div class="fade-in w-full max-w-[23rem]">
          <div class="postit flex min-h-[20rem] flex-col items-center justify-center px-6 py-8 text-center sm:px-8">
            <h1 class="text-2xl font-bold">Nenhum card ainda</h1>
            <p class="mt-2 text-sm opacity-75">Adicione sua primeira expressão em inglês para começar a estudar.</p>
            <button data-action="new-card"
              class="mt-6 inline-flex items-center gap-2 rounded-xl bg-[#3d3826] px-5 py-3 text-sm font-semibold text-[#fff8c6] transition hover:bg-[#2b271a] active:scale-[.98] ${FOCUS}">
              ${icon('plus', 'h-4 w-4')} Adicionar primeiro card
            </button>
          </div>
        </div>`;
    }

    const goalReached = dailyRemaining() <= 0;
    const due = dueCards();
    const next = state.cards.length ? Math.min(...state.cards.map((c) => c.nextReview)) : null;
    const nextLabel = next === null ? null : next <= Date.now() ? 'agora' : formatDueLabel(next);

    return `
      <div class="fade-in max-w-sm py-8 text-center">
        <div class="pop mx-auto mb-5 grid h-16 w-16 place-items-center rounded-full bg-emerald-500/15 text-emerald-500">${icon('check', 'h-8 w-8')}</div>
        <h1 class="text-2xl font-bold">${goalReached ? `Meta diária concluída (${state.daily.reviewedToday}/${state.settings.dailyLimit})` : 'Tudo em dia por hoje!'}</h1>
        <p class="mt-2 text-sm text-slate-500 dark:text-slate-400">
          ${goalReached
            ? 'Você completou os cards de hoje. Quer continuar praticando sem alterar o agendamento?'
            : 'Nenhum cartão pendente para revisão agora.'}
        </p>
        ${!goalReached && nextLabel && !due.length ? `<p class="mt-3 text-xs text-slate-500">Próxima revisão: <strong>${nextLabel}</strong></p>` : ''}
        <div class="mt-7 flex flex-col gap-2 sm:flex-row sm:justify-center">
          <button data-action="toggle-infinite" class="${BTN_PRIMARY}">${icon('infinity', 'h-4 w-4')} Revisão Infinita</button>
          <button data-action="new-card" class="${BTN_SECONDARY}">${icon('plus', 'h-4 w-4')} Novo card</button>
        </div>
      </div>`;
  }

  // ======================================================================
  // Ações de estudo
  // ======================================================================
  function yesterdayISO() {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function verifyAnswer(typedValue) {
    const card = getCard(ui.currentId);
    if (!card || ui.revealed) return;

    const expected = ui.dir === 'pt-en' ? card.front : card.back;
    const result = checkAnswer(typedValue, expected);
    const level = classifyAnswer(card, result, ui.usedHint);

    // Rastreia acertos e erros em qualquer modo de treino
    if (result.matched) {
      card.correctCount = (card.correctCount || 0) + 1;
    } else {
      card.wrongCount = (card.wrongCount || 0) + 1;
      card.lastWrongAt = Date.now();
      card.lastWrongAnswer = String(typedValue || '').trim();
    }

    // Pontuação
    const pts = ui.infinite
      ? (level === Difficulty.EASY ? 2 : level === Difficulty.MEDIUM ? 1 : 0)
      : (level === Difficulty.EASY ? 10 : level === Difficulty.MEDIUM ? 5 : 0);
    state.stats.points += pts;

    ui.typed = typedValue;
    ui.isCorrect = result.matched;
    ui.difficulty = level;
    ui.lastPoints = pts;
    ui.revealed = true;

    if (ui.infinite) {
      // Modo Infinito: não altera agendamento nem meta diária
      ui.lastCardId = card.id;
    } else {
      Object.assign(card, SM2.calculateNextReview(card, level));
      if (level !== Difficulty.HARD) {
        AppStorage.ensureDaily(state);
        state.daily.reviewedToday += 1;

        // Bônus de meta diária (+25 pts) e atualização do streak
        if (state.daily.reviewedToday >= state.settings.dailyLimit && !state.daily.goalBonusAwarded) {
          state.daily.goalBonusAwarded = true;
          state.stats.points += 25;
          const today = todayISO();
          if (state.stats.lastGoalDate === yesterdayISO()) {
            state.stats.streak += 1;
          } else if (state.stats.lastGoalDate !== today) {
            state.stats.streak = 1;
          }
          state.stats.lastGoalDate = today;
          toast('Meta diária concluída! +25 pts 🔥');
        }
      }
    }

    persist();
    document.activeElement?.blur();
    render();
  }

  function nextCard() {
    if (!ui.revealed) return;
    TTS.stop();
    loadNextCard();
    render();
  }

  // ======================================================================
  // Modais: Novo / Editar card, Lista de cards, Configurações
  // ======================================================================
  function openModal(innerHtml) {
    $modalRoot.innerHTML = `
      <div class="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
        <div class="fade-in absolute inset-0 bg-slate-950/60 backdrop-blur-sm" data-action="close-modal"></div>
        <div role="dialog" aria-modal="true" class="slide-up relative max-h-[90vh] w-full overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900 sm:max-w-lg sm:rounded-2xl">
          ${innerHtml}
        </div>
      </div>`;
    ui.modalOpen = true;
    $modalRoot.querySelector('input, textarea, select')?.focus();
    return $modalRoot;
  }

  function closeModal() {
    $modalRoot.innerHTML = '';
    ui.modalOpen = false;
  }

  const modalHeader = (title) => `
    <div class="mb-5 flex items-center justify-between gap-4">
      <h2 class="text-lg font-semibold">${title}</h2>
      <button type="button" data-action="close-modal" aria-label="Fechar" class="${ICON_BTN} -mr-2">${icon('x')}</button>
    </div>`;

  const field = (label, control) => `
    <label class="block">
      <span class="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">${label}</span>
      ${control}
    </label>`;

  function openCardForm(cardId = null) {
    const card = cardId ? getCard(cardId) : null;
    const root = openModal(`
      ${modalHeader(card ? 'Editar card' : 'Novo card')}
      <form id="card-form" class="space-y-4">
        ${field('Frente <span class="font-normal text-slate-400">(inglês)</span>', `<input name="front" required maxlength="200" value="${esc(card?.front)}" placeholder="Ex.: give up" class="${INPUT}" autocapitalize="off" />`)}
        ${field('Verso <span class="font-normal text-slate-400">(português)</span>', `<input name="back" required maxlength="300" value="${esc(card?.back)}" placeholder="Ex.: desistir" class="${INPUT}" />`)}
        ${field('Frase de exemplo <span class="font-normal text-slate-400">(opcional)</span>', `<textarea name="example" rows="3" maxlength="500" placeholder="Ex.: Never give up on your dreams." class="${INPUT} resize-none">${esc(card?.example)}</textarea>`)}
        <div class="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <button type="button" data-action="close-modal" class="${BTN_SECONDARY}">Cancelar</button>
          ${card ? '' : `<button type="submit" value="again" class="${BTN_SECONDARY}">Salvar e outro</button>`}
          <button type="submit" value="save" class="${BTN_PRIMARY}">${card ? 'Salvar' : 'Adicionar'}</button>
        </div>
      </form>`);

    const form = root.querySelector('#card-form');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const values = {
        front: String(data.get('front')).trim(),
        back: String(data.get('back')).trim(),
        example: String(data.get('example') || '').trim(),
      };
      if (!values.front || !values.back) return;

      if (card) {
        Object.assign(card, values);
        toast('Card atualizado.');
      } else {
        state.cards.push(AppStorage.createCard(values));
        toast('Card adicionado!');
      }
      persist();

      if (!card && e.submitter?.value === 'again') {
        form.reset();
        form.querySelector('input[name="front"]').focus();
        render();
      } else {
        closeModal();
        render();
        if (cardId) openManageModal();
      }
    });
  }

  function openManageModal() {
    ui.search = '';
    openModal(`
      ${modalHeader(`Cards cadastrados (${state.cards.length})`)}
      <div class="relative mb-4">
        <span class="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400">${icon('search', 'h-4 w-4')}</span>
        <input id="card-search" type="search" value="" placeholder="Buscar…" class="${INPUT} pl-10" autocomplete="off" />
      </div>
      <div id="manage-list" class="max-h-[55vh] space-y-2.5 overflow-y-auto pr-1">${renderManageList()}</div>
    `);
  }

  function renderManageList() {
    const q = ui.search.trim().toLowerCase();
    const list = q
      ? state.cards.filter((c) => [c.front, c.back, c.example].some((f) => f.toLowerCase().includes(q)))
      : state.cards;

    if (!list.length) {
      return `<p class="py-8 text-center text-sm text-slate-500">Nenhum card encontrado.</p>`;
    }

    const now = Date.now();
    return list.map((c) => {
      const dueStr = SM2.isDue(c, now) ? 'Pendente' : formatDueLabel(c.nextReview, now);
      return `
        <div class="flex items-start justify-between gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-semibold">${esc(c.front)}</span>
              ${difficultyBadge(c.difficulty, 'list')}
              <span class="rounded-full bg-slate-500/10 px-2 py-0.5 text-[11px] text-slate-500">${SM2.stageLabel(c)} · ${dueStr}</span>
            </div>
            <p class="text-sm text-slate-600 dark:text-slate-300">${esc(c.back)}</p>
          </div>
          <div class="flex shrink-0">
            <button data-action="edit-card" data-id="${c.id}" title="Editar" aria-label="Editar card" class="${ICON_BTN}">${icon('edit', 'h-4 w-4')}</button>
            <button data-action="delete-card" data-id="${c.id}" title="Excluir" aria-label="Excluir card" class="${ICON_BTN} hover:!text-rose-500">${icon('trash', 'h-4 w-4')}</button>
          </div>
        </div>`;
    }).join('');
  }

  function openStatsModal() {
    const totalCorrect = state.cards.reduce((sum, c) => sum + (c.correctCount || 0), 0);
    const totalWrong = state.cards.reduce((sum, c) => sum + (c.wrongCount || 0), 0);
    const totalAttempts = totalCorrect + totalWrong;
    const accuracy = totalAttempts ? Math.round((totalCorrect / totalAttempts) * 100) : 0;
    const hasWrong = state.cards.some((c) => (c.wrongCount || 0) > 0);

    openModal(`
      ${modalHeader('Palavras que errei & Estatísticas')}

      <div class="mb-4 grid grid-cols-3 gap-2 text-center">
        <div class="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
          <div class="text-xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400">${state.stats.points}</div>
          <div class="text-[11px] text-slate-500">Pontos</div>
        </div>
        <div class="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
          <div class="text-xl font-bold tabular-nums">🔥 ${state.stats.streak}</div>
          <div class="text-[11px] text-slate-500">Dias seguidos</div>
        </div>
        <div class="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
          <div class="text-xl font-bold tabular-nums">${totalAttempts ? `${accuracy}%` : '—'}</div>
          <div class="text-[11px] text-slate-500">Taxa de acerto</div>
        </div>
      </div>

      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div class="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs dark:border-slate-800">
          <button type="button" data-action="stats-filter" data-filter="wrong"
            class="rounded-md px-2.5 py-1 font-medium transition ${ui.statsFilter === 'wrong' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">Somente erradas</button>
          <button type="button" data-action="stats-filter" data-filter="all"
            class="rounded-md px-2.5 py-1 font-medium transition ${ui.statsFilter === 'all' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">Todas</button>
        </div>
        ${hasWrong ? `<button type="button" data-action="train-wrong" class="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Treinar apenas as erradas</button>` : ''}
      </div>

      <div id="stats-list" class="max-h-[45vh] space-y-2.5 overflow-y-auto pr-1">${renderStatsList()}</div>

      <div class="mt-4 flex justify-end border-t border-slate-200 pt-3 dark:border-slate-800">
        <button type="button" data-action="reset-stats" class="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400">Resetar estatísticas</button>
      </div>
    `);
  }

  function renderStatsList() {
    const sorted = [...state.cards].sort((a, b) => (b.wrongCount || 0) - (a.wrongCount || 0) || (b.lastWrongAt || 0) - (a.lastWrongAt || 0));
    const list = ui.statsFilter === 'wrong' ? sorted.filter((c) => (c.wrongCount || 0) > 0) : sorted;

    if (!list.length) {
      return `<p class="py-8 text-center text-sm text-slate-500">${ui.statsFilter === 'wrong' ? 'Nenhum erro registrado ainda! 🎉' : 'Nenhum card cadastrado.'}</p>`;
    }

    const now = Date.now();
    return list.map((c) => {
      const wrong = c.wrongCount || 0;
      const correct = c.correctCount || 0;
      const total = wrong + correct;
      const acc = total ? Math.round((correct / total) * 100) : 0;
      const dueStr = SM2.isDue(c, now) ? 'Pendente' : formatDueLabel(c.nextReview, now);

      return `
        <div class="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="font-semibold">${esc(c.front)}</span>
                ${speakBtn(c.id, 'front', 'Ouvir pronúncia', '!p-1')}
                ${difficultyBadge(c.difficulty, 'list')}
              </div>
              <p class="text-sm text-slate-600 dark:text-slate-300">${esc(c.back)}</p>
            </div>
            <button type="button" data-action="train-card" data-id="${c.id}"
              class="shrink-0 rounded-lg bg-indigo-500/10 px-2.5 py-1.5 text-xs font-semibold text-indigo-600 transition hover:bg-indigo-500/20 dark:text-indigo-400">
              Treinar agora
            </button>
          </div>
          <div class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
            <span class="text-rose-600 dark:text-rose-400">Erros: ${wrong}</span>
            <span class="text-emerald-600 dark:text-emerald-400">Acertos: ${correct}</span>
            <span>Acerto: ${total ? `${acc}%` : '—'}</span>
            <span>Próxima: ${dueStr}</span>
          </div>
          ${c.lastWrongAnswer ? `<p class="mt-1 text-[11px] text-slate-500">Último erro digitado: <span class="italic">“${esc(c.lastWrongAnswer)}”</span></p>` : ''}
        </div>`;
    }).join('');
  }

  const PERIODS = [
    { key: 'morning', label: 'Manhã', caption: 'Revisão da manhã — digite o significado!' },
    { key: 'afternoon', label: 'Tarde', caption: 'Revisão da tarde — digite o significado!' },
    { key: 'evening', label: 'Noite', caption: 'Revisão da noite — digite o significado!' },
  ];

  function openSettingsModal() {
    const s = state.settings;
    const isDark = document.documentElement.classList.contains('dark');
    const root = openModal(`
      ${modalHeader('Configurações')}
      <form id="settings-form" class="space-y-4">
        ${field('Direção do treino', `
          <select name="direction" class="${INPUT}">
            <option value="en-pt" ${s.direction === 'en-pt' ? 'selected' : ''}>EN → PT (Inglês para Português)</option>
            <option value="pt-en" ${s.direction === 'pt-en' ? 'selected' : ''}>PT → EN (Português para Inglês)</option>
            <option value="mixed" ${s.direction === 'mixed' ? 'selected' : ''}>Misto (Aleatório)</option>
          </select>
        `)}

        ${field('Limite diário de cards', `
          <input name="dailyLimit" type="number" min="1" max="200" value="${s.dailyLimit}" class="${INPUT}" />
        `)}

        <div class="space-y-3 rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
          <div class="flex items-center justify-between gap-2">
            <p class="text-sm font-medium">Notificações (3 horários)</p>
            <button type="button" data-action="test-notification" class="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">Testar Notificação Agora</button>
          </div>

          <div class="space-y-2">
            ${PERIODS.map((p) => {
              const cfg = s.notifications[p.key];
              return `
                <div class="flex items-center justify-between gap-3">
                  <label class="flex items-center gap-2.5 text-sm">
                    <input name="notify_${p.key}_enabled" type="checkbox" ${cfg.enabled ? 'checked' : ''} class="h-4 w-4 accent-indigo-600" />
                    <span>${p.label}</span>
                  </label>
                  <input name="notify_${p.key}_time" type="time" value="${esc(cfg.time)}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-sm dark:border-slate-700 dark:bg-slate-950" />
                </div>`;
            }).join('')}
          </div>

          <p class="text-[11px] leading-relaxed text-slate-500">
            Em navegadores de celular (especialmente iOS), os disparos automáticos funcionam com a app aberta ou em segundo plano; para receber com a app totalmente fechada, será necessário Web Push com servidor no futuro.
          </p>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div class="flex gap-2">
            <button type="button" data-action="export" class="${BTN_SECONDARY}">Exportar JSON</button>
            <button type="button" data-action="import" class="${BTN_SECONDARY}">Importar JSON</button>
          </div>
          <button type="button" data-action="toggle-theme" class="${BTN_SECONDARY}">${isDark ? 'Tema claro' : 'Tema escuro'}</button>
        </div>

        <div class="flex justify-end gap-2 pt-2">
          <button type="button" data-action="close-modal" class="${BTN_SECONDARY}">Cancelar</button>
          <button type="submit" class="${BTN_PRIMARY}">Salvar</button>
        </div>
      </form>`);

    root.querySelector('#settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = new FormData(e.target);

      const notifications = {};
      let anyEnabled = false;
      for (const p of PERIODS) {
        const enabled = data.get(`notify_${p.key}_enabled`) === 'on';
        if (enabled) anyEnabled = true;
        notifications[p.key] = {
          enabled,
          time: String(data.get(`notify_${p.key}_time`) || state.settings.notifications[p.key].time),
        };
      }

      if (anyEnabled && 'Notification' in window && Notification.permission === 'default') {
        await Notification.requestPermission();
      }

      if (anyEnabled && 'Notification' in window && Notification.permission === 'denied') {
        toast('Permissão de notificações bloqueada no navegador.', 'error');
      }

      state.settings = {
        direction: String(data.get('direction')),
        dailyLimit: Math.min(200, Math.max(1, Number(data.get('dailyLimit')) || 10)),
        notifications,
      };
      persist();
      ui.dir = resolveDirection();
      closeModal();
      render();
      checkNotifications();
      toast('Configurações salvas.');
    });
  }

  // ======================================================================
  // Backup JSON, tema, notificações e toasts
  // ======================================================================
  function exportBackup() {
    const blob = new Blob([AppStorage.toBackupJSON(state)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flashenglish-backup-${todayISO()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Backup exportado!');
  }

  function confirmDialog({ title, message, confirmLabel = 'Confirmar', danger = true, onConfirm }) {
    const root = openModal(`
      ${modalHeader(title)}
      <p class="text-sm text-slate-600 dark:text-slate-300">${message}</p>
      <div class="mt-6 flex justify-end gap-2">
        <button type="button" data-action="close-modal" class="${BTN_SECONDARY}">Cancelar</button>
        <button type="button" id="confirm-btn" class="${danger ? BTN_DANGER : BTN_PRIMARY}">${confirmLabel}</button>
      </div>`);
    const btn = root.querySelector('#confirm-btn');
    btn.focus();
    btn.addEventListener('click', () => {
      closeModal();
      onConfirm();
    });
  }

  $importInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = AppStorage.parseBackup(await file.text());
      const root = openModal(`
        ${modalHeader('Importar backup')}
        <p class="text-sm text-slate-600 dark:text-slate-300">
          O arquivo contém <strong>${data.cards.length}</strong> ${plural(data.cards.length, 'card', 'cards')}. Como deseja importar?
        </p>
        <div class="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" data-action="close-modal" class="${BTN_SECONDARY}">Cancelar</button>
          <button type="button" id="import-merge" class="${BTN_SECONDARY}">Mesclar (sem duplicar)</button>
          <button type="button" id="import-replace" class="${BTN_PRIMARY}">Substituir tudo</button>
        </div>`);

      root.querySelector('#import-replace').addEventListener('click', () => {
        state = data;
        persist();
        closeModal();
        loadNextCard();
        render();
        toast(`Backup importado (${state.cards.length} cards)!`);
      });

      root.querySelector('#import-merge').addEventListener('click', () => {
        const existingIds = new Set(state.cards.map((c) => c.id));
        const added = data.cards.filter((c) => !existingIds.has(c.id));
        state.cards.push(...added);
        persist();
        closeModal();
        loadNextCard();
        render();
        toast(`${added.length} ${plural(added.length, 'novo card mesclado', 'novos cards mesclados')}!`);
      });
    } catch (err) {
      toast(err.message || 'Arquivo inválido.', 'error');
    }
  });

  function toggleTheme() {
    const isDark = document.documentElement.classList.toggle('dark');
    try { localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light'); } catch (_) { /* ignora */ }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', isDark ? '#020617' : '#f8fafc');
    if (ui.modalOpen) openSettingsModal();
  }

  function fireCardNotification(card, caption) {
    const dir = resolveDirection();
    const promptText = dir === 'pt-en' ? card.back : card.front;

    const n = new Notification(promptText, {
      body: caption,
      tag: 'flashenglish-review',
    });

    n.onclick = () => {
      window.focus();
      ui.infinite = false;
      ui.currentId = card.id;
      ui.dir = dir;
      ui.revealed = false;
      ui.typed = '';
      ui.usedHint = false;
      ui.isCorrect = null;
      ui.difficulty = null;
      closeModal();
      render();
      n.close();
    };
  }

  async function testNotification() {
    if (!('Notification' in window)) {
      toast('Este navegador não suporta notificações.', 'error');
      return;
    }
    if (Notification.permission === 'default') {
      await Notification.requestPermission();
    }
    if (Notification.permission !== 'granted') {
      toast('Permissão de notificações negada no navegador.', 'error');
      return;
    }
    const card = dueCards()[0] || state.cards[0];
    if (!card) {
      toast('Cadastre um card antes de testar a notificação.', 'error');
      return;
    }
    fireCardNotification(card, 'Teste de notificação — digite o significado!');
    toast('Notificação de teste enviada!');
  }

  function checkNotifications() {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;

    AppStorage.ensureDaily(state);
    // Se o limite diário já foi atingido, não dispara notificação
    if (state.daily.reviewedToday >= state.settings.dailyLimit) return;

    const due = dueCards();
    if (!due.length) return;

    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    for (const p of PERIODS) {
      const cfg = state.settings.notifications[p.key];
      if (cfg?.enabled && !state.daily.notifiedPeriods[p.key] && hhmm >= cfg.time) {
        state.daily.notifiedPeriods[p.key] = true;
        persist();
        fireCardNotification(due[0], p.caption);
        break; // dispara 1 notificação por período
      }
    }
  }

  function toast(message, type = 'success') {
    const el = document.createElement('div');
    el.className = `slide-up pointer-events-auto rounded-xl px-4 py-3 text-sm font-medium text-white shadow-lg ${type === 'error' ? 'bg-rose-600' : 'bg-slate-800 dark:bg-slate-700'}`;
    el.textContent = message;
    $toastRoot.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .3s';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 300);
    }, 2600);
  }

  // ======================================================================
  // Eventos (delegação)
  // ======================================================================
  const actions = {
    'new-card': () => openCardForm(),
    'edit-card': (el) => openCardForm(el.dataset.id),
    'delete-card': (el) => {
      const card = getCard(el.dataset.id);
      if (!card) return;
      confirmDialog({
        title: 'Excluir card',
        message: `Tem certeza que deseja excluir <strong>${esc(card.front)}</strong>? Esta ação não pode ser desfeita.`,
        confirmLabel: 'Excluir',
        danger: true,
        onConfirm: () => {
          state.cards = state.cards.filter((c) => c.id !== card.id);
          persist();
          toast('Card excluído.');
          if (ui.currentId === card.id) loadNextCard();
          render();
          openManageModal();
        },
      });
    },
    'reset-stats': () => {
      confirmDialog({
        title: 'Resetar estatísticas',
        message: 'Zerar pontuação, dias seguidos (streak) e contadores de acertos/erros de todos os cards?',
        confirmLabel: 'Resetar',
        danger: true,
        onConfirm: () => {
          state.stats = { points: 0, streak: 0, lastGoalDate: null };
          state.daily.reviewedToday = 0;
          state.daily.goalBonusAwarded = false;
          for (const c of state.cards) {
            c.wrongCount = 0;
            c.correctCount = 0;
            c.lastWrongAt = null;
            c.lastWrongAnswer = '';
          }
          persist();
          render();
          toast('Estatísticas zeradas.');
        },
      });
    },
    'manage-cards': () => openManageModal(),
    'open-stats': () => openStatsModal(),
    'stats-filter': (el) => {
      ui.statsFilter = el.dataset.filter === 'all' ? 'all' : 'wrong';
      openStatsModal();
    },
    'train-card': (el) => {
      const card = getCard(el.dataset.id);
      if (!card) return;
      ui.infinite = true;
      ui.wrongOnly = false;
      ui.currentId = card.id;
      ui.dir = resolveDirection();
      ui.revealed = false;
      ui.typed = '';
      ui.usedHint = false;
      ui.isCorrect = null;
      ui.difficulty = null;
      ui.lastPoints = 0;
      closeModal();
      render();
    },
    'train-wrong': () => {
      ui.infinite = true;
      ui.wrongOnly = true;
      closeModal();
      loadNextCard();
      render();
    },
    'open-settings': () => openSettingsModal(),
    'test-notification': () => testNotification(),
    'toggle-infinite': () => {
      ui.infinite = !ui.infinite;
      if (!ui.infinite) ui.wrongOnly = false;
      loadNextCard();
      render();
    },
    next: () => nextCard(),
    speak: (el) => {
      const card = getCard(el.dataset.id);
      if (!card) return;
      if (!ui.revealed && el.dataset.field === 'front') ui.usedHint = true;
      if (!TTS.speak(card[el.dataset.field])) toast('Seu navegador não suporta áudio (Text-to-Speech).', 'error');
    },
    'close-modal': () => closeModal(),
    export: () => exportBackup(),
    import: () => $importInput.click(),
    'toggle-theme': () => toggleTheme(),
  };

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const handler = actions[el.dataset.action];
    if (handler) {
      e.preventDefault();
      handler(el, e);
    }
  });

  document.addEventListener('submit', (e) => {
    if (e.target.id === 'answer-form') {
      e.preventDefault();
      const input = document.getElementById('answer-input');
      verifyAnswer(input ? input.value : '');
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target.id === 'card-search') {
      ui.search = e.target.value;
      const list = document.getElementById('manage-list');
      if (list) list.innerHTML = renderManageList();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (ui.modalOpen) {
      if (e.key === 'Escape') closeModal();
      return;
    }

    const t = e.target;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (!ui.currentId || !ui.revealed) return;

    if ((e.key === 'Enter' || e.code === 'Space' || e.key === ' ') && !e.repeat) {
      e.preventDefault();
      nextCard();
    }
  });

  setInterval(() => {
    checkNotifications();
    if (!ui.modalOpen && !ui.revealed && !ui.currentId && !document.hidden) {
      loadNextCard();
      render();
    }
  }, 60 * 1000);

  // ======================================================================
  // Inicialização: abre direto no post-it principal
  // ======================================================================
  loadNextCard();
  render();
  checkNotifications();
})();
