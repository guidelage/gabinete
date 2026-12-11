import { Cable, LayoutGrid, Link2Off, LocateFixed, PackageOpen, Pencil, Repeat2, UserPlus, UserRound } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Avatar } from "../components/ui/avatar";
import { Dialog } from "../components/ui/dialog";
import { cn } from "../lib/cn";
import type { NoOrganograma } from "./api";
import { NOME_DO_NIVEL, rotuloDoPapel, versaoDoAvatar } from "./OrganogramaCartao";

export type AcaoDoMenu = "perfil" | "adicionar" | "trocar" | "desvincular" | "retirar" | "cargo";
export type AcaoDoQuadro = "adicionar-aqui" | "conectar" | "auto-organizar" | "centralizar";

interface ItemDoMenu<A extends string> {
  acao: A;
  rotulo: string;
  icone: ReactNode;
  desabilitado: boolean;
  /** Por que o item está desabilitado (aparece sob o rótulo e é lido junto com ele). */
  motivo?: string | undefined;
}

const ICONE = { "aria-hidden": true, focusable: false, size: 16 } as const;

interface MenuFlutuanteProps<A extends string> {
  /** Nome do menu para o leitor de tela. */
  rotulo: string;
  /** Linha de título no topo do menu. */
  titulo: string;
  /** Marca do menu no DOM (`data-menu-organograma`): o id da pessoa ou "quadro". */
  marca: string;
  ponto: { x: number; y: number };
  itens: ItemDoMenu<A>[];
  aoEscolher: (acao: A) => void;
  aoFechar: () => void;
}

/**
 * Menu de contexto flutuante (botão direito, tecla Menu ou o botão "⋮"): setas, Home, End e Esc seguem o padrão de menu e
 * clicar fora fecha. Montado no `document.body` e posicionado por transformação (sem estilo inline), sempre dentro da janela.
 */
function MenuFlutuante<A extends string>({ rotulo, titulo, marca, ponto, itens, aoEscolher, aoFechar }: MenuFlutuanteProps<A>) {
  const reduzido = Boolean(useReducedMotion());
  const lista = useRef<HTMLDivElement>(null);
  const idBase = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  useEffect(() => {
    // Quem abriu o menu (o "⋮", o cartão ou o quadro) recebe o foco de volta ao fechar. Se a escolha abre um diálogo, ele pega o
    // foco logo depois (os efeitos de montagem rodam depois deste fechamento) e devolve ao mesmo lugar ao terminar.
    const gatilho = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    lista.current?.querySelector<HTMLElement>("[role='menuitem']:not([aria-disabled='true'])")?.focus();
    const fora = (e: PointerEvent) => {
      const alvo = e.target as Element | null;
      // O próprio "⋮" decide no clique: sem isto ele fecharia no pointerdown e reabriria no click.
      if (alvo?.closest?.("[data-menu-no]")) return;
      if (!lista.current?.contains(alvo as Node)) aoFechar();
    };
    const tecla = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        aoFechar();
      }
    };
    document.addEventListener("pointerdown", fora, true);
    document.addEventListener("keydown", tecla);
    return () => {
      document.removeEventListener("pointerdown", fora, true);
      document.removeEventListener("keydown", tecla);
      if (gatilho?.isConnected && (document.activeElement === null || document.activeElement === document.body || lista.current?.contains(document.activeElement))) gatilho.focus();
    };
  }, [aoFechar]);

  function aoTeclar(e: React.KeyboardEvent<HTMLDivElement>) {
    const abertos = [...(lista.current?.querySelectorAll<HTMLElement>("[role='menuitem']:not([aria-disabled='true'])") ?? [])];
    const i = abertos.indexOf(document.activeElement as HTMLElement);
    const ir = (j: number) => abertos[(j + abertos.length) % abertos.length]?.focus();
    if (e.key === "ArrowDown") ir(i + 1);
    else if (e.key === "ArrowUp") ir(i - 1);
    else if (e.key === "Home") ir(0);
    else if (e.key === "End") ir(abertos.length - 1);
    else if (e.key === "Tab") aoFechar();
    else return;
    if (e.key !== "Tab") e.preventDefault();
  }

  // Mantém o menu dentro da janela (as medidas do menu são fixas: 15rem de largura).
  const largura = 240;
  const altura = 44 + itens.length * 36 + itens.filter((i) => i.desabilitado && i.motivo).length * 16;
  const x = Math.max(8, Math.min(ponto.x, (typeof window === "undefined" ? 1024 : window.innerWidth) - largura - 8));
  const y = Math.max(8, Math.min(ponto.y, (typeof window === "undefined" ? 768 : window.innerHeight) - altura - 8));

  return createPortal(
    <motion.div
      ref={lista}
      role="menu"
      aria-label={rotulo}
      data-menu-organograma={marca}
      onKeyDown={aoTeclar}
      initial={reduzido ? false : { opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1, x, y }}
      transition={reduzido ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 32, mass: 0.7 }}
      className="fixed top-0 left-0 z-[70] w-60 origin-top-left rounded-painel border border-borda-cartao bg-superficie p-1.5 shadow-cartao"
    >
      <p className="m-0 truncate px-2.5 pt-1 pb-1.5 text-xs font-semibold text-texto-fraco">{titulo}</p>
      {itens.map((item) => (
        <button
          key={item.acao}
          type="button"
          role="menuitem"
          data-acao={item.acao}
          aria-disabled={item.desabilitado ? "true" : undefined}
          aria-describedby={item.desabilitado && item.motivo ? `${idBase}-${item.acao}` : undefined}
          tabIndex={-1}
          onClick={() => {
            if (item.desabilitado) return;
            aoEscolher(item.acao);
          }}
          className={cn(
            "flex w-full cursor-pointer items-center gap-2.5 rounded-campo border-0 bg-transparent px-2.5 py-2 text-left text-sm text-texto transicao",
            "[@media(any-hover:hover)]:hover:bg-selecao focus-visible:bg-selecao focus-visible:outline-2 focus-visible:outline-foco",
            item.desabilitado && "cursor-not-allowed opacity-50",
          )}
        >
          {item.icone}
          <span className="min-w-0 flex-1">
            {item.rotulo}
            {item.desabilitado && item.motivo && (
              <span id={`${idBase}-${item.acao}`} className="block text-xs font-normal text-texto-fraco">
                {item.motivo}
              </span>
            )}
          </span>
        </button>
      ))}
    </motion.div>,
    document.body,
  );
}

