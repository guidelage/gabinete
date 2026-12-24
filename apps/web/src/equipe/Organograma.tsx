import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Seletor } from "../components/ui/seletor";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { SegmentedControl, type OpcaoSegmento } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import type { Falha } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { tocarEnvio } from "../notificacoes/som";
import { NIVEIS_DE_CARGO, type ClienteEquipe, type MovimentoOrganograma, type NoOrganograma, type PosicaoDoNo } from "./api";
import { AjudaDoOrganograma } from "./OrganogramaAjuda";
import { Sobreposicao, useArraste, type ModoDeArraste, type SobreOQue } from "./OrganogramaArraste";
import { CartaoDoNo, NOME_DO_NIVEL, rotuloDoPapel, versaoDoAvatar, type Densidade } from "./OrganogramaCartao";
import { DialogoDeCargo } from "./OrganogramaCargo";
import { MenuDoCartao, MenuDoQuadro, SeletorDePessoa, type AcaoDoMenu, type AcaoDoQuadro, type OpcaoDoSeletor } from "./OrganogramaMenu";
import { PalcoDoOrganograma, type ControleDoPalco, type PontoDoQuadro } from "./OrganogramaPalco";
import {
  criaCiclo,
  dispor,
  MEDIDAS_COMPACTO,
  MEDIDAS_DETALHADO,
  posicoesAutomaticas,
  significadoDaSolta,
  type Posicao,
} from "./organograma-layout";

// Reexporta o que as outras telas (Cargos, ModalEncaminhar) e os testes já importavam daqui.
export { NOME_DO_NIVEL, versaoDoAvatar };

const DENSIDADES: readonly OpcaoSegmento<Densidade>[] = [
  { valor: "compacto", rotulo: "Compacto" },
  { valor: "detalhado", rotulo: "Detalhado" },
];
const POSICAO = (n: NoOrganograma["nivel"]): number => NIVEIS_DE_CARGO.indexOf(n);

export interface ArvoreDoOrganograma {
  /** Raízes da árvore, já ordenadas. */
  raizes: string[];
  filhos: Map<string, string[]>;
  pai: Map<string, string>;
  /** Pessoas sem gestor, sem ninguém abaixo e sem posição salva no quadro (a bandeja "Sem gestor definido"). */
  soltas: string[];
}

/**
 * Monta a floresta a partir de `gestor_id`, sem confiar nele: gestor que não existe na lista, gestor igual à própria pessoa
 * e qualquer ciclo (A -> B -> A) viram "sem gestor" (o banco também recusa ciclo; isto é só cinto e suspensório). Os
 * vínculos entram um a um e só valem se não fecharem laço. Entre irmãos, quem tem `ordem_organograma` (> 0) vem primeiro,
 * por ela; os demais seguem a ordem de sempre (nível, deputado primeiro, nome).
 */
export function montarArvore(nos: readonly NoOrganograma[]): ArvoreDoOrganograma {
  const porId = new Map(nos.map((n) => [n.id, n]));
  const ordem = (a: NoOrganograma, b: NoOrganograma) =>
    POSICAO(a.nivel) - POSICAO(b.nivel) ||
    Number(b.papel === "deputado") - Number(a.papel === "deputado") ||
    a.nome.localeCompare(b.nome, "pt-BR");
  const ordenados = [...nos].sort(ordem);
  const pai = new Map<string, string>();
  for (const n of ordenados) {
    const g = n.gestor_id;
    if (!g || g === n.id || !porId.has(g)) continue;
    // Sobe a partir do gestor; se chegar na própria pessoa, o vínculo fecharia um laço.
    let atual: string | undefined = g;
    let laco = false;
    for (let i = 0; atual !== undefined && i <= nos.length; i += 1) {
      if (atual === n.id) {
        laco = true;
        break;
      }
      atual = pai.get(atual);
    }
    if (!laco) pai.set(n.id, g);
  }
  // Co-chefia: todo `chefia` (N1) fica diretamente abaixo do Deputado, lado a lado, qualquer que seja o `gestor_id` (o mandato
  // pode ter dois Chefes de Gabinete, cada um com a sua área). O ramo de cada um segue pelos `gestor_id` dos subordinados.
  const deputado = ordenados.find((n) => n.papel === "deputado");
  if (deputado) {
    for (const n of ordenados) {
      if (n.papel !== "chefia" || n.nivel !== "N1" || n.id === deputado.id) continue;
      let acima: string | undefined = deputado.id;
      let laco = false;
      for (let i = 0; acima !== undefined && i <= nos.length; i += 1) {
        if (acima === n.id) {
          laco = true;
          break;
        }
        acima = pai.get(acima);
      }
      if (!laco) pai.set(n.id, deputado.id);
    }
  }
  const filhos = new Map<string, string[]>();
  for (const n of ordenados) {
    const g = pai.get(n.id);
    if (g) filhos.set(g, [...(filhos.get(g) ?? []), n.id]);
  }
  const porOrdem = (a: string, b: string): number => {
    const oa = porId.get(a)?.ordem_organograma ?? 0;
    const ob = porId.get(b)?.ordem_organograma ?? 0;
    if (oa > 0 && ob > 0) return oa - ob;
    return oa > 0 ? -1 : ob > 0 ? 1 : 0;
  };
  for (const [g, ids] of filhos) filhos.set(g, [...ids].sort(porOrdem));
  const raizes: string[] = [];
  const soltas: string[] = [];
  for (const n of ordenados) {
    if (pai.has(n.id)) continue;
    // Quem tem posição livre salva está no quadro mesmo sem ligação (o cartão fica onde foi deixado).
    if (n.nivel === "N1" || (filhos.get(n.id)?.length ?? 0) > 0 || n.organograma_x !== null) raizes.push(n.id);
    else soltas.push(n.id);
  }
  return { raizes, filhos, pai, soltas };
}

