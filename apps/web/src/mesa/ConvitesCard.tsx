import { Lock, UserPlus, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";

import { Avatar } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Carregando, EsqueletoTexto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { normalizar } from "../components/ui/paleta-comandos";
import { useAvisos } from "../components/ui/toast";
import { cn } from "../lib/cn";
import type { ClienteMesa, Confidencialidade, ConviteCard, ElegivelConvite } from "./api";
import { mensagemDeErro } from "./regras";
import { Dica } from "../components/ui/Dica";

export const MAX_CONVITES = 20;
const MAX_SUGESTOES_CONVITE = 8;

interface ConvitesCardProps {
  cliente: Pick<ClienteMesa, "convites" | "elegiveisConvite" | "convidar" | "revogarConvite">;
  cardId: string;
  confidencialidade: Confidencialidade;
}

/**
 * Filtra quem pode receber convite pelo que foi digitado (`@handle`, nome ou área, sem diferenciar acento nem caixa).
 * Quem começa pelo prefixo digitado (no nome ou no `@handle`) vem primeiro; empate, ordem alfabética.
 */
export function filtrarElegiveisConvite(lista: ElegivelConvite[], consulta: string): ElegivelConvite[] {
  const limpa = consulta.trim().replace(/^@+/, "");
  const termos = normalizar(limpa).split(/\s+/).filter(Boolean);
  const inicio = normalizar(limpa);
  return lista
    .map((p) => ({
      p,
      alvo: normalizar(p.nome),
      handle: normalizar(p.handle ?? ""),
      areas: normalizar(p.areas.join(" ")),
    }))
    .filter(({ alvo, handle, areas }) =>
      termos.every((t) => alvo.includes(t) || handle.includes(t) || areas.includes(t)),
    )
    .sort((a, b) => {
      const ai = inicio !== "" && (a.alvo.startsWith(inicio) || a.handle.startsWith(inicio)) ? 0 : 1;
      const bi = inicio !== "" && (b.alvo.startsWith(inicio) || b.handle.startsWith(inicio)) ? 0 : 1;
      return ai - bi || a.alvo.localeCompare(b.alvo, "pt-BR");
    })
    .map(({ p }) => p)
    .slice(0, MAX_SUGESTOES_CONVITE);
}

/**
 * Colaboração cruzada por convite explícito (`mesa.convite_card`, migration 0025, ADR 0013).
 *
 * Só aparece na coluna lateral de `DetalheCard` para quem escreve na área do card (`podeEscrever`).
 * - Em card `restrito`: bloqueio claro explicando o motivo e a suspensão imediata de convites anteriores, sem buscar a API.
 * - Em card `interno`: lista quem tem acesso, permite revogar e busca por `@handle` ou nome num combobox ARIA 1.2
 *   (`aria-activedescendant`; `Esc` fecha só a lista e não a gaveta `<dialog>`; `Enter` não envia o formulário do card).
 */
export function ConvitesCard({ cliente, cardId, confidencialidade }: ConvitesCardProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const atual = useRef(cardId);
  atual.current = cardId;

  const [convites, setConvites] = useState<ConviteCard[] | null>(null);
  const [elegiveis, setElegiveis] = useState<ElegivelConvite[]>([]);
  const [busca, setBusca] = useState("");
  const [aberto, setAberto] = useState(false);
  const [ativo, setAtivo] = useState(0);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    setBusca("");
    setAberto(false);
    setAtivo(0);
    setErro(null);
    if (confidencialidade !== "interno") {
      setConvites(null);
      setElegiveis([]);
      return;
    }
    let vivo = true;
    setConvites(null);
    setElegiveis([]);
    void Promise.all([cliente.convites(cardId), cliente.elegiveisConvite(cardId)]).then(([rc, re]) => {
      if (!vivo) return;
      if (rc.ok) setConvites(rc.dados);
      else setErro(mensagemDeErro(rc));
      if (re.ok) setElegiveis(re.dados);
    });
    return () => {
      vivo = false;
    };
  }, [cliente, cardId, confidencialidade]);

  const lotado = (convites?.length ?? 0) >= MAX_CONVITES;
  const sugestoes = useMemo(() => filtrarElegiveisConvite(elegiveis, busca), [elegiveis, busca]);
  const listaAberta = confidencialidade === "interno" && !lotado && aberto && sugestoes.length > 0;
  const semResultado =
    confidencialidade === "interno" &&
    !lotado &&
    aberto &&
    busca.trim().replace(/^@+/, "") !== "" &&
    elegiveis.length > 0 &&
    sugestoes.length === 0;
  const indice = Math.min(ativo, Math.max(sugestoes.length - 1, 0));

  async function conceder(alvo: { usuario_id: string } | { handle: string }) {
    if (ocupado || lotado) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.convidar(cardId, alvo);
    setOcupado(false);
    if (atual.current !== cardId) return;
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    setConvites((lista) =>
      [...(lista ?? []).filter((c) => c.usuario_id !== r.dados.usuario_id), r.dados].sort((a, b) =>
        a.nome.localeCompare(b.nome, "pt-BR"),
      ),
    );
    setElegiveis((lista) => lista.filter((p) => p.id !== r.dados.usuario_id));
    setBusca("");
    setAberto(false);
    setAtivo(0);
    avisar(`Acesso concedido a ${r.dados.nome}`);
  }

  async function submeterCampo() {
    const bruto = busca.trim();
    if (!bruto || ocupado || lotado) return;
    // Se digitou um nome com espaço e sobrou uma única pessoa na lista, usa o id dela; caso contrário envia o @handle.
    if (bruto.includes(" ") && sugestoes.length === 1 && sugestoes[0]) {
      await conceder({ usuario_id: sugestoes[0].id });
      return;
    }
    await conceder({ handle: bruto });
  }

  async function revogar(convite: ConviteCard) {
    if (ocupado) return;
    setOcupado(true);
    setErro(null);
    const r = await cliente.revogarConvite(cardId, convite.usuario_id);
    setOcupado(false);
    if (atual.current !== cardId) return;
    if (!r.ok) {
      setErro(mensagemDeErro(r));
      return;
    }
    setConvites((lista) => (lista ?? []).filter((c) => c.usuario_id !== convite.usuario_id));
    setElegiveis((lista) =>
      [
        ...lista.filter((p) => p.id !== convite.usuario_id),
        {
          id: convite.usuario_id,
          nome: convite.nome,
          avatar_versao: convite.avatar_versao,
          handle: convite.handle,
          areas: convite.areas,
        },
      ].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
    );
    avisar(`Acesso de ${convite.nome} revogado`);
  }

  function aoMudarBusca(e: ChangeEvent<HTMLInputElement>) {
    setBusca(e.target.value);
    setAberto(true);
    setAtivo(0);
    if (erro !== null) setErro(null);
  }

  function aoTeclar(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setAberto(true);
      if (sugestoes.length > 0) setAtivo((indice + 1) % sugestoes.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setAberto(true);
      if (sugestoes.length > 0) setAtivo((indice - 1 + sugestoes.length) % sugestoes.length);
    } else if (e.key === "Escape" && (listaAberta || semResultado)) {
      e.preventDefault();
      e.stopPropagation(); // dentro do <dialog> do card, o Esc fecha só a lista, não a gaveta
      setAberto(false);
    } else if (e.key === "Enter") {
      e.preventDefault(); // nunca envia #form-card
      const escolhido = listaAberta ? sugestoes[indice] : undefined;
      if (escolhido) void conceder({ usuario_id: escolhido.id });
      else void submeterCampo();
    }
  }

  if (confidencialidade !== "interno") {
    return (
      <section aria-labelledby={`${base}-t`} className="mb-4">
        <h3 id={`${base}-t`} className="etiqueta m-0 mb-2 text-texto-fraco">
          Acesso por convite
        </h3>
        <div className="flex items-start gap-2 rounded-campo border border-borda bg-cartao p-2.5 text-xs text-texto-fraco">
          <Lock aria-hidden="true" focusable="false" size={14} className="mt-0.5 shrink-0" />
          <p className="m-0">
            Card restrito não aceita convites entre áreas. Se havia convites antes, eles ficam suspensos enquanto o card
            for restrito.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby={`${base}-t`} className="mb-4">
      <h3 id={`${base}-t`} className="etiqueta m-0 mb-2 flex items-center gap-2 text-texto-fraco">
        Acesso por convite
        {convites !== null && convites.length > 0 && <span className="tabular-nums">{convites.length}</span>}
      </h3>
      {convites === null && !erro && (
        <Carregando className="mb-2">
          <EsqueletoTexto linhas={2} />
        </Carregando>
      )}
      {convites !== null && convites.length > 0 && (
        <ul className="m-0 mb-3 flex list-none flex-col gap-1.5 p-0">
          {convites.map((c) => (
            <li
              key={c.usuario_id}
              className="flex items-center gap-2 rounded-campo border border-borda-cartao bg-cartao px-2.5 py-1.5"
            >
              <Avatar nome={c.nome} usuarioId={c.usuario_id} versao={c.avatar_versao} decorativo />
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-sm font-medium">{c.nome}</p>
                <p className="m-0 truncate text-xs text-texto-fraco">
                  {c.handle !== null && <span className="font-mono">@{c.handle}</span>}
                  {c.handle !== null && c.areas.length > 0 && <span aria-hidden="true"> · </span>}
                  {c.areas.length > 0 && <span>{c.areas.join(", ")}</span>}
                </p>
              </div>
              <Dica content="Revogar acesso">
                <button
                  type="button"
                  aria-label={`Revogar acesso de ${c.nome}`}
                  disabled={ocupado}
                  onClick={() => void revogar(c)}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-campo border border-transparent text-texto-fraco transicao hover:border-borda-campo hover:text-perigo disabled:opacity-60 max-lg:size-10"
                >
                  <X aria-hidden="true" focusable="false" size={14} />
                </button>
              </Dica>
            </li>
          ))}
        </ul>
      )}
      {lotado ? (
        <p className="m-0 text-xs text-texto-fraco">
          Este card já tem {MAX_CONVITES} pessoas convidadas, o máximo. Revogue um acesso para conceder outro.
        </p>
      ) : (
        <>
          <label htmlFor={`${base}-campo`} className="mb-1 block text-xs font-medium text-texto-fraco">
            Dar acesso a @handle ou nome
          </label>
          <div className="flex items-center gap-1.5">
            <Input
              id={`${base}-campo`}
              value={busca}
              maxLength={80}
              placeholder="@handle ou nome…"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={ocupado}
              role="combobox"
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-expanded={listaAberta}
              aria-controls={listaAberta ? `${base}-lista` : undefined}
              aria-activedescendant={listaAberta ? `${base}-op-${indice}` : undefined}
              aria-invalid={erro !== null}
              aria-describedby={`${base}-dica${erro ? ` ${base}-erro` : ""}`}
              className="h-9 min-w-0 flex-1 text-sm max-lg:h-10"
              onFocus={() => setAberto(true)}
              onBlur={() => setAberto(false)}
              onChange={aoMudarBusca}
              onKeyDown={aoTeclar}
            />
            <Button
              tamanho="compacto"
              variante="secundaria"
              className="h-9 shrink-0 px-2.5 max-lg:h-10"
              disabled={ocupado || busca.trim().length === 0}
              onClick={() => void submeterCampo()}
            >
              <UserPlus aria-hidden="true" focusable="false" size={15} />
              Dar acesso
            </Button>
          </div>
          {listaAberta && (
            <ul
              id={`${base}-lista`}
              role="listbox"
              aria-label="Pessoas elegíveis ao convite"
              className="surge-popover m-0 mt-1 max-h-48 list-none overflow-y-auto rounded-painel border border-borda-cartao bg-superficie p-1 text-texto shadow-cartao-alta"
            >
              {sugestoes.map((p, i) => (
                <li
                  key={p.id}
                  id={`${base}-op-${i}`}
                  role="option"
                  aria-selected={i === indice}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => setAtivo(i)}
                  onClick={() => void conceder({ usuario_id: p.id })}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-campo border border-transparent px-2 py-1.5 text-sm",
                    i === indice && "border-borda-campo bg-trilho",
                  )}
                >
                  <Avatar nome={p.nome} usuarioId={p.id} versao={p.avatar_versao} decorativo />
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate font-medium">{p.nome}</p>
                    {p.areas.length > 0 && <p className="m-0 truncate text-xs text-texto-fraco">{p.areas.join(", ")}</p>}
                  </div>
                  {p.handle !== null && <span className="shrink-0 font-mono text-xs text-texto-fraco">@{p.handle}</span>}
                </li>
              ))}
            </ul>
          )}
          {semResultado && (
            <p className="m-0 mt-1 text-xs text-texto-fraco">
              Nenhuma pessoa elegível encontrada na lista. Se souber o @handle exato, use Dar acesso.
            </p>
          )}
          <p role="status" className="sr-only">
            {listaAberta
              ? `${sugestoes.length} ${sugestoes.length === 1 ? "pessoa elegível" : "pessoas elegíveis"}. Use as setas e Enter para escolher.`
              : ""}
          </p>
          <p id={`${base}-dica`} className="m-0 mt-1 text-xs text-texto-fraco">
            Convidados leem e comentam, sem editar o card. Menção (@handle) em comentário não concede acesso.
          </p>
        </>
      )}
      {erro && (
        <p id={`${base}-erro`} className="mt-1 mb-0 text-sm text-perigo" role="alert">
          {erro}
        </p>
      )}
    </section>
  );
}
