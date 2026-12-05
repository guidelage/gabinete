import { describe, expect, it } from "vitest";

import {
  comparar,
  diaDaSemana,
  diasEntre,
  fimDaSemana,
  inicioDaSemana,
  lerData,
  lerDataIso,
  paraIso,
  semanasDoMes,
  somar,
  somarMeses,
  ultimoDoMes,
} from "./datas";

const dia = (a: number, m: number, d: number) => ({ a, m: m - 1, d }); // mês de 1 a 12, como se escreve

describe("datas de calendário", () => {
  it("lê e escreve AAAA-MM-DD e recusa o que não existe", () => {
    expect(lerData("2028-02-29")).toEqual(dia(2028, 2, 29));
    expect(lerData("2027-02-29")).toBeNull();
    expect(lerData("2027-13-01")).toBeNull();
    expect(lerData("1/2/2027")).toBeNull();
    expect(paraIso(dia(2027, 1, 5))).toBe("2027-01-05");
    expect(lerDataIso("2026-12-01T02:30:00Z")).toEqual(dia(2026, 12, 1));
    expect(lerDataIso(null)).toBeNull();
  });

  it("soma dias e meses na virada de mês, de ano e no bissexto de 2028", () => {
    expect(somar(dia(2026, 11, 30), 1)).toEqual(dia(2026, 12, 1));
    expect(somar(dia(2026, 12, 31), 1)).toEqual(dia(2027, 1, 1));
    expect(somar(dia(2028, 2, 28), 1)).toEqual(dia(2028, 2, 29));
    expect(somar(dia(2028, 2, 29), 1)).toEqual(dia(2028, 3, 1));
    expect(somar(dia(2027, 1, 1), -1)).toEqual(dia(2026, 12, 31));
    expect(somarMeses(dia(2028, 1, 31), 1)).toEqual(dia(2028, 2, 29));
    expect(somarMeses(dia(2027, 1, 31), 1)).toEqual(dia(2027, 2, 28));
    expect(somarMeses(dia(2026, 12, 15), 1)).toEqual(dia(2027, 1, 15));
    expect(somarMeses(dia(2027, 1, 15), -1)).toEqual(dia(2026, 12, 15));
    expect(ultimoDoMes(dia(2028, 2, 10)).d).toBe(29);
    expect(ultimoDoMes(dia(2027, 2, 10)).d).toBe(28);
  });

  it("a semana vai da segunda ao domingo", () => {
    expect(diaDaSemana(dia(2026, 12, 7))).toBe(0); // segunda
    expect(diaDaSemana(dia(2026, 12, 13))).toBe(6); // domingo
    expect(inicioDaSemana(dia(2026, 12, 13))).toEqual(dia(2026, 12, 7));
    expect(fimDaSemana(dia(2026, 12, 7))).toEqual(dia(2026, 12, 13));
    expect(inicioDaSemana(dia(2027, 1, 1))).toEqual(dia(2026, 12, 28)); // a semana atravessa o ano
  });

  it("compara dias e conta a distância sem se perder no horário de verão", () => {
    expect(comparar(dia(2026, 12, 31), dia(2027, 1, 1))).toBeLessThan(0);
    expect(comparar(dia(2027, 1, 1), dia(2027, 1, 1))).toBe(0);
    expect(diasEntre(dia(2026, 11, 29), dia(2027, 1, 9))).toBe(41);
    expect(diasEntre(dia(2028, 2, 28), dia(2028, 3, 1))).toBe(2);
  });

  it("a grade do mês tem 5 ou 6 semanas conforme o mês (ou o tanto pedido)", () => {
    const dez26 = semanasDoMes(dia(2026, 12, 10)); // 1º de dezembro de 2026 é terça: 5 semanas
    expect(dez26).toHaveLength(5);
    expect(dez26[0]?.[0]).toEqual(dia(2026, 11, 30));
    expect(dez26[4]?.[6]).toEqual(dia(2027, 1, 3));
    const fev28 = semanasDoMes(dia(2028, 2, 10)); // 1º de fevereiro de 2028 é terça; o dia 29 cai numa terça
    expect(fev28).toHaveLength(5);
    expect(fev28.flat().some((d) => d.m === 1 && d.d === 29)).toBe(true);
    const mai27 = semanasDoMes(dia(2027, 5, 10)); // 1º de maio de 2027 é sábado: 6 semanas
    expect(mai27).toHaveLength(6);
    expect(mai27.flat()).toHaveLength(42);
    const fev27 = semanasDoMes(dia(2027, 2, 10)); // 1º de fevereiro de 2027 é segunda e o mês tem 28 dias: 4 semanas
    expect(fev27).toHaveLength(4);
    expect(semanasDoMes(dia(2027, 2, 10), 6)).toHaveLength(6);
  });
});
