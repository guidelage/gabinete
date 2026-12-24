import { Badge } from "../components/ui/badge";
import { Dica } from "../components/ui/Dica";
import { cn } from "../lib/cn";
import type { CelulaCalor, LinhaCruzamento, PracaVotos, Variacao } from "./eleitoral-api";

/**
 * Gráficos do Território Eleitoral em SVG puro: zero biblioteca, zero `style=`, zero hex. Geometria só por atributos
 * (`width`, `x`, `d`...) e cor só por classe de token (`fill-*`, `stroke-*`, `bg-calor-*`). O número de cada barra vai
 * sempre escrito (a cor ou o comprimento nunca é o único sinal) e cada linha tem `Dica` com o detalhe.
 */
export const numero = (n: number): string => n.toLocaleString("pt-BR");
export const percentual = (p: number | null): string => (p === null ? "—" : `${p.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`);
export const comSinal = (n: number): string => `${n > 0 ? "+" : n < 0 ? "−" : ""}${numero(Math.abs(n))}`;

/** Faixa 0 a 5 (já calculada no servidor) -> classe de fundo. Níveis 1 a 5 são opacidades crescentes do token de calor. */
export const CLASSE_NIVEL: readonly string[] = [
  "bg-trilho",
  "bg-calor-maximo/20",
  "bg-calor-maximo/40",
  "bg-calor-maximo/60",
  "bg-calor-maximo/80",
  "bg-calor-maximo",
];

export function BarrasTop({ itens, rotulo }: { itens: readonly PracaVotos[]; rotulo: string }) {
  const maximo = Math.max(1, ...itens.map((i) => i.votos));
  return (
    <ol aria-label={rotulo} className="m-0 grid list-none gap-1.5 p-0">
      {itens.map((i, pos) => (
        <li key={i.chave}>
          <Dica content={`${i.nome}: ${numero(i.votos)} votos (${percentual(i.pct)} do total)`} className="block w-full">
            <div tabIndex={0} className="grid grid-cols-[1.25rem_minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-2 rounded-campo text-sm text-texto">
              <span className="text-xs tabular-nums text-texto-fraco">{pos + 1}</span>
              <span className="truncate">{i.nome}</span>
              <svg viewBox="0 0 100 8" preserveAspectRatio="none" focusable="false" aria-hidden="true" className="block h-2 w-full">
                <rect x={0} y={0} width={100} height={8} rx={2} className="fill-trilho" />
                <rect x={0} y={0} width={Math.max(1.5, (i.votos / maximo) * 100)} height={8} rx={2} className="fill-calor-maximo" />
              </svg>
              <span className="text-right text-xs font-semibold tabular-nums">{numero(i.votos)}</span>
            </div>
          </Dica>
        </li>
      ))}
    </ol>
  );
}

export function BarrasDivergentes({ altas, quedas, rotulo }: { altas: readonly Variacao[]; quedas: readonly Variacao[]; rotulo: string }) {
  const todos = [...altas, ...quedas];
  const maximo = Math.max(1, ...todos.map((v) => Math.abs(v.delta)));
  return (
    <ul aria-label={rotulo} className="m-0 grid list-none gap-1.5 p-0">
      {todos.map((v) => {
        const largura = Math.max(1.5, (Math.abs(v.delta) / maximo) * 98);
        const sobe = v.delta > 0;
        return (
          <li key={v.chave}>
            <Dica
              content={`${v.nome}: ${numero(v.base)} → ${numero(v.votos)} (${comSinal(v.delta)}${v.pct !== null ? `, ${percentual(v.pct)}` : ""})`}
              className="block w-full"
            >
              <div tabIndex={0} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-2 rounded-campo text-sm text-texto">
                <span className="truncate">{v.nome}</span>
                <svg viewBox="0 0 200 8" preserveAspectRatio="none" focusable="false" aria-hidden="true" className="block h-2 w-full">
                  <rect x={0} y={0} width={200} height={8} rx={2} className="fill-trilho" />
                  <rect x={sobe ? 100 : 100 - largura} y={0} width={largura} height={8} className={sobe ? "fill-sucesso" : "fill-perigo"} />
                  <rect x={99.5} y={0} width={1} height={8} className="fill-texto-fraco" />
                </svg>
                <span className={cn("text-right text-xs font-semibold tabular-nums", sobe ? "text-sucesso" : "text-perigo")}>
                  {sobe ? "Alta" : "Queda"} {comSinal(v.delta)}
                </span>
              </div>
            </Dica>
          </li>
        );
      })}
    </ul>
  );
}

