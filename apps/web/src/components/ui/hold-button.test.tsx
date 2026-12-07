// @vitest-environment happy-dom
import { MotionConfig } from "motion/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { montar } from "../../mesa/teste-apoio";
import { HoldButton } from "./hold-button";

let tela: ReturnType<typeof montar> | undefined;

afterEach(() => {
  vi.useRealTimers();
  tela?.desmontar();
  tela = undefined;
  document.body.innerHTML = "";
});

describe("HoldButton (Hold to Publish)", () => {
  it("dispara onConfirm somente após segurar pela duração completa e cancela se soltar antes", async () => {
    vi.useFakeTimers();
    const aoConfirmar = vi.fn();
    tela = montar();
    await tela.render(
      <HoldButton
        rotulo="Segure para aprovar resposta"
        rotuloConfirmado="Resposta aprovada"
        duracaoMs={1100}
        onConfirm={aoConfirmar}
      />,
    );

    const btn = document.querySelector("button")!;
    expect(btn.textContent).toContain("Segure para aprovar resposta");
    expect(document.querySelectorAll("style")).toHaveLength(0);

    // Soltar antes do limiar cancela sem disparar onConfirm
    await act(async () => {
      btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }));
      vi.advanceTimersByTime(500);
      btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1 }));
    });
    expect(aoConfirmar).not.toHaveBeenCalled();

    // Segurar pelo tempo completo dispara onConfirm e muda para estado confirmado
    await act(async () => {
      btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }));
      vi.advanceTimersByTime(1150);
    });
    expect(aoConfirmar).toHaveBeenCalledTimes(1);
    expect(btn.textContent).toContain("Resposta aprovada");
    expect(document.querySelectorAll("style")).toHaveLength(0);
  });

  it("suporta teclado (Space/Enter) segurando até completar", async () => {
    vi.useFakeTimers();
    const aoConfirmar = vi.fn();
    tela = montar();
    await tela.render(
      <HoldButton
        rotulo="Segure para aprovar"
        rotuloConfirmado="Aprovada"
        duracaoMs={1000}
        onConfirm={aoConfirmar}
      />,
    );

    const btn = document.querySelector("button")!;
    await act(async () => {
      btn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      vi.advanceTimersByTime(400);
      btn.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    });
    expect(aoConfirmar).not.toHaveBeenCalled();

    await act(async () => {
      btn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
      vi.advanceTimersByTime(1050);
    });
    expect(aoConfirmar).toHaveBeenCalledTimes(1);
  });

  it("confirma diretamente sem espera prolongada quando reducedMotion está ativo", async () => {
    const aoConfirmar = vi.fn();
    tela = montar();
    await tela.render(
      <MotionConfig reducedMotion="always">
        <HoldButton
          rotulo="Segure para aprovar"
          rotuloConfirmado="Aprovada"
          duracaoMs={1100}
          onConfirm={aoConfirmar}
        />
      </MotionConfig>,
    );

    const btn = document.querySelector("button")!;
    await act(async () => {
      btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }));
    });
    expect(aoConfirmar).toHaveBeenCalledTimes(1);
    expect(btn.textContent).toContain("Aprovada");
  });
});
