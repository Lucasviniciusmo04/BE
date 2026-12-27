/* =========================================================================
   utils.js — funções utilitárias genéricas (sem dependências)
   Exposto em: window.Utils
   ========================================================================= */
(function (global) {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;

  /** Gera um ID único. */
  function uid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  /** Escapa texto para inserção segura em HTML (evita XSS). */
  function escapeHtml(value) {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(value ?? '').replace(/[&<>"']/g, (ch) => map[ch]);
  }

  /** Timestamp da meia-noite (horário local) do dia do timestamp informado. */
  function startOfDay(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  /** Meia-noite local de `days` dias após o dia de `ts` (seguro com horário de verão). */
  function addDays(ts, days) {
    const d = new Date(startOfDay(ts));
    d.setDate(d.getDate() + days);
    return d.getTime();
  }

  /** Diferença em dias de calendário entre dois timestamps. */
  function calendarDaysBetween(a, b) {
    return Math.round((startOfDay(b) - startOfDay(a)) / DAY_MS);
  }

  /** Plural simples em português. */
  function plural(n, singular, pluralForm) {
    return n === 1 ? singular : pluralForm;
  }

  /** Texto amigável para a data da próxima revisão (ex.: "amanhã", "em 3 dias"). */
  function formatDueLabel(ts, now = Date.now()) {
    if (ts <= now) return 'Pendente';
    const diffMin = Math.ceil((ts - now) / 60000);
    if (diffMin < 60) return `em ${diffMin} min`;
    const days = calendarDaysBetween(now, ts);
    if (days === 0) return `em ${Math.round(diffMin / 60)} h`;
    if (days === 1) return 'amanhã';
    if (days < 30) return `em ${days} dias`;
    if (days < 365) {
      const m = Math.round(days / 30);
      return `em ${m} ${plural(m, 'mês', 'meses')}`;
    }
    const y = (days / 365).toFixed(1).replace('.', ',');
    return `em ${y} anos`;
  }

  /** Data de hoje no formato AAAA-MM-DD (usada no nome do backup). */
  function todayISO() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  global.Utils = {
    DAY_MS,
    uid,
    escapeHtml,
    startOfDay,
    addDays,
    calendarDaysBetween,
    plural,
    formatDueLabel,
    todayISO,
  };
})(window);
