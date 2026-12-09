// Aviso sonoro curto do sininho (PR #50): Web Audio API, sem arquivo de áudio e sem biblioteca. Dois tons suaves de
// seno (~0,25 s no total) com envelope rápido, baixo volume. Falha em silêncio onde não há áudio (testes, navegador sem
// Web Audio) ou onde o navegador ainda não liberou o som (política de autoplay): o aviso visual segue valendo.

type ConstrutorDeAudio = typeof AudioContext;

let contexto: AudioContext | null = null;

function obterContexto(): AudioContext | null {
  if (contexto !== null) return contexto;
  const Construtor: ConstrutorDeAudio | undefined =
    typeof window === "undefined"
      ? undefined
      : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: ConstrutorDeAudio }).webkitAudioContext);
  if (Construtor === undefined) return null;
  try {
    contexto = new Construtor();
  } catch {
    contexto = null;
  }
  return contexto;
}

const VOLUME = 0.06;
type Tom = { hz: number; inicio: number; duracao: number };
const TONS_AVISO: readonly Tom[] = [
  { hz: 880, inicio: 0, duracao: 0.12 },
  { hz: 1174.66, inicio: 0.09, duracao: 0.16 },
];
/** Envio de mensagem do chat: um toque só, mais grave e curto que o aviso (um "tuc" discreto). */
const TONS_ENVIO: readonly Tom[] = [{ hz: 660, inicio: 0, duracao: 0.09 }];

function tocar(tons: readonly Tom[], volume: number): boolean {
  const ctx = obterContexto();
  if (ctx === null) return false;
  try {
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    const t0 = ctx.currentTime;
    for (const tom of tons) {
      const osc = ctx.createOscillator();
      const ganho = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = tom.hz;
      const ini = t0 + tom.inicio;
      ganho.gain.setValueAtTime(0.0001, ini);
      ganho.gain.exponentialRampToValueAtTime(volume, ini + 0.015);
      ganho.gain.exponentialRampToValueAtTime(0.0001, ini + tom.duracao);
      osc.connect(ganho).connect(ctx.destination);
      osc.start(ini);
      osc.stop(ini + tom.duracao + 0.02);
    }
    return true;
  } catch {
    return false;
  }
}

/** Toca o aviso (notificação, mensagem recebida). Devolve `true` se mandou o som ao áudio do navegador. */
export function tocarAviso(): boolean {
  return tocar(TONS_AVISO, VOLUME);
}

/** Toca o som discreto de envio do chat. Devolve `true` se mandou o som ao áudio do navegador. */
export function tocarEnvio(): boolean {
  return tocar(TONS_ENVIO, VOLUME * 0.8);
}