const TEXTO_DO_ERRO: Record<string, string> = {
  ciclo_hierarquico: "Isso criaria um ciclo: a pessoa não pode reportar a alguém que já reporta a ela.",
  permissao_insuficiente: "Você não tem permissão para mover esta pessoa.",
  usuario_inativo: "Só pessoas ativas entram no organograma.",
  gestor_invalido: "Esse gestor não é válido.",
  irmaos_invalidos: "A ordem mudou enquanto você editava. Atualizei o quadro; tente de novo.",
  posicao_invalida: "Essa posição está fora do quadro.",
  posicoes_invalidas: "Não consegui salvar as posições. Atualizei o quadro; tente de novo.",
};

export interface OrganogramaProps {
  cliente: ClienteEquipe;
  /** Abre o perfil da pessoa (gaveta com o heatmap e o botão de mensagem). */
  aoAbrirPessoa: (id: string) => void;
  /** O micro-som de encaixe respeita a preferência de som da pessoa (desligado por padrão). */
  somAtivo?: boolean;
}

interface EstadoDoMenu {
  id: string;
  ponto: { x: number; y: number };
}
type EstadoDoSeletor =
  | { modo: "adicionar"; id: string }
  | { modo: "trocar"; id: string }
  | { modo: "aqui"; canvas: Posicao }
  | { modo: "conectar-gestor" }
  | { modo: "conectar-sub"; gestor: string };

/** Aplica o movimento no estado local (a tela responde já; a resposta do banco confirma depois). */
function aplicarLocal(nos: readonly NoOrganograma[], id: string, corpo: MovimentoOrganograma, fixar: readonly PosicaoDoNo[]): NoOrganograma[] {
  const fixas = new Map(fixar.map((p) => [p.id, p]));
  return nos.map((n) => {
    const f = fixas.get(n.id);
    return {
      ...n,
      ...(f ? { organograma_x: f.x, organograma_y: f.y } : {}),
      ...(n.id === id && corpo.gestor_id !== undefined ? { gestor_id: corpo.gestor_id } : {}),
      ...(n.id === id && corpo.organograma_x !== undefined ? { organograma_x: corpo.organograma_x, organograma_y: corpo.organograma_y ?? null } : {}),
    };
  });
}

/**
 * Organograma da equipe (aba da Equipe): um quadro livre, estilo editor de fluxos. Os cartões ficam onde a pessoa os deixou
 * (posição salva `organograma_x/y`) ou, quando nunca foram movidos, na árvore automática montada de `gestor_id`. Quem pode
 * editar (`pode_editar`, decidido pelo banco) arrasta qualquer cartão para qualquer ponto, puxa a linha do ponto de saída até
 * um subordinado (imã Amarelo Ouro; ciclo é recusado com o chacoalhar do cartão), desconecta pelo "×" da linha, abre o menu
 * (botão direito no cartão ou no espaço vazio, "⋮" ou tecla Menu) e usa "Auto-organizar". Toda mudança é UMA chamada atômica à
 * API; se o banco recusar, o quadro volta ao que o banco tem. Só vincula pessoas que JÁ têm conta ativa: nunca cria ninguém.
 * Quem não edita navega, filtra por área, troca a densidade e abre perfis normalmente.
 */
