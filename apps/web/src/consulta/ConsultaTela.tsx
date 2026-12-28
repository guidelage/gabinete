import { PanelLeftClose, PanelLeftOpen, Send, Sparkles, Workflow, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Dialog } from "../components/ui/dialog";
import { MenuAcoes } from "../components/ui/menu-acoes";
import { Dica } from "../components/ui/Dica";
import { cn } from "../lib/cn";
import { useAvisos } from "../components/ui/toast";
import { criarClienteDrive, type ClienteDrive, type ItemDrive } from "../drive/api-drive";
import { SeletorDrive } from "../drive/SeletorDrive";
import { ModalEncaminhar, type CardAindaNaoCriado } from "../equipe/ModalEncaminhar";
import type { Area, Resultado } from "../mesa/api";
import { mensagemDeErro } from "../mesa/regras";
import { NOME_AREA } from "../rotulos";
import {
  FONTES_PADRAO,
  pedidoDasFontes,
  type AnexoDaMensagem,
  type ClienteConsulta,
  type ConversaResumo,
  type DemandaCriada,
  type FontesDaPesquisa,
  type MensagemConsulta,
  type PreviaDaDemanda,
  type Projeto,
} from "./api";
import { ApisPublicasDialogo } from "./ApisPublicasDialogo";
import { BarraLateral, DialogoDeConversa, DialogoDeProjeto, type AcaoDeConversa, type AcaoDeProjeto } from "./BarraLateral";
import { Compositor } from "./Compositor";
import { CARTOES_INICIAIS, consumirPerguntaDaCentral, PONTO_DO_PROJETO } from "./conversas-util";
import { DialogoDemanda, type DadosDaDemanda } from "./DialogoDemanda";
import { Mensagens } from "./Mensagens";
import { resumoParaCopiar } from "./resultado";

const AREAS_DO_CARD = ["legislativo", "fiscalizacao", "comunicacao", "atendimento", "articulacao", "administrativo", "chefia"].map((codigo) => ({
  codigo,
  nome: NOME_AREA[codigo] ?? codigo,
}));

/** Pedido de "Virar demanda" ou "Encaminhar" que espera a escolha de título e área no diálogo. */
export interface PedidoDeDemanda {
  titulo: string;
  areaInicial: string;
  tituloInicial: string;
  encaminhar: boolean;
  criar: (d: DadosDaDemanda) => Promise<Resultado<DemandaCriada>>;
  /** Só nos pedidos que vêm de uma conversa: o que o card não leva na área escolhida. */
  previa?: (area: string) => Promise<Resultado<PreviaDaDemanda>>;
  areas?: readonly { codigo: string; nome: string }[];
}

/** Áreas do catálogo da pessoa: `null` enquanto carregam, "falha" se não vieram. */
export type AreasDaPessoa = readonly Area[] | null | "falha";

/** Conversa que ainda não existe no servidor: cada "Nova conversa" tem a sua chave, para nada vazar entre elas. */
const ehNova = (chave: string) => chave.startsWith("nova:");
const juntar = (devolvido: string, digitado: string) => (digitado.trim() === "" ? devolvido : `${devolvido}\n${digitado}`);
const semChave = <T,>(registro: Record<string, T>, chave: string): Record<string, T> =>
  Object.fromEntries(Object.entries(registro).filter(([k]) => k !== chave));

/** O campo de uma conversa: o texto e, quando ele guarda uma pergunta que não saiu, por que ela está ali. */
interface Campo {
  texto: string;
  falha?: "envio" | "apagada";
}
const TEXTO_DA_FALHA = {
  envio: "A mensagem não saiu. Sua pergunta voltou para o campo: confira e envie de novo.",
  apagada: "A conversa de onde saiu esta pergunta não abre mais. Ela veio para este campo: confira antes de enviar.",
};
/** Junta a pergunta que voltou ao que já está no campo `chave`, sem apagar nada. */
const comPergunta = (campos: Record<string, Campo>, chave: string, texto: string, falha: "envio" | "apagada"): Record<string, Campo> => ({
  ...campos,
  [chave]: { texto: juntar(texto, campos[chave]?.texto ?? ""), falha },
});

/**
 * Consulta30: a IA do gabinete em conversa. Coluna esquerda com projetos e conversas (privados de quem as vê, RLS por
 * usuário no banco), fio de mensagens no centro e compositor flutuante. Cada resposta cruza só o que a pessoa já pode
 * ver no Base30 e cita os registros; sem chave de IA o servidor responde em "Modo local analítico". As fontes públicas
 * (BrasilAPI, PNCP, Câmara, Senado, DataJud) abrem num diálogo, não mais numa aba.
 */
