import { GripVertical, MoreVertical } from "lucide-react";
import { motion, motionValue, type MotionValue } from "motion/react";
import type { KeyboardEvent, MouseEvent, PointerEvent as PointerReact } from "react";

import { Avatar } from "../components/ui/avatar";
import { Tooltip } from "../components/ui/Tooltip";
import { cn } from "../lib/cn";
import { NOME_PAPEL } from "../rotulos";
import type { NivelDeCargo, NoOrganograma } from "./api";
import { PontoDePresenca } from "./PessoasAtividade";

/** Fora do palco (bandeja) não há zoom: o ponto de ligação nem aparece, mas o valor neutro mantém o tipo simples. */
const SEM_ESCALA = motionValue(1);

export type Densidade = "compacto" | "detalhado";

/** O texto curto do nível: o cartão mostra "N2" e o leitor de tela lê o nome. */
export const NOME_DO_NIVEL: Record<NivelDeCargo, string> = {
  N1: "Deputado e chefia",
  N2: "Coordenação de área",
  N3: "Assessoria parlamentar",
  N4: "Apoio e estágio",
  ESP_AUDITORIA: "Auditoria",
  ESP_ADMIN: "Administração de identidade",
};
export const SIGLA_DO_NIVEL: Record<NivelDeCargo, string> = { N1: "N1", N2: "N2", N3: "N3", N4: "N4", ESP_AUDITORIA: "Aud.", ESP_ADMIN: "Adm." };

/**
 * O nível ganha cor própria (pares de etiqueta do tema, AA nos dois modos): quem olha o quadro lê a hierarquia sem ler a sigla.
 * N1 azul (institucional), N2 ciano, N3 cinza, N4 neutro e as funções especiais em roxo.
 */
const COR_DO_NIVEL: Record<NivelDeCargo, string> = {
  N1: "border-transparent bg-etiqueta-azul text-sobre-etiqueta-azul",
  N2: "border-transparent bg-etiqueta-ciano text-sobre-etiqueta-ciano",
  N3: "border-transparent bg-etiqueta-cinza text-sobre-etiqueta-cinza",
  N4: "border-borda-campo bg-trilho text-texto",
  ESP_AUDITORIA: "border-transparent bg-etiqueta-roxo text-sobre-etiqueta-roxo",
  ESP_ADMIN: "border-transparent bg-etiqueta-roxo text-sobre-etiqueta-roxo",
};

/** Cada área tem sempre a mesma cor de selo (pelo código), sem usar vermelho nem amarelo, que ficam para alerta. */
const CORES_DE_AREA = [
  "bg-etiqueta-azul text-sobre-etiqueta-azul",
  "bg-etiqueta-ciano text-sobre-etiqueta-ciano",
  "bg-etiqueta-verde text-sobre-etiqueta-verde",
  "bg-etiqueta-laranja text-sobre-etiqueta-laranja",
  "bg-etiqueta-roxo text-sobre-etiqueta-roxo",
] as const;
export function corDaArea(codigo: string): string {
  let h = 0;
  for (const c of codigo) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return CORES_DE_AREA[h % CORES_DE_AREA.length] ?? CORES_DE_AREA[0];
}

const ROTULO_PAPEL_FUNCIONAL: Record<string, string> = {
  coordenador: "Coordenação",
  assessor: "Assessoria",
  estagiario: "Estágio",
};
/** O rótulo do cartão quando a pessoa não tem cargo funcional escrito: o papel dela. */
export const rotuloDoPapel = (papel: string): string => NOME_PAPEL[papel] ?? ROTULO_PAPEL_FUNCIONAL[papel] ?? papel;

