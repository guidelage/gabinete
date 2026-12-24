import { useId, useState, type FormEvent } from "react";

import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo, descritoPor } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { SegmentedControl } from "../components/ui/segmented-control";
import { useAvisos } from "../components/ui/toast";
import { FORMATOS, NOME_FORMATO, NOME_REDE, REDES, type ClienteRedes, type Formato, type Rede } from "./api";
import type { Falha } from "../mesa/api";

type Aba = "metrica" | "publicacao";
const MAXIMO = 10_000_000_000;

/** A data de hoje no relógio local, "AAAA-MM-DD" (o `max` do campo de data). */
export function hojeLocal(agora = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${agora.getFullYear()}-${p(agora.getMonth() + 1)}-${p(agora.getDate())}`;
}
const agoraLocal = (agora = new Date()): string => `${hojeLocal(agora)}T${String(agora.getHours()).padStart(2, "0")}:${String(agora.getMinutes()).padStart(2, "0")}`;

/** Inteiro >= 0 de um campo de texto. Vazio vale 0 quando opcional; texto inválido vira `null`. */
export function lerContador(texto: string, obrigatorio = false): number | null {
  const t = texto.trim();
  if (t === "") return obrigatorio ? null : 0;
  if (!/^\d{1,11}$/.test(t)) return null;
  const n = Number(t);
  return n <= MAXIMO ? n : null;
}

const MENSAGEM_DO_SERVIDOR: Record<string, string> = {
  data_futura: "A data da métrica não pode ser futura.",
  url_invalida: "O link precisa começar com https://.",
  regra_invalida: "Algum valor não passou nas regras do banco. Confira os números.",
  referencia_invalida: "A rede escolhida não existe.",
};

export function mensagemDoRegistro(f: Pick<Falha, "status" | "codigo">): string {
  if (f.status === 403) return "Sem permissão: só Comunicação, Chefia e Deputado registram métricas e publicações.";
  if (f.status === 0) return "Sem conexão com o servidor. Tente de novo.";
  return MENSAGEM_DO_SERVIDOR[f.codigo] ?? "Não foi possível registrar. Confira os campos e tente de novo.";
}

const CONTADORES_METRICA = [
  ["seguidores", "Seguidores (total do dia)", true],
  ["impressoes", "Impressões do dia", false],
  ["alcance", "Alcance do dia", false],
  ["visualizacoes", "Visualizações do dia", false],
  ["interacoes", "Interações do dia", false],
  ["cliques", "Cliques do dia", false],
] as const;
const CONTADORES_PUBLICACAO = [
  ["impressoes", "Impressões"],
  ["alcance", "Alcance"],
  ["curtidas", "Curtidas"],
  ["comentarios", "Comentários"],
  ["compartilhamentos", "Compartilhamentos"],
  ["salvamentos", "Salvamentos"],
] as const;

type Erros = Record<string, string | undefined>;

export interface RegistrarDialogoProps {
  aberto: boolean;
  aoFechar: () => void;
  cliente: ClienteRedes;
  /** Chamado depois de gravar com sucesso (a tela refaz o cockpit). */
  aoRegistrar: () => void;
  agora?: Date;
}

export function RegistrarDialogo({ aberto, aoFechar, cliente, aoRegistrar, agora }: RegistrarDialogoProps) {
  const base = useId();
  const { avisar } = useAvisos();
  const [aba, setAba] = useState<Aba>("metrica");
  const [rede, setRede] = useState<Rede>("instagram");
  const [data, setData] = useState(() => hojeLocal(agora));
  const [contadores, setContadores] = useState<Record<string, string>>({});
  const [titulo, setTitulo] = useState("");
  const [formato, setFormato] = useState<Formato>("reels");
  const [quando, setQuando] = useState(() => agoraLocal(agora));
  const [url, setUrl] = useState("");
  const [erros, setErros] = useState<Erros>({});
  const [falha, setFalha] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const id = (n: string) => `${base}-${n}`;
  const num = (k: string) => contadores[k] ?? "";
  const mudarNum = (k: string, v: string) => setContadores((c) => ({ ...c, [k]: v }));

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const novos: Erros = {};
    const lidos: Record<string, number> = {};
    for (const [k, rotulo, obrigatorio] of aba === "metrica" ? CONTADORES_METRICA : CONTADORES_PUBLICACAO.map(([k, r]) => [k, r, false] as const)) {
      const n = lerContador(num(k), obrigatorio);
      if (n === null) novos[k] = `${rotulo}: informe um número inteiro maior ou igual a zero.`;
      else lidos[k] = n;
    }
    if (aba === "metrica") {
      if (data === "") novos.data = "Informe a data.";
      else if (data > hojeLocal(agora)) novos.data = "A data não pode ser futura.";
    } else {
      if (titulo.trim() === "") novos.titulo = "Informe o título da publicação.";
      else if (titulo.trim().length > 200) novos.titulo = "O título passou de 200 caracteres.";
      if (quando === "" || Number.isNaN(new Date(quando).getTime())) novos.quando = "Informe a data e a hora da publicação.";
      if (url.trim() !== "" && !/^https:\/\/\S+$/.test(url.trim())) novos.url = "O link precisa começar com https://.";
      else if (url.trim().length > 500) novos.url = "O link passou de 500 caracteres.";
    }
    setErros(novos);
    setFalha(null);
    if (Object.keys(novos).length > 0) return;
    setEnviando(true);
    const r =
      aba === "metrica"
        ? await cliente.registrarMetrica({ rede, data, seguidores: lidos.seguidores ?? 0, ...lidos })
        : await cliente.registrarPublicacao({
            rede,
            titulo: titulo.trim(),
            formato,
            publicado_em: new Date(quando).toISOString(),
            ...lidos,
            url_externa: url.trim() === "" ? null : url.trim(),
          });
    setEnviando(false);
    if (!r.ok) {
      setFalha(mensagemDoRegistro(r));
      return;
    }
    avisar(aba === "metrica" ? `Métricas do ${NOME_REDE[rede]} registradas.` : "Publicação registrada.", "sucesso");
    setContadores({});
    setTitulo("");
    setUrl("");
    aoRegistrar();
    aoFechar();
  };

  const campoNumero = (k: string, rotulo: string) => (
    <Campo key={k} id={id(k)} rotulo={rotulo} erro={erros[k]}>
      <Input id={id(k)} inputMode="numeric" autoComplete="off" value={num(k)} onChange={(e) => mudarNum(k, e.target.value)} aria-invalid={erros[k] !== undefined} aria-describedby={descritoPor(id(k), erros[k])} />
    </Campo>
  );

  return (
    <Dialog
      aberto={aberto}
      aoFechar={aoFechar}
      titulo="Registrar métricas ou publicação"
      sobretitulo="Redes do mandato"
      rodape={
        <>
          <Button variante="fantasma" onClick={aoFechar}>Cancelar</Button>
          <Button variante="primaria" type="submit" form={id("form")} disabled={enviando}>
            {enviando ? "Registrando…" : aba === "metrica" ? "Registrar métricas" : "Registrar publicação"}
          </Button>
        </>
      }
    >
      <SegmentedControl<Aba>
        rotulo="O que registrar"
        valor={aba}
        aoMudar={(v) => {
          setAba(v);
          setErros({});
          setFalha(null);
        }}
        opcoes={[
          { valor: "metrica", rotulo: "Métricas do dia" },
          { valor: "publicacao", rotulo: "Publicação" },
        ]}
        className="mb-4"
      />
      {falha !== null && <Alert variante="perigo">{falha}</Alert>}
      <form id={id("form")} onSubmit={(e) => void enviar(e)} noValidate>
        <Campo id={id("rede")} rotulo="Rede">
          <Seletor id={id("rede")} value={rede} aoMudar={(escolha) => setRede(escolha as Rede)}>
            {REDES.map((r) => (
              <option key={r} value={r}>{NOME_REDE[r]}</option>
            ))}
          </Seletor>
        </Campo>
        {aba === "metrica" ? (
          <>
            <Campo id={id("data")} rotulo="Data" erro={erros.data} dica="O mesmo dia regrava o registro anterior da rede.">
              <Input id={id("data")} type="date" max={hojeLocal(agora)} value={data} onChange={(e) => setData(e.target.value)} aria-invalid={erros.data !== undefined} aria-describedby={descritoPor(id("data"), erros.data, "x")} />
            </Campo>
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">{CONTADORES_METRICA.map(([k, r]) => campoNumero(k, r))}</div>
          </>
        ) : (
          <>
            <Campo id={id("titulo")} rotulo="Título" erro={erros.titulo}>
              <Input id={id("titulo")} maxLength={300} value={titulo} onChange={(e) => setTitulo(e.target.value)} aria-invalid={erros.titulo !== undefined} aria-describedby={descritoPor(id("titulo"), erros.titulo)} />
            </Campo>
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
              <Campo id={id("formato")} rotulo="Formato">
                <Seletor id={id("formato")} value={formato} aoMudar={(escolha) => setFormato(escolha as Formato)}>
                  {FORMATOS.map((f) => (
                    <option key={f} value={f}>{NOME_FORMATO[f]}</option>
                  ))}
                </Seletor>
              </Campo>
              <Campo id={id("quando")} rotulo="Data e hora" erro={erros.quando}>
                <Input id={id("quando")} type="datetime-local" value={quando} onChange={(e) => setQuando(e.target.value)} aria-invalid={erros.quando !== undefined} aria-describedby={descritoPor(id("quando"), erros.quando)} />
              </Campo>
              {CONTADORES_PUBLICACAO.map(([k, r]) => campoNumero(k, r))}
            </div>
            <Campo id={id("url")} rotulo="Link da publicação (opcional)" erro={erros.url} dica="Precisa começar com https://">
              <Input id={id("url")} type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} aria-invalid={erros.url !== undefined} aria-describedby={descritoPor(id("url"), erros.url, "x")} />
            </Campo>
          </>
        )}
      </form>
    </Dialog>
  );
}