const LINHAS_STROKE = ["stroke-texto", "stroke-serie-instagram", "stroke-serie-tiktok", "stroke-serie-youtube", "stroke-serie-x", "stroke-estagio-andamento"] as const;
const PONTOS_FILL = ["fill-texto", "fill-serie-instagram", "fill-serie-tiktok", "fill-serie-youtube", "fill-serie-x", "fill-estagio-andamento"] as const;
const TRACOS = ["", "6 3", "2 3", "8 3 2 3", "1 4", "10 4"] as const;

export function Trajetoria({
  anos,
  linhas,
  rotulo,
}: {
  anos: readonly number[];
  linhas: readonly { chave: string; nome: string; serie: readonly { ano: number; votos: number | null }[] }[];
  rotulo: string;
}) {
  const L = 56;
  const R = 16;
  const T = 12;
  const B = 28;
  const W = 640;
  const H = linhas.length === 1 ? 160 : 240; // uma série só não precisa da altura toda
  const maximo = Math.max(1, ...linhas.flatMap((l) => l.serie.map((p) => p.votos ?? 0)));
  const x = (i: number): number => (anos.length <= 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (anos.length - 1));
  const y = (v: number): number => T + (1 - v / maximo) * (H - T - B);
  const grade = [0, 0.5, 1];
  // Ano sem disputa não tem ponto: a linha é interrompida ali, em vez de descer a zero.
  const caminho = (serie: readonly { votos: number | null }[]): string =>
    serie
      .flatMap((p, i) => (p.votos === null ? [] : [`${i === 0 || serie[i - 1]?.votos === null ? "M" : "L"}${x(i).toFixed(1)} ${y(p.votos).toFixed(1)}`]))
      .join(" ");
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={rotulo} focusable="false" className="block h-auto w-full">
        {grade.map((g) => (
          <g key={g}>
            <line x1={L} x2={W - R} y1={y(maximo * g)} y2={y(maximo * g)} className="stroke-borda" strokeWidth={1} />
            <text x={L - 6} y={y(maximo * g) + 4} textAnchor="end" fontSize={11} className="fill-texto-fraco font-mono">
              {numero(Math.round(maximo * g))}
            </text>
          </g>
        ))}
        {anos.map((a, i) => (
          <text key={a} x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} className="fill-texto-fraco font-mono">
            {a}
          </text>
        ))}
        {linhas.map((l, k) => (
          <g key={l.chave}>
            <path
              d={caminho(l.serie)}
              fill="none"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              {...(TRACOS[k % TRACOS.length] ? { strokeDasharray: TRACOS[k % TRACOS.length] } : {})}
              className={LINHAS_STROKE[k % LINHAS_STROKE.length] ?? "stroke-texto"}
            />
            {l.serie.map((p, i) =>
              p.votos === null ? null : <circle key={p.ano} cx={x(i)} cy={y(p.votos)} r={3} className={PONTOS_FILL[k % PONTOS_FILL.length] ?? "fill-texto"} />,
            )}
          </g>
        ))}
      </svg>
      <figcaption>
        <ul className="m-0 mt-2 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-texto">
          {linhas.map((l, k) => (
            <li key={l.chave} className="inline-flex items-center gap-1.5">
              <svg viewBox="0 0 24 6" width={24} height={6} aria-hidden="true" focusable="false">
                <line
                  x1={0}
                  x2={24}
                  y1={3}
                  y2={3}
                  strokeWidth={2}
                  {...(TRACOS[k % TRACOS.length] ? { strokeDasharray: TRACOS[k % TRACOS.length] } : {})}
                  className={LINHAS_STROKE[k % LINHAS_STROKE.length] ?? "stroke-texto"}
                />
              </svg>
              <span>{l.nome}</span>
              <span className="tabular-nums text-texto-fraco">{l.serie.at(-1)?.votos === null ? "sem disputa" : numero(l.serie.at(-1)?.votos ?? 0)}</span>
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}

export function MapaDeCalorEleitoral({
  anos,
  linhas,
  rotulo,
}: {
  anos: readonly number[];
  linhas: readonly { chave: string; nome: string; celulas: readonly CelulaCalor[] }[];
  rotulo: string;
}) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={rotulo} className="w-full border-separate border-spacing-0.5 text-xs">
        <thead>
          <tr>
            <th scope="col" className="sticky left-0 bg-cartao p-1 text-left font-semibold text-texto-fraco">
              Praça
            </th>
            {anos.map((a) => (
              <th key={a} scope="col" className="p-1 text-center font-semibold tabular-nums text-texto-fraco">
                {a}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => (
            <tr key={l.chave}>
              <th scope="row" className="sticky left-0 max-w-40 truncate bg-cartao p-1 text-left font-medium text-texto">
                {l.nome}
              </th>
              {l.celulas.map((c) => (
                <td key={c.ano} data-nivel={c.nivel} className="p-0">
                  {c.votos === null ? (
                    <span className="flex min-w-14 justify-center p-0.5 text-[11px] text-texto-fraco">
                      <span aria-hidden="true">—</span>
                      <span className="sr-only">sem disputa</span>
                    </span>
                  ) : (
                    <Dica content={`${l.nome}, ${c.ano}: ${numero(c.votos)} votos (faixa ${c.nivel} de 5)`} className="block w-full">
                      <span tabIndex={0} className="flex min-w-14 flex-col items-stretch gap-0.5 rounded-campo p-0.5">
                        <span className={cn("block h-4 rounded-campo", CLASSE_NIVEL[c.nivel] ?? "bg-trilho")} />
                        <span className="text-center text-[11px] font-semibold tabular-nums text-texto">{numero(c.votos)}</span>
                      </span>
                    </Dica>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div aria-hidden="true" className="mt-2 flex items-center justify-end gap-1.5 text-xs text-texto-fraco">
        {linhas.some((l) => l.celulas.some((c) => c.votos === null)) && <span className="mr-auto">— sem disputa</span>}
        menos
        {CLASSE_NIVEL.map((c, i) => (
          <span key={i} className={cn("inline-block size-3 rounded-campo", c)} />
        ))}
        mais
      </div>
    </div>
  );
}

const VARIANTE_CLASSE: Record<string, "destaque" | "sucesso" | "neutro"> = {
  "Base forte com baixa presença": "destaque",
  "Alta demanda / expansão": "neutro",
  "Praça consolidada": "sucesso",
};

export function TabelaVotoPresenca({ linhas }: { linhas: readonly LinhaCruzamento[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[34rem] border-collapse text-sm">
        <caption className="sr-only">Voto TSE, leads do CRM30 e demandas do Disk30 e Flow30 por município</caption>
        <thead>
          <tr className="border-b border-borda text-left text-xs text-texto-fraco">
            <th scope="col" className="py-2 pr-3 font-semibold">Município</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Votos TSE</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Leads CRM30</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Demandas</th>
            <th scope="col" className="py-2 pl-3 font-semibold">Leitura</th>
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => (
            <tr key={l.chave} className="border-b border-borda last:border-b-0">
              <th scope="row" className="py-2 pr-3 text-left font-medium text-texto">{l.nome}</th>
              <td className="px-3 py-2 text-right tabular-nums">{numero(l.votos)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{numero(l.leads)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{numero(l.demandas)}</td>
              <td className="py-2 pl-3">
                {l.classe ? <Badge variante={VARIANTE_CLASSE[l.classe] ?? "neutro"}>{l.classe}</Badge> : <span className="text-texto-fraco">—</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
