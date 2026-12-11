import { Camera, ExternalLink, ImagePlus, Trash } from "lucide-react";
import { useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";

import type { Usuario } from "../api";
import { Abas, PainelDeAba } from "../components/ui/abas";
import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button, ButtonLink } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Separator } from "../components/ui/separator";
import { useAvisos } from "../components/ui/toast";
import { urlSegura } from "../mesa/regras";
import { NOME_AREA, NOME_PAPEL } from "../rotulos";
import type { ClientePerfil, Perfil } from "./api";
import { FotosDaEquipe } from "./FotosDaEquipe";
import { PreferenciasNotificacao } from "./PreferenciasNotificacao";
import {
  ACEITA_FOTO,
  CHAMADO_MAXIMO,
  HANDLE_MAXIMO,
  NOME_MAXIMO,
  conferirChamado,
  conferirFoto,
  conferirHandle,
  conferirNome,
  mensagemDoPerfil,
  normalizarHandle,
  normalizarNome,
} from "./regras";

/** Seções do Meu Perfil (PR #62) que a gaveta `MeuPerfilGaveta` encaixa no painel. Sem elas, o painel é o de sempre. */
export interface SecoesDoMeuPerfil {
  /** E-mail de login, mostrado sob o nome no cabeçalho. */
  email: string | null;
  /** Telefone, assinatura e "Salvar" (fim do card "Seus dados"). */
  dados: ReactNode;
  /** Nota do provedor de identidade (card "Conta & Acesso"). */
  conta: ReactNode;
  /** Sino e aviso urgente (começo do card "Avisos"). */
  avisos: ReactNode;
  /** Backup da unidade (card próprio, só chefia e deputado: nulo nos demais). */
  backup: ReactNode | null;
  /** Rodapé fixo da gaveta: Conexões e "Sair da conta". */
  rodape: ReactNode;
}

interface PainelPerfilProps {
  usuario: Usuario;
  secoes?: SecoesDoMeuPerfil;
  cliente: ClientePerfil;
  /** O servidor aceitou uma mudança: quem abriu o painel atualiza o que mostra em todo lugar. */
  aoMudar: (perfil: Perfil) => void;
  aoFechar: () => void;
}

/**
 * Perfil (PR #33, ADR 0007; fusão com "Quem sou eu" e @handle no PR #43), numa gaveta aberta pelo menu da conta. A aba
 * Conta reúne tudo o que é da pessoa: foto, nome, @handle, áreas e papéis (que vêm do /me e só a administração altera) e
 * o acesso ao IdP.
 *
 * - @HANDLE: o identificador único das @menções. Nasce automático (nome.sobrenome); a pessoa troca por até 3 vezes em 30
 *   dias, e o antigo fica reservado por 30 dias. Formato, reservados, unicidade e limite são do servidor e do banco; a tela
 *   só confere o formato para responder rápido. O erro vem em `role="alert"` ligado ao campo.
 * - FOTO: PNG, JPEG ou WebP, até 2 MB. A API recorta o quadrado do centro (256 x 256), tira os metadados (EXIF, GPS) e
 *   confere o conteúdo e o antivírus. A prévia é a foto que o servidor guardou, vinda do BFF pela mesma origem: nada de
 *   blob: nem data:, e o arquivo escolhido nunca é lido nem guardado no navegador.
 * - NOME: o institucional é só leitura (vem do cadastro do gabinete). O de exibição é escolha da pessoa e aparece para a
 *   equipe no lugar dele; vazio volta ao institucional. A unicidade (sem caixa e sem acento) é do banco.
 * - NOTIFICAÇÕES (ADR 0010): matriz de avisos por canal (sininho, e-mail), silêncio do e-mail e resumo do dia, em
 *   `PreferenciasNotificacao`. Só marcação e horário; o e-mail sai do cadastro e nunca traz texto de card.
 * - FOTOS DA EQUIPE (ADR 0011): só para o papel `chefia`; remove a foto de outra pessoa, com motivo de lista fechada e
 *   confirmação. O banco confere o papel de novo; para os outros papéis o bloco nem existe na tela.
 * - SENHA E PASSKEY: moram no provedor de identidade. O botão leva à página de conta dele, só se o endereço configurado
 *   for https; sem ele (Dex local), o botão não aparece.
 */
