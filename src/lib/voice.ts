/**
 * Fala as instruções de navegação usando a voz do próprio aparelho (Web Speech
 * API). Não depende de servidor nem de chave, e funciona offline depois de
 * instalado.
 */

let cachedVoice: SpeechSynthesisVoice | null = null;
let voicesHooked = false;

export function voiceAvailable(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

function pickVoice(): SpeechSynthesisVoice | null {
  const synth = window.speechSynthesis;
  const voices = synth.getVoices();
  if (!voices.length) {
    // No Android/Chrome a lista de vozes chega depois; reconsulta uma vez.
    if (!voicesHooked) {
      voicesHooked = true;
      synth.addEventListener("voiceschanged", () => { cachedVoice = null; }, { once: true });
    }
    return null;
  }
  if (cachedVoice) return cachedVoice;
  cachedVoice =
    voices.find((v) => v.lang?.toLowerCase().startsWith("pt-br")) ??
    voices.find((v) => v.lang?.toLowerCase().startsWith("pt")) ??
    null;
  return cachedVoice;
}

/** Diz um texto em português, interrompendo a fala anterior. */
export function speak(text: string) {
  if (!voiceAvailable() || !text) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = pickVoice();
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang ?? "pt-BR";
  utterance.rate = 1;
  utterance.pitch = 1;
  synth.speak(utterance);
}

export function stopSpeaking() {
  if (voiceAvailable()) window.speechSynthesis.cancel();
}

/**
 * iOS só libera a fala depois de um toque do usuário. Chame isto dentro do
 * clique que inicia o trajeto, com volume zerado, para "destravar" a voz.
 */
export function unlockVoice() {
  if (!voiceAvailable()) return;
  const utterance = new SpeechSynthesisUtterance(" ");
  utterance.volume = 0;
  window.speechSynthesis.speak(utterance);
}
