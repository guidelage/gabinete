import { Download, LogOut, Settings, ShieldCheck } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";

import type { Usuario } from "../api";
import { Alert } from "../components/ui/alert";
import { Button, ButtonLink } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Carregando, Esqueleto } from "../components/ui/esqueleto";
import { Input } from "../components/ui/input";
import { Interruptor } from "../components/ui/interruptor";
import { Separator } from "../components/ui/separator";
import { useAvisos } from "../components/ui/toast";
import type { Falha } from "../mesa/api";
import { URL_DO_BACKUP, type ClientePerfil, type Perfil, type PerfilCompleto } from "./api";
import { PainelPerfil, type SecoesDoMeuPerfil } from "./PainelPerfil";
import { mensagemDoPerfil } from "./regras";

interface Props {
  usuario: Usuario;
  cliente: ClientePerfil;
  aoMudar: (perfil: Perfil) => void;
  aoFechar: () => void;
  /** As animações valem na hora para a tela toda (o App troca o `MotionConfig`); o banco guarda para os outros aparelhos. */
  aoMudarAnimacoes: (ativas: boolean) => void;
  aoSair: () => void;
  saindo: boolean;
}

/**
 * Meu Perfil: a gaveta aberta pelo cartão da pessoa na sidebar e pelo avatar da topbar, montada em `document.body` (fora da
 * árvore da página, acima de qualquer outro painel). Reaproveita o painel de Perfil (foto, nome, @handle, avisos por canal) e
 * acrescenta as seções do PR #62: Seus dados (telefone e assinatura), Conta & Acesso, Avisos urgentes, Aparência (com o
 * interruptor de Animações) e o Backup da unidade para chefia e deputado.
 *
 * O interruptor "No meu WhatsApp" só grava a PREFERÊNCIA: o sistema não envia WhatsApp na Onda 0 (ADR 0010).
 * O backup traz só configuração e dado operacional não sensível: chaves, senhas, tokens e dados pessoais cifrados ficam de fora.
 */
