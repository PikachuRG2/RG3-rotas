# Rg2rotas

sou um moto boy e preciso de um mapa inteligente que salva as rotas das entregas e que eu possa botar os endereços e que busque na api do google e devolva o resultado e quando eu for fazer a rota salve a rota e reescreva em cima do mapa so onde eu passei para essa rota seja 100% precis nas ruas

**Live app**: https://rg2rotas.lovable.app

## Como o app funciona hoje

O app é um **SPA estático**: todo o código roda no navegador e pode ser hospedado em qualquer
host de arquivos estáticos, como o **GitHub Pages**. Não existe servidor no runtime — o mapa e a
busca de endereços usam o **[MapTiler](https://www.maptiler.com/)** (tiles e geocodificação) e o
cálculo de rotas e o alinhamento às ruas usam o **OSRM** público, tudo direto do navegador.

## Rodar localmente

Precisa de Node.js. [Instale com nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
npm i
npm run dev
```

### Variáveis de ambiente

- `VITE_MAPTILER_KEY`: **opcional**. A chave do MapTiler já vem embutida no
  [código](src/lib/maps.ts) (é uma chave de navegador). Defina esta variável só para
  substituí-la — por exemplo, ao usar outra conta/chave.

Não há login nem banco de dados: as rotas gravadas e os clientes salvos ficam no próprio
navegador (localStorage do aparelho), não em servidor.

## Publicar no GitHub Pages

1. **Chave do MapTiler** — já vem embutida no app, então não precisa fazer nada.
   Para usar a sua própria chave, crie uma conta gratuita em
   [maptiler.com](https://www.maptiler.com/cloud/) e defina a variável do passo 2.
2. **Variável no GitHub (opcional)** — em *Settings → Secrets and variables → Actions → Variables*:
   - `VITE_MAPTILER_KEY` = sua chave (substitui a embutida no código).
   - (Opcional) `BASE_PATH` = `/` se o repositório for `<usuario>.github.io` ou usar domínio próprio.
     Em site de projeto (`<usuario>.github.io/<repo>/`) não precisa: o pipeline usa `/<repo>/` sozinho.
3. **Ativar o Pages** — em *Settings → Pages → Build and deployment → Source*, escolha **GitHub Actions**.
4. Faça push para a branch `main`. O workflow
   [.github/workflows/deploy.yml](.github/workflows/deploy.yml) compila o SPA e publica em
   `https://SEU-USUARIO.github.io/<repo>/`.

O pipeline roda `npm run build` e depois [scripts/prepare-pages.mjs](scripts/prepare-pages.mjs),
que gera o `index.html`, o `404.html` e o `.nojekyll` antes de publicar.

## Testes e build

```sh
npm test          # testes
npm run build     # build estático
npm run pages:prepare   # normaliza o build para o Pages (gera ./pages-dist)
```

This project was built with [Lovable](https://lovable.dev).

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/b2a398c9-f76f-4eae-a963-cd4b787be205).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.
