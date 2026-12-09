// Purity probe for src/export/, run in a child process with --experimental-vm-modules.
// Same technique as test/fixtures/unit/purity-runner.mjs (judge S16): every module of the
// directory is loaded as an entry point inside a bare vm context (no process, Buffer,
// require, fetch), with a linker that only follows relative specifiers. The final step
// differs: the probe calls exportFlat on a sample scene (the S16 probe calls serializeScene,
// which src/export/ does not have). Prints one JSON line.

import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const exportDir = realpathSync(process.argv[2]);

function listModules(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listModules(full);
    return /\.(mjs|js)$/.test(entry.name) ? [full] : [];
  });
}

async function loadAsEntry(entryFile) {
  const context = vm.createContext({});
  const cache = new Map();
  const make = (file) => {
    if (!cache.has(file)) {
      cache.set(file, new vm.SourceTextModule(readFileSync(file, 'utf8'), { context, identifier: file }));
    }
    return cache.get(file);
  };
  const linker = async (specifier, referencing) => {
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
      throw new Error(`non-relative import specifier: ${specifier}`);
    }
    return make(path.resolve(path.dirname(referencing.identifier), specifier));
  };
  const entry = make(entryFile);
  await entry.link(linker);
  await entry.evaluate();
  const globals = vm.runInContext('[typeof process, typeof Buffer, typeof require, typeof fetch].join()', context);
  return { entry, globals };
}

const SAMPLE = JSON.parse(readFileSync(new URL('./probe-scene.json', import.meta.url), 'utf8'));

const report = { ok: false, modules: [], globals: null, svg: null, warnings: null, error: null };
try {
  const files = listModules(exportDir);
  if (files.length === 0) throw new Error('no module found in the export directory');
  for (const file of files) {
    const { globals } = await loadAsEntry(file);
    report.modules.push(path.relative(exportDir, file));
    report.globals = globals;
  }
  const { entry } = await loadAsEntry(path.join(exportDir, 'index.mjs'));
  const result = entry.namespace.exportFlat(JSON.parse(JSON.stringify(SAMPLE)), {});
  report.svg = result.svg;
  report.warnings = JSON.parse(JSON.stringify(result.warnings));
  report.ok = true;
} catch (error) {
  report.error = String(error && error.stack ? error.stack : error);
}
process.stdout.write(`${JSON.stringify(report)}\n`);
