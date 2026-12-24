import { useId, useState, type FormEvent } from "react";

import { ROTULO_CANAL, type CanalTodos } from "../atende/api";
import { MUNICIPIOS_RJ } from "../atende/municipios-rj";
import { Alert } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Campo, Textarea } from "../components/ui/campos";
import { Seletor } from "../components/ui/seletor";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import {
  CATEGORIAS,
  ROTULO_CATEGORIA,
  ehDuplicidade,
  mensagemErroCrm,
  type Categoria,
  type ClienteCrm,
  type FalhaCadastro,
  type PessoaDossie,
} from "./api";

export interface NovoContatoProps {
  cliente: ClienteCrm;
  aoFechar: () => void;
  aoCriar: (pessoa: PessoaDossie) => void;
  /** Duplicidade: abre o dossiê de quem já está na base. */
  aoAbrirExistente: (id: string) => void;
}

const ORIGENS: readonly CanalTodos[] = ["presencial", "telefone", "email", "formulario", "whatsapp_business"];

/** "+ Novo contato": cadastro de cidadão, liderança ou entidade. Telefone e e-mail repetidos são recusados pelo servidor. */
export function NovoContato({ cliente, aoFechar, aoCriar, aoAbrirExistente }: NovoContatoProps) {
  const id = useId();
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [email, setEmail] = useState("");
  const [endereco, setEndereco] = useState("");
  const [categoria, setCategoria] = useState<Categoria>("cidadao");
  const [municipio, setMunicipio] = useState("3304557");
  const [bairro, setBairro] = useState("");
  const [origem, setOrigem] = useState<CanalTodos>("presencial");
  const [etiquetas, setEtiquetas] = useState("");
  const [observacao, setObservacao] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [existente, setExistente] = useState<{ id: string | null } | null>(null);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (salvando) return;
    if (nome.trim().length < 2) {
      setErro("Informe o nome (ao menos 2 caracteres).");
      return;
    }
    setErro(null);
    setExistente(null);
    setSalvando(true);
    const lista = [...new Set(etiquetas.split(",").map((t) => t.trim()).filter(Boolean))].slice(0, 20);
    const r = await cliente.criar({
      nome: nome.trim(),
      telefone: telefone.trim() || null,
      email: email.trim() || null,
      endereco: endereco.trim() || null,
      observacao: observacao.trim() || null,
      categoria,
      municipio_ibge: municipio || null,
      bairro: bairro.trim() || null,
      origem_principal: origem,
      etiquetas: lista,
    });
    setSalvando(false);
    if (r.ok) {
      aoCriar(r.dados);
      return;
    }
    if (ehDuplicidade(r.status, r.codigo)) {
      setExistente({ id: (r as FalhaCadastro).existente_id ?? null });
      return;
    }
    setErro(mensagemErroCrm(r.codigo, r.status));
  }

  return (
    <Dialog
      aberto
      aoFechar={aoFechar}
      sobretitulo="CRM30 · Base de cidadãos"
      titulo="Novo contato"
      rodape={
        <div className="flex w-full items-center justify-between gap-2">
          <Button variante="fantasma" onClick={aoFechar} disabled={salvando}>
            Cancelar
          </Button>
          <Button type="submit" form={`${id}-form`} variante="primaria" disabled={salvando}>
            {salvando ? "Salvando…" : "Cadastrar"}
          </Button>
        </div>
      }
    >
      <form id={`${id}-form`} onSubmit={(e) => void enviar(e)} noValidate>
        {erro && (
          <div className="mb-4">
            <Alert variante="perigo">{erro}</Alert>
          </div>
        )}
        {existente && (
          <div className="mb-4">
            <Alert
              variante="neutro"
              {...(existente.id !== null
                ? {
                    acoes: (
                      <Button variante="secundaria" tamanho="compacto" onClick={() => aoAbrirExistente(existente.id as string)}>
                        Abrir o dossiê
                      </Button>
                    ),
                  }
                : {})}
            >
              Já existe na base uma pessoa com este telefone ou e-mail. Reutilize o cadastro em vez de criar outro.
            </Alert>
          </div>
        )}
        <Campo id={`${id}-nome`} rotulo="Nome">
          <Input id={`${id}-nome`} maxLength={200} value={nome} autoComplete="off" onChange={(e) => setNome(e.target.value)} />
        </Campo>
        <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
          <Campo id={`${id}-tel`} rotulo="Telefone com DDD">
            <Input
              id={`${id}-tel`}
              maxLength={40}
              value={telefone}
              autoComplete="off"
              placeholder="(21) 99999-9999"
              onChange={(e) => setTelefone(e.target.value)}
            />
          </Campo>
          <Campo id={`${id}-email`} rotulo="E-mail">
            <Input id={`${id}-email`} type="email" maxLength={254} value={email} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
          </Campo>
          <Campo id={`${id}-categoria`} rotulo="Categoria">
            <Seletor id={`${id}-categoria`} value={categoria} aoMudar={(escolha) => setCategoria(escolha as Categoria)}>
              {CATEGORIAS.map((c) => (
                <option key={c} value={c}>
                  {ROTULO_CATEGORIA[c]}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${id}-origem`} rotulo="Origem do primeiro contato">
            <Seletor id={`${id}-origem`} value={origem} aoMudar={(escolha) => setOrigem(escolha as CanalTodos)}>
              {ORIGENS.map((o) => (
                <option key={o} value={o}>
                  {ROTULO_CANAL[o]}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${id}-municipio`} rotulo="Município (RJ)">
            <Seletor id={`${id}-municipio`} buscavel buscaPlaceholder="Buscar município…" value={municipio} aoMudar={(escolha) => setMunicipio(escolha)}>
              <option value="">Não informado</option>
              {MUNICIPIOS_RJ.map((m) => (
                <option key={m.codigo} value={m.codigo}>
                  {m.nome}
                </option>
              ))}
            </Seletor>
          </Campo>
          <Campo id={`${id}-bairro`} rotulo="Bairro">
            <Input id={`${id}-bairro`} maxLength={120} value={bairro} onChange={(e) => setBairro(e.target.value)} />
          </Campo>
        </div>
        <Campo id={`${id}-endereco`} rotulo="Endereço">
          <Input
            id={`${id}-endereco`}
            maxLength={300}
            value={endereco}
            placeholder="Rua, número, complemento"
            onChange={(e) => setEndereco(e.target.value)}
          />
        </Campo>
        <Campo id={`${id}-etiquetas`} rotulo="Etiquetas" dica="Separe por vírgula. Ex.: Liderança comunitária, Zona Oeste.">
          <Input
            id={`${id}-etiquetas`}
            maxLength={400}
            value={etiquetas}
            aria-describedby={`${id}-etiquetas-dica`}
            onChange={(e) => setEtiquetas(e.target.value)}
          />
        </Campo>
        <Campo id={`${id}-obs`} rotulo="Observação">
          <Textarea id={`${id}-obs`} rows={3} maxLength={2000} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
        </Campo>
      </form>
    </Dialog>
  );
}