interface MenuProps {
  no: NoOrganograma;
  ponto: { x: number; y: number };
  /** Se a sessão pode mexer neste cartão (pode_mover). */
  podeMover: boolean;
  temGestor: boolean;
  /** A pessoa pode voltar para a bandeja "Sem gestor definido" (não é do topo e ninguém reporta a ela). */
  podeRetirar: boolean;
  /** Por que "Retirar do quadro" não está disponível (mostrado sob o item). */
  motivoRetirar?: string;
  aoEscolher: (acao: AcaoDoMenu) => void;
  aoFechar: () => void;
}

/**
 * Menu do cartão: "Abrir perfil" vale para todos; quem edita o quadro ainda pode usar o cartão como gestor ("Adicionar
 * subordinado existente"), e quem pode mover ESTA pessoa ganha o resto (conectar a outro gestor, desconectar, retirar do
 * quadro e editar o cargo).
 */
export function MenuDoCartao({ no, ponto, podeMover, temGestor, podeRetirar, motivoRetirar, aoEscolher, aoFechar }: MenuProps) {
  const item = (acao: AcaoDoMenu, rotulo: string, icone: ReactNode, desabilitado = false, motivo?: string): ItemDoMenu<AcaoDoMenu> => ({ acao, rotulo, icone, desabilitado, motivo });
  const itens: ItemDoMenu<AcaoDoMenu>[] = [
    item("perfil", "Abrir perfil", <UserRound {...ICONE} />),
    item("adicionar", "Adicionar subordinado existente", <UserPlus {...ICONE} />),
    ...(podeMover
      ? [
          item("trocar", "Conectar a outro gestor", <Repeat2 {...ICONE} />),
          item("desvincular", "Desconectar ligação", <Link2Off {...ICONE} />, !temGestor, "Esta pessoa já está sem gestor"),
          item("retirar", "Retirar do quadro (bandeja)", <PackageOpen {...ICONE} />, !podeRetirar, motivoRetirar),
          item("cargo", "Editar cargo", <Pencil {...ICONE} />),
        ]
      : []),
  ];
  return <MenuFlutuante rotulo={`Ações de ${no.nome}`} titulo={no.nome} marca={no.id} ponto={ponto} itens={itens} aoEscolher={aoEscolher} aoFechar={aoFechar} />;
}

interface MenuQuadroProps {
  ponto: { x: number; y: number };
  aoEscolher: (acao: AcaoDoQuadro) => void;
  aoFechar: () => void;
}