export function MeuPerfilGaveta(props: Props) {
  const { usuario, cliente, aoMudarAnimacoes, aoSair, saindo } = props;
  const base = useId();
  const { avisar } = useAvisos();
  const [dados, setDados] = useState<PerfilCompleto | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [telefone, setTelefone] = useState("");
  const [assinatura, setAssinatura] = useState("");
  const [erroDados, setErroDados] = useState<string | undefined>(undefined);
  const [salvandoDados, setSalvandoDados] = useState(false);

  useEffect(() => {
    let vivo = true;
    void cliente.perfilCompleto().then((r) => {
      if (!vivo) return;
      if (!r.ok) {
        setFalha(r);
        return;
      }
      setDados(r.dados);
      setTelefone(r.dados.telefone_pessoal ?? "");
      setAssinatura(r.dados.assinatura_mensagem ?? "");
    });
    return () => {
      vivo = false;
    };
  }, [cliente]);

  const mudouDados = dados !== null && (telefone.trim() !== (dados.telefone_pessoal ?? "") || assinatura.trim() !== (dados.assinatura_mensagem ?? ""));

  async function salvarDados(e: FormEvent) {
    e.preventDefault();
    if (dados === null || !mudouDados) return;
    setSalvandoDados(true);
    setErroDados(undefined);
    const r = await cliente.salvarPreferenciasDoPerfil({
      telefone_pessoal: telefone.trim() === "" ? null : telefone.trim(),
      assinatura_mensagem: assinatura.trim() === "" ? null : assinatura.trim(),
    });
    setSalvandoDados(false);
    if (!r.ok) {
      setErroDados(mensagemDoPerfil(r));
      return;
    }
    setDados({ ...dados, ...r.dados });
    setTelefone(r.dados.telefone_pessoal ?? "");
    setAssinatura(r.dados.assinatura_mensagem ?? "");
    avisar("Dados salvos");
  }

  async function alternarWhatsapp(ativo: boolean) {
    if (dados === null) return;
    setDados({ ...dados, aviso_whatsapp_urgente: ativo });
    const r = await cliente.salvarPreferenciasDoPerfil({ aviso_whatsapp_urgente: ativo });
    if (!r.ok) {
      setDados((d) => (d === null ? d : { ...d, aviso_whatsapp_urgente: !ativo }));
      avisar(mensagemDoPerfil(r), "erro");
    }
  }

  async function alternarAnimacoes(ativas: boolean) {
    aoMudarAnimacoes(ativas);
    setDados((d) => (d === null ? d : { ...d, animacoes_ativas: ativas }));
    const r = await cliente.salvarPreferenciasDoPerfil({ animacoes_ativas: ativas });
    if (!r.ok) {
      aoMudarAnimacoes(!ativas);
      setDados((d) => (d === null ? d : { ...d, animacoes_ativas: !ativas }));
      avisar(mensagemDoPerfil(r), "erro");
    }
  }

  function baixarBackup() {
    // Navegação na mesma origem, com o cookie de sessão: o servidor responde `attachment` e grava UM evento de auditoria.
    const a = document.createElement("a");
    a.href = URL_DO_BACKUP;
    a.download = "";
    document.body.append(a);
    a.click();
    a.remove();
    avisar("Backup solicitado");
  }

  const carregando = dados === null && falha === null;
  const esqueleto = (
    <Carregando>
      <Esqueleto className="mb-2 h-9 w-full" />
      <Esqueleto className="h-9 w-2/3" />
    </Carregando>
  );
  const erroDeCarga = falha !== null ? <Alert variante="perigo">{mensagemDoPerfil(falha)}</Alert> : null;
  const podeBackup = usuario.papeis.some((p) => p === "chefia" || p === "deputado");

  const secoes: SecoesDoMeuPerfil = {
    email: dados?.email ?? null,
    dados: (
      <section aria-label="Telefone e assinatura">
        {carregando && esqueleto}
        {erroDeCarga}
        {dados !== null && (
          <form onSubmit={(e) => void salvarDados(e)} noValidate>
            <Campo id={`${base}-tel`} rotulo="Telefone" dica="Opcional. Só você e a administração do gabinete usam; não aparece para a equipe." erro={erroDados}>
              <Input
                id={`${base}-tel`}
                type="tel"
                autoComplete="tel"
                value={telefone}
                maxLength={40}
                placeholder="(21) 99999-0000"
                aria-invalid={erroDados !== undefined}
                aria-describedby={descritoPor(`${base}-tel`, erroDados, "dica")}
                onChange={(e) => {
                  setTelefone(e.target.value);
                  setErroDados(undefined);
                }}
              />
            </Campo>
            <Campo id={`${base}-ass`} rotulo="Assinatura" dica="Ex.: Ana · Recepção · Gabinete Costenaro. Vai no fim das mensagens que você escolher assinar.">
              <Input id={`${base}-ass`} value={assinatura} maxLength={120} placeholder="Ex.: Ana · Recepção · Gabinete Costenaro" onChange={(e) => setAssinatura(e.target.value)} />
            </Campo>
            <Button type="submit" variante="primaria" tamanho="compacto" disabled={salvandoDados || !mudouDados}>
              {salvandoDados ? "Salvando…" : "Salvar"}
            </Button>
          </form>
        )}
      </section>
    ),
    conta: (
      <>
        <dl className="m-0 mb-3 flex items-center justify-between gap-3 text-sm">
          <dt className="font-semibold">E-mail de login</dt>
          <dd className="m-0 min-w-0 truncate text-texto-fraco">{dados?.email ?? (carregando ? "Carregando…" : "—")}</dd>
        </dl>
        <p className="m-0 flex items-start gap-2 text-sm text-texto-fraco">
          <ShieldCheck aria-hidden="true" focusable="false" size={16} className="mt-0.5 shrink-0" />
          Sessão protegida pelo provedor de identidade do gabinete (OIDC). A senha e a verificação em duas etapas ficam lá, nunca aqui.
        </p>
      </>
    ),
    avisos: (
      <>
        <div className="mb-3 flex items-start justify-between gap-3 text-sm">
          <span>
            <span className="block font-semibold">Sino do Base30</span>
            <span className="block text-texto-fraco">Sempre ligado: tudo que é seu aparece no sino.</span>
          </span>
          <span className="shrink-0 text-texto-fraco">Ligado</span>
        </div>
        {dados !== null ? (
          <Interruptor checked={dados.aviso_whatsapp_urgente} onChange={(e) => void alternarWhatsapp(e.target.checked)}>
            No meu WhatsApp
          </Interruptor>
        ) : (
          carregando && esqueleto
        )}
        <p className="mt-1 mb-0 text-sm text-texto-fraco">O que for urgente chega no telefone dos seus dados</p>
        <p className="mt-1 mb-0 text-xs text-texto-fraco">
          Preferência registrada; o envio só começa depois do aval jurídico e da Meta.
          {dados !== null && dados.telefone_pessoal === null && " Cadastre o telefone em Seus dados."}
        </p>
        <Separator />
        <Interruptor checked={usuario.animacoes_ativas !== false} onChange={(e) => void alternarAnimacoes(e.target.checked)}>
          Animações
        </Interruptor>
        <p className="mt-1 mb-0 text-sm text-texto-fraco">Na entrada e na troca entre telas. Desligadas, tudo aparece na hora.</p>
      </>
    ),
    backup: podeBackup ? (
      <>
        <p className="mt-0 mb-3 text-sm text-texto-fraco">
          O arquivo leva áreas, etiquetas, agenda da equipe, mural e pautas do radar. Chaves, senhas, tokens e dados pessoais cifrados
          (cidadãos e contatos) não vão no arquivo. Cada download fica registrado na auditoria.
        </p>
        <Button variante="primaria" tamanho="compacto" onClick={baixarBackup}>
          <Download aria-hidden="true" focusable="false" size={14} />
          Baixar backup agora
        </Button>
      </>
    ) : null,
    rodape: (
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <ButtonLink href="#/conexoes" variante="fantasma" tamanho="compacto" onClick={props.aoFechar}>
          <Settings aria-hidden="true" focusable="false" size={14} />
          Conexões / Configurações
        </ButtonLink>
        <Button variante="secundaria" tamanho="compacto" disabled={saindo} onClick={aoSair}>
          <LogOut aria-hidden="true" focusable="false" size={14} />
          {saindo ? "Saindo…" : "Sair da conta"}
        </Button>
      </div>
    ),
  };

  return createPortal(
    <PainelPerfil usuario={usuario} secoes={secoes} cliente={cliente} aoMudar={props.aoMudar} aoFechar={props.aoFechar} />,
    document.body,
  );
}
