// Apoio dos testes das telas da Mesa (só importado por *.test.tsx): DOM do happy-dom, raiz React e cliente falso.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";

import type {
  Anexo,
  Area,
  Card,
  Checklist,
  ClienteMesa,
  Comentario,
  ConviteCard,
  CorEtiqueta,
  ElegivelConvite,
  Etiqueta,
  EtiquetaCard,
  EstadoSeguir,
  FaixaDeAtividade,
  Falha,
  FiltrosQuadro,
  ItemChecklist,
  LinkCard,
  Membro,
  Mencionavel,
  Pagina,
  PedidoCalendario,
  RespostaCalendario,
  Resultado,
  Resumo,
  Status,
  TipoCard,
} from "./api";

declare global {
  // Avisa o React 19 de que act() roda num ambiente de teste.
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export const EU = "00000000-0000-4000-8000-000000000003";
export const ESTAGIARIA = "00000000-0000-4000-8000-000000000005";
export const CHEFIA = "00000000-0000-4000-8000-000000000002";
export const AREA_ATEND = "a0000000-0000-4000-8000-000000000001";
export const AREA_FISC = "a0000000-0000-4000-8000-000000000002";

export function area(parcial: Partial<Area> & Pick<Area, "id" | "codigo" | "nome">): Area {
  return {
    ve_cards: true,
    membro: false,
    pode_escrever: true,
    pode_concluir: true,
    coordena: false,
    gere_etiquetas: false,
    gere_etiquetas_gabinete: false,
    ...parcial,
  };
}

let ne = 0;
/** Etiqueta do catálogo para os testes (da área de Atendimento por padrão). */
export function etiqueta(parcial: Partial<Etiqueta> = {}): Etiqueta {
  ne += 1;
  return {
    id: `e1000000-0000-4000-8000-${String(ne).padStart(12, "0")}`,
    area_id: AREA_ATEND,
    nome: `Etiqueta ${ne}`,
    cor: "azul" as CorEtiqueta,
    ativa: true,
    pode_gerir: false,
    em_uso: 0,
    ...parcial,
  };
}

export const noCard = ({ id, area_id, nome, cor, ativa }: Etiqueta): EtiquetaCard => ({ id, area_id, nome, cor, ativa });

let n = 0;
export function card(parcial: Partial<Card> = {}): Card {
  n += 1;
  // Nome e foto do responsável vêm do próprio card (resolvidos no banco): por padrão, os do membro de teste com esse id.
  const dono = MEMBROS.find((m) => m.id === parcial.responsavel_id);
  return {
    id: `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    titulo: `Card ${n}`,
    descricao: "",
    area_id: AREA_ATEND,
    area_codigo: "atendimento",
    responsavel_id: null,
    responsavel_nome: dono?.nome ?? null,
    responsavel_avatar_versao: dono?.avatar_versao ?? null,
    origem: "rotina",
    rotina_descricao: "r",
    status: "a_fazer",
    prioridade: "media",
    prazo_interno: null,
    confidencialidade: "interno",
    versao: 1,
    criado_por: EU,
    criado_em: `2026-11-29T10:00:${String(n % 60).padStart(2, "0")}+00:00`,
    cancelado_motivo: null,
    checklists: [],
    ultima_atividade_em: "2026-11-29T10:00:00+00:00",
    sla_vence_em: null,
    sla_primeira_acao_vence_em: null,
    sla_situacao: null,
    sla_relogio: null,
    comentarios_total: 0,
    links_total: 0,
    anexos_total: 0,
    situacao_prazo: null,
    etiquetas: [],
    ...parcial,
    checklists_total: parcial.checklists_total ?? parcial.checklists?.length ?? 0,
    checklist_total: parcial.checklist_total ?? parcial.checklists?.reduce((t, c) => t + c.itens.length, 0) ?? 0,
    checklist_feitos:
      parcial.checklist_feitos ?? parcial.checklists?.reduce((t, c) => t + c.itens.filter((i) => i.feito).length, 0) ?? 0,
    tem_descricao: parcial.tem_descricao ?? Boolean(parcial.descricao?.trim()),
  };
}

let nc = 0;
/** Checklist para os testes: `itens` aceita só o texto e o `feito` (os ids saem sozinhos). */
export function checklist(
  parcial: Partial<Omit<Checklist, "itens">> & { itens?: { texto: string; feito?: boolean }[] } = {},
): Checklist {
  nc += 1;
  const { itens = [], ...resto } = parcial;
  return {
    id: `d0000000-0000-4000-8000-${String(nc).padStart(12, "0")}`,
    tarefa_id: "c0000000-0000-4000-8000-000000000001",
    titulo: `Checklist ${nc}`,
    posicao: nc,
    itens: itens.map(
      (i, j): ItemChecklist => ({
        id: `d1000000-0000-4000-8000-${String(nc * 100 + j).padStart(12, "0")}`,
        texto: i.texto,
        feito: i.feito ?? false,
      }),
    ),
    ...resto,
  };
}

let na = 0;
/** Anexo para os testes: uma imagem PNG de 48 KB por padrão. */
export function anexo(parcial: Partial<Anexo> = {}): Anexo {
  na += 1;
  return {
    id: `b0000000-0000-4000-8000-${String(na).padStart(12, "0")}`,
    tarefa_id: "c0000000-0000-4000-8000-000000000001",
    nome: `foto-${na}.png`,
    tipo_mime: "image/png",
    tamanho_bytes: 49_152,
    largura: 800,
    altura: 600,
    tem_miniatura: true,
    criado_por: EU,
    criado_em: "2026-12-03T10:00:00+00:00",
    ...parcial,
  };
}

export const MEMBROS: Membro[] = [
  { id: CHEFIA, nome: "Chefia Teste", avatar_versao: null, papel_na_area: null, chefia: true },
  { id: EU, nome: "Coordenadora Atend.", avatar_versao: null, papel_na_area: "coordenador", chefia: false },
  { id: ESTAGIARIA, nome: "Estagiária Atend.", avatar_versao: null, papel_na_area: "estagiario", chefia: false },
];

export const ok = <T,>(dados: T): Resultado<T> => ({ ok: true, dados });
export const falha = (status: number, codigo: string): Falha => ({ ok: false, status, codigo });
export const pagina = (itens: Card[], proximo_cursor: string | null = null): Resultado<Pagina> =>
  ok({ itens, proximo_cursor });

/** Cliente falso: cada método é um vi.fn com resposta padrão vazia; o teste troca o que precisar. */
export function clienteFalso(sobrescrever: Partial<Record<keyof ClienteMesa, unknown>> = {}) {
  const base = {
    areas: vi.fn(async () => ok<Area[]>([])),
    membros: vi.fn(async () => ok<Membro[]>(MEMBROS)),
    tipos: vi.fn(async (_area: string) => ok<TipoCard[]>([])),
    comentarios: vi.fn(async (_card: string) => ok<Comentario[]>([])),
    comentar: vi.fn(
      async (_card: string, _texto: string, _mencionados?: string[]): Promise<Resultado<Comentario>> => falha(500, "http_500"),
    ),
    seguir: vi.fn(async (_card: string): Promise<Resultado<EstadoSeguir>> => ok({ seguindo: false, total: 1 })),
    definirSeguir: vi.fn(
      async (_card: string, seguindo: boolean): Promise<Resultado<EstadoSeguir>> => ok({ seguindo, total: seguindo ? 2 : 1 }),
    ),
    convites: vi.fn(async (_card: string) => ok<ConviteCard[]>([])),
    elegiveisConvite: vi.fn(async (_card: string) => ok<ElegivelConvite[]>([])),
    convidar: vi.fn(
      async (_card: string, _alvo: { usuario_id: string } | { handle: string }): Promise<Resultado<ConviteCard>> =>
        falha(500, "http_500"),
    ),
    revogarConvite: vi.fn(async (_card: string, _usuario: string): Promise<Resultado<null>> => ok(null)),
    mencionaveis: vi.fn(async (_card: string) => ok<Mencionavel[]>([])),
    links: vi.fn(async (_card: string) => ok<LinkCard[]>([])),
    incluirLink: vi.fn(
      async (_card: string, _l: { titulo: string; url: string }): Promise<Resultado<LinkCard>> => falha(500, "http_500"),
    ),
    removerLink: vi.fn(async (_card: string, _link: string): Promise<Resultado<null>> => ok(null)),
    checklists: vi.fn(async (_card: string) => ok<Checklist[]>([])),
    criarChecklist: vi.fn(
      async (_card: string, _titulo: string): Promise<Resultado<Checklist>> => falha(500, "http_500"),
    ),
    reordenarChecklists: vi.fn(
      async (_card: string, _ids: string[]): Promise<Resultado<Checklist[]>> => falha(500, "http_500"),
    ),
    renomearChecklist: vi.fn(
      async (_id: string, _titulo: string): Promise<Resultado<Checklist>> => falha(500, "http_500"),
    ),
    removerChecklist: vi.fn(async (_id: string): Promise<Resultado<null>> => ok(null)),
    incluirItem: vi.fn(async (_id: string, _texto: string): Promise<Resultado<Checklist>> => falha(500, "http_500")),
    mudarItem: vi.fn(
      async (_id: string, _m: { texto?: string; feito?: boolean }): Promise<Resultado<Checklist>> => falha(500, "http_500"),
    ),
    removerItem: vi.fn(async (_id: string): Promise<Resultado<null>> => ok(null)),
    anexos: vi.fn(async (_card: string) => ok<Anexo[]>([])),
    enviarAnexo: vi.fn(async (_card: string, _arquivo: File): Promise<Resultado<Anexo>> => falha(500, "http_500")),
    removerAnexo: vi.fn(async (_card: string, _anexo: string): Promise<Resultado<null>> => ok(null)),
    etiquetas: vi.fn(async (_area: string, _inativas?: boolean) => ok<Etiqueta[]>([])),
    criarEtiqueta: vi.fn(
      async (_n: { area_id: string | null; nome: string; cor: CorEtiqueta }): Promise<Resultado<Etiqueta>> =>
        falha(500, "http_500"),
    ),
    mudarEtiqueta: vi.fn(
      async (_id: string, _m: boolean | { ativa?: boolean; nome?: string; cor?: CorEtiqueta }): Promise<Resultado<Etiqueta>> =>
        falha(500, "http_500"),
    ),
    excluirEtiqueta: vi.fn(async (_id: string): Promise<Resultado<null>> => ok(null)),
    etiquetasDoCard: vi.fn(async (_card: string) => ok<EtiquetaCard[]>([])),
    aplicarEtiqueta: vi.fn(
      async (_card: string, _e: string): Promise<Resultado<EtiquetaCard[]>> => falha(500, "http_500"),
    ),
    removerEtiqueta: vi.fn(async (_card: string, _e: string): Promise<Resultado<null>> => ok(null)),
    cards: vi.fn(
      async (_f: { areaId: string; status: Status | readonly Status[]; cursor?: string | null; filtros?: FiltrosQuadro }) =>
        pagina([]),
    ),
    // Sem prazos por padrão (e "hoje" fixo, 04/12/2026): o Cronograma desenha a grade vazia.
    calendario: vi.fn(
      async (p: PedidoCalendario): Promise<Resultado<RespostaCalendario>> =>
        ok<RespostaCalendario>({
          hoje: "2026-12-04",
          de: p.de,
          ate: p.ate,
          itens: [],
          truncado: false,
          feriados: [],
          calendario_confirmado: true,
          sem_prazo_total: 0,
        }),
    ),
    semPrazo: vi.fn(
      async (_p: { areaId: string; filtros?: FiltrosQuadro; limite?: number; cursor?: string | null }) => pagina([]),
    ),
    // Sem resumo por padrão: a coluna cai para a contagem do que carregou (com "+").
    resumo: vi.fn(async (_area: string, _f?: FiltrosQuadro): Promise<Resultado<Resumo>> => falha(404, "http_404")),
    minhaFila: vi.fn(async (_c?: string | null, _a?: FaixaDeAtividade | null) => pagina([])),
    card: vi.fn(async (_id: string): Promise<Resultado<Card>> => falha(404, "http_404")),
    criar: vi.fn(async (_d: Record<string, unknown>): Promise<Resultado<Card>> => ok(card())),
    editar: vi.fn(async (_id: string, _d: Record<string, unknown>): Promise<Resultado<Card>> => ok(card())),
    mover: vi.fn(async (_id: string, _m: Record<string, unknown>): Promise<Resultado<Card>> => ok(card())),
  };
  // Cada substituto também vira vi.fn, para o teste poder conferir com quem foi chamado.
  const trocados = Object.fromEntries(
    Object.entries(sobrescrever).map(([k, f]) => [k, vi.fn(f as (...a: unknown[]) => unknown)]),
  );
  return Object.assign(base, trocados) as typeof base;
}

export type ClienteFalso = ReturnType<typeof clienteFalso>;

export function montar(): { render: (no: ReactNode) => Promise<void>; caixa: HTMLDivElement; desmontar: () => void } {
  const caixa = document.createElement("div");
  document.body.append(caixa);
  const raiz: Root = createRoot(caixa);
  return {
    caixa,
    render: async (no) => {
      await act(async () => raiz.render(no));
      await esperar();
    },
    desmontar: () => {
      act(() => raiz.unmount());
      caixa.remove();
    },
  };
}

/** Deixa as promessas pendentes (respostas do cliente falso) assentarem dentro do act. */
export async function esperar(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await act(async () => await Promise.resolve());
}

export async function clicar(el: Element | null | undefined): Promise<void> {
  if (!(el instanceof HTMLElement)) throw new Error("elemento para clicar não existe");
  await act(async () => el.click());
  await esperar();
}

export async function digitar(el: Element | null | undefined, valor: string): Promise<void> {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) {
    throw new Error("campo não existe");
  }
  const proto = Object.getPrototypeOf(el) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter?.call(el, valor); // o setter nativo, para o React enxergar a mudança
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  await esperar();
}

/** O botão com este texto exato (ou nome acessível), dentro de `raiz`. */
export function botao(raiz: ParentNode, texto: string): HTMLButtonElement | undefined {
  return [...raiz.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === texto || b.getAttribute("aria-label") === texto,
  );
}

/** Abre o Combobox de id `idBotao` e escolhe a opção com este texto (ou todo o texto que contém). */
export async function escolherNoCombobox(idBotao: string, texto: string): Promise<void> {
  const gatilho = document.getElementById(idBotao);
  if (!(gatilho instanceof HTMLButtonElement)) throw new Error(`combobox #${idBotao} não existe`);
  await clicar(gatilho);
  const opcao = [...document.querySelectorAll("[role='option']")].find((o) => o.textContent?.trim().includes(texto));
  if (!opcao) throw new Error(`opção "${texto}" não existe`);
  await clicar(opcao);
}

/** O texto que o Combobox de id `idBotao` mostra como escolhido. */
/** Texto do elemento sem o que é só enfeite (avatar com iniciais, ícones: aria-hidden). */
function textoVisivel(el: Element | null): string {
  if (!el) return "";
  const copia = el.cloneNode(true) as Element;
  for (const e of copia.querySelectorAll("[aria-hidden='true']")) e.remove();
  return copia.textContent?.trim() ?? "";
}

export function valorDoCombobox(idBotao: string): string {
  return textoVisivel(document.getElementById(idBotao));
}

/** As opções (texto) do Combobox de id `idBotao`, abrindo e fechando a lista. */
export async function opcoesDoCombobox(idBotao: string): Promise<string[]> {
  const gatilho = document.getElementById(idBotao);
  if (!(gatilho instanceof HTMLButtonElement)) throw new Error(`combobox #${idBotao} não existe`);
  await clicar(gatilho);
  const textos = [...document.querySelectorAll("[role='option']")].map((o) => textoVisivel(o));
  await clicar(gatilho);
  return textos;
}