export function Organograma({ cliente, aoAbrirPessoa, somAtivo = false }: OrganogramaProps) {
  const { avisar } = useAvisos();
  const [nos, setNos] = useState<NoOrganograma[] | null>(null);
  const [podeEditar, setPodeEditar] = useState(false);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [densidade, setDensidade] = useState<Densidade>("compacto");
  const [area, setArea] = useState("");
  const [menu, setMenu] = useState<EstadoDoMenu | null>(null);
  const [menuQuadro, setMenuQuadro] = useState<PontoDoQuadro | null>(null);
  const [seletor, setSeletor] = useState<EstadoDoSeletor | null>(null);
  const [editandoCargo, setEditandoCargo] = useState<string | null>(null);
  const [recusadoId, setRecusadoId] = useState<string | null>(null);
  const [versaoDoEnquadre, setVersaoDoEnquadre] = useState(0);
  const controle = useRef<ControleDoPalco | null>(null);
  // As mudanças vão ao banco uma de cada vez (fila): arrastar dois cartões seguidos não atropela a resposta da primeira.
  const fila = useRef<Promise<void>>(Promise.resolve());
  const pendentes = useRef(0);
  // A última mudança de posição (ou o último auto-organizar) que ainda dá para desfazer: o toast "Desfazer" e o Ctrl/Cmd+Z usam.
  const desfazer = useRef<(() => void) | null>(null);

  const carregar = useCallback(async () => {
    const r = await cliente.organograma();
    if (r.ok) {
      setNos(r.dados.nos);
      setPodeEditar(r.dados.pode_editar);
      setFalha(null);
    } else setFalha(r);
  }, [cliente]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const porId = useMemo(() => new Map((nos ?? []).map((n) => [n.id, n])), [nos]);
  const arvore = useMemo(() => montarArvore(nos ?? []), [nos]);
  const areas = useMemo(() => {
    const vistas = new Map<string, string>();
    for (const n of nos ?? []) for (const a of n.areas) vistas.set(a.codigo, a.nome);
    return [...vistas.entries()].sort((x, y) => x[1].localeCompare(y[1], "pt-BR"));
  }, [nos]);

  // Com uma área escolhida, entram as pessoas dela e a cadeia de gestores acima (o resto da árvore some).
  const visiveis = useMemo<Set<string> | null>(() => {
    if (area === "") return null;
    const conjunto = new Set<string>();
    for (const n of nos ?? []) {
      if (!n.areas.some((a) => a.codigo === area)) continue;
      let atual: string | undefined = n.id;
      while (atual !== undefined && !conjunto.has(atual)) {
        conjunto.add(atual);
        atual = arvore.pai.get(atual);
      }
    }
    return conjunto;
  }, [area, nos, arvore]);
  const pertence = (id: string): boolean => porId.get(id)?.areas.some((a) => a.codigo === area) ?? false;
  const destaque = (id: string): boolean => (area === "" ? true : pertence(id));

  const medidas = densidade === "detalhado" ? MEDIDAS_DETALHADO : MEDIDAS_COMPACTO;
  const fixas = useMemo(
    () => new Map((nos ?? []).flatMap((n): [string, Posicao][] => (n.organograma_x !== null && n.organograma_y !== null ? [[n.id, { x: n.organograma_x, y: n.organograma_y }]] : []))),
    [nos],
  );
  const disposicao = useMemo(() => dispor(arvore, medidas, visiveis, fixas), [arvore, medidas, visiveis, fixas]);
  const soltas = arvore.soltas.filter((id) => visiveis === null || visiveis.has(id));

  const nomeDoGestor = (id: string): string | null => {
    const g = porId.get(id)?.gestor_id;
    return g ? (porId.get(g)?.nome ?? null) : null;
  };

  function recusar(id: string | null, texto: string) {
    avisar(texto, "erro");
    if (id === null) return;
    setRecusadoId(id);
    window.setTimeout(() => setRecusadoId((atual) => (atual === id ? null : atual)), 600);
  }

  /**
   * Aplica na tela já e manda ao banco (em fila). `fixar` grava antes, em lote, as posições que não podem sair do lugar
   * (ao desconectar, o resto do quadro não se rearruma). Se o banco recusar, relê o quadro e chacoalha o cartão.
   */
  function aplicar(id: string, corpo: MovimentoOrganograma, aoDar: string | null, fixar: PosicaoDoNo[] = [], aoDesfazer?: () => void) {
    if (nos === null) return;
    setNos((atual) => (atual === null ? atual : aplicarLocal(atual, id, corpo, fixar)));
    pendentes.current += 1;
    fila.current = fila.current.then(async () => {
      let r = fixar.length > 0 ? await cliente.posicionarOrganograma(fixar) : undefined;
      if (r === undefined || r.ok) r = await cliente.moverNoOrganograma(id, corpo);
      pendentes.current -= 1;
      if (r.ok) {
        if (pendentes.current === 0) {
          setNos(r.dados.nos);
          setPodeEditar(r.dados.pode_editar);
        }
        if (aoDesfazer) desfazer.current = aoDesfazer;
        if (aoDar !== null) avisar(aoDar, "sucesso", aoDesfazer ? { acao: { rotulo: "Desfazer", aoClicar: aoDesfazer } } : undefined);
        if (somAtivo) tocarEnvio();
        return;
      }
      recusar(id, TEXTO_DO_ERRO[r.codigo] ?? mensagemDeErro(r));
      await carregar();
    });
  }

  /** Auto-organizar: todas as posições do lote de uma vez. */
  function aplicarLote(itens: PosicaoDoNo[], aoDar: string, aoDesfazer?: () => void) {
    setNos((atual) => (atual === null ? atual : aplicarLocal(atual, "", {}, itens)));
    pendentes.current += 1;
    fila.current = fila.current.then(async () => {
      const r = await cliente.posicionarOrganograma(itens);
      pendentes.current -= 1;
      if (r.ok) {
        if (pendentes.current === 0) {
          setNos(r.dados.nos);
          setPodeEditar(r.dados.pode_editar);
        }
        if (aoDesfazer) desfazer.current = aoDesfazer;
        avisar(aoDar, "sucesso", aoDesfazer ? { acao: { rotulo: "Desfazer", aoClicar: aoDesfazer } } : undefined);
        if (somAtivo) tocarEnvio();
        return;
      }
      recusar(null, TEXTO_DO_ERRO[r.codigo] ?? mensagemDeErro(r));
      await carregar();
    });
  }

  function vincular(id: string, gestor: string) {
    const no = porId.get(id);
    const g = porId.get(gestor);
    if (!no || !g || no.gestor_id === gestor) return;
    if (!no.pode_mover) return recusar(id, TEXTO_DO_ERRO["permissao_insuficiente"] ?? "");
    if (criaCiclo(arvore.filhos, id, gestor)) return recusar(id, TEXTO_DO_ERRO["ciclo_hierarquico"] ?? "");
    aplicar(id, { gestor_id: gestor }, `${no.nome} agora reporta a ${g.nome}.`);
  }

  /** As posições de quem a sessão pode mover e ainda não tem posição salva: ficam como estão na tela. */
  function posicoesParaManter(): PosicaoDoNo[] {
    return (nos ?? []).flatMap((n): PosicaoDoNo[] => {
      const p = disposicao.posicoes.get(n.id);
      return p && n.pode_mover && n.organograma_x === null ? [{ id: n.id, x: Math.round(p.x), y: Math.round(p.y) }] : [];
    });
  }

  function desvincular(id: string) {
    const no = porId.get(id);
    if (!no || no.gestor_id === null) return;
    if (!no.pode_mover) return recusar(id, TEXTO_DO_ERRO["permissao_insuficiente"] ?? "");
    // O cartão (e o resto do quadro) continua onde estava: a linha some, a posição não.
    aplicar(id, { gestor_id: null }, `${no.nome} foi desconectado(a) de ${nomeDoGestor(id) ?? "quem a liderava"}.`, posicoesParaManter());
  }

  function retirarDoQuadro(id: string) {
    const no = porId.get(id);
    if (!no) return;
    if (!no.pode_mover) return recusar(id, TEXTO_DO_ERRO["permissao_insuficiente"] ?? "");
    aplicar(id, { gestor_id: null, organograma_x: null, organograma_y: null }, `${no.nome} voltou para "Sem gestor definido".`);
  }

  function posicionar(id: string, x: number, y: number, aoDar: string | null) {
    const no = porId.get(id);
    if (!no) return;
    if (!no.pode_mover) return recusar(id, TEXTO_DO_ERRO["permissao_insuficiente"] ?? "");
    aplicar(id, { organograma_x: x, organograma_y: y }, aoDar);
  }

  /** Soltar um cartão no quadro: grava, avisa "Posição salva" e deixa desfazer (volta à posição anterior ou à automática). */
  function soltarNoQuadro(id: string, x: number, y: number) {
    const no = porId.get(id);
    if (!no) return;
    if (!no.pode_mover) return recusar(id, TEXTO_DO_ERRO["permissao_insuficiente"] ?? "");
    if (no.organograma_x === x && no.organograma_y === y) return;
    const antes: MovimentoOrganograma =
      no.organograma_x !== null && no.organograma_y !== null
        ? { organograma_x: no.organograma_x, organograma_y: no.organograma_y }
        : { organograma_x: null, organograma_y: null };
    const voltar = () => {
      desfazer.current = null;
      aplicar(id, antes, "Posição restaurada.");
    };
    aplicar(id, { organograma_x: x, organograma_y: y }, "Posição salva.", [], voltar);
  }

  function autoOrganizar() {
    const itens = posicoesAutomaticas(arvore, nos ?? []);
    if (itens.length === 0) return;
    // Instantâneo de antes: o "Desfazer" devolve cada pessoa à posição que tinha (ou à automática, se nunca tinha salvo).
    const anteriores: PosicaoDoNo[] = itens.map((i) => {
      const n = porId.get(i.id);
      return n && n.organograma_x !== null && n.organograma_y !== null ? { id: i.id, x: n.organograma_x, y: n.organograma_y } : { id: i.id, x: null, y: null };
    });
    const voltar = () => {
      desfazer.current = null;
      aplicarLote(anteriores, "Organograma restaurado.");
      setVersaoDoEnquadre((v) => v + 1);
    };
    aplicarLote(itens, "Organograma reorganizado.", voltar);
    setVersaoDoEnquadre((v) => v + 1);
  }

  function aoSoltar(modo: ModoDeArraste, id: string, sobre: SobreOQue) {
    if (modo === "ligar") {
      // A linha sai do gestor (`id`) e termina no cartão que passa a reportar a ele.
      if (sobre.tipo === "cartao" && sobre.id !== id) vincular(sobre.id, id);
      return;
    }
    // Cartão vindo da bandeja: sobre outro cartão vira subordinado; no espaço livre, fica onde foi solto.
    const s = significadoDaSolta({ id, sobre, filhos: arvore.filhos });
    if (s.tipo === "vincular") vincular(id, s.gestor);
    else if (s.tipo === "ciclo") recusar(id, TEXTO_DO_ERRO["ciclo_hierarquico"] ?? "");
    else if (s.tipo === "posicionar") {
      const ponto = controle.current?.paraCanvas(s.clienteX, s.clienteY);
      if (ponto) posicionar(id, Math.round(ponto.x - medidas.largura / 2), Math.round(ponto.y - medidas.altura / 2), `${porId.get(id)?.nome ?? "A pessoa"} foi para o quadro.`);
    }
  }

  const arraste = useArraste({ aoSoltar });

  function escolherNoMenu(acao: AcaoDoMenu) {
    const id = menu?.id;
    setMenu(null);
    if (id === undefined) return;
    if (acao === "perfil") aoAbrirPessoa(id);
    else if (acao === "adicionar" || acao === "trocar") setSeletor({ modo: acao, id });
    else if (acao === "desvincular") desvincular(id);
    else if (acao === "retirar") retirarDoQuadro(id);
    else if (acao === "cargo") setEditandoCargo(id);
  }

  function escolherNoMenuDoQuadro(acao: AcaoDoQuadro) {
    const ponto = menuQuadro;
    setMenuQuadro(null);
    if (acao === "adicionar-aqui" && ponto) setSeletor({ modo: "aqui", canvas: ponto.canvas });
    else if (acao === "conectar") setSeletor({ modo: "conectar-gestor" });
    else if (acao === "auto-organizar") autoOrganizar();
    else if (acao === "centralizar") controle.current?.centralizar();
  }

  const opcoesDoSeletor = useMemo<OpcaoDoSeletor[]>(() => {
    if (seletor === null) return [];
    const todos = nos ?? [];
    if (seletor.modo === "aqui") {
      // Qualquer conta ativa que a sessão possa mover: quem está na bandeja vem primeiro, e quem já está no quadro é trazido.
      const naBandeja = new Set(arvore.soltas);
      return todos.filter((n) => n.pode_mover).map((n) => ({ no: n, semGestor: naBandeja.has(n.id), situacao: naBandeja.has(n.id) ? "Sem gestor definido" : "Já está no quadro: será movida" }));
    }
    if (seletor.modo === "conectar-gestor") {
      return todos.map((n) => ({ no: n, semGestor: false, situacao: n.titulo_cargo ?? rotuloDoPapel(n.papel) }));
    }
    const baseId = seletor.modo === "conectar-sub" ? seletor.gestor : seletor.id;
    const base = porId.get(baseId);
    if (!base) return [];
    return todos.flatMap((n): OpcaoDoSeletor[] => {
      if (n.id === base.id) return [];
      if (seletor.modo === "adicionar" || seletor.modo === "conectar-sub") {
        // Subordinado: quem a sessão pode mover, que ainda não reporta a este cartão e que não fecha um ciclo.
        if (!n.pode_mover || n.gestor_id === base.id || criaCiclo(arvore.filhos, n.id, base.id)) return [];
        const gestor = n.gestor_id ? (porId.get(n.gestor_id)?.nome ?? null) : null;
        return [{ no: n, semGestor: gestor === null, situacao: gestor === null ? "Sem gestor definido" : `Hoje reporta a ${gestor}` }];
      }
      // Novo gestor da pessoa do cartão: qualquer um fora da subárvore dela e que não seja o gestor de hoje.
      if (n.id === base.gestor_id || criaCiclo(arvore.filhos, base.id, n.id)) return [];
      return [{ no: n, semGestor: false, situacao: n.titulo_cargo ?? rotuloDoPapel(n.papel) }];
    });
  }, [seletor, nos, porId, arvore]);

  function escolherNoSeletor(escolhido: string) {
    const atual = seletor;
    setSeletor(null);
    if (atual === null) return;
    if (atual.modo === "adicionar") vincular(escolhido, atual.id);
    else if (atual.modo === "trocar") vincular(atual.id, escolhido);
    else if (atual.modo === "conectar-gestor") setSeletor({ modo: "conectar-sub", gestor: escolhido });
    else if (atual.modo === "conectar-sub") vincular(escolhido, atual.gestor);
    else posicionar(escolhido, Math.round(atual.canvas.x - medidas.largura / 2), Math.round(atual.canvas.y - medidas.altura / 2), `${porId.get(escolhido)?.nome ?? "A pessoa"} foi para o quadro.`);
  }

  function textosDoSeletor(s: EstadoDoSeletor): { titulo: string; aviso: string } {
    const nome = (id: string) => porId.get(id)?.nome ?? "";
    if (s.modo === "adicionar")
      return {
        titulo: `Adicionar subordinado a ${nome(s.id)}`,
        aviso: "Só aparecem pessoas que já têm conta ativa na plataforma. Quem está sem gestor vem primeiro; escolher quem já reporta a outra pessoa a tira do ramo atual.",
      };
    if (s.modo === "trocar")
      return { titulo: `Conectar ${nome(s.id)} a outro gestor`, aviso: "Escolha quem passa a ser o gestor. Só pessoas que já têm conta ativa na plataforma." };
    if (s.modo === "aqui")
      return {
        titulo: "Adicionar pessoa aqui",
        aviso: "Só aparecem contas ativas que já existem na plataforma: quem está sem gestor vem primeiro, mas qualquer uma pode ser trazida para este ponto do quadro. Nada de conta nova.",
      };
    if (s.modo === "conectar-gestor")
      return { titulo: "Conectar duas pessoas: escolha o gestor", aviso: "Passo 1 de 2. Escolha quem lidera. Em seguida você escolhe quem passa a reportar a essa pessoa." };
    return { titulo: `Conectar duas pessoas: quem reporta a ${nome(s.gestor)}?`, aviso: "Passo 2 de 2. Só aparecem pessoas que a ligação não deixa em ciclo." };
  }

  const noDoMenu = menu ? porId.get(menu.id) : undefined;
  const online = (nos ?? []).filter((n) => n.online).length;
  const arrastado = arraste.estado ? porId.get(arraste.estado.id) : undefined;
  const noDoCargo = editandoCargo ? porId.get(editandoCargo) : undefined;
  const podeArrastar = (id: string): boolean => podeEditar && (porId.get(id)?.pode_mover ?? false);
  const podeRetirar = (id: string): boolean => (porId.get(id)?.nivel ?? "N1") !== "N1" && (arvore.filhos.get(id)?.length ?? 0) === 0;
  const motivoDeNaoRetirar = (id: string): string | undefined =>
    (porId.get(id)?.nivel ?? "N1") === "N1" ? "N1 fica sempre no quadro" : (arvore.filhos.get(id)?.length ?? 0) > 0 ? "Antes, desconecte quem reporta a esta pessoa" : undefined;

  const propsDoCartao = {
    podeEditar,
    aoAbrir: aoAbrirPessoa,
    aoMenu: (id: string, ponto: { x: number; y: number }) => setMenu({ id, ponto }),
    aoIniciarLigacao: (id: string, e: React.PointerEvent<HTMLElement>) => arraste.iniciar("ligar", id, e, e.currentTarget),
  };
  // Na bandeja não há ponto de ligação (quem está lá ainda não está no quadro): só alça, menu e abrir.
  const propsDaBandeja = {
    podeEditar,
    aoAbrir: aoAbrirPessoa,
    aoMenu: propsDoCartao.aoMenu,
    aoIniciarArraste: (id: string, e: React.PointerEvent<HTMLElement>) =>
      arraste.iniciar("mover", id, e, e.currentTarget.closest<HTMLElement>("[data-no-cartao]")),
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 font-display text-base font-bold tracking-tight text-texto">Organograma do gabinete</h2>
          <p className="m-0 mt-0.5 text-sm text-texto-fraco tabular-nums">
            {nos === null ? "Carregando…" : `${nos.length} ${nos.length === 1 ? "pessoa" : "pessoas"} na equipe ativa · ${online} online agora`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="organograma-area">
            Filtrar por área
          </label>
          <Seletor id="organograma-area" value={area} aoMudar={(escolha) => setArea(escolha)} className="h-9 w-auto rounded-pilula text-sm">
            <option value="">Todas as áreas</option>
            {areas.map(([codigo, nome]) => (
              <option key={codigo} value={codigo}>
                {nome}
              </option>
            ))}
          </Seletor>
          <SegmentedControl rotulo="Densidade do organograma" opcoes={DENSIDADES} valor={densidade} aoMudar={setDensidade} />
          <AjudaDoOrganograma podeEditar={podeEditar} />
        </div>
      </div>

      {falha !== null && (
        <Alert
          variante="perigo"
          acoes={
            <Button variante="secundaria" tamanho="compacto" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          }
        >
          {mensagemDeErro(falha)}
        </Alert>
      )}
      {nos === null && falha === null && (
        <Carregando>
          <Esqueleto className="mb-2 h-14 w-80 max-w-full" />
          <Esqueleto className="mb-2 ml-8 h-14 w-80 max-w-full" />
          <Esqueleto className="ml-16 h-14 w-80 max-w-full" />
        </Carregando>
      )}

      {nos !== null && (
        <>
          {disposicao.ordemDeLeitura.length === 0 && soltas.length === 0 ? (
            <p className="m-0 rounded-painel border border-borda-cartao bg-cartao p-4 text-sm text-texto-fraco">Ninguém nesta visão.</p>
          ) : (
            <PalcoDoOrganograma
              disposicao={disposicao}
              medidas={medidas}
              densidade={densidade}
              porId={porId}
              nomeDoGestor={nomeDoGestor}
              destaque={destaque}
              cartao={propsDoCartao}
              alvoDoArraste={arraste.estado?.alvo ?? null}
              sobreOPalco={arraste.estado?.sobrePalco ?? false}
              recusadoId={recusadoId}
              podeArrastar={podeArrastar}
              aoPosicionar={soltarNoQuadro}
              aoDesfazer={() => desfazer.current?.()}
              podeDesconectar={(filho, pai) => podeEditar && (porId.get(filho)?.pode_mover ?? false) && porId.get(filho)?.gestor_id === pai}
              aoDesconectar={desvincular}
              aoMenuDoQuadro={setMenuQuadro}
              aoAutoOrganizar={autoOrganizar}
              chaveDeEnquadre={`${densidade}|${area}|${versaoDoEnquadre}`}
              controleRef={controle}
            />
          )}
          {(soltas.length > 0 || podeEditar) && (
            <section
              aria-label="Sem gestor definido"
              data-bandeja=""
              className={`rounded-painel border bg-cartao p-4 ${arraste.estado?.sobreBandeja ? "border-marca-azul ring-2 ring-marca-ouro" : "border-borda-cartao"}`}
            >
              <h3 className="etiqueta m-0 mb-2 text-texto-fraco">Sem gestor definido</h3>
              {soltas.length === 0 ? (
                <p className="m-0 text-sm text-texto-fraco">Todas as pessoas estão no quadro. Use "Retirar do quadro" no menu de um cartão para trazer alguém de volta para cá.</p>
              ) : (
                <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2 xl:grid-cols-3">
                  {soltas.map((id) => {
                    const n = porId.get(id);
                    return n ? (
                      <li key={id}>
                        <CartaoDoNo
                          no={n}
                          densidade={densidade}
                          destaque={destaque(id)}
                          gestorNome={null}
                          alvo={arraste.estado?.alvo === id}
                          arrastando={arraste.estado?.modo === "mover" && arraste.estado.id === id}
                          {...propsDaBandeja}
                        />
                      </li>
                    ) : null;
                  })}
                </ul>
              )}
              {podeEditar && soltas.length > 0 && <p className="m-0 mt-2 text-xs text-texto-fraco">Arraste pela alça para um ponto livre do quadro, ou solte em cima de um cartão para ligar como subordinado.</p>}
            </section>
          )}
        </>
      )}

      {menu !== null && noDoMenu && (
        <MenuDoCartao
          no={noDoMenu}
          ponto={menu.ponto}
          podeMover={noDoMenu.pode_mover}
          temGestor={noDoMenu.gestor_id !== null}
          podeRetirar={podeRetirar(noDoMenu.id)}
          {...(motivoDeNaoRetirar(noDoMenu.id) ? { motivoRetirar: motivoDeNaoRetirar(noDoMenu.id) as string } : {})}
          aoEscolher={escolherNoMenu}
          aoFechar={() => setMenu(null)}
        />
      )}
      {menuQuadro !== null && <MenuDoQuadro ponto={menuQuadro.cliente} aoEscolher={escolherNoMenuDoQuadro} aoFechar={() => setMenuQuadro(null)} />}
      {seletor !== null && (seletor.modo === "aqui" || seletor.modo === "conectar-gestor" || porId.get(seletor.modo === "conectar-sub" ? seletor.gestor : seletor.id)) && (
        <SeletorDePessoa
          key={seletor.modo}
          sobretitulo="Organograma"
          {...textosDoSeletor(seletor)}
          opcoes={opcoesDoSeletor}
          aoEscolher={escolherNoSeletor}
          aoFechar={() => setSeletor(null)}
        />
      )}
      {noDoCargo && (
        <DialogoDeCargo
          cliente={cliente}
          no={noDoCargo}
          aoFechar={() => setEditandoCargo(null)}
          aoSalvar={(cargo) => {
            setNos((atual) => atual?.map((n) => (n.id === noDoCargo.id ? { ...n, titulo_cargo: cargo } : n)) ?? atual);
            setEditandoCargo(null);
            avisar(cargo === null ? `Cargo de ${noDoCargo.nome} removido.` : `Cargo de ${noDoCargo.nome} atualizado.`, "sucesso");
          }}
        />
      )}

      <Sobreposicao
        estado={arraste.estado}
        ponteiroX={arraste.ponteiroX}
        ponteiroY={arraste.ponteiroY}
        origem={arraste.origem}
        fantasma={
          arrastado ? (
            <div className="flex items-center gap-2 rounded-painel border border-marca-ouro bg-superficie px-3 py-2 text-texto shadow-cartao">
              <Avatar nome={arrastado.nome} usuarioId={arrastado.id} versao={versaoDoAvatar(arrastado.avatar_url)} tamanho="medio" decorativo />
              <span className="text-sm font-semibold">{arrastado.nome}</span>
            </div>
          ) : null
        }
      />
    </div>
  );
}
