import { CalendarRange, Columns3, Headset, Home, ListTodo, MapPinned, MessagesSquare, Moon, Palette, Sun, Table2, Tags, TrendingUp, UserRound, Users } from "lucide-react";
import { MotionConfig } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { buscarUsuario, sair, type Aviso, type Estado } from "./api";
import { useRegistrarComandos, ProvedorShell, type Comando } from "./components/ui/comandos";
import { MenuConta } from "./components/ui/menu-conta";
import { PaletaComandos } from "./components/ui/paleta-comandos";
import { PainelTemas } from "./components/ui/painel-temas";
import { Carregando, Esqueleto } from "./components/ui/esqueleto";
import { Shell, type ItemAcao, type ItemNavegacao } from "./components/ui/shell";
import { MarcaDisk30, MarcaFlow30 } from "./components/ui/marca-base30";
import { VISOES } from "./mesa/CabecalhoFlow";
import { ThemeToggle } from "./components/ui/theme-toggle";
import { ProvedorAvisos } from "./components/ui/toast";
import { comTransicao, comTransicaoPaleta } from "./lib/transicao";
import { criarCliente, type Area, type Falha, type FiltrosQuadro } from "./mesa/api";
import { Alert } from "./components/ui/alert";
import { AtendeTela } from "./atende/AtendeTela";
import { criarClienteAtende, usuarioTemAcessoAtende } from "./atende/api";
import { criarClienteEquipe } from "./equipe/api";
import { EquipeTela } from "./equipe/EquipeTela";
import { HubInicio } from "./hub/HubInicio";
import { TerritorioTela } from "./territorio/TerritorioTela";
import { mensagemDeErro } from "./mesa/regras";
import { MinhaFila } from "./mesa/MinhaFila";
import { Quadro, type Modo } from "./mesa/Quadro";
import { criarClienteNotificacoes } from "./notificacoes/api";
import { Sininho } from "./notificacoes/Sininho";
import { criarClientePerfil, type Perfil } from "./perfil/api";
import { PainelPerfil } from "./perfil/PainelPerfil";
import { criarClienteRedes } from "./redes/api";
import { RedesTela } from "./redes/RedesTela";
import { useCardNoHash, useLinkDoPerfil, useProtocoloNoHash, useRota, type Rota } from "./rota";
import { NOME_AREA, NOME_PAPEL } from "./rotulos";
import { Tela } from "./Tela";
import { useTema } from "./useTema";

/** Trilha de cada tela: o módulo e, dentro dele, onde a pessoa está (a área entra por conta da tela). */
const TRILHA: Record<Rota, string[]> = {
  inicio: ["Base30", "Central"],
  equipe: ["Base30", "Equipe"],
  redes: ["Base30", "Redes"],
  disk: ["Disk30"],
  territorio: ["Disk30", "Território"],
  mesa: ["Flow30"],
  tabela: ["Flow30", "Tabela"],
  cronograma: ["Flow30", "Cronograma"],
  fila: ["Flow30", "Minha fila"],
};

