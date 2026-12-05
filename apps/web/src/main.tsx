import "./estilo.css";

import { CalendarRange, Columns3, ListTodo, Palette, Table2, Tags } from "lucide-react";
import { StrictMode, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import { avisoDoLogin, buscarUsuario, sair, type Estado } from "./api";
import { useRegistrarComandos, ProvedorShell, type Comando } from "./components/ui/comandos";
import { MenuConta } from "./components/ui/menu-conta";
import { PaletaComandos } from "./components/ui/paleta-comandos";
import { PainelTemas } from "./components/ui/painel-temas";
import { Carregando, Esqueleto } from "./components/ui/esqueleto";
import { Shell, type ItemAcao, type ItemNavegacao } from "./components/ui/shell";
import { ThemeToggle } from "./components/ui/theme-toggle";
import { ProvedorAvisos } from "./components/ui/toast";
import { comTransicao } from "./lib/transicao";
import { criarCliente, type Area, type Falha } from "./mesa/api";
import { Alert } from "./components/ui/alert";
import { mensagemDeErro } from "./mesa/regras";
import { MinhaFila } from "./mesa/MinhaFila";
import { Quadro, type Modo } from "./mesa/Quadro";
import { criarClienteNotificacoes } from "./notificacoes/api";
import { Sininho } from "./notificacoes/Sininho";
import { criarClientePerfil, type Perfil } from "./perfil/api";
import { PainelPerfil } from "./perfil/PainelPerfil";
import { useCardNoHash, useRota, type Rota } from "./rota";
import { NOME_AREA, NOME_PAPEL, Tela } from "./Tela";
import { useTema } from "./useTema";

// O aviso do callback (?login=...) é lido uma vez e tirado da barra de endereço.
const aviso = avisoDoLogin(window.location.search);
if (window.location.search) window.history.replaceState(null, "", "/");

/** Trilha de cada tela: o módulo e, dentro dele, onde a pessoa está (a área entra por conta da tela). */
const TRILHA: Record<Rota, string[]> = {
  mesa: ["Flow30"],
  cronograma: ["Flow30", "Cronograma"],
  fila: ["Flow30", "Minha fila"],
  eu: ["Conta", "Quem sou eu"],
};

function Aplicacao() {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [saindo, setSaindo] = useState(false);
  // Quadro ou Tabela, escolhidos no menu; o Cronograma é rota própria (#/cronograma) e vale por cima deles.
  const [modoDaMesa, setModo] = useState<Exclude<Modo, "cronograma">>("quadro");
  const { efetivo, escolha, paleta, alternarTema: alternarTemaSemTransicao, definirEscolha, definirPaleta } = useTema();
  // Trocar tema ou paleta passa pela View Transition (quando o navegador tem); sem ela, a troca é direta.
  const alternarTema = useCallback(() => comTransicao(alternarTemaSemTransicao), [alternarTemaSemTransicao]);
  const [temasAberto, setTemasAberto] = useState(false);
  const [perfilAberto, setPerfilAberto] = useState(false);
  const [areas, setAreas] = useState<Area[] | null>(null);
  const [falhaAreas, setFalhaAreas] = useState<Falha | null>(null);
  const [areaId, setAreaId] = useState("");
  const [gerindo, setGerindo] = useState(false);
  const rota = useRota();
  const ehMesa = rota === "mesa" || rota === "cronograma";
  const modo: Modo = rota === "cronograma" ? "cronograma" : modoDaMesa;
  /** Troca a visão da Mesa pelo endereço, para o Cronograma ter link e o botão Voltar funcionar. */
  const mudarModo = useCallback((novo: Modo) => {
    if (novo !== "cronograma") setModo(novo);
    window.location.hash = novo === "cronograma" ? "#/cronograma" : "#/mesa";
  }, []);
  const { cardId: cardDoLink, fechar: fecharCardDoLink } = useCardNoHash();
  const cliente = useMemo(() => criarCliente(), []);
  const clienteNotificacoes = useMemo(() => criarClienteNotificacoes(), []);
  const clientePerfil = useMemo(() => criarClientePerfil(), []);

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

  const itensFlow = useMemo<ItemNavegacao[]>(
    () => [
      { rotulo: "Quadro", href: "#/mesa", atual: rota === "mesa" && modoDaMesa === "quadro", icone: Columns3, aoClicar: () => setModo("quadro") },
      { rotulo: "Tabela", href: "#/mesa", atual: rota === "mesa" && modoDaMesa === "tabela", icone: Table2, aoClicar: () => setModo("tabela") },
      { rotulo: "Cronograma", href: "#/cronograma", atual: rota === "cronograma", icone: CalendarRange },
      { rotulo: "Minha fila", href: "#/fila", atual: rota === "fila", icone: ListTodo },
    ],
    [rota, modoDaMesa],
  );
  const itensAreas = useMemo<ItemAcao[]>(
    () =>
      visiveis.map((a) => ({
        rotulo: a.nome,
        atual: ehMesa && a.id === areaId,
        aoClicar: () => {
          setAreaId(a.id);
          window.location.hash = rota === "cronograma" ? "#/cronograma" : "#/mesa"; // trocar de área mantém a visão
        },
      })),
    [visiveis, rota, ehMesa, areaId],
  );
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

  // Comandos de qualquer tela (Ctrl+K): ir para cada visão e trocar o tema. As áreas e os cards vêm do Quadro.
  const comandos = useMemo<Comando[]>(
    () =>
      autenticado
        ? [
            { id: "ir-quadro", rotulo: "Ir para o Quadro", grupo: "Ir para", palavras: "mesa flow kanban", executar: () => { window.location.hash = "#/mesa"; setModo("quadro"); } },
            { id: "ir-tabela", rotulo: "Ir para a Tabela", grupo: "Ir para", palavras: "mesa flow lista", executar: () => { window.location.hash = "#/mesa"; setModo("tabela"); } },
            { id: "ir-cronograma", rotulo: "Ir para o Cronograma", grupo: "Ir para", palavras: "calendário prazos mês semana agenda flow", executar: () => { window.location.hash = "#/cronograma"; } },
            { id: "ir-fila", rotulo: "Ir para Minha fila", grupo: "Ir para", palavras: "flow tarefas", executar: () => { window.location.hash = "#/fila"; } },
            { id: "ir-eu", rotulo: "Ir para Quem sou eu", grupo: "Ir para", palavras: "conta perfil sessão", executar: () => { window.location.hash = "#/eu"; } },
            { id: "perfil", rotulo: "Abrir Perfil (foto e nome de exibição)", grupo: "Tela", palavras: "conta foto avatar nome exibição senha passkey", executar: () => setPerfilAberto(true) },
            { id: "temas", rotulo: "Abrir Temas (modo e paleta)", grupo: "Tela", palavras: "paleta cor aparência marinho floresta grafite terracota", executar: () => setTemasAberto(true) },
            { id: "tema", rotulo: efetivo === "escuro" ? "Alternar para o tema claro" : "Alternar para o tema escuro", grupo: "Tela", palavras: "claro escuro tema aparência", executar: alternarTema },
          ]
        : [],
    [autenticado, efetivo, alternarTema],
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
    ehMesa ? (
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
          gerindo={gerindo}
          aoMudarGerindo={setGerindo}
          usuarioNome={usuario.nome}
          cardDoLink={cardDoLink}
          aoFecharCardDoLink={fecharCardDoLink}
        />
      )
    ) : rota === "fila" ? (
      <MinhaFila key={chavePerfil} cliente={cliente} usuarioId={usuario.id} usuarioNome={usuario.nome} />
    ) : (
      <Tela estado={estado} />
    );

  return (
    <Shell
      temaEfetivo={efetivo}
      aoAlternarTema={alternarTema}
      largura={ehMesa ? "larga" : "padrao"}
      itensFlow={itensFlow}
      areas={itensAreas}
      configuracoes={configuracoes}
      trilha={TRILHA[rota]}
      acoes={
        <>
          <Sininho cliente={clienteNotificacoes} />
          <MenuConta
            nome={usuario.nome}
            usuarioId={usuario.id}
            avatarVersao={usuario.avatar_versao}
            areas={usuario.areas.map((a) => NOME_AREA[a] ?? a)}
            papeis={usuario.papeis.map((p) => NOME_PAPEL[p] ?? p)}
            aoSair={() => void aoSair()}
            saindo={saindo}
            aoAbrirTemas={() => setTemasAberto(true)}
            aoAbrirPerfil={() => setPerfilAberto(true)}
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
          aoMudarEscolha={(e) => comTransicao(() => definirEscolha(e))}
          aoMudarPaleta={(p) => comTransicao(() => definirPaleta(p))}
          aoFechar={() => setTemasAberto(false)}
        />
      )}
    </Shell>
  );
}

function App() {
  return (
    <ProvedorAvisos>
      <ProvedorShell>
        <Aplicacao />
      </ProvedorShell>
    </ProvedorAvisos>
  );
}

const raiz = document.getElementById("raiz");
if (raiz) {
  createRoot(raiz).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
