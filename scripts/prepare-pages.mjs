// Normaliza o build estático para o GitHub Pages: localiza a pasta de saída do
// cliente, garante um index.html, cria o 404.html (fallback de SPA) e desliga o
// Jekyll, para que arquivos com underscore (como o _shell.html do Vite) sejam servidos.
//
// Rode depois de `npm run build`. O resultado fica em ./pages-dist.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = process.cwd();
const OUT = resolve(root, "pages-dist");
const SHELL = "_shell.html";

const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

function collect(dir, depth = 0, found = []) {
  if (depth > 3 || !isDir(dir)) return found;
  if (existsSync(join(dir, SHELL)) || existsSync(join(dir, "index.html"))) found.push(dir);
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    collect(join(dir, entry), depth + 1, found);
  }
  return found;
}

const candidates = ["dist", ".output", "build"].flatMap((name) => collect(resolve(root, name)));
const withAssets = candidates.filter((dir) => existsSync(join(dir, "assets")));
const clientDir = withAssets[0] ?? candidates[0];

if (!clientDir) {
  console.error("Não achei a pasta de build. Rode `npm run build` antes de preparar o Pages.");
  process.exit(1);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync(clientDir, OUT, { recursive: true });

const indexHtml = join(OUT, "index.html");
if (!existsSync(indexHtml)) {
  const shellHtml = join(OUT, SHELL);
  if (!existsSync(shellHtml)) {
    console.error(`Build sem index.html nem ${SHELL} em ${clientDir}.`);
    process.exit(1);
  }
  cpSync(shellHtml, indexHtml);
}

// O GitHub Pages serve 404.html para rotas desconhecidas; apontar para o shell
// mantém o roteamento do lado do cliente funcionando em links diretos.
cpSync(indexHtml, join(OUT, "404.html"));
writeFileSync(join(OUT, ".nojekyll"), "");

console.log(`pages-dist pronto (cliente: ${clientDir}).`);