/** Menu do espaço vazio do quadro (botão direito fora de qualquer cartão): só para quem edita o organograma. */
export function MenuDoQuadro({ ponto, aoEscolher, aoFechar }: MenuQuadroProps) {
  const itens: ItemDoMenu<AcaoDoQuadro>[] = [
    { acao: "adicionar-aqui", rotulo: "Adicionar pessoa aqui", icone: <UserPlus {...ICONE} />, desabilitado: false },
    { acao: "conectar", rotulo: "Conectar duas pessoas", icone: <Cable {...ICONE} />, desabilitado: false },
    { acao: "auto-organizar", rotulo: "Auto-organizar", icone: <LayoutGrid {...ICONE} />, desabilitado: false },
    { acao: "centralizar", rotulo: "Centralizar visualização", icone: <LocateFixed {...ICONE} />, desabilitado: false },
  ];
  return <MenuFlutuante rotulo="Ações do quadro" titulo="Quadro do organograma" marca="quadro" ponto={ponto} itens={itens} aoEscolher={aoEscolher} aoFechar={aoFechar} />;
}

export interface OpcaoDoSeletor {
  no: NoOrganograma;
  /** Linha de contexto: "Sem gestor definido" ou "Hoje reporta a Fulana". */
  situacao: string;
  semGestor: boolean;
}

interface SeletorProps {
  titulo: string;
  sobretitulo: string;
  /** Aviso fixo no topo (por exemplo, que só entra quem já tem conta). */
  aviso: string;
  opcoes: OpcaoDoSeletor[];
  aoEscolher: (id: string) => void;
  aoFechar: () => void;
}

/**
 * Seletor rápido de pessoas JÁ EXISTENTES e ativas na plataforma (a lista vem do próprio organograma, que só traz quem tem
 * conta ativa): quem está sem gestor vem primeiro; quem hoje reporta a outra pessoa vem depois, com o aviso claro de que será
 * puxado do outro ramo. Nunca cria pessoa nova.
 */
export function SeletorDePessoa({ titulo, sobretitulo, aviso, opcoes, aoEscolher, aoFechar }: SeletorProps) {
  const [busca, setBusca] = useState("");
  const idBusca = useId();
  const visiveis = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return opcoes
      .filter((o) => termo === "" || o.no.nome.toLowerCase().includes(termo) || (o.no.handle ?? "").toLowerCase().includes(termo))
      .sort((a, b) => Number(b.semGestor) - Number(a.semGestor) || a.no.nome.localeCompare(b.no.nome, "pt-BR"));
  }, [opcoes, busca]);
  return createPortal(
    <Dialog aberto aoFechar={aoFechar} sobretitulo={sobretitulo} titulo={titulo}>
      <div className="space-y-3" data-seletor-pessoa="">
        <p className="m-0 rounded-campo border border-borda-cartao bg-trilho px-3 py-2 text-xs text-texto-fraco">{aviso}</p>
        <label htmlFor={idBusca} className="sr-only">
          Buscar pessoa
        </label>
        <input
          id={idBusca}
          type="search"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Buscar pela equipe"
          autoComplete="off"
          className="h-9 w-full rounded-pilula border border-borda-campo bg-superficie px-3 text-sm text-texto transicao placeholder:text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
        />
        <ul aria-label="Pessoas da equipe" className="m-0 max-h-72 list-none space-y-1 overflow-y-auto p-0">
          {visiveis.map(({ no, situacao, semGestor }) => (
            <li key={no.id}>
              <button
                type="button"
                data-opcao-pessoa={no.id}
                onClick={() => aoEscolher(no.id)}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-campo border border-borda-cartao bg-superficie px-2.5 py-1.5 text-left transicao [@media(any-hover:hover)]:hover:bg-selecao focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foco"
              >
                <Avatar nome={no.nome} usuarioId={no.id} versao={versaoDoAvatar(no.avatar_url)} tamanho="medio" decorativo />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-texto">{no.nome}</span>
                  <span className="block truncate text-xs text-texto-fraco">{no.titulo_cargo ?? rotuloDoPapel(no.papel)} · {NOME_DO_NIVEL[no.nivel]}</span>
                </span>
                <span
                  className={cn(
                    "shrink-0 rounded-pilula border px-2 py-0.5 text-[0.6875rem] font-medium",
                    semGestor ? "border-borda-campo bg-trilho text-texto" : "border-borda-cartao bg-superficie text-texto-fraco",
                  )}
                >
                  {situacao}
                </span>
              </button>
            </li>
          ))}
          {visiveis.length === 0 && <li className="px-2 py-3 text-center text-sm text-texto-fraco">Ninguém disponível.</li>}
        </ul>
      </div>
    </Dialog>,
    document.body,
  );
}
