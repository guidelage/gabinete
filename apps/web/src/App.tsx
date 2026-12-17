import { CalendarDays, CalendarRange, Columns3, ContactRound, Headset, Home, ListTodo, MapPinned, Megaphone, MessagesSquare, Moon, Palette, Plug, Sparkles, Sun, Table2, Tags, TrendingUp, UserRound, Users, Workflow } from "lucide-react";
import { ICONE_DO_MODULO } from "./components/ui/icones-modulo";
import { MotionConfig } from "motion/react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { AgendaTela } from "./agenda/AgendaTela";
import { criarClienteAgenda } from "./agenda/api";
import { buscarUsuario, modoDeMovimento, sair, type Aviso, type Estado } from "./api";
import { AutomacoesTela } from "./automacoes/AutomacoesTela";
import { criarClienteAutomacoes } from "./automacoes/api";
import { ConexoesTela } from "./conexoes/ConexoesTela";
import { criarClienteCofre } from "./conexoes/api-cofre";
import { criarClienteSaude } from "./conexoes/api-saude";
import { ConsultaTela } from "./consulta/ConsultaTela";
import { criarClienteConsulta } from "./consulta/api";
import { useRegistrarComandos, ProvedorShell, type Comando } from "./components/ui/comandos";
import { MenuConta } from "./components/ui/menu-conta";
import { PaletaComandos } from "./components/ui/paleta-comandos";
import { PainelTemas } from "./components/ui/painel-temas";
import { Carregando, Esqueleto } from "./components/ui/esqueleto";
import { Shell, type AtalhoMenu, type GrupoMenu } from "./components/ui/shell";
import { Avatar } from "./components/ui/avatar";
import { ThemeToggle } from "./components/ui/theme-toggle";
import { ProvedorAvisos, useAvisos } from "./components/ui/toast";
import { comTransicao, comTransicaoPaleta } from "./lib/transicao";
import { criarCliente, type Area, type Falha, type FiltrosQuadro } from "./mesa/api";
import { Alert } from "./components/ui/alert";
import { AtendeTela } from "./atende/AtendeTela";
import { criarClienteAtende, usuarioTemAcessoAtende, usuarioTemAcessoCrm } from "./atende/api";
import { criarClienteConversas } from "./atende/api-conversas";
import { criarClienteCrm, type PessoaParaProtocolo } from "./crm/api";
import { usuarioTemAcessoFiscal } from "./fiscal/api";
import { usuarioTemAcessoCockpit } from "./cockpit/api";
import { CockpitTela } from "./cockpit/CockpitTela";
import { FiscalTela } from "./fiscal/FiscalTela";
import { CrmTela } from "./crm/CrmTela";
import { criarClienteEquipe } from "./equipe/api";
import { BotaoChat, BotaoChatFlutuante, ChatFlutuante, EVENTO_ABRIR_CHAT, useNaoLidasDoChat } from "./equipe/ChatFlutuante";
import { CalendarioMuralTela } from "./equipe/CalendarioMuralTela";
import { EquipeTela } from "./equipe/EquipeTela";
import { criarClienteMural } from "./equipe/mural-api";
import { HubInicio } from "./hub/HubInicio";
import { TerritorioTela } from "./territorio/TerritorioTela";
import { mensagemDeErro } from "./mesa/regras";
import { MinhaFila } from "./mesa/MinhaFila";
import { Quadro, type Modo } from "./mesa/Quadro";
import { criarClienteNotificacoes } from "./notificacoes/api";
import { Sininho } from "./notificacoes/Sininho";
import { criarClientePerfil, type Perfil } from "./perfil/api";
import { MeuPerfilGaveta } from "./perfil/MeuPerfilGaveta";
import { criarClienteRedes } from "./redes/api";
import { RedesTela } from "./redes/RedesTela";
import { irSemTransicao, useCardNoHash, useConversaNoHash, useDossieNoHash, useLinkDoPerfil, useProtocoloNoHash, useRetornoGoogle, useRota, type Rota } from "./rota";
import { NOME_AREA, NOME_PAPEL } from "./rotulos";
import { Tela } from "./Tela";
import { useTema, type PersistirAparencia } from "./useTema";