export function ConsultaTela({ cliente, clienteDrive, areas }: { cliente: ClienteConsulta; clienteDrive?: ClienteDrive; areas: AreasDaPessoa }) {
  const { avisar } = useAvisos();
  const [seletorDrive, setSeletorDrive] = useState(false);
  const [recolhida, setRecolhida] = useState(false);
  const [projetos, setProjetos] = useState<Projeto[]>([]);
  const [conversas, setConversas] = useState<ConversaResumo[] | null>(null);
  const [projetoFiltro, setProjetoFiltro] = useState<string | null>(null);
  const [busca, setBusca] = useState("");
  const [falhaConversas, setFalhaConversas] = useState<string | null>(null);
  const [falhaProjetos, setFalhaProjetos] = useState<string | null>(null);
  // O que está na tela: o id da conversa ou "nova:<n>". Envio, anexo e erro ficam presos à chave de ORIGEM, e a resposta
  // só mexe na tela se ela ainda for a mesma.
  const [atual, setAtual] = useState("nova:0");
  const atualRef = useRef("nova:0");
  const contador = useRef(0);
  const navegacao = useRef(0);
  const [mensagens, setMensagens] = useState<MensagemConsulta[]>([]);
  const [anexos, setAnexos] = useState<AnexoDaMensagem[]>([]);
  const [fontes, setFontes] = useState<FontesDaPesquisa>(FONTES_PADRAO);
  /** Um campo por conversa: trocar de conversa troca o rascunho junto. */
  const [campos, setCampos] = useState<Record<string, Campo>>({});
  /** Envios e edições em voo, por conversa: a pergunta provisória (ou `null` na edição). */
  const [pendentes, setPendentes] = useState<Record<string, MensagemConsulta | null>>({});
  const [subindo, setSubindo] = useState<readonly { n: number; chave: string }[]>([]);
  /** Trava síncrona: dois Enter seguidos chegam antes de o React redesenhar a tela. */
  const travas = useRef(new Set<string>());
  const criando = useRef(new Map<string, Promise<string | null>>());
  /** A "Nova conversa" em branco: a mesma até ser usada, para o rascunho dela não se perder. */
  const novaLivre = useRef("nova:0");
  /** Conversas que não abrem mais: o que delas voltar vai para o campo em uso. */
  const apagadas = useRef(new Set<string>());
  /** Gravações terminadas por conversa: um GET que estava no ar quando uma delas terminou traz uma foto velha. */
  const gravacoes = useRef(new Map<string, number>());
  const [cardCriado, setCardCriado] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [acaoConversa, setAcaoConversa] = useState<AcaoDeConversa | null>(null);
  const [acaoProjeto, setAcaoProjeto] = useState<AcaoDeProjeto | null>(null);
  const [fontesAbertas, setFontesAbertas] = useState(false);
  const [listaMovel, setListaMovel] = useState(false);
  const [pedido, setPedido] = useState<PedidoDeDemanda | null>(null);
  const [encaminhando, setEncaminhando] = useState<{ novo: CardAindaNaoCriado; rotulo: string } | null>(null);
  const consumiu = useRef(false);

  const atualId = ehNova(atual) ? null : atual;
  const enviando = atual in pendentes;
  const anexando = subindo.some((x) => x.chave === atual);
  const provisoria = pendentes[atual] ?? null;
  const rascunho = campos[atual]?.texto ?? "";
  const falha = campos[atual]?.falha;
  const visiveis = provisoria === null ? mensagens : [...mensagens, provisoria];
  const anexosNoCampo = anexos.filter((a) => !provisoria?.anexos?.some((x) => x.id === a.id));

  const recarregarConversas = useCallback(async () => {
    const r = await cliente.conversas(busca);
    if (!r.ok) {
      setFalhaConversas(`Não foi possível carregar as conversas. ${mensagemDeErro(r)}`);
      return;
    }
    setFalhaConversas(null);
    setConversas(projetoFiltro === null ? r.dados.itens : r.dados.itens.filter((c) => c.projeto_id === projetoFiltro));
  }, [cliente, busca, projetoFiltro]);
  const recarregarProjetos = useCallback(async () => {
    const r = await cliente.projetos();
    if (!r.ok) {
      setFalhaProjetos(`Não foi possível carregar os projetos. ${mensagemDeErro(r)}`);
      return;
    }
    setFalhaProjetos(null);
    setProjetos(r.dados.itens);
  }, [cliente]);

  useEffect(() => {
    void recarregarConversas();
  }, [recarregarConversas]);
  useEffect(() => {
    void recarregarProjetos();
  }, [recarregarProjetos]);

  const mostrar = useCallback((chave: string) => {
    atualRef.current = chave;
    setAtual(chave);
    setCardCriado(null);
  }, []);

  const gravou = useCallback((id: string) => {
    gravacoes.current.set(id, (gravacoes.current.get(id) ?? 0) + 1);
  }, []);

  /** Campo esvaziado deixa de guardar a pergunta que voltou: o aviso dela sai junto. */
  const escrever = useCallback((texto: string) => {
    const chave = atualRef.current;
    setCampos((c) => (texto === "" ? semChave(c, chave) : { ...c, [chave]: { ...c[chave], texto } }));
  }, []);

  /** A chave da "Nova conversa" em branco: só muda quando a anterior já começou a ser criada no servidor. */
  const novaEmBranco = useCallback(() => {
    if (criando.current.has(novaLivre.current)) novaLivre.current = `nova:${++contador.current}`;
    return novaLivre.current;
  }, []);

  /**
   * Devolve a um campo a pergunta que não foi respondida: o da conversa de origem; o da "Nova conversa", se ela não
   * chegou a nascer; o que está na tela, se ela não abre mais.
   */
  const devolver = useCallback(
    (origem: string, texto: string) => {
      const apagada = apagadas.current.has(origem);
      const destino = apagada ? atualRef.current : ehNova(origem) ? novaEmBranco() : origem;
      setCampos((c) => comPergunta(c, destino, texto, apagada ? "apagada" : "envio"));
      if (destino === atualRef.current) return;
      avisar(
        ehNova(origem)
          ? "Uma pergunta feita antes de trocar de conversa não foi enviada. Ela está no campo de “Nova conversa” enquanto você não sair da Consulta30."
          : "Uma pergunta feita antes de trocar de conversa não foi respondida. Ela está no campo daquela conversa enquanto você não sair da Consulta30.",
        "erro",
      );
    },
    [avisar, novaEmBranco],
  );

  /** A conversa não abre mais: a pergunta que esperava no campo dela vem para o campo em uso. */
  const esquecer = useCallback((id: string) => {
    apagadas.current.add(id);
    const destino = atualRef.current;
    setCampos((c) => {
      const preso = c[id];
      const resto = semChave(c, id);
      return preso?.falha === undefined ? resto : comPergunta(resto, destino, preso.texto, "apagada");
    });
  }, []);

  const nova = useCallback(() => {
    navegacao.current += 1;
    mostrar(novaEmBranco());
    setMensagens([]);
    setAnexos([]);
    setAviso(null);
  }, [mostrar, novaEmBranco]);

  const abrir = useCallback(
    async (id: string) => {
      const vez = ++navegacao.current;
      for (;;) {
        const antes = gravacoes.current.get(id) ?? 0;
        const r = await cliente.conversa(id);
        if (navegacao.current !== vez) return; // a pessoa já pediu outra
        // Envio, edição ou anexo desta conversa terminou com o pedido no ar: pede de novo.
        if ((gravacoes.current.get(id) ?? 0) !== antes) continue;
        if (!r.ok) {
          avisar(mensagemDeErro(r), "erro");
          if (r.status === 404) {
            if (atualRef.current === id) nova();
            esquecer(id);
            void recarregarConversas();
          }
          return;
        }
        mostrar(id);
        setMensagens(r.dados.mensagens);
        setAnexos(r.dados.anexos_pendentes ?? []);
        setAviso(null);
        return;
      }
    },
    [avisar, cliente, esquecer, mostrar, nova, recarregarConversas],
  );

  /** Garante a conversa daquela chave (cria uma única vez, na primeira mensagem ou no primeiro anexo) e devolve o id. */
  const garantirConversa = useCallback(
    (chave: string): Promise<string | null> => {
      if (!ehNova(chave)) return Promise.resolve(chave);
      let promessa = criando.current.get(chave);
      if (promessa === undefined) {
        promessa = cliente.criarConversa({ projeto_id: projetoFiltro, escopos: pedidoDasFontes(fontes).escopos }).then((r) => {
          if (!r.ok) {
            criando.current.delete(chave);
            avisar(mensagemDeErro(r), "erro");
            // A pessoa já está noutra "Nova conversa": o que digitou nesta, que não nasceu, vai junto para lá.
            const destino = atualRef.current === chave ? chave : novaEmBranco();
            if (destino !== chave) {
              setCampos((c) => {
                const campo = c[chave];
                if (campo === undefined) return c;
                const texto = [campo.texto, c[destino]?.texto].filter(Boolean).join("\n");
                return { ...semChave(c, chave), [destino]: { ...c[destino], texto } };
              });
            }
            return null;
          }
          const id = r.dados.id;
          // O que estava preso à conversa nova passa a ser do id dela.
          if (travas.current.delete(chave)) travas.current.add(id);
          setPendentes((p) => (chave in p ? { ...semChave(p, chave), [id]: p[chave] ?? null } : p));
          setSubindo((lista) => lista.map((x) => (x.chave === chave ? { ...x, chave: id } : x)));
          setCampos((c) => {
            const campo = c[chave];
            return campo === undefined ? c : { ...semChave(c, chave), [id]: campo };
          });
          if (atualRef.current === chave) {
            atualRef.current = id;
            setAtual(id);
          }
          // Já entra na lista: se o primeiro envio falhar com a pessoa em outra conversa, é por ali que ela volta.
          void recarregarConversas();
          return id;
        });
        criando.current.set(chave, promessa);
      }
      return promessa;
    },
    [avisar, cliente, fontes, novaEmBranco, projetoFiltro, recarregarConversas],
  );

  /** `doCampo`: a pergunta saiu do compositor, que se esvazia já (o que for digitado na espera fica). */
  const enviar = useCallback(
    (texto: string, doCampo = false) => {
      const origem = atualRef.current;
      if (travas.current.has(origem) || subindo.some((x) => x.chave === origem)) return;
      travas.current.add(origem);
      const provisorio: MensagemConsulta = { id: `local-${++contador.current}`, papel: "usuario", conteudo: texto, anexos };
      const enviados = anexos.map((a) => a.id);
      setCampos((c) => {
        const fica = doCampo ? "" : (c[origem]?.texto ?? "");
        return fica === "" ? semChave(c, origem) : { ...c, [origem]: { texto: fica } };
      });
      setAviso(null);
      setPendentes((p) => ({ ...p, [origem]: provisorio }));
      let chave = origem;
      void (async () => {
        try {
          const id = await garantirConversa(origem);
          if (id === null) return devolver(origem, texto);
          chave = id;
          const r = await cliente.enviarMensagem(id, { conteudo: texto, anexo_ids: enviados, ...pedidoDasFontes(fontes) });
          gravou(id);
          if (!r.ok) {
            avisar(mensagemDeErro(r), "erro");
            return devolver(id, texto);
          }
          if (atualRef.current === id) {
            const { mensagem_usuario: pergunta, mensagem: resposta } = r.dados;
            setMensagens((ja) => [...ja.filter((m) => m.id !== pergunta.id && m.id !== resposta.id), pergunta, resposta]);
            setAnexos((ja) => ja.filter((a) => !enviados.includes(a.id)));
            setAviso(r.dados.aviso);
          }
          void recarregarConversas();
          void recarregarProjetos();
        } finally {
          travas.current.delete(chave);
          setPendentes((p) => semChave(p, chave));
        }
      })();
    },
    [anexos, avisar, cliente, devolver, fontes, garantirConversa, gravou, recarregarConversas, recarregarProjetos, subindo],
  );

  /** Edita uma mensagem já enviada: o servidor apaga o que veio depois e gera a nova resposta (devolve a conversa inteira). */
  const editar = useCallback(
    async (m: MensagemConsulta, texto: string): Promise<boolean> => {
      const id = atualRef.current;
      if (ehNova(id) || travas.current.has(id)) return false;
      travas.current.add(id);
      setPendentes((p) => ({ ...p, [id]: null }));
      setAviso(null);
      try {
        const r = await cliente.editarMensagem(id, m.id, { conteudo: texto, ...pedidoDasFontes(fontes) });
        gravou(id);
        if (!r.ok) {
          avisar(mensagemDeErro(r), "erro");
          return false;
        }
        if (atualRef.current === id) {
          setMensagens(r.dados.mensagens);
          setAviso(r.dados.aviso);
        }
        void recarregarConversas();
        return true;
      } finally {
        travas.current.delete(id);
        setPendentes((p) => semChave(p, id));
      }
    },
    [avisar, cliente, fontes, gravou, recarregarConversas],
  );

  // Pergunta que veio da barra da Central: abre uma conversa nova e envia uma única vez.
  useEffect(() => {
    if (consumiu.current) return;
    consumiu.current = true;
    const texto = consumirPerguntaDaCentral();
    if (texto !== null) enviar(texto);
  }, [enviar]);

  /** Anexo (arquivo ou Drive) preso à conversa em que a pessoa o escolheu; enquanto sobe, a mensagem dela não sai. */
  async function subirAnexo(subir: (conversaId: string) => Promise<Resultado<AnexoDaMensagem>>): Promise<boolean> {
    const n = ++contador.current;
    const origem = atualRef.current;
    setSubindo((lista) => [...lista, { n, chave: origem }]);
    try {
      const id = await garantirConversa(origem);
      if (id === null) return false;
      const r = await subir(id);
      gravou(id);
      if (!r.ok) {
        avisar(mensagemDeErro(r), "erro");
        return false;
      }
      if (atualRef.current === id) setAnexos((ja) => [...ja.filter((a) => a.id !== r.dados.id), r.dados]);
      return true;
    } finally {
      setSubindo((lista) => lista.filter((x) => x.n !== n));
    }
  }
  const drive = useMemo<ClienteDrive>(() => clienteDrive ?? criarClienteDrive(), [clienteDrive]);
  const anexar = (arquivo: File) => subirAnexo((id) => cliente.anexar(id, arquivo));
  const anexarDoDrive = (item: ItemDrive) => subirAnexo((id) => drive.anexarNaConsulta(id, item.id));
  async function removerAnexo(id: string) {
    const conversaId = atualRef.current;
    const r = await cliente.removerAnexo(id);
    gravou(conversaId);
    if (!r.ok) {
      avisar(mensagemDeErro(r), "erro");
      return;
    }
    setAnexos((atuais) => atuais.filter((a) => a.id !== id));
  }

  // --- ações de conversa e projeto ---
  const fixar = async (c: ConversaResumo) => {
    const r = await cliente.editarConversa(c.id, { fixada: !c.fixada });
    if (!r.ok) avisar(mensagemDeErro(r), "erro");
    void recarregarConversas();
  };
  const renomear = async (id: string, titulo: string) => {
    const r = await cliente.editarConversa(id, { titulo });
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoConversa(null);
    void recarregarConversas();
  };
  const mover = async (id: string, projetoId: string | null) => {
    const r = await cliente.editarConversa(id, { projeto_id: projetoId });
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoConversa(null);
    void recarregarConversas();
    void recarregarProjetos();
  };
  const apagarConversa = async (id: string) => {
    const r = await cliente.apagarConversa(id);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoConversa(null);
    if (atualRef.current === id) nova();
    esquecer(id);
    void recarregarConversas();
    void recarregarProjetos();
  };
  const salvarProjeto = async (id: string | null, nome: string, cor: Projeto["cor_token"]) => {
    const r = id === null ? await cliente.criarProjeto({ nome, cor_token: cor }) : await cliente.editarProjeto(id, { nome, cor_token: cor });
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoProjeto(null);
    void recarregarProjetos();
  };
  const apagarProjeto = async (id: string) => {
    const r = await cliente.apagarProjeto(id);
    if (!r.ok) return avisar(mensagemDeErro(r), "erro");
    setAcaoProjeto(null);
    if (projetoFiltro === id) setProjetoFiltro(null);
    void recarregarProjetos();
    void recarregarConversas();
  };

  // --- ações da resposta ---
  const perguntaAntesDe = (m: MensagemConsulta): string => {
    const i = mensagens.findIndex((x) => x.id === m.id);
    return mensagens.slice(0, Math.max(i, 0)).reverse().find((x) => x.papel === "usuario")?.conteudo ?? "Consulta30";
  };
  async function copiar(m: MensagemConsulta) {
    try {
      await navigator.clipboard.writeText(resumoParaCopiar(perguntaAntesDe(m), m.conteudo, m.fontes ?? []));
      avisar("Resumo copiado");
    } catch {
      avisar("Não foi possível copiar. Selecione o texto e copie à mão.", "erro");
    }
  }
  function pedirDemanda(m: MensagemConsulta, encaminhar: boolean) {
    if (atualId === null) return;
    const conversaId = atualId;
    setPedido({
      titulo: encaminhar ? "Encaminhar a resposta" : "Virar demanda no Flow30",
      areaInicial: "legislativo",
      tituloInicial: `Consulta30: ${perguntaAntesDe(m)}`.slice(0, 160),
      encaminhar,
      criar: (d) => cliente.virarDemandaDaMensagem(conversaId, m.id, d),
      previa: (area) => cliente.previaDaDemanda(conversaId, { area, mensagem_id: m.id }),
    });
  }
  /** A conversa inteira (título, turnos e fontes) vira um card; "Encaminhar" abre o mesmo fluxo e depois o Encaminhar do card. */
  function pedirDemandaDaConversa(encaminhar: boolean) {
    if (atualId === null) return;
    const conversaId = atualId;
    const titulo = conversas?.find((c) => c.id === conversaId)?.titulo ?? "Conversa";
    setPedido({
      titulo: encaminhar ? "Encaminhar a conversa inteira" : "Virar demanda com a conversa inteira",
      areaInicial: "legislativo",
      tituloInicial: `Consulta30: ${titulo}`.slice(0, 160),
      encaminhar,
      criar: (d) => cliente.virarDemandaDaConversa(conversaId, d),
      previa: (area) => cliente.previaDaDemanda(conversaId, { area }),
    });
  }
  const confirmar = useCallback(
    async (dados: DadosDaDemanda) => {
      if (pedido === null) return;
      // "Encaminhar": nada é criado aqui. O card nasce quando a pessoa confirma o destinatário.
      if (pedido.encaminhar) {
        const criar = pedido.criar;
        setPedido(null);
        setEncaminhando({
          rotulo: dados.titulo,
          novo: {
            destinatarios: () => cliente.destinatariosDoCard(dados.area),
            encaminhar: async (destinatario_id, recado) => {
              const r = await criar({ ...dados, destinatario_id, ...(recado === undefined ? {} : { recado }) });
              if (r.ok) setCardCriado(r.dados.href);
              return r;
            },
          },
        });
        return;
      }
      const r = await pedido.criar(dados);
      if (!r.ok) {
        avisar(r.status === 403 ? "Você não pode criar cards nesta área." : mensagemDeErro(r), "erro");
        return;
      }
      setPedido(null);
      setCardCriado(r.dados.href);
      avisar("Demanda criada no Flow30");
    },
    [avisar, cliente, pedido],
  );

  const vazia = visiveis.length === 0 && !enviando;
  const conversaAtual = conversas?.find((c) => c.id === atualId) ?? null;
  const projetoAtual = projetos.find((x) => x.id === conversaAtual?.projeto_id) ?? null;
  const graveis = new Set(Array.isArray(areas) ? areas.filter((a) => a.ativa && a.pode_escrever).map((a) => a.codigo) : []);
  const semAreas =
    areas === null
      ? "Carregando as suas áreas…"
      : areas === "falha"
        ? "Não foi possível carregar as suas áreas. Recarregue a página."
        : "Você não pode criar cards em nenhuma área disponível aqui.";

  const lateral = (
    <BarraLateral
      conversas={conversas}
      projetos={projetos}
      falhaConversas={falhaConversas}
      falhaProjetos={falhaProjetos}
      aoTentarConversas={() => void recarregarConversas()}
      aoTentarProjetos={() => void recarregarProjetos()}
      atualId={atualId}
      projetoFiltro={projetoFiltro}
      aoFiltrarProjeto={setProjetoFiltro}
      aoBuscar={setBusca}
      aoNova={() => {
        nova();
        setListaMovel(false);
      }}
      aoAbrir={(id) => {
        setListaMovel(false);
        void abrir(id);
      }}
      aoFixar={(c) => void fixar(c)}
      aoConversa={setAcaoConversa}
      aoProjeto={setAcaoProjeto}
      aoAbrirFontes={() => {
        setListaMovel(false);
        setFontesAbertas(true);
      }}
    />
  );

  return (
    <div data-consulta-cheia className="flex h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden bg-fundo">
      {!recolhida && (
        <aside aria-label="Lista de conversas" className="hidden h-full w-72 shrink-0 border-r border-borda bg-superficie md:block">
          {lateral}
        </aside>
      )}

      <section aria-label="Conversa" className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-borda px-4">
          <Dica content={recolhida ? "Mostrar conversas" : "Recolher conversas"}>
            <button
              type="button"
              aria-label={recolhida ? "Mostrar conversas" : "Recolher conversas"}
              aria-expanded={!recolhida}
              onClick={() => setRecolhida((v) => !v)}
              className="hidden size-8 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-superficie text-texto-fraco transicao active:scale-90 focus-visible:outline-2 focus-visible:outline-foco md:inline-flex [@media(any-hover:hover)]:hover:text-texto"
            >
              {recolhida ? <PanelLeftOpen aria-hidden="true" focusable="false" size={16} /> : <PanelLeftClose aria-hidden="true" focusable="false" size={16} />}
            </button>
          </Dica>
          <Dica content="Conversas e projetos">
            <button
              type="button"
              aria-label="Abrir a lista de conversas"
              onClick={() => setListaMovel(true)}
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-borda-campo bg-superficie text-texto-fraco transicao active:scale-90 focus-visible:outline-2 focus-visible:outline-foco md:hidden"
            >
              <PanelLeftOpen aria-hidden="true" focusable="false" size={16} />
            </button>
          </Dica>
          <Sparkles aria-hidden="true" focusable="false" size={17} className="shrink-0 text-texto-fraco" />
          {conversaAtual !== null ? (
            <TituloEditavel key={conversaAtual.id} titulo={conversaAtual.titulo} aoSalvar={(t) => renomear(conversaAtual.id, t)} />
          ) : (
            <h2 className="m-0 min-w-0 truncate font-display text-base font-bold">Consulta30</h2>
          )}
          {projetoAtual !== null && (
            <Badge className="shrink-0">
              <span aria-hidden="true" className={cn("mr-1.5 inline-block size-2 rounded-full", PONTO_DO_PROJETO[projetoAtual.cor_token])} />
              {projetoAtual.nome}
            </Badge>
          )}
          {atualId !== null && mensagens.some((m) => m.papel === "assistente") && (
            <MenuAcoes
              rotulo="Ações da conversa"
              className="ml-auto shrink-0"
              acoes={[
                { rotulo: "Virar demanda (conversa inteira)", Icone: Workflow, aoEscolher: () => pedirDemandaDaConversa(false), desabilitada: enviando },
                { rotulo: "Encaminhar conversa inteira", Icone: Send, aoEscolher: () => pedirDemandaDaConversa(true), desabilitada: enviando },
              ]}
            />
          )}
        </header>

        <div data-consulta-mensagens className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-6 py-6">
            {vazia ? (
              <div className="grid content-center justify-items-center gap-5 py-10 text-center">
                <div>
                  <h3 className="m-0 font-display text-2xl font-bold">Como posso ajudar?</h3>
                  <p className="m-0 mt-1 text-sm text-texto-fraco">A resposta usa só o que você já pode ver no Base30 e cita cada registro.</p>
                </div>
                <ul aria-label="Sugestões" className="m-0 grid w-full list-none gap-2 p-0 sm:grid-cols-2">
                  {CARTOES_INICIAIS.map((c) => (
                    <li key={c.titulo}>
                      <button
                        type="button"
                        onClick={() => enviar(c.pergunta)}
                        disabled={anexando}
                        className="grid h-full w-full cursor-pointer gap-1 rounded-painel border border-borda-cartao bg-cartao p-3 text-left shadow-cartao transicao active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:border-texto-fraco"
                      >
                        <span className="font-display text-sm font-bold text-texto">{c.titulo}</span>
                        <span className="text-sm text-texto-fraco">{c.pergunta}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <Mensagens key={atual} mensagens={visiveis} enviando={enviando} aviso={aviso} fontes={fontes} aoCopiar={(m) => void copiar(m)} aoVirarDemanda={pedirDemanda} aoEditar={editar} />
            )}
          </div>
        </div>

        <div data-consulta-compositor className="shrink-0 px-6 pt-2 pb-4">
          {falha !== undefined && (
            <Alert variante="perigo" className="mx-auto mb-2 w-full max-w-3xl">
              <p data-falha-de-envio className="m-0">
                {TEXTO_DA_FALHA[falha]}
              </p>
            </Alert>
          )}
          {cardCriado !== null && (
            <Alert variante="sucesso" className="mx-auto mb-2 flex w-full max-w-3xl items-center justify-between gap-2">
              <span data-card-criado>
                Demanda criada no Flow30.{" "}
                <a href={cardCriado} className="font-semibold text-link underline">
                  Abrir o card
                </a>
              </span>
              <button
                type="button"
                aria-label="Dispensar o aviso"
                onClick={() => setCardCriado(null)}
                className="ml-auto inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-campo border-0 bg-transparent text-texto-fraco focus-visible:outline-2 focus-visible:outline-foco"
              >
                <X aria-hidden="true" focusable="false" size={14} />
              </button>
            </Alert>
          )}
          <Compositor
            texto={rascunho}
            aoMudarTexto={escrever}
            enviando={enviando}
            anexando={anexando}
            anexos={anexosNoCampo}
            aoAnexar={anexar}
            aoRemoverAnexo={(id) => void removerAnexo(id)}
            aoAnexarDoDrive={() => setSeletorDrive(true)}
            aoEnviar={(t) => enviar(t, true)}
            fontes={fontes}
            aoMudarFontes={setFontes}
            semIa={aviso === "ia_nao_configurada"}
          />
        </div>
      </section>

      {listaMovel && (
        <Dialog aberto aoFechar={() => setListaMovel(false)} titulo="Conversas" variante="gaveta">
          <div className="h-[calc(100dvh-8rem)]">{lateral}</div>
        </Dialog>
      )}

      <SeletorDrive aberto={seletorDrive} aoFechar={() => setSeletorDrive(false)} cliente={drive} titulo="Anexar documento do Drive" rotuloDaAcao="Anexar" aoEscolher={anexarDoDrive} />
      <DialogoDeConversa acao={acaoConversa} projetos={projetos} aoFechar={() => setAcaoConversa(null)} aoRenomear={renomear} aoMover={mover} aoApagar={apagarConversa} />
      <DialogoDeProjeto acao={acaoProjeto} aoFechar={() => setAcaoProjeto(null)} aoSalvar={salvarProjeto} aoApagar={apagarProjeto} />
      <ApisPublicasDialogo cliente={cliente} aberto={fontesAbertas} aoFechar={() => setFontesAbertas(false)} aoPedirDemanda={(p) => { setFontesAbertas(false); setPedido(p); }} />
      {pedido !== null && (
        <DialogoDemanda
          key={pedido.tituloInicial + String(pedido.encaminhar)}
          aberto
          aoFechar={() => setPedido(null)}
          titulo={pedido.titulo}
          areas={(pedido.areas ?? AREAS_DO_CARD).filter((a) => graveis.has(a.codigo))}
          semAreas={semAreas}
          areaInicial={pedido.areaInicial}
          tituloInicial={pedido.tituloInicial}
          rotuloDoBotao={pedido.encaminhar ? "Escolher destinatário" : "Criar demanda"}
          aoConfirmar={confirmar}
          previa={pedido.previa}
        />
      )}
      {encaminhando !== null && (
        <ModalEncaminhar aberto aoFechar={() => setEncaminhando(null)} tipo="card" novo={encaminhando.novo} rotulo={encaminhando.rotulo} />
      )}
    </div>
  );
}

/** Título da conversa no cabeçalho: clique para renomear no próprio lugar (Enter salva, Esc cancela). */
function TituloEditavel({ titulo, aoSalvar }: { titulo: string; aoSalvar: (t: string) => Promise<void> }) {
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState(titulo);
  if (editando) {
    const concluir = (salvar: boolean) => {
      setEditando(false);
      if (salvar && texto.trim() !== "" && texto.trim() !== titulo) void aoSalvar(texto.trim());
    };
    return (
      <input
        aria-label="Título da conversa"
        value={texto}
        maxLength={120}
        autoFocus
        onChange={(e) => setTexto(e.target.value)}
        onBlur={() => concluir(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter") concluir(true);
          if (e.key === "Escape") {
            e.stopPropagation();
            concluir(false);
          }
        }}
        className="h-8 min-w-0 flex-1 rounded-campo border border-borda-campo bg-superficie px-2 font-display text-base font-bold text-texto"
      />
    );
  }
  return (
    <Dica content="Clique para renomear" className="min-w-0">
      <button
        type="button"
        aria-label={`Renomear a conversa: ${titulo}`}
        onClick={() => {
          setTexto(titulo);
          setEditando(true);
        }}
        className="min-w-0 cursor-pointer truncate rounded-campo border-0 bg-transparent px-1 text-left font-display text-base font-bold text-texto focus-visible:outline-2 focus-visible:outline-foco [@media(any-hover:hover)]:hover:bg-trilho/70"
      >
        {titulo}
      </button>
    </Dica>
  );
}