/** A aplicação inteira (sem o `createRoot`, que mora no main.tsx): os testes montam esta função com um `fetch` falso. */
export function Aplicacao({ aviso = null }: { aviso?: Aviso }) {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [saindo, setSaindo] = useState(false);
  const { efetivo, escolha, paleta, alternarTema: alternarTemaSemTransicao, definirEscolha, definirPaleta } = useTema();
  // Toggle Claro <-> Escuro usa View Transition com reveal radial em CSS puro (classe temporária transicao-tema).
  const alternarTema = useCallback(
    () => comTransicao(alternarTemaSemTransicao, "transicao-tema"),
    [alternarTemaSemTransicao],
  );
  const [temasAberto, setTemasAberto] = useState(false);
  const [perfilAberto, setPerfilAberto] = useState(false);
  const [sinalAbrirAvisos, setSinalAbrirAvisos] = useState(0);
  const [abrirNovoProtocolo, setAbrirNovoProtocolo] = useState(false);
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
  const cliente = useMemo(() => criarCliente(), []);
  const clienteAtende = useMemo(() => criarClienteAtende(), []);
  const clienteNotificacoes = useMemo(() => criarClienteNotificacoes(), []);
  const clientePerfil = useMemo(() => criarClientePerfil(), []);
  const clienteEquipe = useMemo(() => criarClienteEquipe(), []);
  const clienteRedes = useMemo(() => criarClienteRedes(), []);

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
  // Chefia e deputado enxergam a visão "Todas as áreas" (o servidor confere o papel de novo e recusa o resto).
  const podeVerTodas = estado.tipo === "autenticado" && estado.usuario.papeis.some((p) => p === "chefia" || p === "deputado");
  const temAcessoAtende = estado.tipo === "autenticado" && usuarioTemAcessoAtende(estado.usuario);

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

  const configuracoes = useMemo<ItemAcao[]>(
    () => [
      ...(podeGerirEtiquetas
        ? [
            {
              rotulo: "Etiquetas",
              icone: Tags,
              aoClicar: () => {
                window.location.hash = "#/mesa";
                setGerindo(true);
              },
            },
          ]
        : []),
      { rotulo: "Temas", icone: Palette, aoClicar: () => setTemasAberto(true) },
    ],
    [podeGerirEtiquetas],
  );

  const itemInicio = useMemo<ItemAcao>(
    () => ({
      rotulo: "Central",
      icone: Home,
      atual: rota === "inicio",
      aoClicar: () => {
        window.location.hash = "#/inicio";
      },
    }),
    [rota],
  );
  const ehFlow = ehMesa || rota === "fila";
  // O Disk30 tem duas telas: a fila (#/disk) e o mapa do território (#/territorio).
  const ehDisk = rota === "disk" || rota === "territorio";
  const itemFlow = useMemo<ItemAcao>(
    () => ({
      rotulo: "Flow30",
      marca: <MarcaFlow30 variante="compacta" sobreMarca />,
      atual: ehFlow,
      aoClicar: () => {
        window.location.hash = "#/mesa";
      },
    }),
    [ehFlow],
  );
  const itemAtende = useMemo<ItemAcao | undefined>(
    () =>
      temAcessoAtende
        ? {
            rotulo: "Disk30",
            marca: <MarcaDisk30 variante="compacta" sobreMarca />,
            atual: ehDisk,
            aoClicar: () => {
              window.location.hash = "#/disk";
            },
          }
        : undefined,
    [temAcessoAtende, ehDisk],
  );
  // Telas do módulo ativo no rail (as mesmas das abas do cabeçalho do Flow30).
  const itensVisoes = useMemo<ItemAcao[]>(
    () =>
      ehFlow
        ? VISOES.map((v) => ({
            rotulo: v.rotulo,
            icone: v.Icone,
            atual: (v.valor === "quadro" ? "mesa" : v.valor) === rota,
            aoClicar: () => {
              window.location.hash = v.href;
            },
          }))
        : ehDisk && temAcessoAtende
          ? [
              { rotulo: "Fila", icone: Headset, atual: rota === "disk", aoClicar: () => { window.location.hash = "#/disk"; } },
              { rotulo: "Território", icone: MapPinned, atual: rota === "territorio", aoClicar: () => { window.location.hash = "#/territorio"; } },
            ]
          : [],
    [ehFlow, ehDisk, temAcessoAtende, rota],
  );
  // Navbar em pílulas da Central (sem sidebar): Central, Flow30 e Disk30 (para quem tem acesso).
  const navegacao = useMemo<ItemNavegacao[]>(
    () => [
      { rotulo: "Central", href: "#/inicio", atual: rota === "inicio", icone: Home },
      { rotulo: "Equipe", href: "#/equipe", atual: rota === "equipe", icone: Users },
      { rotulo: "Redes", href: "#/redes", atual: rota === "redes", icone: TrendingUp },
      { rotulo: "Flow30", href: "#/mesa", atual: ehFlow, marca: <MarcaFlow30 variante="compacta" className="size-5" /> },
      ...(temAcessoAtende
        ? [
            { rotulo: "Disk30", href: "#/disk", atual: rota === "disk", marca: <MarcaDisk30 variante="compacta" className="size-5" /> },
            { rotulo: "Território", href: "#/territorio", atual: rota === "territorio", icone: MapPinned },
          ]
        : []),
    ],
    [rota, ehFlow, temAcessoAtende],
  );

  // Comandos de qualquer tela (Ctrl+K): ir para o Hub, Atende30, cada visão e trocar o tema. As áreas e os cards vêm do Quadro.
  const comandos = useMemo<Comando[]>(
    () =>
      autenticado
        ? [
            { id: "ir-inicio", rotulo: "Ir para a Central (Base30)", grupo: "Ir para", icone: Home, palavras: "hub home base30 inicio central painel", executar: () => { window.location.hash = "#/inicio"; } },
            ...(temAcessoAtende
              ? [{ id: "ir-atende", rotulo: "Ir para Disk30", grupo: "Ir para", icone: Headset, palavras: "atendimento protocolo cidadao triagem disk disk30 atende30", executar: () => { window.location.hash = "#/disk"; } }]
              : []),
            ...(temAcessoAtende
              ? [{ id: "ir-territorio", rotulo: "Ir para o Território (mapa do RJ)", grupo: "Ir para", icone: MapPinned, palavras: "mapa rio de janeiro rj municipio regiao orgao hospital demandas disk territorio bolhas", executar: () => { window.location.hash = "#/territorio"; } }]
              : []),
            { id: "ir-equipe", rotulo: "Ir para a Equipe (pessoas e atividade)", grupo: "Ir para", icone: Users, palavras: "equipe pessoas time quem esta online atividade heatmap perfil colegas", executar: () => { window.location.hash = "#/equipe"; } },
            { id: "ir-mensagens", rotulo: "Abrir mensagens da equipe (mural e conversas)", grupo: "Ir para", icone: MessagesSquare, palavras: "mensagens chat conversa mural recado direta equipe", executar: () => { window.location.hash = "#/equipe/mensagens"; } },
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
    [autenticado, temAcessoAtende, efetivo, alternarTema],
  );
  useRegistrarComandos("app", comandos);

  if (estado.tipo !== "autenticado") {
    return (
      <Tela estado={estado} aviso={aviso} acoesEntrada={<ThemeToggle efetivo={efetivo} aoAlternar={alternarTema} />} />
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
      />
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
          aoConsumirAbrirNovo={() => setAbrirNovoProtocolo(false)}
        />
      ) : (
        <Alert variante="neutro">
          O módulo Disk30 é restrito à equipe de Atendimento, Chefia e Deputado.
        </Alert>
      )
    ) : rota === "territorio" ? (
      temAcessoAtende ? (
        <TerritorioTela cliente={clienteAtende} />
      ) : (
        <Alert variante="neutro">O Território é restrito à equipe de Atendimento, Chefia e Deputado.</Alert>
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
        />
      )
    ) : (
      <MinhaFila key={chavePerfil} cliente={cliente} usuarioId={usuario.id} usuarioNome={usuario.nome} usuarioHandle={usuario.handle} />
    );

  return (
    <Shell
      temaEfetivo={efetivo}
      aoAlternarTema={alternarTema}
      largura={ehMesa ? "larga" : "padrao"}
      comMenu
      central={rota === "inicio"}
      navegacao={navegacao}
      inicio={itemInicio}
      flow={itemFlow}
      {...(itemAtende ? { atende: itemAtende } : {})}
      visoes={itensVisoes}
      configuracoes={configuracoes}
      trilha={TRILHA[rota]}
      acoes={
        <>
          <Sininho cliente={clienteNotificacoes} sinalAbrir={sinalAbrirAvisos} />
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
        </>
      }
    >
      {conteudo}
      <PaletaComandos />
      {perfilAberto && (
        <PainelPerfil
          usuario={usuario}
          cliente={clientePerfil}
          aoMudar={aoMudarPerfil}
          aoFechar={() => setPerfilAberto(false)}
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