export function PainelPerfil({ usuario, secoes, cliente, aoMudar, aoFechar }: PainelPerfilProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const seletor = useRef<HTMLInputElement>(null);
  const [rascunho, setRascunho] = useState(usuario.nome_exibicao ?? "");
  const [erroNome, setErroNome] = useState<string | undefined>(undefined);
  const [salvando, setSalvando] = useState(false);
  const [rascunhoHandle, setRascunhoHandle] = useState(usuario.handle);
  const [erroHandle, setErroHandle] = useState<string | undefined>(undefined);
  const [salvandoHandle, setSalvandoHandle] = useState(false);
  const [rascunhoChamado, setRascunhoChamado] = useState(usuario.chamado_como ?? "");
  const [erroChamado, setErroChamado] = useState<string | undefined>(undefined);
  const [salvandoChamado, setSalvandoChamado] = useState(false);
  const [erroFoto, setErroFoto] = useState<string | null>(null);
  const [fotoOcupada, setFotoOcupada] = useState<"enviando" | "removendo" | null>(null);
  const [aba, setAba] = useState<"conta" | "notificacoes" | "equipe" | "perfil" | "avisos">(secoes ? "perfil" : "conta");
  // O formulário de Notificações mora na aba; o botão "Salvar" vai para o rodapé do diálogo e o aponta pelo `form`.
  const [estadoNotif, setEstadoNotif] = useState({ mudou: false, salvando: false });
  const idFormNotif = `${base}-form-notificacoes`;

  const urlConta = urlSegura(usuario.url_conta);
  const atual = usuario.nome_exibicao ?? "";
  const novo = normalizarNome(rascunho);
  const formatoInvalido = conferirNome(rascunho) !== null;
  const mudou = novo !== atual;

  async function salvarNome(e: FormEvent) {
    e.preventDefault();
    const codigo = conferirNome(rascunho);
    if (codigo !== null) {
      setErroNome(mensagemDoPerfil({ status: 422, codigo }));
      return;
    }
    if (!mudou) return;
    setSalvando(true);
    setErroNome(undefined);
    const r = await cliente.alterarNome(novo === "" ? null : novo);
    setSalvando(false);
    if (!r.ok) {
      setErroNome(mensagemDoPerfil(r));
      return;
    }
    setRascunho(r.dados.nome_exibicao ?? "");
    aoMudar(r.dados);
    avisar(r.dados.nome_exibicao === null ? "Nome de exibição removido" : "Nome de exibição salvo");
  }

  const chamadoAtual = usuario.chamado_como ?? "";
  const chamadoNovo = normalizarNome(rascunhoChamado);
  const chamadoInvalido = conferirChamado(rascunhoChamado) !== null;
  const chamadoMudou = chamadoNovo !== chamadoAtual;

  async function salvarChamado(e: FormEvent) {
    e.preventDefault();
    const codigo = conferirChamado(rascunhoChamado);
    if (codigo !== null) {
      setErroChamado(mensagemDoPerfil({ status: 422, codigo }));
      return;
    }
    if (!chamadoMudou) return;
    setSalvandoChamado(true);
    setErroChamado(undefined);
    const r = await cliente.alterarChamadoComo(chamadoNovo === "" ? null : chamadoNovo);
    setSalvandoChamado(false);
    if (!r.ok) {
      setErroChamado(mensagemDoPerfil(r));
      return;
    }
    setRascunhoChamado(r.dados.chamado_como ?? "");
    aoMudar(r.dados);
    avisar(r.dados.chamado_como == null ? "Voltamos a te chamar pelo primeiro nome" : "Salvo: vamos te chamar assim");
  }

  const handleNovo = normalizarHandle(rascunhoHandle);
  const handleInvalido = conferirHandle(rascunhoHandle) !== null;
  const handleMudou = handleNovo !== usuario.handle;

  async function salvarHandle(e: FormEvent) {
    e.preventDefault();
    const codigo = conferirHandle(rascunhoHandle);
    if (codigo !== null) {
      setErroHandle(mensagemDoPerfil({ status: 422, codigo }));
      return;
    }
    if (!handleMudou) return;
    setSalvandoHandle(true);
    setErroHandle(undefined);
    const r = await cliente.alterarHandle(handleNovo);
    setSalvandoHandle(false);
    if (!r.ok) {
      setErroHandle(mensagemDoPerfil(r));
      return;
    }
    setRascunhoHandle(r.dados.handle);
    aoMudar(r.dados);
    avisar("@handle salvo");
  }

  async function aoEscolher(e: ChangeEvent<HTMLInputElement>) {
    const arquivo = e.target.files?.[0];
    e.target.value = ""; // permite escolher o mesmo arquivo de novo
    if (!arquivo) return;
    const local = conferirFoto(arquivo);
    if (local !== null) {
      setErroFoto(mensagemDoPerfil({ status: 0, codigo: local }));
      return;
    }
    setErroFoto(null);
    setFotoOcupada("enviando");
    const r = await cliente.enviarFoto(arquivo);
    setFotoOcupada(null);
    if (!r.ok) {
      setErroFoto(mensagemDoPerfil(r));
      return;
    }
    aoMudar(r.dados);
    avisar("Foto atualizada");
  }

  async function removerFoto() {
    setErroFoto(null);
    setFotoOcupada("removendo");
    const r = await cliente.removerFoto();
    setFotoOcupada(null);
    if (!r.ok) {
      setErroFoto(mensagemDoPerfil(r));
      return;
    }
    aoMudar(r.dados);
    avisar("Foto removida");
  }

  const comFoto = usuario.avatar_versao !== null;
  const idNome = `${base}-nome`;
  const erroVisivel = erroNome ?? (formatoInvalido ? mensagemDoPerfil({ status: 422, codigo: "nome_invalido" }) : undefined);
  const idHandle = `${base}-handle`;
  const idChamado = `${base}-chamado`;
  const erroChamadoVisivel =
    erroChamado ?? (chamadoInvalido ? mensagemDoPerfil({ status: 422, codigo: "chamado_como_invalido" }) : undefined);
  // Formato: dica viva no campo (aria-describedby). Resposta do servidor (em uso, reservado, limite): alerta anunciado.
  const erroFormatoHandle =
    handleInvalido && rascunhoHandle !== "" ? mensagemDoPerfil({ status: 422, codigo: "handle_invalido" }) : undefined;

  const ehChefia = usuario.papeis.includes("chefia");
  const idAbas = `${base}-perfil`;
  const naoSalvoConta = (mudou && !salvando) || (handleMudou && !salvandoHandle) || (chamadoMudou && !salvandoChamado);

  const secFoto = (
      <section aria-labelledby={`${base}-foto`}>
        <h3 id={`${base}-foto`} className="etiqueta m-0 mb-3 text-texto-fraco">
          Foto
        </h3>
        <div className="flex items-center gap-4">
          <Avatar nome={usuario.nome} tamanho="grande" usuarioId={usuario.id} versao={usuario.avatar_versao} decorativo />
          <div className="flex min-w-0 flex-col items-start gap-2">
            <Button variante="secundaria" tamanho="compacto" disabled={fotoOcupada !== null} onClick={() => seletor.current?.click()}>
              <ImagePlus aria-hidden="true" focusable="false" size={16} />
              {fotoOcupada === "enviando" ? "Enviando…" : comFoto ? "Trocar foto" : "Enviar foto"}
            </Button>
            {comFoto && (
              <Button variante="fantasma" tamanho="compacto" disabled={fotoOcupada !== null} onClick={() => void removerFoto()}>
                <Trash aria-hidden="true" focusable="false" size={16} />
                {fotoOcupada === "removendo" ? "Removendo…" : "Remover foto"}
              </Button>
            )}
          </div>
        </div>
        {/* O seletor fica fora da ordem de Tab: o botão acima é quem abre (e quem o leitor de tela anuncia). */}
        <input
          ref={seletor}
          type="file"
          accept={ACEITA_FOTO}
          tabIndex={-1}
          aria-label="Escolher a foto do perfil"
          onChange={(e) => void aoEscolher(e)}
          className="sr-only"
        />
        <p className="mt-3 mb-0 text-sm text-texto-fraco">
          PNG, JPEG ou WebP, até 2 MB. A foto vira um quadrado de 256 px, recortado do centro; localização e outros dados da
          câmera são removidos. Ela aparece para a equipe, no lugar das iniciais.
        </p>
        {erroFoto !== null && (
          <Alert variante="perigo" className="mt-3 mb-0">
            {erroFoto}
          </Alert>
        )}
      </section>
  );
  // Dentro dos cartões da gaveta o título do cartão já nomeia o grupo: os títulos de seção ficam só para o leitor de tela.
  const tituloSecao = secoes ? "sr-only" : "etiqueta m-0 mb-3 text-texto-fraco";
  const secNomes = (
      <section aria-labelledby={`${base}-nomes`}>
        <h3 id={`${base}-nomes`} className={tituloSecao}>
          Nome
        </h3>
        <dl className="m-0 mb-4 text-sm">
          <dt className="etiqueta text-texto-fraco">Nome institucional</dt>
          <dd className="m-0 mt-1 font-semibold">{usuario.nome_institucional}</dd>
          <dd className="m-0 mt-1 text-texto-fraco">Vem do cadastro do gabinete; só a administração altera.</dd>
        </dl>
        <form onSubmit={(e) => void salvarNome(e)} noValidate>
          <Campo
            id={idNome}
            rotulo="Nome de exibição"
            dica="Aparece para a equipe no lugar do nome institucional. Deixe em branco para voltar a ele."
            erro={erroVisivel}
          >
            <Input
              id={idNome}
              value={rascunho}
              maxLength={NOME_MAXIMO + 20}
              autoComplete="nickname"
              placeholder={usuario.nome_institucional}
              aria-invalid={erroVisivel !== undefined}
              aria-describedby={descritoPor(idNome, erroVisivel, "dica")}
              disabled={salvando}
              onChange={(e) => {
                setRascunho(e.target.value);
                setErroNome(undefined);
              }}
            />
          </Campo>
          <Button type="submit" variante="primaria" tamanho="compacto" disabled={salvando || !mudou || formatoInvalido}>
            {salvando ? "Salvando…" : "Salvar nome"}
          </Button>
        </form>
        <form onSubmit={(e) => void salvarChamado(e)} noValidate className="mt-5">
          <Campo
            id={idChamado}
            rotulo="Ser chamado como:"
            dica="Como você prefere ser chamado(a): vale na saudação, nas menções e nas listas. Não precisa ser único (o @handle é que te identifica). Deixe em branco para usar o primeiro nome."
            erro={erroChamadoVisivel}
          >
            <Input
              id={idChamado}
              value={rascunhoChamado}
              maxLength={CHAMADO_MAXIMO + 10}
              autoComplete="off"
              placeholder="Ex.: Mari"
              aria-invalid={erroChamadoVisivel !== undefined}
              aria-describedby={descritoPor(idChamado, erroChamadoVisivel, "dica")}
              disabled={salvandoChamado}
              onChange={(e) => {
                setRascunhoChamado(e.target.value);
                setErroChamado(undefined);
              }}
            />
          </Campo>
          <Button
            type="submit"
            variante="primaria"
            tamanho="compacto"
            disabled={salvandoChamado || !chamadoMudou || chamadoInvalido}
          >
            {salvandoChamado ? "Salvando…" : "Salvar como chamar"}
          </Button>
        </form>
      </section>
  );
  const secHandle = (
      <section aria-labelledby={`${base}-handle-t`}>
        <h3 id={`${base}-handle-t`} className={tituloSecao}>
          @handle
        </h3>
        <form onSubmit={(e) => void salvarHandle(e)} noValidate>
          <Campo
            id={idHandle}
            rotulo="Seu @handle"
            dica={`É o que as pessoas digitam para te avisar num comentário (@${usuario.handle}). De 3 a ${HANDLE_MAXIMO} caracteres: letras minúsculas sem acento, números, ponto, hífen e sublinhado. Você pode trocar até 3 vezes a cada 30 dias, e o antigo fica reservado para você por 30 dias.`}
            erro={erroFormatoHandle}
          >
            <Input
              id={idHandle}
              value={rascunhoHandle}
              maxLength={HANDLE_MAXIMO + 10}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={erroFormatoHandle !== undefined || erroHandle !== undefined}
              aria-describedby={descritoPor(idHandle, erroFormatoHandle, "dica")}
              disabled={salvandoHandle}
              onChange={(e) => {
                setRascunhoHandle(e.target.value);
                setErroHandle(undefined);
              }}
            />
          </Campo>
          <Button
            type="submit"
            variante="primaria"
            tamanho="compacto"
            disabled={salvandoHandle || !handleMudou || handleInvalido}
          >
            {salvandoHandle ? "Salvando…" : "Salvar @handle"}
          </Button>
          {erroHandle !== undefined && (
            <Alert variante="perigo" className="mt-3 mb-0">
              {erroHandle}
            </Alert>
          )}
        </form>
      </section>
  );
  const secAreas = (
      <section aria-labelledby={`${base}-areas`}>
        <h3 id={`${base}-areas`} className="etiqueta m-0 mb-3 text-texto-fraco">
          Áreas e papéis
        </h3>
        <dl className="m-0 grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="etiqueta mb-1 text-texto-fraco">Áreas</dt>
            <dd className="m-0 flex flex-wrap gap-1.5">
              {usuario.areas.length === 0 ? (
                <span className="text-texto-fraco">Nenhuma</span>
              ) : (
                usuario.areas.map((a) => <Badge key={a}>{NOME_AREA[a] ?? a}</Badge>)
              )}
            </dd>
          </div>
          <div>
            <dt className="etiqueta mb-1 text-texto-fraco">Papéis</dt>
            <dd className="m-0 flex flex-wrap gap-1.5">
              {usuario.papeis.length === 0 ? (
                <span className="text-texto-fraco">Nenhum</span>
              ) : (
                usuario.papeis.map((p) => <Badge key={p}>{NOME_PAPEL[p] ?? p}</Badge>)
              )}
            </dd>
          </div>
        </dl>
        <p className="mt-3 mb-0 text-sm text-texto-fraco">
          Vêm do banco, calculados para a sua sessão. Só a administração altera.
        </p>
      </section>
  );
  const secAcesso =
    urlConta === null ? null : (
    <section aria-labelledby={`${base}-acesso`}>
      <h3 id={`${base}-acesso`} className="etiqueta m-0 mb-3 text-texto-fraco">
        Acesso
      </h3>
      <p className="mt-0 mb-3 text-sm text-texto-fraco">
        A senha e a passkey ficam no provedor de identidade do gabinete, não aqui. O botão abre a página de conta dele
        em outra aba.
      </p>
      <ButtonLink href={urlConta} target="_blank" rel="noopener noreferrer" variante="secundaria" tamanho="compacto">
        Alterar senha ou passkey
        <ExternalLink aria-hidden="true" focusable="false" size={14} />
        <span className="sr-only">(abre em outra aba)</span>
      </ButtonLink>
    </section>
    );
  const secEquipe = (
          <section aria-labelledby={`${base}-fotos`}>
            <h3 id={`${base}-fotos`} className="etiqueta m-0 mb-3 text-texto-fraco">
              Fotos da equipe
            </h3>
            <FotosDaEquipe cliente={cliente} usuarioId={usuario.id} />
          </section>
  );

  if (secoes) {
    const cartao = "rounded-painel border border-borda-cartao bg-cartao p-4";
    const tituloDoCartao = "m-0 mb-3 font-display text-base font-extrabold";
    return (
      <Dialog
        aberto
        aoFechar={aoFechar}
        variante="gaveta"
        sobretitulo="Conta"
        titulo="Meu Perfil"
        className="w-[min(28rem,100vw)]"
        rodape={secoes.rodape}
      >
        <Abas
          rotulo="Seções do perfil"
          base={idAbas}
          abas={[
            { id: "perfil", rotulo: "Perfil", naoSalvo: naoSalvoConta },
            { id: "avisos", rotulo: "Avisos e unidade", naoSalvo: estadoNotif.mudou },
          ]}
          atual={aba}
          aoMudar={(id) => setAba(id as typeof aba)}
          className="-mt-1 mb-4"
        />
        <PainelDeAba base={idAbas} id="perfil" atual={aba}>
          <div className="grid gap-4">
          <header className="flex items-center gap-4">
            <span className="relative shrink-0">
              <Avatar nome={usuario.nome} tamanho="grande" usuarioId={usuario.id} versao={usuario.avatar_versao} decorativo />
              <button
                type="button"
                aria-label={fotoOcupada === "enviando" ? "Enviando a foto…" : comFoto ? "Trocar foto" : "Enviar foto"}
                disabled={fotoOcupada !== null}
                onClick={() => seletor.current?.click()}
                className="absolute right-0 bottom-0 inline-flex size-8 cursor-pointer items-center justify-center rounded-pilula border-2 border-cartao bg-primaria p-0 text-sobre-primaria transicao active:scale-[0.95] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Camera aria-hidden="true" focusable="false" size={14} />
              </button>
            </span>
            <div className="min-w-0">
              <p className="m-0 truncate font-display text-xl font-extrabold">{usuario.nome}</p>
              {secoes.email !== null && <p className="m-0 truncate text-sm text-texto-fraco">{secoes.email}</p>}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {usuario.papeis.map((p) => (
                  <Badge key={p}>{NOME_PAPEL[p] ?? p}</Badge>
                ))}
                {comFoto && (
                  <Button variante="fantasma" tamanho="compacto" disabled={fotoOcupada !== null} onClick={() => void removerFoto()}>
                    <Trash aria-hidden="true" focusable="false" size={14} />
                    {fotoOcupada === "removendo" ? "Removendo…" : "Remover foto"}
                  </Button>
                )}
              </div>
            </div>
          </header>
          {/* O seletor fica fora da ordem de Tab: o botão da câmera é quem abre (e quem o leitor de tela anuncia). */}
          <input
            ref={seletor}
            type="file"
            accept={ACEITA_FOTO}
            tabIndex={-1}
            aria-label="Escolher a foto do perfil"
            onChange={(e) => void aoEscolher(e)}
            className="sr-only"
          />
          <p className="m-0 text-xs text-texto-fraco">
            PNG, JPEG ou WebP, até 2 MB. A foto vira um quadrado de 256 px, recortado do centro; localização e outros dados da câmera são removidos.
          </p>
          {erroFoto !== null && (
            <Alert variante="perigo" className="m-0">
              {erroFoto}
            </Alert>
          )}

          <section aria-labelledby={`${base}-cartao-dados`} className={cartao}>
            <h3 id={`${base}-cartao-dados`} className={tituloDoCartao}>
              Seus dados
            </h3>
            {secNomes}
            <Separator />
            {secHandle}
            <Separator />
            {secoes.dados}
            <Separator />
            {secAreas}
          </section>

          <section aria-labelledby={`${base}-cartao-conta`} className={cartao}>
            <h3 id={`${base}-cartao-conta`} className={tituloDoCartao}>
              Conta & Acesso
            </h3>
            {secoes.conta}
            {secAcesso !== null && <div className="mt-4">{secAcesso}</div>}
          </section>
          </div>
        </PainelDeAba>
        <PainelDeAba base={idAbas} id="avisos" atual={aba}>
          <div className="grid gap-4">
          <section aria-labelledby={`${base}-cartao-avisos`} className={cartao}>
            <h3 id={`${base}-cartao-avisos`} className={tituloDoCartao}>
              Avisos
            </h3>
            {secoes.avisos}
            <Separator />
            <section aria-labelledby={`${base}-avisos`}>
              <h4 id={`${base}-avisos`} className="etiqueta m-0 mb-3 text-texto-fraco">
                Notificações por canal
              </h4>
              <PreferenciasNotificacao cliente={cliente} idForm={idFormNotif} aoEstado={setEstadoNotif} />
              <Button
                type="submit"
                form={idFormNotif}
                variante="primaria"
                tamanho="compacto"
                className="mt-3"
                disabled={estadoNotif.salvando || !estadoNotif.mudou}
              >
                {estadoNotif.salvando ? "Salvando…" : "Salvar notificações"}
              </Button>
            </section>
          </section>

          {secoes.backup !== null && (
            <section aria-labelledby={`${base}-cartao-backup`} className={cartao}>
              <h3 id={`${base}-cartao-backup`} className={tituloDoCartao}>
                Backup da unidade
              </h3>
              {secoes.backup}
            </section>
          )}

          {ehChefia && <section className={cartao}>{secEquipe}</section>}
          </div>
        </PainelDeAba>
      </Dialog>
    );
  }

  const abas = [
    { id: "conta", rotulo: "Conta", naoSalvo: naoSalvoConta },
    { id: "notificacoes", rotulo: "Notificações", naoSalvo: estadoNotif.mudou },
    ...(ehChefia ? [{ id: "equipe", rotulo: "Equipe" }] : []),
  ];

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      variante="gaveta"
      sobretitulo="Conta"
      titulo="Perfil"
      className="w-[min(28rem,100vw)]"
      rodape={
        aba === "notificacoes" ? (
          <Button
            type="submit"
            form={idFormNotif}
            variante="primaria"
            tamanho="compacto"
            disabled={estadoNotif.salvando || !estadoNotif.mudou}
          >
            {estadoNotif.salvando ? "Salvando…" : "Salvar notificações"}
          </Button>
        ) : undefined
      }
    >
      <Abas
        rotulo="Seções do perfil"
        base={idAbas}
        abas={abas}
        atual={aba}
        aoMudar={(id) => setAba(id as typeof aba)}
        className="-mt-1 mb-4"
      />
      <PainelDeAba base={idAbas} id="conta" atual={aba}>
        {secFoto}
        <Separator />
        {secNomes}
        <Separator />
        {secHandle}
        <Separator />
        {secAreas}
        {secAcesso !== null && (
          <>
            <Separator />
            {secAcesso}
          </>
        )}
      </PainelDeAba>

      <PainelDeAba base={idAbas} id="notificacoes" atual={aba}>
        <section aria-labelledby={`${base}-avisos`}>
          <h3 id={`${base}-avisos`} className="etiqueta m-0 mb-3 text-texto-fraco">
            Notificações
          </h3>
          <PreferenciasNotificacao cliente={cliente} idForm={idFormNotif} aoEstado={setEstadoNotif} />
        </section>
      </PainelDeAba>

      {ehChefia && (
        <PainelDeAba base={idAbas} id="equipe" atual={aba}>
          {secEquipe}
        </PainelDeAba>
      )}
    </Dialog>
  );
}
