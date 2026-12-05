import { ExternalLink, ImagePlus, Trash } from "lucide-react";
import { useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";

import type { Usuario } from "../api";
import { Abas, PainelDeAba } from "../components/ui/abas";
import { Alert } from "../components/ui/alert";
import { Avatar } from "../components/ui/avatar";
import { Button, ButtonLink } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Separator } from "../components/ui/separator";
import { useAvisos } from "../components/ui/toast";
import { urlSegura } from "../mesa/regras";
import type { ClientePerfil, Perfil } from "./api";
import { FotosDaEquipe } from "./FotosDaEquipe";
import { PreferenciasNotificacao } from "./PreferenciasNotificacao";
import {
  ACEITA_FOTO,
  NOME_MAXIMO,
  conferirFoto,
  conferirNome,
  mensagemDoPerfil,
  normalizarNome,
} from "./regras";

interface PainelPerfilProps {
  usuario: Usuario;
  cliente: ClientePerfil;
  /** O servidor aceitou uma mudança: quem abriu o painel atualiza o que mostra em todo lugar. */
  aoMudar: (perfil: Perfil) => void;
  aoFechar: () => void;
}

/**
 * Perfil (PR #33, ADR 0007), numa gaveta aberta pelo menu da conta:
 *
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
export function PainelPerfil({ usuario, cliente, aoMudar, aoFechar }: PainelPerfilProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const seletor = useRef<HTMLInputElement>(null);
  const [rascunho, setRascunho] = useState(usuario.nome_exibicao ?? "");
  const [erroNome, setErroNome] = useState<string | undefined>(undefined);
  const [salvando, setSalvando] = useState(false);
  const [erroFoto, setErroFoto] = useState<string | null>(null);
  const [fotoOcupada, setFotoOcupada] = useState<"enviando" | "removendo" | null>(null);
  const [aba, setAba] = useState<"conta" | "notificacoes" | "equipe">("conta");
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

  const ehChefia = usuario.papeis.includes("chefia");
  const abas = [
    { id: "conta", rotulo: "Conta", naoSalvo: mudou && !salvando },
    { id: "notificacoes", rotulo: "Notificações", naoSalvo: estadoNotif.mudou },
    ...(ehChefia ? [{ id: "equipe", rotulo: "Equipe" }] : []),
  ];
  const idAbas = `${base}-perfil`;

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

      <Separator />

      <section aria-labelledby={`${base}-nomes`}>
        <h3 id={`${base}-nomes`} className="etiqueta m-0 mb-3 text-texto-fraco">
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
      </section>

      {urlConta !== null && (
        <>
          <Separator />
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
          <section aria-labelledby={`${base}-fotos`}>
            <h3 id={`${base}-fotos`} className="etiqueta m-0 mb-3 text-texto-fraco">
              Fotos da equipe
            </h3>
            <FotosDaEquipe cliente={cliente} usuarioId={usuario.id} />
          </section>
        </PainelDeAba>
      )}
    </Dialog>
  );
}