/** O número da versão da foto, tirado de `/pessoas/<id>/avatar?v=N` (o Avatar monta a URL sozinho). */
export function versaoDoAvatar(url: string | null | undefined): number | null {
  const m = url ? /[?&]v=(\d+)/.exec(url) : null;
  const n = m?.[1] ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

export interface CartaoProps {
  no: NoOrganograma;
  densidade: Densidade;
  /** false: a pessoa só aparece porque é gestora de quem está no filtro (borda tracejada, sem perder contraste do texto). */
  destaque: boolean;
  /** Nome do gestor (para o leitor de tela). */
  gestorNome: string | null;
  /** A sessão pode editar a árvore: mostra os pontos de ligação, a alça de arraste e o menu. */
  podeEditar: boolean;
  /** É o alvo do arraste neste instante (Amarelo Ouro). */
  alvo?: boolean;
  /** É quem está sendo arrastado (fica esmaecido no lugar). */
  arrastando?: boolean;
  /** O quadro deixa arrastar o cartão inteiro (cursor de "pegar"); o clique curto continua abrindo o perfil. */
  arrastavel?: boolean;
  aoAbrir: (id: string) => void;
  aoMenu?: (id: string, ponto: { x: number; y: number }, origem: HTMLElement) => void;
  aoIniciarLigacao?: (id: string, e: PointerReact<HTMLElement>) => void;
  /** Alça de arraste (só na bandeja "Sem gestor definido": ali o cartão ainda não está no quadro). */
  aoIniciarArraste?: (id: string, e: PointerReact<HTMLElement>) => void;
  /** Dentro do palco (que dá zoom no canvas): o inverso da escala, para o ponto de ligação manter o tamanho de tela. */
  contraEscala?: MotionValue<number>;
}

/**
 * Cartão de uma pessoa no organograma. O botão principal abre o perfil. Quem pode editar ganha, FORA do botão (HTML não
 * aceita botão dentro de botão): o menu "⋮", a alça de arraste e os pontos de ligação (saída embaixo, para puxar a linha até
 * um subordinado). `data-nopan` impede que o arraste do palco comece em cima do cartão.
 */
export function CartaoDoNo({ no, densidade, destaque, gestorNome, podeEditar, alvo = false, arrastando = false, arrastavel = false, aoAbrir, aoMenu, aoIniciarLigacao, aoIniciarArraste, contraEscala }: CartaoProps) {
  const cargo = no.titulo_cargo?.trim() || rotuloDoPapel(no.papel);
  const detalhado = densidade === "detalhado";
  const nomesDasAreas = no.areas.map((a) => a.nome).join(" · ");
  const ehDeputado = no.papel === "deputado";
  const inversa = contraEscala ?? SEM_ESCALA;
  const editavel = podeEditar && no.pode_mover;
  const medida = detalhado ? "h-24 w-80" : "h-[4.5rem] w-72";

  function abrirMenu(e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, ponto: { x: number; y: number }) {
    if (!podeEditar || !aoMenu) return;
    e.preventDefault();
    aoMenu(no.id, ponto, e.currentTarget);
  }

  return (
    <div
      data-nopan=""
      data-no-cartao={no.id}
      data-arrastando={arrastando ? "true" : undefined}
      className={cn("group/cartao relative", medida, arrastando && "opacity-40")}
      onContextMenu={(e) => abrirMenu(e, { x: e.clientX, y: e.clientY })}
      onKeyDown={(e) => {
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          const r = e.currentTarget.getBoundingClientRect();
          abrirMenu(e, { x: r.left + 24, y: r.top + 24 });
        }
      }}
    >
      <button
        type="button"
        data-cartao-no={no.id}
        data-alvo={alvo ? "true" : undefined}
        aria-label={`Abrir o perfil de ${no.nome}, ${cargo}${nomesDasAreas ? `, ${nomesDasAreas}` : ""}, ${NOME_DO_NIVEL[no.nivel]}, ${no.online ? "online agora" : "fora do sistema"}${gestorNome ? `, reporta a ${gestorNome}` : ""}`}
        onClick={() => aoAbrir(no.id)}
        className={cn(
          "flex size-full shrink-0 cursor-pointer items-center gap-3 overflow-hidden rounded-painel border bg-superficie px-3 text-left text-texto transicao",
          editavel ? (aoIniciarArraste ? "pr-9 pl-8" : "pr-9") : "",
          arrastavel ? "cursor-grab active:cursor-grabbing" : "",
          "active:scale-[0.99] motion-reduce:active:scale-100 [@media(any-hover:hover)]:hover:border-texto-fraco [@media(any-hover:hover)]:hover:bg-selecao",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foco",
          medida,
          "border-borda-cartao",
          no.nivel === "N1" && "border-texto-fraco",
          ehDeputado && "border-2 border-primaria",
          !destaque && "border-dashed",
          alvo && "border-marca-azul ring-2 ring-marca-ouro",
        )}
      >
        <Avatar nome={no.nome} usuarioId={no.id} versao={versaoDoAvatar(no.avatar_url)} tamanho="medio" decorativo />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <PontoDePresenca online={no.online} />
            <span className="truncate text-sm font-semibold">{no.nome}</span>
          </span>
          <span className="block truncate text-xs text-texto-fraco">{cargo}</span>
          {no.areas.length > 0 && (
            <Tooltip content={nomesDasAreas} className="min-w-0">
              <span data-areas-do-no className="mt-0.5 flex min-w-0 gap-1 overflow-hidden">
                {no.areas.map((a) => (
                  <span key={a.codigo} className={cn("min-w-0 truncate rounded-pilula px-2 py-px text-[0.6875rem] font-medium", corDaArea(a.codigo))}>
                    {a.nome}
                  </span>
                ))}
              </span>
            </Tooltip>
          )}
          {detalhado && no.handle && <span className="block truncate font-mono text-[0.6875rem] text-texto-fraco">@{no.handle}</span>}
          {detalhado && <span className="block truncate text-[0.6875rem] text-texto-fraco">{NOME_DO_NIVEL[no.nivel]}</span>}
        </span>
        <Tooltip content={NOME_DO_NIVEL[no.nivel]} className="shrink-0">
          <span className={cn("shrink-0 rounded-pilula border px-2 py-0.5 font-mono text-[0.6875rem] font-semibold tabular-nums", COR_DO_NIVEL[no.nivel])}>
            {SIGLA_DO_NIVEL[no.nivel]}
          </span>
        </Tooltip>
      </button>

      {podeEditar && aoMenu && (
        <button
          type="button"
          aria-label={`Mais ações de ${no.nome}`}
          aria-haspopup="menu"
          data-menu-no={no.id}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            abrirMenu(e, { x: r.left, y: r.bottom + 4 });
          }}
          className="absolute top-1 right-1 inline-flex size-7 cursor-pointer [@media(any-pointer:coarse)]:size-10 items-center justify-center rounded-full border border-transparent bg-transparent text-texto-fraco transicao hover:bg-trilho hover:text-texto focus-visible:outline-2 focus-visible:outline-foco"
        >
          <MoreVertical aria-hidden="true" focusable="false" size={16} />
        </button>
      )}
      {editavel && aoIniciarArraste && (
        <Tooltip content="Arraste para levar ao quadro">
          <span
            role="presentation"
            data-alca-no={no.id}
            onPointerDown={(e) => aoIniciarArraste(no.id, e)}
            className="absolute top-1/2 left-0.5 inline-flex h-10 w-6 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-campo text-texto-fraco transicao hover:bg-trilho hover:text-texto active:cursor-grabbing"
          >
            <GripVertical aria-hidden="true" focusable="false" size={16} />
          </span>
        </Tooltip>
      )}
      {podeEditar && aoIniciarLigacao && (
        <Tooltip content="Ligar: puxe a linha até quem passa a reportar a esta pessoa">
          <motion.span
            role="presentation"
            data-ponto-saida={no.id}
            style={{ scale: inversa }}
            onPointerDown={(e) => aoIniciarLigacao(no.id, e)}
            className="group/ponto absolute -bottom-3 left-1/2 inline-flex size-6 -translate-x-1/2 cursor-crosshair touch-none items-center justify-center [@media(any-pointer:coarse)]:size-10"
          >
            <span className="size-4 rounded-full border-2 border-borda-campo bg-superficie opacity-60 transicao group-hover/cartao:opacity-100 group-hover/ponto:border-marca-ouro group-hover/ponto:bg-marca-ouro" />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-full left-1/2 -translate-x-1/2 rounded-campo bg-superficie px-1.5 py-px text-[0.6875rem] font-semibold text-texto opacity-0 shadow-cartao transicao [@media(any-hover:hover)]:group-hover/ponto:opacity-100"
            >
              Ligar
            </span>
          </motion.span>
        </Tooltip>
      )}
      {podeEditar && (
        <span
          role="presentation"
          aria-hidden="true"
          data-ponto-entrada={no.id}
          className="absolute -top-2 left-1/2 size-3 -translate-x-1/2 rounded-full border-2 border-borda-campo bg-superficie opacity-0 transicao group-hover/cartao:opacity-100 [@media(any-hover:none)]:opacity-100"
        />
      )}
      {alvo && (
        <span
          aria-hidden="true"
          data-selo-alvo=""
          className="pointer-events-none absolute -top-3 left-3 z-10 rounded-pilula bg-marca-ouro px-2 py-0.5 text-[0.6875rem] font-bold text-marca-azul shadow-cartao"
        >
          Soltar aqui
        </span>
      )}
    </div>
  );
}
