import { useEffect, useRef } from "react";

const PASSO = 48;
const RAIO_INFLUENCIA = 210;
const RAIO_ACENTO = 150;

/**
 * Malha arquitetônica interativa em <canvas> para a tela de entrada do Base30.
 *
 * - Lê as cores diretamente dos tokens CSS ativos (`--sobre-menu` e `--acento`) via `getComputedStyle`: zero hex no
 *   código e resposta imediata à troca de tema ou paleta.
 * - Desenha uma grade editorial suíça de 48px com marcas sutis nas interseções que reagem suavemente ao ponteiro.
 * - Em `prefers-reduced-motion: reduce`, desenha um único quadro estático sem loop de `requestAnimationFrame`.
 * - Pausa o loop automaticamente quando o ponteiro sai e a interpolação assenta (zero consumo ocioso de CPU).
 * - Zero `style=` inline; limpeza completa de rAF, ResizeObserver, MutationObserver e listeners no unmount.
 */
export function MalhaCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const hospedeiro = canvas.parentElement;
    if (!hospedeiro) return;

    let largura = 0;
    let altura = 0;
    let dpr = 1;
    let raf = 0;
    let corLinha = "";
    let corAcento = "";

    const ponteiro = { x: -9999, y: -9999, ativo: false };
    const atual = { x: -9999, y: -9999, forca: 0 };

    const movimentoReduzido = () =>
      typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    function lerTokens() {
      const estilos = getComputedStyle(hospedeiro as Element);
      corLinha = estilos.getPropertyValue("--sobre-menu").trim() || estilos.color;
      corAcento = estilos.getPropertyValue("--acento").trim() || corLinha;
    }

    function redimensionar() {
      const rect = hospedeiro?.getBoundingClientRect();
      if (!rect) return;
      largura = Math.max(1, Math.round(rect.width));
      altura = Math.max(1, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas!.width = Math.round(largura * dpr);
      canvas!.height = Math.round(altura * dpr);
      desenhar();
    }

    function desenhar() {
      if (!ctx || largura <= 0 || altura <= 0) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, largura, altura);

      const cols = Math.ceil(largura / PASSO) + 1;
      const rows = Math.ceil(altura / PASSO) + 1;

      // Grade base editorial (linhas finas de 1px)
      ctx.strokeStyle = corLinha;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.065;
      ctx.beginPath();
      for (let i = 0; i <= cols; i++) {
        const x = i * PASSO + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, altura);
      }
      for (let j = 0; j <= rows; j++) {
        const y = j * PASSO + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(largura, y);
      }
      ctx.stroke();

      // Cruzes discretas nas interseções
      ctx.globalAlpha = 0.13;
      ctx.beginPath();
      for (let i = 1; i < cols; i++) {
        const x = i * PASSO + 0.5;
        for (let j = 1; j < rows; j++) {
          const y = j * PASSO + 0.5;
          ctx.moveTo(x - 2.5, y);
          ctx.lineTo(x + 2.5, y);
          ctx.moveTo(x, y - 2.5);
          ctx.lineTo(x, y + 2.5);
        }
      }
      ctx.stroke();

      // Reação arquitetônica ao ponteiro (desligada quando parado ou em movimento reduzido)
      if (atual.forca > 0.005) {
        const px = atual.x;
        const py = atual.y;
        const minCol = Math.max(0, Math.floor((px - RAIO_INFLUENCIA) / PASSO));
        const maxCol = Math.min(cols, Math.ceil((px + RAIO_INFLUENCIA) / PASSO));
        const minRow = Math.max(0, Math.floor((py - RAIO_INFLUENCIA) / PASSO));
        const maxRow = Math.min(rows, Math.ceil((py + RAIO_INFLUENCIA) / PASSO));

        // Segmentos próximos iluminados sutilmente
        ctx.strokeStyle = corLinha;
        for (let i = minCol; i <= maxCol; i++) {
          const x = i * PASSO + 0.5;
          const dx = Math.abs(x - px);
          if (dx > RAIO_INFLUENCIA) continue;
          const t = (1 - dx / RAIO_INFLUENCIA) * atual.forca;
          ctx.globalAlpha = 0.12 * t * t;
          const alcanceY = Math.sqrt(Math.max(0, RAIO_INFLUENCIA * RAIO_INFLUENCIA - dx * dx));
          ctx.beginPath();
          ctx.moveTo(x, Math.max(0, py - alcanceY));
          ctx.lineTo(x, Math.min(altura, py + alcanceY));
          ctx.stroke();
        }
        for (let j = minRow; j <= maxRow; j++) {
          const y = j * PASSO + 0.5;
          const dy = Math.abs(y - py);
          if (dy > RAIO_INFLUENCIA) continue;
          const t = (1 - dy / RAIO_INFLUENCIA) * atual.forca;
          ctx.globalAlpha = 0.12 * t * t;
          const alcanceX = Math.sqrt(Math.max(0, RAIO_INFLUENCIA * RAIO_INFLUENCIA - dy * dy));
          ctx.beginPath();
          ctx.moveTo(Math.max(0, px - alcanceX), y);
          ctx.lineTo(Math.min(largura, px + alcanceX), y);
          ctx.stroke();
        }

        // Interseções próximas ganham acento da paleta ativa
        ctx.strokeStyle = corAcento;
        ctx.fillStyle = corAcento;
        for (let i = minCol; i <= maxCol; i++) {
          const x = i * PASSO + 0.5;
          for (let j = minRow; j <= maxRow; j++) {
            const y = j * PASSO + 0.5;
            const dist = Math.hypot(x - px, y - py);
            if (dist > RAIO_ACENTO) continue;
            const t = (1 - dist / RAIO_ACENTO) * atual.forca;
            const intensidade = t * t;
            ctx.globalAlpha = 0.72 * intensidade;
            const braco = 3 + 2.5 * intensidade;
            ctx.beginPath();
            ctx.moveTo(x - braco, y);
            ctx.lineTo(x + braco, y);
            ctx.moveTo(x, y - braco);
            ctx.lineTo(x, y + braco);
            ctx.stroke();
          }
        }
      }

      ctx.globalAlpha = 1;
    }

    function animar() {
      const alvoForca = ponteiro.ativo ? 1 : 0;
      if (ponteiro.ativo) {
        if (atual.forca < 0.01) {
          atual.x = ponteiro.x;
          atual.y = ponteiro.y;
        } else {
          atual.x += (ponteiro.x - atual.x) * 0.14;
          atual.y += (ponteiro.y - atual.y) * 0.14;
        }
      }
      atual.forca += (alvoForca - atual.forca) * (ponteiro.ativo ? 0.14 : 0.08);

      desenhar();

      const assentou =
        !ponteiro.ativo &&
        atual.forca < 0.004;
      const alcancou =
        ponteiro.ativo &&
        Math.abs(atual.forca - 1) < 0.004 &&
        Math.hypot(ponteiro.x - atual.x, ponteiro.y - atual.y) < 0.5;

      if (assentou) {
        atual.forca = 0;
        desenhar();
        raf = 0;
        return;
      }
      if (alcancou) {
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(animar);
    }

    function agendar() {
      if (movimentoReduzido()) return;
      if (raf === 0) raf = requestAnimationFrame(animar);
    }

    function aoMover(e: PointerEvent) {
      if (movimentoReduzido() || e.pointerType === "touch") return;
      const rect = hospedeiro?.getBoundingClientRect();
      if (!rect) return;
      ponteiro.x = e.clientX - rect.left;
      ponteiro.y = e.clientY - rect.top;
      ponteiro.ativo = true;
      agendar();
    }

    function aoSair() {
      ponteiro.ativo = false;
      agendar();
    }

    lerTokens();
    redimensionar();

    hospedeiro.addEventListener("pointermove", aoMover, { passive: true });
    hospedeiro.addEventListener("pointerleave", aoSair, { passive: true });

    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(redimensionar) : null;
    ro?.observe(hospedeiro);

    // Troca de tema ou paleta atualiza os tokens desenhados no canvas imediatamente.
    const mo =
      typeof MutationObserver === "function"
        ? new MutationObserver(() => {
            lerTokens();
            desenhar();
          })
        : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-tema", "data-paleta"] });

    return () => {
      if (raf !== 0) cancelAnimationFrame(raf);
      hospedeiro.removeEventListener("pointermove", aoMover);
      hospedeiro.removeEventListener("pointerleave", aoSair);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
}
