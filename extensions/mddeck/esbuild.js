const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const isProduction = process.argv.includes('--production');
const isWatch = process.argv.includes('--watch');

function resolvePackageFile(pkgSubpath) {
  const candidates = [
    path.join(__dirname, 'node_modules', pkgSubpath),
    path.join(__dirname, '..', '..', 'node_modules', pkgSubpath),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not locate static asset: ${pkgSubpath}`);
}

function copyDir(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function copyStaticAssets() {
  const distDir = path.join(__dirname, 'dist');
  fs.mkdirSync(distDir, { recursive: true });

  // 1. Offline Mermaid bundle
  const mermaidSrc = resolvePackageFile('mermaid/dist/mermaid.min.js');
  fs.copyFileSync(mermaidSrc, path.join(distDir, 'mermaid.min.js'));

  // 2. Offline KaTeX stylesheet + woff2 fonts
  const katexDistDir = path.dirname(resolvePackageFile('katex/dist/katex.min.css'));
  const targetKatexDir = path.join(distDir, 'katex');
  fs.mkdirSync(targetKatexDir, { recursive: true });
  fs.copyFileSync(
    path.join(katexDistDir, 'katex.min.css'),
    path.join(targetKatexDir, 'katex.min.css')
  );

  // Copy only .woff2 fonts to keep .vsix compact (VS Code Electron supports woff2 natively)
  const srcFontsDir = path.join(katexDistDir, 'fonts');
  const destFontsDir = path.join(targetKatexDir, 'fonts');
  fs.mkdirSync(destFontsDir, { recursive: true });
  for (const file of fs.readdirSync(srcFontsDir)) {
    if (file.endsWith('.woff2')) {
      fs.copyFileSync(path.join(srcFontsDir, file), path.join(destFontsDir, file));
    }
  }
}

async function main() {
  copyStaticAssets();

  // Share a single compiled renderEngine.js between extension.js and renderWorker.js
  // so markdown-it + KaTeX + highlight.js are never duplicated in the .vsix package.
  const externalRenderEnginePlugin = {
    name: 'external-render-engine',
    setup(build) {
      build.onResolve({ filter: /^\.\/renderer$/ }, (args) => {
        if (args.importer.endsWith('renderCoordinator.ts') || args.importer.endsWith('renderWorker.ts')) {
          return { path: './renderEngine.js', external: true };
        }
        return null;
      });
    },
  };

  const renderEngineCtx = await esbuild.context({
    entryPoints: ['src/markdown/renderer.ts'],
    bundle: true,
    format: 'cjs',
    minify: isProduction,
    sourcemap: !isProduction,
    sourcesContent: false,
    platform: 'node',
    outfile: 'dist/renderEngine.js',
    logLevel: 'info',
  });

  const extCtx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify: isProduction,
    sourcemap: !isProduction,
    sourcesContent: false,
    platform: 'node',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    plugins: [externalRenderEnginePlugin],
    logLevel: 'info',
  });

  const workerCtx = await esbuild.context({
    entryPoints: ['src/markdown/renderWorker.ts'],
    bundle: true,
    format: 'cjs',
    minify: isProduction,
    sourcemap: !isProduction,
    sourcesContent: false,
    platform: 'node',
    outfile: 'dist/renderWorker.js',
    plugins: [externalRenderEnginePlugin],
    logLevel: 'info',
  });

  const webviewCtx = await esbuild.context({
    entryPoints: ['src/ui/webview/client.ts', 'src/ui/webview/styles.css'],
    bundle: true,
    minify: isProduction,
    sourcemap: !isProduction,
    sourcesContent: false,
    platform: 'browser',
    target: 'es2022',
    outdir: 'dist',
    entryNames: 'webview',
    logLevel: 'info',
  });

  if (isWatch) {
    await Promise.all([renderEngineCtx.watch(), extCtx.watch(), workerCtx.watch(), webviewCtx.watch()]);
    console.log('Watching for changes...');
  } else {
    await Promise.all([renderEngineCtx.rebuild(), extCtx.rebuild(), workerCtx.rebuild(), webviewCtx.rebuild()]);
    await Promise.all([renderEngineCtx.dispose(), extCtx.dispose(), workerCtx.dispose(), webviewCtx.dispose()]);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
