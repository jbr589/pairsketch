// Purity probe, run in a child process with --experimental-vm-modules.
// Loads every module of the scene directory as an entry point, inside a bare vm
// context (no process, Buffer, require, fetch), with a linker that only follows
// relative specifiers that stay inside the scene directory. Prints one JSON line.

import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const sceneDir = realpathSync(process.argv[2]);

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
    const resolved = path.resolve(path.dirname(referencing.identifier), specifier);
    if (resolved !== sceneDir && !resolved.startsWith(sceneDir + path.sep)) {
      throw new Error(`import escapes the scene directory: ${specifier}`);
    }
    return make(resolved);
  };
  const entry = make(entryFile);
  await entry.link(linker);
  await entry.evaluate();
  const globals = vm.runInContext('[typeof process, typeof Buffer, typeof require, typeof fetch].join()', context);
  return { entry, globals };
}

const report = { ok: false, modules: [], globals: null, serialized: null, error: null };
try {
  const files = listModules(sceneDir);
  if (files.length === 0) throw new Error('no module found in the scene directory');
  for (const file of files) {
    const { globals } = await loadAsEntry(file);
    report.modules.push(path.relative(sceneDir, file));
    report.globals = globals;
  }
  const { entry } = await loadAsEntry(path.join(sceneDir, 'index.mjs'));
  const { serializeScene, emptyScene } = entry.namespace;
  report.serialized = serializeScene(emptyScene());
  report.ok = true;
} catch (error) {
  report.error = String(error && error.stack ? error.stack : error);
}
process.stdout.write(`${JSON.stringify(report)}\n`);
