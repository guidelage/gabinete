---
name: mandato-ui
description: Regras de interface do apps/web (Mandato OS). Use antes de criar ou mudar qualquer tela, componente, estilo, ícone, fonte ou tema no apps/web.
---

# Interface do Mandato OS

Antes de escrever tela ou componente em `apps/web`, leia:

1. `docs/design/IDENTIDADE.md`: tokens, contraste, tipografia, movimento e tema claro/escuro.
2. `docs/design/COMPONENTES.md`: as primitivas que já existem e o contrato de teclado de cada uma.
3. `docs/design/REFERENCIAS.md`: só quando precisar de um padrão novo.

## Regras que não se negociam

- **CSP estrita do BFF** (`script-src 'self'; style-src 'self'; font-src 'self'`, sem `'unsafe-inline'`):
  - nada de `<script>` inline, `style=`, `<style>` injetado, `dangerouslySetInnerHTML` nem `eval`;
  - fonte só auto-hospedada (`@fontsource`); nada de Google Fonts, CDN ou imagem externa;
  - biblioteca nova que injete estilo ou script não entra. Valide no navegador real (console sem violação de CSP)
    antes de propor.
- **Só tokens semânticos** (`bg-superficie`, `text-texto`, `border-borda-campo`…). Hex direto em componente é erro.
- **Contraste:** nunca texto amarelo sobre fundo claro; bloco amarelo leva texto azul-marinho. Trocou token, refaça
  a tabela de contraste da IDENTIDADE.
- **Estética:** borda de 1px, cantos de 4–6px, sem sombra difusa, sem gradiente, sem emoji, ícone `lucide-react` com
  rótulo. Etiquetas em caixa alta com tracking; números com `tabular-nums`.
- **Movimento:** só transição CSS de 120–150ms, desligada em `prefers-reduced-motion`.
- **Os dois temas:** toda tela é conferida em Claro e em Escuro.
- **Armazenamento no navegador:** só a preferência de tema, em `src/tema.ts` (chave `gabinete.tema`). Nenhum token,
  dado de usuário ou de cidadão vai para `localStorage`, `sessionStorage` ou IndexedDB.
- **Acessibilidade:** HTML nativo primeiro, foco visível, ordem de Tab lógica, rótulo em todo campo e ícone.

## Ao terminar

- Componente novo ou mudado: atualize `COMPONENTES.md` no mesmo PR.
- Rode `pnpm tipos`, `pnpm test` e `pnpm build` no `apps/web` e confira a tela no compose local, nos dois temas, com o
  console sem erro de CSP.
