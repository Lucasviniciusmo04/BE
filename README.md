# FlashEnglish 🇺🇸

Aplicação web de flashcards para estudo de inglês, inspirada no Anki, com repetição espaçada (SM-2).
HTML + Tailwind CSS (CDN) + JavaScript puro — **sem build, sem servidor**.

## Como usar

Abra o `index.html` no navegador (duplo clique) — ou sirva a pasta:

```bash
python3 -m http.server 8000   # depois acesse http://localhost:8000
```

> É necessária internet na primeira carga para baixar o Tailwind e a fonte via CDN.

## Atalhos (modo de estudo)

| Tecla | Ação |
|---|---|
| `Espaço` | Mostrar resposta / próximo cartão |
| `Enter` | Próximo cartão (com a resposta visível) |
| `Esc` | Sair do estudo / fechar modal |

## Estrutura

```
index.html        → layout base (header, containers, scripts)
css/styles.css    → efeito flip 3D e animações
js/utils.js       → utilitários (IDs, datas, escape de HTML)
js/sm2.js         → algoritmo SM-2 (módulo puro, sem DOM)
js/storage.js     → localStorage, dados de exemplo, backup JSON
js/tts.js         → áudio com Web Speech API (en-US)
js/app.js         → telas, estudo, modais, atalhos
```

## Algoritmo SM-2

> A interface atual não exibe botões de avaliação: o botão **Próximo** registra
> cada revisão como **Bom (3)**. O módulo `sm2.js` continua suportando as 4 notas
> abaixo (ver `DEFAULT_GRADE` em `js/app.js`).

| Botão | Qualidade (q) | Efeito |
|---|---|---|
| Errei (1) | 2 | repetições = 0, revisa em 10 min (volta ao fim da fila da sessão) |
| Difícil (2) | 3 | intervalo ≈ anterior × 1.2 |
| Bom (3) | 4 | SM-2 padrão: 1d → 6d → intervalo × EF |
| Fácil (4) | 5 | intervalo SM-2 × 1.3 (cartão novo: 4d) |

EF' = EF + (0.1 − (5 − q) × (0.08 + (5 − q) × 0.02)), mínimo 1.3.
Constantes ajustáveis no topo de `js/sm2.js`.

## Ideias de extensão

- Limite diário de cartões novos
- Estatísticas / heatmap de revisões
- Trocar o SM-2 pelo FSRS (basta outro módulo com a mesma API `review` / `preview`)
- PWA (offline + instalação no celular)
