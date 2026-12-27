/* =========================================================================
   tts.js — Text-to-Speech com a Web Speech API nativa (voz en-US)
   Exposto em: window.TTS
   ========================================================================= */
(function (global) {
  'use strict';

  const synth = global.speechSynthesis;
  const supported = !!synth && typeof global.SpeechSynthesisUtterance !== 'undefined';
  const LANG = 'en-US';

  let voice = null;

  /** Escolhe a melhor voz en-US disponível (as vozes carregam de forma assíncrona). */
  function pickVoice() {
    if (!supported) return;
    const voices = synth.getVoices();
    const norm = (v) => v.lang.replace('_', '-');
    voice =
      voices.find((v) => norm(v) === LANG && /Google|Samantha|Aria|Jenny|Natural/i.test(v.name)) ||
      voices.find((v) => norm(v) === LANG) ||
      voices.find((v) => norm(v).startsWith('en')) ||
      null;
  }

  if (supported) {
    pickVoice();
    if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', pickVoice);
    else synth.onvoiceschanged = pickVoice;
  }

  /** Fala um texto em inglês. Retorna false se não suportado ou se falhar. */
  function speak(text, { rate = 0.95 } = {}) {
    if (!supported || !text) return false;
    try {
      if (!voice) pickVoice();
      synth.cancel(); // interrompe qualquer fala anterior
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = LANG;
      utterance.rate = rate;
      if (voice) utterance.voice = voice;
      synth.speak(utterance);
      return true;
    } catch (_) {
      return false;
    }
  }

  function stop() {
    if (supported) synth.cancel();
  }

  global.TTS = Object.freeze({ supported, speak, stop });
})(window);