/** A aplicação inteira (sem o `createRoot`, que mora no main.tsx): os testes montam esta função com um `fetch` falso. */
export function Aplicacao({ aviso = null }: { aviso?: Aviso }) {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [saindo, setSaindo] = useState(false);
  const { avisar } = useAvisos();
  const clientePerfil = useMemo(() => criarClientePerfil(), []);
  // Modo e paleta também vão ao banco (só com sessão): a pessoa volta na mesma aparência em qualquer aparelho, mesmo depois
  // do logout (que apaga o localStorage). Falha de rede não atrapalha: o navegador segue com o que já tem.
  const comSessao = useRef(false);
  const persistirAparencia = useCallback<PersistirAparencia>(
    (alteracao) => {
      if (comSessao.current) void clientePerfil.salvarAparencia(alteracao);
    },
    [clientePerfil],
  );
  const { efetivo, escolha, paleta, alternarTema: alternarTemaSemTransicao, definirEscolha, definirPaleta, aplicarDoServidor } = useTema(persistirAparencia);
  // Toggle Claro <-> Escuro usa View Transition com reveal radial em CSS puro (classe temporária transicao-tema).
  const alternarTema = useCallback(
    () => comTransicao(alternarTemaSemTransicao, "transicao-tema"),
    [alternarTemaSemTransicao],
  );
  const [temasAberto, setTemasAberto] = useState(false);
  const [perfilAberto, setPerfilAberto] = useState(false);
  const [sinalAbrirAvisos, setSinalAbrirAvisos] = useState(0);
  const [abrirNovoProtocolo, setAbrirNovoProtocolo] = useState(false);
  const [abrirNovaDemanda, setAbrirNovaDemanda] = useState(false);
  // CRM30 -> Disk30: o "Novo protocolo" abre já vinculado a esta pessoa (só em memória; some ao abrir).
  const [pessoaParaProtocolo, setPessoaParaProtocolo] = useState<PessoaParaProtocolo | null>(null);
  const [pendentesDisk, setPendentesDisk] = useState(0);
  const [chatAberto, setChatAberto] = useState(false);
  // Conversa pedida de fora (o botão "Enviar mensagem" do perfil): abre o chat flutuante já na pessoa.
  const [chatCom, setChatCom] = useState<string | null>(null);
  const [somChat, setSomChat] = useState(false);
  const idChat = useId();
  const [areas, setAreas] = useState<Area[] | null>(null);
  const [falhaAreas, setFalhaAreas] = useState<Falha | null>(null);
  const [areaId, setAreaId] = useState("");
  const [gerindo, setGerindo] = useState(false);
  const rota = useRota();
  // "#/eu" (link salvo da antiga tela "Quem sou eu") abre o Perfil.
  useLinkDoPerfil(rota, useCallback(() => setPerfilAberto(true), []));
  const ehMesa = rota === "mesa" || rota === "tabela" || rota === "cronograma";
  // Cada visão tem o seu endereço (#/mesa é o Quadro): link próprio, F5 e o botão Voltar funcionam.
  const modo: Modo = rota === "cronograma" ? "cronograma" : rota === "tabela" ? "tabela" : "quadro";
  const mudarModo = useCallback((novo: Modo) => {
    window.location.hash = novo === "cronograma" ? "#/cronograma" : novo === "tabela" ? "#/tabela" : "#/mesa";
  }, []);
  // A busca e os filtros do Quadro, em memória: sobrevivem a uma visita à Minha fila (nunca vão à URL nem ao navegador).
  const [filtrosFlow, setFiltrosFlow] = useState<{ busca: string; painel: FiltrosQuadro } | undefined>(undefined);
  const { cardId: cardDoLink, fechar: fecharCardDoLink } = useCardNoHash();
  const { protocoloId: protocoloDoLink, fechar: fecharProtocoloDoLink } = useProtocoloNoHash();
  const { pessoaId: dossieDoLink, fechar: fecharDossieDoLink } = useDossieNoHash();
  const cliente = useMemo(() => criarCliente(), []);
  const clienteAtende = useMemo(() => criarClienteAtende(), []);
  const clienteConversas = useMemo(() => criarClienteConversas(), []);
  const conversaDoLink = useConversaNoHash();
  const clienteCrm = useMemo(() => criarClienteCrm(), []);
  const clienteNotificacoes = useMemo(() => criarClienteNotificacoes(), []);
  const clienteEquipe = useMemo(() => criarClienteEquipe(), []);
  const clienteRedes = useMemo(() => criarClienteRedes(), []);
  const clienteAgenda = useMemo(() => criarClienteAgenda(), []);
  const clienteMural = useMemo(() => criarClienteMural(), []);
  const clienteConsulta = useMemo(() => criarClienteConsulta(), []);
  const clienteAutomacoes = useMemo(() => criarClienteAutomacoes(), []);
  const clienteSaude = useMemo(() => criarClienteSaude(), []);
  const clienteCofre = useMemo(() => criarClienteCofre(), []);

  // Volta do consentimento do Google ("#/agenda?google=..."): um aviso curto e o endereço limpo.
  useRetornoGoogle(
    useCallback(
      (resultado) => {
        if (resultado === "conectado") avisar("Google Calendar conectado");
        else if (resultado === "cancelado") avisar("Conexão com o Google cancelada. Nada foi alterado.", "info");
        else if (resultado === "indisponivel") avisar("A conexão com o Google não está ativada neste ambiente.", "info");
        else avisar("Não foi possível conectar o Google. Tente de novo em instantes.", "erro");
      },
      [avisar],
    ),
  );

  // Animações do Meu Perfil: valem na hora para a tela toda (e vêm do banco no /me).
  const aoMudarAnimacoes = useCallback((ativas: boolean) => {
    setEstado((atual) => (atual.tipo === "autenticado" ? { tipo: "autenticado", usuario: { ...atual.usuario, animacoes_ativas: ativas } } : atual));
  }, []);

  // O servidor aceitou uma mudança de nome ou foto: a pessoa passa a aparecer assim em todo lugar, já na mesma tela.
  const aoMudarPerfil = useCallback((p: Perfil) => {
    setEstado((atual) => (atual.tipo === "autenticado" ? { tipo: "autenticado", usuario: { ...atual.usuario, ...p } } : atual));
  }, []);

  async function aoSair() {
    setSaindo(true);
    const r = await sair();
    if (r.tipo === "ok" && r.destino !== "/") {
      window.location.assign(r.destino); // logout no IdP também (end_session_endpoint)
      return;
    }
    setSaindo(false);
    // Deu certo: sem sessão. Deu errado: pergunta de novo ao servidor em que pé está a sessão.
    setEstado(r.tipo === "ok" ? { tipo: "sem_sessao" } : await buscarUsuario());
  }

  useEffect(() => {
    let vivo = true;
    void buscarUsuario().then((e) => {
      if (vivo) setEstado(e);
    });
    return () => {
      vivo = false;
    };
  }, []);

  const autenticado = estado.tipo === "autenticado";
  // Ao entrar: o que o banco guarda vale neste aparelho; o que o banco ainda não tem (e o aparelho já escolheu) sobe uma vez.
  const aparenciaSincronizada = useRef<string | null>(null);
  const idDoUsuario = estado.tipo === "autenticado" ? estado.usuario.id : null;
  const doBanco = estado.tipo === "autenticado" ? estado.usuario : null;
  useEffect(() => {
    comSessao.current = idDoUsuario !== null;
    if (idDoUsuario === null || doBanco === null || aparenciaSincronizada.current === idDoUsuario) return;
    aparenciaSincronizada.current = idDoUsuario;
    const tema = doBanco.tema_preferido ?? null;
    const nova = doBanco.paleta_preferida ?? null;
    aplicarDoServidor(tema, nova);
    const subir: { tema?: typeof escolha; paleta?: typeof paleta } = {};
    if (tema === null && escolha !== "sistema") subir.tema = escolha;
    if (nova === null && paleta !== "marinho") subir.paleta = paleta;
    if (subir.tema !== undefined || subir.paleta !== undefined) void clientePerfil.salvarAparencia(subir);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- só ao entrar (o id da sessão muda)
  }, [idDoUsuario]);
  const [naoLidasChat, definirNaoLidasChat] = useNaoLidasDoChat(clienteEquipe, autenticado && !chatAberto);
  useEffect(() => {
    if (!autenticado) return;
    const abrir = (e: Event) => {
      const id = e instanceof CustomEvent && typeof e.detail === "string" ? e.detail : null;
      if (id === null) return;
      setChatCom(id);
      setChatAberto(true);
    };
    window.addEventListener(EVENTO_ABRIR_CHAT, abrir);
    return () => window.removeEventListener(EVENTO_ABRIR_CHAT, abrir);
  }, [autenticado]);
  // O som do chat segue a mesma preferência do sininho (guardada no banco): lida uma vez com sessão e ao abrir o chat.
  useEffect(() => {
    if (!autenticado) return;
    let vivo = true;
    void clienteNotificacoes.somNotificacao().then((r) => {
      if (vivo && r.ok) setSomChat(r.dados.som_notificacao);
    });
    return () => {
      vivo = false;
    };
  }, [autenticado, clienteNotificacoes, chatAberto]);
  // Chefia e deputado enxergam a visão "Todas as áreas" (o servidor confere o papel de novo e recusa o resto).
  const podeVerTodas = estado.tipo === "autenticado" && estado.usuario.papeis.some((p) => p === "chefia" || p === "deputado");
  const temAcessoAtende = estado.tipo === "autenticado" && usuarioTemAcessoAtende(estado.usuario);
  const temAcessoCrm = estado.tipo === "autenticado" && usuarioTemAcessoCrm(estado.usuario);
  const temAcessoFiscal = estado.tipo === "autenticado" && usuarioTemAcessoFiscal(estado.usuario);
  // Cockpit Executivo: só Chefia e Deputado (o servidor confere de novo: 403 `sem_acesso_cockpit`).
  const temAcessoCockpit = estado.tipo === "autenticado" && usuarioTemAcessoCockpit(estado.usuario);

  // As áreas que a pessoa vê alimentam o menu lateral (trocar de área em um clique) e o Quadro.
  useEffect(() => {
    if (!autenticado) return;
    let vivo = true;
    void cliente.areas().then((r) => {
      if (!vivo) return;
      if (!r.ok) {
        setFalhaAreas(r);
        return;
      }
      setAreas(r.dados);
      // Abre na área da pessoa; sem área (ex.: deputado), na primeira que ela vê.
      const primeira = r.dados.find((a) => a.ve_cards && a.membro) ?? r.dados.find((a) => a.ve_cards);
      if (primeira) setAreaId(primeira.id);
    });
    return () => {
      vivo = false;
    };
  }, [autenticado, cliente]);
  const visiveis = useMemo(() => (areas ?? []).filter((a) => a.ve_cards), [areas]);
  const areaAtual = visiveis.find((a) => a.id === areaId);
  const podeGerirEtiquetas = Boolean(areaAtual?.gere_etiquetas || areaAtual?.gere_etiquetas_gabinete);

  const ehFlow = ehMesa || rota === "fila";
  const podeCriarDemanda = (areas ?? []).some((a) => a.ve_cards && a.pode_escrever);

  // Protocolos que esperam triagem (recebidos): o selo do Disk30 na sidebar. Falha de rede só deixa o selo apagado.
  useEffect(() => {
    if (!autenticado || !temAcessoAtende) return;
    let vivo = true;
    void clienteAtende.listar({ limite: 1 }).then((r) => {
      if (vivo && r.ok) setPendentesDisk(r.dados.por_status.recebida ?? 0);
    });
    return () => {
      vivo = false;
    };
  }, [autenticado, temAcessoAtende, clienteAtende, rota]);

  // Sidebar única: três seções. Os links são de verdade (#/rota); Chat, Etiquetas e Temas abrem painéis.
  const grupos = useMemo<GrupoMenu[]>(
    () => [
      {
        titulo: "Operação",
        itens: [
          { rotulo: "Central", href: "#/inicio", atual: rota === "inicio", icone: Home },
          { rotulo: "Flow30", href: "#/mesa", atual: ehFlow, icone: ICONE_DO_MODULO.Flow },
          ...(temAcessoAtende
            ? [{ rotulo: "Disk30", href: "#/disk", atual: rota === "disk", icone: ICONE_DO_MODULO.Disk, contador: pendentesDisk }]
            : []),
          ...(temAcessoCrm ? [{ rotulo: "CRM30", href: "#/crm", atual: rota === "crm", icone: ICONE_DO_MODULO.CRM }] : []),
          ...(temAcessoFiscal ? [{ rotulo: "Fiscal30", href: "#/fiscal", atual: rota === "fiscal", icone: ICONE_DO_MODULO.Fiscal }] : []),
          ...(temAcessoCockpit ? [{ rotulo: "Cockpit", href: "#/cockpit", atual: rota === "cockpit", icone: ICONE_DO_MODULO.Cockpit }] : []),
          { rotulo: "Agenda", href: "#/agenda", atual: rota === "agenda", icone: CalendarDays },
          { rotulo: "Consulta30", href: "#/consulta", atual: rota === "consulta", icone: Sparkles },
          ...(temAcessoAtende ? [{ rotulo: "Território", href: "#/territorio", atual: rota === "territorio", icone: MapPinned }] : []),
        ],
      },
      {
        titulo: "Equipe & Mandato",
        itens: [
          { rotulo: "Equipe", href: "#/equipe", atual: rota === "equipe", icone: Users },
          { rotulo: "Calendário & Mural", href: "#/mural", atual: rota === "mural", icone: Megaphone },
          { rotulo: "Chat da equipe", aoClicar: () => setChatAberto((v) => !v), atual: chatAberto, icone: MessagesSquare },
          { rotulo: "Redes", href: "#/redes", atual: rota === "redes", icone: TrendingUp },
        ],
      },
      {
        titulo: "Configurações",
        itens: [
          ...(podeGerirEtiquetas
            ? [
                {
                  rotulo: "Etiquetas",
                  icone: Tags,
                  aoClicar: () => {
                    setGerindo(true);
                    irSemTransicao("#/mesa");
                  },
                },
              ]
            : []),
          { rotulo: "Automações", href: "#/automacoes", atual: rota === "automacoes", icone: Workflow },
          { rotulo: "Conexões", href: "#/conexoes", atual: rota === "conexoes", icone: Plug },
          { rotulo: "Temas", icone: Palette, aoClicar: () => setTemasAberto(true) },
        ],
      },
    ],
    [rota, ehFlow, temAcessoAtende, temAcessoCrm, temAcessoFiscal, temAcessoCockpit, pendentesDisk, podeGerirEtiquetas, chatAberto],
  );
  const atalhos = useMemo<AtalhoMenu[]>(
    () => [
      ...(podeCriarDemanda
        ? [{ rotulo: "+ Nova demanda", aoClicar: () => { setAbrirNovaDemanda(true); irSemTransicao("#/mesa"); } }]
        : []),
      ...(temAcessoAtende
        ? [{ rotulo: "+ Novo protocolo", aoClicar: () => { setAbrirNovoProtocolo(true); irSemTransicao("#/disk"); } }]
        : []),
    ],
    [podeCriarDemanda, temAcessoAtende],
  );
  const tituloDaPagina =
    { inicio: "Central", mesa: "Flow30 · Quadro", tabela: "Flow30 · Tabela", cronograma: "Flow30 · Cronograma", fila: "Flow30 · Minha fila", disk: "Disk30", crm: "CRM30", fiscal: "Fiscal30", cockpit: "Cockpit", territorio: "Território", equipe: "Equipe", redes: "Redes", agenda: "Agenda", mural: "Calendário & Mural", conexoes: "Conexões", consulta: "Consulta30", automacoes: "Automações" }[
      rota as string
    ] ?? "Base30";

  // Comandos de qualquer tela (Ctrl+K): ir para o Hub, Atende30, cada visão e trocar o tema. As áreas e os cards vêm do Quadro.
  const comandos = useMemo<Comando[]>(
    () =>
      autenticado
        ? [
            { id: "ir-inicio", rotulo: "Ir para a Central (Base30)", grupo: "Ir para", icone: Home, palavras: "hub home base30 inicio central painel", executar: () => { window.location.hash = "#/inicio"; } },
            ...(temAcessoAtende
              ? [{ id: "ir-atende", rotulo: "Ir para Disk30", grupo: "Ir para", icone: Headset, palavras: "atendimento protocolo cidadao triagem disk disk30 atende30", executar: () => { window.location.hash = "#/disk"; } }]
              : []),
            ...(temAcessoCrm
              ? [{ id: "ir-crm", rotulo: "Ir para o CRM30 (base de cidadãos)", grupo: "Ir para", icone: ContactRound, palavras: "crm crm30 cidadaos cidadao contatos liderancas segmentos dossie historico base pessoas", executar: () => { window.location.hash = "#/crm"; } }]
              : []),
            ...(temAcessoFiscal
              ? [{ id: "ir-fiscal", rotulo: "Ir para o Fiscal30 (dossiês e fontes públicas)", grupo: "Ir para", icone: ICONE_DO_MODULO.Fiscal, palavras: "fiscal fiscal30 fiscalizacao dossie cnpj pncp contratos sancoes cgu diario oficial querido diario evidencia encaminhamento minuta", executar: () => { window.location.hash = "#/fiscal"; } }]
              : []),
            ...(temAcessoCockpit
              ? [{ id: "ir-cockpit", rotulo: "Ir para o Cockpit (visão executiva do mandato)", grupo: "Ir para", icone: ICONE_DO_MODULO.Cockpit, palavras: "cockpit executivo mandato indicadores kpi metas snapshot comparativo quadrimestre leitura estrategica painel gestao", executar: () => { window.location.hash = "#/cockpit"; } }]
              : []),
            ...(temAcessoAtende
              ? [{ id: "ir-territorio", rotulo: "Ir para o Território (mapa do RJ)", grupo: "Ir para", icone: MapPinned, palavras: "mapa rio de janeiro rj municipio regiao orgao hospital demandas disk territorio bolhas", executar: () => { window.location.hash = "#/territorio"; } }]
              : []),
            { id: "ir-equipe", rotulo: "Ir para a Equipe (pessoas e atividade)", grupo: "Ir para", icone: Users, palavras: "equipe pessoas time quem esta online atividade heatmap perfil colegas", executar: () => { window.location.hash = "#/equipe"; } },
            { id: "ir-agenda", rotulo: "Ir para a Agenda (compromissos e Google Meet)", grupo: "Ir para", icone: CalendarDays, palavras: "agenda compromissos reunião horário semana meet google calendário convite", executar: () => { window.location.hash = "#/agenda"; } },
            { id: "ir-mural", rotulo: "Ir para o Calendário & Mural da equipe", grupo: "Ir para", icone: Megaphone, palavras: "calendário equipe escala mural avisos comunicados plantão folga treinamento", executar: () => { window.location.hash = "#/mural"; } },
            { id: "ir-conexoes", rotulo: "Ir para Conexões (Google Calendar e Meet)", grupo: "Ir para", icone: Plug, palavras: "conexões integrações google calendar meet conectar", executar: () => { window.location.hash = "#/conexoes"; } },
            { id: "ir-consulta", rotulo: "Ir para a Consulta30 (IA do gabinete e APIs públicas)", grupo: "Ir para", icone: Sparkles, palavras: "consulta consulta30 ia pergunta gabinete apis publicas cnpj cep pncp camara senado datajud licitacao proposicao processo", executar: () => { window.location.hash = "#/consulta"; } },
            { id: "ir-automacoes", rotulo: "Ir para Automações (fluxograma)", grupo: "Ir para", icone: Workflow, palavras: "automacoes automacao fluxo fluxograma gatilho regra alerta", executar: () => { window.location.hash = "#/automacoes"; } },
            { id: "ir-mensagens", rotulo: "Abrir o chat interno (mural e conversas)", grupo: "Ir para", icone: MessagesSquare, palavras: "mensagens chat conversa mural recado direta equipe whatsapp", executar: () => setChatAberto(true) },
            { id: "ir-redes", rotulo: "Ir para Redes (cockpit das redes sociais)", grupo: "Ir para", icone: TrendingUp, palavras: "redes sociais instagram tiktok youtube x twitter impressoes alcance seguidores engajamento cockpit comunicacao", executar: () => { window.location.hash = "#/redes"; } },
            { id: "ir-quadro", rotulo: "Ir para o Quadro", grupo: "Ir para", icone: Columns3, palavras: "mesa flow kanban", executar: () => { window.location.hash = "#/mesa"; } },
            { id: "ir-tabela", rotulo: "Ir para a Tabela", grupo: "Ir para", icone: Table2, palavras: "mesa flow lista", executar: () => { window.location.hash = "#/tabela"; } },
            { id: "ir-cronograma", rotulo: "Ir para o Cronograma", grupo: "Ir para", icone: CalendarRange, palavras: "calendário prazos mês semana agenda flow", executar: () => { window.location.hash = "#/cronograma"; } },
            { id: "ir-fila", rotulo: "Ir para Minha fila", grupo: "Ir para", icone: ListTodo, palavras: "flow tarefas", executar: () => { window.location.hash = "#/fila"; } },
            { id: "perfil", rotulo: "Abrir Perfil (conta, foto, nome e @handle)", grupo: "Tela", icone: UserRound, palavras: "conta quem sou eu foto avatar nome exibição handle arroba áreas papéis senha passkey", executar: () => setPerfilAberto(true) },
            { id: "temas", rotulo: "Abrir Temas (modo e paleta)", grupo: "Tela", icone: Palette, palavras: "paleta cor aparência marinho floresta grafite novo laranja", executar: () => setTemasAberto(true) },
            { id: "tema", rotulo: efetivo === "escuro" ? "Alternar para o tema claro" : "Alternar para o tema escuro", grupo: "Tela", icone: efetivo === "escuro" ? Sun : Moon, palavras: "claro escuro tema aparência", executar: alternarTema },
          ]
        : [],
    [autenticado, temAcessoAtende, temAcessoCrm, temAcessoFiscal, temAcessoCockpit, efetivo, alternarTema],
  );
  useRegistrarComandos("app", comandos);

  if (estado.tipo !== "autenticado") {
    return (
      <Tela
        estado={estado}
        aviso={aviso}
        acoesEntrada={<ThemeToggle efetivo={efetivo} aoAlternar={alternarTema} />}
        aoTentarNovamente={() => {
          setEstado({ tipo: "carregando" });
          void buscarUsuario().then(setEstado);
        }}
      />
    );
  }

  const { usuario } = estado;
  // Mudou o nome ou a foto de quem está logado: o quadro e a fila pedem os dados de novo, para os cards mostrarem a pessoa
  // como ela passou a aparecer (só muda quando a pessoa edita o perfil, então perder o filtro nessa hora é aceitável).
  const chavePerfil = `${usuario.nome}|${usuario.avatar_versao ?? 0}`;
  const conteudo =
    rota === "inicio" ? (
      <HubInicio
        key={chavePerfil}
        usuario={usuario}
        cliente={cliente}
        clienteNotificacoes={clienteNotificacoes}
        clienteAtende={clienteAtende}
        clienteEquipe={clienteEquipe}
        clienteRedes={clienteRedes}
        areas={areas}
        aoAbrirAvisos={() => setSinalAbrirAvisos((n) => n + 1)}
        aoAbrirChat={() => setChatAberto(true)}
        aoAbrirNovoProtocolo={() => {
          setAbrirNovoProtocolo(true);
          window.location.hash = "#/disk";
        }}
      />
    ) : rota === "equipe" ? (
      <EquipeTela
        key={chavePerfil}
        cliente={clienteEquipe}
        usuarioId={usuario.id}
        areas={(areas ?? []).filter((a) => a.membro || podeVerTodas).map((a) => ({ id: a.id, nome: a.nome }))}
        podeGerir={podeVerTodas}
        ehDeputado={usuario.papeis.includes("deputado")}
        somAtivo={somChat}
      />
    ) : rota === "agenda" ? (
      <AgendaTela cliente={clienteAgenda} usuarioId={usuario.id} />
    ) : rota === "mural" ? (
      <CalendarioMuralTela clienteAgenda={clienteAgenda} clienteMural={clienteMural} usuarioId={usuario.id} />
    ) : rota === "conexoes" ? (
      <ConexoesTela cliente={clienteAgenda} clienteConversas={clienteConversas} clienteSaude={clienteSaude} clienteCofre={clienteCofre} />
    ) : rota === "consulta" ? (
      <ConsultaTela cliente={clienteConsulta} />
    ) : rota === "automacoes" ? (
      <AutomacoesTela cliente={clienteAutomacoes} clienteEquipe={clienteEquipe} clienteMesa={cliente} areas={areas ?? []} />
    ) : rota === "redes" ? (
      <RedesTela cliente={clienteRedes} />
    ) : rota === "disk" ? (
      temAcessoAtende ? (
        <AtendeTela
          key={chavePerfil}
          cliente={clienteAtende}
          protocoloDoLink={protocoloDoLink}
          aoFecharProtocoloDoLink={fecharProtocoloDoLink}
          abrirNovoNaCarga={abrirNovoProtocolo}
          aoConsumirAbrirNovo={() => {
            setAbrirNovoProtocolo(false);
            setPessoaParaProtocolo(null);
          }}
          clienteCrm={clienteCrm}
          pessoaInicial={pessoaParaProtocolo}
          clienteConversas={clienteConversas}
          clientePerfil={clientePerfil}
          usuarioId={usuario.id}
          conversaDoLink={conversaDoLink}
          podeAbrirDossie={temAcessoCrm}
        />
      ) : (
        <Alert variante="neutro">
          O módulo Disk30 é restrito à equipe de Mobilização, Chefia e Deputado.
        </Alert>
      )
    ) : rota === "crm" ? (
      temAcessoCrm ? (
        <CrmTela
          key={chavePerfil}
          cliente={clienteCrm}
          podeAbrirProtocolo={temAcessoAtende}
          dossieDoLink={dossieDoLink}
          aoFecharDossieDoLink={fecharDossieDoLink}
          aoNovoProtocolo={(p) => {
            setPessoaParaProtocolo(p);
            setAbrirNovoProtocolo(true);
            irSemTransicao("#/disk");
          }}
        />
      ) : (
        <Alert variante="neutro">O CRM30 é restrito à equipe de Mobilização, Articulação Política, Chefia e Deputado.</Alert>
      )
    ) : rota === "fiscal" ? (
      temAcessoFiscal ? (
        <FiscalTela key={chavePerfil} ehGestor={podeVerTodas} />
      ) : (
        <Alert variante="neutro">O Fiscal30 é restrito à equipe de Fiscalização, Chefia e Deputado.</Alert>
      )
    ) : rota === "cockpit" ? (
      temAcessoCockpit ? (
        <CockpitTela key={chavePerfil} />
      ) : (
        <Alert variante="neutro">O Cockpit é restrito à Chefia e ao Deputado.</Alert>
      )
    ) : rota === "territorio" ? (
      temAcessoAtende ? (
        <TerritorioTela cliente={clienteAtende} />
      ) : (
        <Alert variante="neutro">O Território é restrito à equipe de Mobilização, Chefia e Deputado.</Alert>
      )
    ) : ehMesa ? (
      falhaAreas ? (
        <Alert variante="perigo">{mensagemDeErro(falhaAreas)}</Alert>
      ) : areas === null ? (
        <Carregando>
          <Esqueleto className="mb-3 h-9 w-64" />
          <Esqueleto className="h-96 w-full" />
        </Carregando>
      ) : (
        <Quadro
          key={chavePerfil}
          cliente={cliente}
          usuarioId={usuario.id}
          modo={modo}
          aoMudarModo={mudarModo}
          areas={areas}
          areaId={areaId}
          aoMudarArea={setAreaId}
          podeVerTodas={podeVerTodas}
          gerindo={gerindo}
          aoMudarGerindo={setGerindo}
          usuarioNome={usuario.nome}
          usuarioHandle={usuario.handle}
          cardDoLink={cardDoLink}
          aoFecharCardDoLink={fecharCardDoLink}
          filtrosSalvos={filtrosFlow}
          aoMudarFiltros={setFiltrosFlow}
          abrirNovoNaCarga={abrirNovaDemanda}
          aoConsumirAbrirNovo={() => setAbrirNovaDemanda(false)}
        />
      )
    ) : (
      <MinhaFila key={chavePerfil} cliente={cliente} usuarioId={usuario.id} usuarioNome={usuario.nome} usuarioHandle={usuario.handle} />
    );

  return (
    <MotionConfig reducedMotion={modoDeMovimento(usuario)}>
    <Shell
      temaEfetivo={efetivo}
      aoAlternarTema={alternarTema}
      largura={ehMesa || rota === "automacoes" ? "larga" : rota === "consulta" ? "cheia" : "padrao"}
      recolherAuto={rota === "consulta"}
      comMenu
      titulo={tituloDaPagina}
      grupos={grupos}
      atalhos={atalhos}
      perfil={(recolhido) => (
        <button
          type="button"
          aria-label={`Abrir o perfil de ${usuario.nome}`}
          data-rotulo={recolhido ? usuario.nome : undefined}
          onClick={() => setPerfilAberto(true)}
          className={
            recolhido
              ? "dica-menu inline-flex size-10 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 focus-visible:outline-acento"
              : "flex w-full cursor-pointer items-center gap-2.5 rounded-campo border border-sobre-menu-fraco/25 bg-transparent p-2 text-left text-sobre-menu transicao focus-visible:outline-acento active:scale-[0.98] [@media(any-hover:hover)]:hover:bg-menu-ativo/70"
          }
        >
          <Avatar nome={usuario.nome} tamanho="medio" usuarioId={usuario.id} versao={usuario.avatar_versao} decorativo />
          {!recolhido && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm leading-tight font-semibold">{usuario.nome}</span>
              <span className="block truncate text-xs leading-tight text-sobre-menu-fraco">
                {usuario.papeis.map((p) => NOME_PAPEL[p] ?? p).join(" · ") || "Perfil"}
              </span>
            </span>
          )}
        </button>
      )}
      chat={<BotaoChat aberto={chatAberto} naoLidas={naoLidasChat} aoAlternar={() => setChatAberto((v) => !v)} idDaJanela={idChat} />}
      sininho={<Sininho cliente={clienteNotificacoes} sinalAbrir={sinalAbrirAvisos} />}
      conta={
        <MenuConta
          nome={usuario.nome}
          handle={usuario.handle}
          usuarioId={usuario.id}
          avatarVersao={usuario.avatar_versao}
          areas={usuario.areas.map((a) => NOME_AREA[a] ?? a)}
          papeis={usuario.papeis.map((p) => NOME_PAPEL[p] ?? p)}
          aoSair={() => void aoSair()}
          saindo={saindo}
          aoAbrirTemas={() => setTemasAberto(true)}
          aoAbrirPerfil={() => setPerfilAberto(true)}
          escolhaTema={escolha}
          aoMudarEscolhaTema={(e) => comTransicaoPaleta(() => definirEscolha(e))}
        />
      }
    >
      {conteudo}
      <BotaoChatFlutuante aberto={chatAberto} naoLidas={naoLidasChat} aoAbrir={() => setChatAberto((v) => !v)} />
      {chatAberto && (
        <ChatFlutuante
          id={idChat}
          cliente={clienteEquipe}
          usuarioId={usuario.id}
          areas={(areas ?? []).filter((a) => a.membro || podeVerTodas).map((a) => ({ id: a.id, nome: a.nome }))}
          somAtivo={somChat}
          aoFechar={() => {
            setChatAberto(false);
            setChatCom(null);
          }}
          aoMudarNaoLidas={definirNaoLidasChat}
          conversaCom={chatCom}
        />
      )}
      <PaletaComandos />
      {perfilAberto && (
        <MeuPerfilGaveta
          usuario={usuario}
          cliente={clientePerfil}
          aoMudar={aoMudarPerfil}
          aoFechar={() => setPerfilAberto(false)}
          aoMudarAnimacoes={aoMudarAnimacoes}
          aoSair={() => void aoSair()}
          saindo={saindo}
        />
      )}
      {temasAberto && (
        <PainelTemas
          escolha={escolha}
          paleta={paleta}
          aoMudarEscolha={(e) => comTransicaoPaleta(() => definirEscolha(e))}
          aoMudarPaleta={(p) => comTransicaoPaleta(() => definirPaleta(p))}
          aoFechar={() => setTemasAberto(false)}
        />
      )}
    </Shell>
    </MotionConfig>
  );
}

export function App({ aviso = null }: { aviso?: Aviso }) {
  return (
    <MotionConfig reducedMotion="user">
      <ProvedorAvisos>
        <ProvedorShell>
          <Aplicacao aviso={aviso} />
        </ProvedorShell>
      </ProvedorAvisos>
    </MotionConfig>
  );
}
