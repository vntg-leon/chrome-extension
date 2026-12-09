// 확장 빌드: Vite 를 진입점마다 따로 돌려 MV3 형식으로 만든다.
// - content script → 단일 IIFE (executeScript 로 실행하는 파일은 ES 모듈 import 를 못 쓴다)
// - service worker → 단일 ES 파일 (manifest "type": "module")
// 사용: node scripts/build.mjs [--watch]
import { build } from 'vite';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const outDir = resolve(root, 'dist');
const watch = process.argv.includes('--watch');
// content script 가 옛 버전 인스턴스를 알아보는 표시 (src/content/index.ts)
const buildId = String(Date.now());

const lib = (entry, fileName, format) => ({
  configFile: false,
  root,
  publicDir: false,
  logLevel: 'warn',
  define: { __INKLINE_BUILD__: JSON.stringify(buildId) },
  build: {
    outDir,
    emptyOutDir: false,
    target: 'chrome120',
    minify: false,
    sourcemap: watch ? 'inline' : false,
    watch: watch ? {} : null,
    lib: { entry: resolve(root, entry), formats: [format], name: 'inkline', fileName: () => fileName },
  },
});

async function writeManifest() {
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(resolve(root, 'src/manifest.json'), 'utf8'));
  manifest.version = pkg.version;
  await writeFile(resolve(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
await cp(resolve(root, 'public'), outDir, { recursive: true });
await writeManifest();

const started = Date.now();
await Promise.all([
  build(lib('src/content/index.ts', 'content.js', 'iife')),
  build(lib('src/background/index.ts', 'background.js', 'es')),
]);
// Chrome 은 content script 에 유니코드 비문자(U+FFFF 등)나 외톨이 서로게이트가 있으면
// "It isn't UTF-8 encoded" 로 확장 로드를 거부한다. 빌드 단계에서 미리 막는다.
if (!watch) {
  const bad = /[﷐-﷯￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  for (const file of ['content.js', 'background.js']) {
    const text = await readFile(resolve(outDir, file), 'utf8');
    const m = bad.exec(text);
    if (m) {
      const line = text.slice(0, m.index).split('\n').length;
      console.error(`dist/${file}:${line} 에 Chrome 이 거부하는 문자(U+${m[0].charCodeAt(0).toString(16)})가 있습니다`);
      process.exit(1);
    }
  }
}
console.log(`dist/ built in ${Date.now() - started}ms${watch ? ' (watching)' : ''}`);
