// The commands on pictures: `add image`, `lint`, `prune` and `export --full`.

import assert from 'node:assert/strict';
import {
  chmod, lstat, mkdir, readdir, readFile, stat, symlink, utimes, writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  clone, findEl, idx, rect,
} from '../../fixtures/unit/builders.mjs';
import {
  readJson, readText, runCli, seedBoard, withDir,
} from '../../fixtures/unit/cli-harness.mjs';
import {
  BLUE, dataUrl, fileEntry, gif, GREEN, JPEG, noisePng, png, pngOfSize, RED, SVG, turnedJpeg, WEBP,
} from '../../fixtures/unit/pictures.mjs';

const MIB = 1024 * 1024;
const red = png(40, 30, RED);
const blue = png(40, 30, BLUE);
const image = (id, n, fileId, over = {}) => rect(id, { type: 'image', index: idx(n), fileId, status: 'saved', scale: [1, 1], ...over });
const base = () => ({ elements: [rect('box-api', { index: idx(0) })], appState: { name: 'Base', pairsketchRevision: 4 } });
const names = (dir, slug = 'alpha') => readdir(path.join(dir, `${slug}.images`)).then((list) => list.sort(), () => null);
const put = async (dir, name, bytes, { slug = 'alpha', minutesAgo = 60 } = {}) => {
  const file = path.join(dir, `${slug}.images`, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
  const at = Date.now() / 1000 - minutesAgo * 60;
  await utimes(file, at, at);
  return file;
};

describe('D8 add image', () => {
  const add = (dir, ...rest) => runCli(['add', 'alpha', '--dir', dir, 'image', ...rest]);
  const source = async (root, name, bytes) => { const file = path.join(root, name); await writeFile(file, bytes); return file; };

  test('copies the bytes unchanged under the name of the source, then adds a saved element', async () => {
    await withDir(async ({ root, dir }) => {
      const file = await seedBoard(dir, 'alpha', base());
      const result = await add(dir, '--file', await source(root, 'Écran de login (2).PNG', red), '--id', 'shot', '--x', '10', '--y', '-20');
      assert.equal(result.code, 0, result.output);
      assert.match(result.stdout, /added shot to alpha \(alpha\.images\/Ecran-de-login-2\.png\)/);
      assert.deepEqual(await names(dir), ['Ecran-de-login-2.png']);
      assert.deepEqual(await readFile(path.join(dir, 'alpha.images', 'Ecran-de-login-2.png')), red);
      const { elements, files } = await readJson(file);
      const { type, fileId, status, x, y, width, height, index, isDeleted } = findEl(elements, 'shot');
      assert.deepEqual([type, fileId, status, x, y, width, height, isDeleted], ['image', 'Ecran-de-login-2.png', 'saved', 10, -20, 40, 30, false]);
      assert.ok(index > idx(0));
      assert.deepEqual(files, {});
      const lint = await runCli(['lint', file, '--check']);
      assert.equal(lint.stdout, `${file}: ok\npairsketch: 1 path(s), 0 error(s), 0 warning(s)\n`);
    });
  });

  test('the extension comes from the bytes, a name without a usable letter becomes `image`, a long one is cut', async () => {
    await withDir(async ({ root, dir }) => {
      await seedBoard(dir, 'alpha', base());
      for (const [name, bytes] of [['photo.png', JPEG], ['...', WEBP], [`${'x'.repeat(150)}.gif`, gif(8, 8, [RED])]]) {
        assert.equal((await add(dir, '--file', await source(root, name, bytes))).code, 0, name);
      }
      assert.deepEqual(await names(dir), ['image.webp', 'photo.jpg', `${'x'.repeat(90)}.gif`]);
    });
  });

  test('the same bytes are reused and count as changed, other bytes get a suffix, in the folder or in `files`', async () => {
    await withDir(async ({ root, dir }) => {
      const files = { 'shot-2.png': fileEntry('shot-2.png', 'image/png', blue) };
      const file = await seedBoard(dir, 'alpha', { ...base(), files });
      const kept = await put(dir, 'shot.png', blue);
      const old = (await stat(kept)).mtimeMs;
      const shot = await source(root, 'shot.png', red);
      const ids = async () => (await readJson(file)).elements.filter(({ type }) => type === 'image').map(({ fileId }) => fileId);
      assert.equal((await add(dir, '--file', shot)).code, 0);
      assert.deepEqual(await ids(), ['shot-3.png']);
      assert.equal((await add(dir, '--file', shot)).code, 0);
      assert.deepEqual(await ids(), ['shot-3.png', 'shot-3.png']);
      assert.equal((await stat(kept)).mtimeMs, old, 'the one with other bytes is not touched');
      await writeFile(shot, blue);
      assert.equal((await add(dir, '--file', shot)).code, 0);
      assert.deepEqual(await ids(), ['shot-3.png', 'shot-3.png', 'shot.png']);
      assert.ok(Date.now() - (await stat(kept)).mtimeMs < 60_000);
      assert.deepEqual(await names(dir), ['shot-3.png', 'shot.png']);
      assert.deepEqual(await readFile(kept), blue);
      assert.deepEqual((await readJson(file)).files, files);
    });
  });

  test('without a size the longest side is brought down to 600; with one side the ratio is kept, as the browser shows it', async () => {
    await withDir(async ({ root, dir }) => {
      const file = await seedBoard(dir, 'alpha', base());
      const wide = await source(root, 'wide.png', png(1200, 300, RED));
      const small = await source(root, 'small.png', red);
      const turned = await source(root, 'turned.jpg', turnedJpeg(JPEG, 6));
      const cases = [
        [wide, [], 600, 150], [small, [], 40, 30], [turned, [], 32, 48],
        [wide, ['--width', '800'], 800, 200], [small, ['--height', '60'], 80, 60], [turned, ['--width', '64'], 64, 96],
        [small, ['--width', '10', '--height', '99'], 10, 99],
      ];
      for (const [n, [from, options, width, height]] of cases.entries()) {
        const result = await add(dir, '--file', from, '--id', `i${n}`, ...options);
        assert.equal(result.code, 0, result.output);
        const added = findEl((await readJson(file)).elements, `i${n}`);
        assert.deepEqual([added.width, added.height], [width, height], `${path.basename(from)} ${options}`);
      }
    });
  });

  test('a refusal writes nothing: another type, above 4 MiB, cut, missing, not a file, an id that exists, a folder that is a link', async () => {
    await withDir(async ({ root, dir }) => {
      const file = await seedBoard(dir, 'alpha', base());
      const before = await readText(file);
      const good = await source(root, 'good.png', red);
      const refused = [
        [await source(root, 'a.svg', SVG), /not a PNG, JPEG, WebP or GIF picture/],
        [await source(root, 'a.png', 'hello'), /not a PNG, JPEG, WebP or GIF picture/],
        [await source(root, 'large.png', pngOfSize(4 * MIB + 1)), /larger than 4 MiB/],
        [await source(root, 'cut.png', red.subarray(0, 60)), /it is cut/],
        [path.join(root, 'missing.png'), /ENOENT/],
        [dir, /not a regular file/],
      ];
      for (const [from, reason] of refused) {
        const result = await add(dir, '--file', from);
        assert.equal(result.code, 1, from);
        assert.match(result.stderr, reason);
      }
      assert.equal((await add(dir, '--file', good, '--id', 'box-api')).code, 1);
      assert.equal((await runCli(['add', 'nowhere', '--dir', dir, 'image', '--file', good])).code, 1);
      assert.deepEqual(await readdir(dir), ['alpha.excalidraw']);
      await mkdir(path.join(root, 'elsewhere'));
      await symlink(path.join(root, 'elsewhere'), path.join(dir, 'alpha.images'));
      const linked = await add(dir, '--file', good);
      assert.equal(linked.code, 1);
      assert.match(linked.stderr, /symbolic link/);
      assert.deepEqual(await readdir(path.join(root, 'elsewhere')), []);
      assert.equal(await readText(file), before);
    });
  });

  test('a picture of exactly 4 MiB is added; a wrong use exits 2', async () => {
    await withDir(async ({ root, dir }) => {
      await seedBoard(dir, 'alpha', base());
      assert.equal((await add(dir, '--file', await source(root, 'full.png', pngOfSize(4 * MIB)))).code, 0);
      const good = await source(root, 'good.png', red);
      for (const options of [[], ['--file', ''], ['--file', good, '--label', 'x'], ['--file', good, '--width', '0'], ['--file', good, '--height', 'x']]) {
        assert.equal((await add(dir, ...options)).code, 2, options.join(' '));
      }
      assert.equal((await runCli(['add', 'alpha', '--dir', dir, 'rect', '--file', good])).code, 2);
      assert.deepEqual(await names(dir), ['full.png']);
    });
  });
});

describe('D9 lint', () => {
  const rules = async (file) => {
    const { stdout } = await runCli(['lint', file]);
    return stdout.split('\n').filter((line) => / image\//.test(line)).map((line) => line.slice(file.length + 2));
  };

  test('names each image without a picture, each unusable one, each unused file and each picture that is not shown', async () => {
    await withDir(async ({ root, dir }) => {
      const files = {
        inner: fileEntry('inner', 'image/png', red),
        svg: { id: 'svg', mimeType: 'image/svg+xml', dataURL: dataUrl('image/svg+xml', Buffer.from(SVG)) },
        'link.png': fileEntry('link.png', 'image/png', red),
        spare: fileEntry('spare', 'image/png', red.subarray(0, 60)),
      };
      const ids = ['good.png', 'inner', 'svg', 'missing.png', 'odd id', null, '', 'link.png', 'large.png', 'wrong.png', 'cut.png', 'text.png', 'folder.png'];
      const elements = ids.map((fileId, n) => image(`i${n}`, n, fileId));
      elements.push(image('gone', 13, 'deleted.png', { isDeleted: true }));
      const file = await seedBoard(dir, 'alpha', { elements, files });
      await put(dir, 'good.png', red);
      await put(dir, 'large.png', pngOfSize(4 * MIB + 1));
      await put(dir, 'wrong.png', JPEG);
      await put(dir, 'cut.png', red.subarray(0, red.length - 14));
      await put(dir, 'text.png', 'hello');
      await put(dir, 'deleted.png', red);
      await put(dir, 'Notes.txt', 'hello');
      await put(dir, '.hidden.tmp', 'x');
      await mkdir(path.join(dir, 'alpha.images', 'folder.png'));
      await writeFile(path.join(root, 'outside.png'), red);
      await symlink(path.join(root, 'outside.png'), path.join(dir, 'alpha.images', 'link.png'));
      const before = await readText(file);
      assert.deepEqual(await rules(file), [
        'error image/missing [i3] no picture "missing.png" in alpha.images or in the drawing',
        'error image/missing [i4] no picture "odd id" in alpha.images or in the drawing (this fileId is not a picture name)',
        'error image/missing [i5] the image has no fileId',
        'error image/missing [i6] the image has no fileId',
        'error image/unusable [i7] "link.png" in alpha.images: symbolic link',
        'error image/unusable [i8] "large.png" in alpha.images: larger than 4 MiB',
        'error image/unusable [i9] "wrong.png" in alpha.images: its bytes are image/jpeg, which its extension does not say',
        'error image/unusable [i10] "cut.png" in alpha.images: it is cut: the end of the picture is missing',
        'error image/unusable [i11] "text.png" in alpha.images: it is not a PNG, JPEG, WebP or GIF picture',
        'error image/unusable [i12] "folder.png" in alpha.images: not a regular file',
        'warn image/not-shown [i2] the page does not show the embedded picture "svg": it is not a PNG, JPEG, WebP or GIF picture',
        'warn image/not-shown the page does not show the embedded picture "spare": it is cut: the end of the picture is missing',
        'warn image/unused no live element uses "Notes.txt" in alpha.images',
        'warn image/unused no live element uses "deleted.png" in alpha.images',
      ]);
      assert.equal(await readText(file), before);
      assert.equal((await runCli(['lint', file, '--check'])).code, 1);
    });
  });

  test('a folder that is a link makes its pictures unusable, never read; warnings alone pass --check', async () => {
    await withDir(async ({ root, dir }) => {
      const file = await seedBoard(dir, 'alpha', { elements: [image('shot', 0, 'shot.png')] });
      await mkdir(path.join(root, 'elsewhere'));
      await writeFile(path.join(root, 'elsewhere', 'shot.png'), red);
      await symlink(path.join(root, 'elsewhere'), path.join(dir, 'alpha.images'));
      assert.deepEqual(await rules(file), ['error image/unusable [shot] "shot.png" in alpha.images: the folder is a symbolic link']);
      const other = await seedBoard(dir, 'beta', base());
      await put(dir, 'spare.png', red, { slug: 'beta' });
      const result = await runCli(['lint', other, '--check']);
      assert.equal(result.code, 0);
      assert.match(result.stdout, /warn image\/unused no live element uses "spare\.png"/);
    });
  });

  test('scene/files-present says what is true: the page shows the pictures of the drawing', async () => {
    await withDir(async ({ dir }) => {
      const file = await seedBoard(dir, 'alpha', { elements: [image('in', 0, 'in')], files: { in: fileEntry('in', 'image/png', red) } });
      const { stdout } = await runCli(['lint', file]);
      assert.match(stdout, /warn scene\/files-present the scene embeds files, which make it heavy: the page shows the PNG, JPEG, WebP and GIF pictures among them, and the server never rewrites them\n/);
      assert.doesNotMatch(stdout, / image\//);
    });
  });
});

describe('D10 prune', () => {
  const prune = (dir, ...rest) => runCli(['prune', 'alpha', '--dir', dir, ...rest]);

  test('removes and names the old files that no live element uses, keeps the others and says so', async () => {
    await withDir(async ({ root, dir }) => {
      const elements = [image('live', 0, 'used.png'), image('gone', 1, 'deleted.png', { isDeleted: true }), rect('box', { index: idx(2), fileId: 'odd-use.png' })];
      const file = await seedBoard(dir, 'alpha', { elements });
      const before = await readText(file);
      for (const name of ['used.png', 'odd-use.png', 'deleted.png', 'unused.jpeg']) await put(dir, name, red);
      await put(dir, 'recent.png', red, { minutesAgo: 9.8 });
      await put(dir, 'older.png', red, { minutesAgo: 10.2 });
      await put(dir, 'Notes.txt', 'hello');
      await put(dir, 'UPPER.PNG', red);
      await mkdir(path.join(dir, 'alpha.images', 'folder.png'));
      const outside = path.join(root, 'outside.png');
      await writeFile(outside, red);
      await symlink(outside, path.join(dir, 'alpha.images', 'link.png'));
      const all = await names(dir);

      const said = (verb) => [
        '"alpha.images/Notes.txt": left alone (not a picture name)',
        '"alpha.images/UPPER.PNG": left alone (not a picture name)',
        `alpha.images/deleted.png: ${verb}`,
        '"alpha.images/folder.png": left alone (not a regular file)',
        '"alpha.images/link.png": left alone (not a regular file)',
        `alpha.images/older.png: ${verb}`,
        'alpha.images/recent.png: kept (changed in the last 10 minutes)',
        `alpha.images/unused.jpeg: ${verb}`,
        `pairsketch: 3 image file(s) ${verb} from alpha`, '',
      ];
      const dry = await prune(dir, '--dry-run');
      assert.equal(dry.code, 0, dry.output);
      assert.deepEqual(dry.stdout.split('\n'), said('would be removed'));
      assert.deepEqual(await names(dir), all);

      const real = await prune(dir);
      assert.equal(real.code, 0, real.output);
      assert.deepEqual(real.stdout.split('\n'), said('removed'));
      assert.deepEqual(await names(dir), all.filter((name) => !['deleted.png', 'older.png', 'unused.jpeg'].includes(name)));
      assert.ok((await lstat(path.join(dir, 'alpha.images', 'link.png'))).isSymbolicLink());
      assert.deepEqual(await readFile(outside), red);
      assert.equal(await readText(file), before);
      assert.match((await prune(dir)).stdout, /pairsketch: 0 image file\(s\) removed from alpha\n$/);
    });
  });

  test('removes nothing, exit 1, when the board cannot tell what it uses, or the folder is a link', async () => {
    const duplicate = [rect('same', { index: idx(0) }), image('same', 1, 'unused.png')];
    const refused = {
      'not a scene': '{ "type": "excalid',
      'an invalid element': JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ type: 'image', fileId: 'unused.png' }], appState: {}, files: {} }),
      'a duplicate id': JSON.stringify({ type: 'excalidraw', version: 2, elements: duplicate, appState: {}, files: {} }),
    };
    for (const [what, text] of Object.entries(refused)) {
      await withDir(async ({ dir }) => {
        await seedBoard(dir, 'alpha', text);
        await put(dir, 'unused.png', red);
        const result = await prune(dir);
        assert.equal(result.code, 1, what);
        assert.match(result.stderr, /nothing removed\n$/);
        assert.deepEqual(await names(dir), ['unused.png'], what);
      });
    }
    await withDir(async ({ root, dir }) => {
      await put(dir, 'unused.png', red);
      assert.equal((await prune(dir)).code, 1, 'no board');
      assert.deepEqual(await names(dir), ['unused.png']);
      await seedBoard(dir, 'beta', base());
      await symlink(path.join(dir, 'alpha.images'), path.join(dir, 'beta.images'));
      const linked = await runCli(['prune', 'beta', '--dir', dir]);
      assert.equal(linked.code, 1);
      assert.match(linked.stderr, /symbolic link; nothing removed/);
      assert.deepEqual(await names(dir), ['unused.png']);
      assert.equal((await runCli(['prune', 'beta', '--dir', path.join(root, 'nowhere')])).code, 1);
    });
  });

  test('a board without a folder has nothing to prune; a wrong use exits 2; a file that resists exits 1', async () => {
    await withDir(async ({ dir }) => {
      await seedBoard(dir, 'alpha', base());
      const none = await prune(dir);
      assert.deepEqual([none.code, none.stdout], [0, 'pairsketch: 0 image file(s) removed from alpha\n']);
      assert.deepEqual(await readdir(dir), ['alpha.excalidraw']);
      for (const args of [['prune'], ['prune', 'alpha'], ['prune', '../x', '--dir', dir], ['prune', 'a', 'b', '--dir', dir], ['prune', 'alpha', '--dir', dir, '--force']]) {
        assert.equal((await runCli(args)).code, 2, args.join(' '));
      }
      if (process.getuid?.() !== 0) {
        await put(dir, 'unused.png', red);
        await chmod(path.join(dir, 'alpha.images'), 0o500);
        const result = await prune(dir);
        await chmod(path.join(dir, 'alpha.images'), 0o700);
        assert.equal(result.code, 1);
        assert.match(result.stderr, /cannot remove alpha\.images\/unused\.png \(EACCES\)/);
        assert.match(result.stdout, /0 image file\(s\) removed/);
      }
    });
  });
});

describe('D7 export --full', () => {
  const full = (file, ...rest) => runCli(['export', '--full', file, ...rest]);
  const svg = { id: 'svg', mimeType: 'image/svg+xml', dataURL: dataUrl('image/svg+xml', Buffer.from(SVG)), created: 5, extra: true };

  test('the drawing with each used picture in the form of Excalidraw, nothing else changed, twice the same bytes', async () => {
    await withDir(async ({ root, dir }) => {
      const inner = fileEntry('inner', 'image/png', blue);
      const scene = {
        elements: [
          image('a', 0, 'z.jpg', { customData: { keep: 1 } }), image('b', 1, 'inner'), image('c', 2, 'svg'), image('d', 3, 'a.png'), image('e', 4, 'z.jpg', { version: undefined }),
          image('gone', 5, 'missing.png', { isDeleted: true }),
        ],
        // What a reader mends, a wrong revision and an element without a version, is copied as it is.
        appState: { name: 'Base', pairsketchRevision: 'odd', unknown: { kept: true } },
        files: { inner, svg },
      };
      const file = await seedBoard(dir, 'alpha', scene);
      const before = await readText(file);
      await put(dir, 'a.png', red);
      await put(dir, 'z.jpg', JPEG);
      await put(dir, 'unused.png', blue);
      const result = await full(file);
      assert.equal(result.code, 0, result.output);
      assert.equal(result.stderr, '');
      const copy = JSON.parse(result.stdout);
      assert.deepEqual(copy.elements, clone(scene.elements));
      assert.deepEqual(copy.appState, scene.appState);
      assert.deepEqual(copy.files, {
        inner,
        svg,
        'z.jpg': { mimeType: 'image/jpeg', id: 'z.jpg', dataURL: dataUrl('image/jpeg', JPEG), created: 0 },
        'a.png': { mimeType: 'image/png', id: 'a.png', dataURL: dataUrl('image/png', red), created: 0 },
      });
      assert.equal(copy.type, 'excalidraw');
      const out = path.join(root, 'copy.excalidraw');
      const written = await full(file, '--out', out);
      assert.deepEqual([written.code, written.stdout], [0, '']);
      assert.equal(await readText(out), result.stdout);
      assert.equal(await readText(file), before);

      // Alone in another directory, the copy has all its images.
      const lint = await runCli(['lint', out, '--check']);
      assert.equal(lint.code, 0, lint.output);
      assert.doesNotMatch(lint.stdout, /image\/(missing|unusable)/);
    });
  });

  test('names each image without a usable picture, exit 1, nothing written', async () => {
    await withDir(async ({ root, dir }) => {
      const elements = ['ok.png', 'missing.png', 'cut.png', null, 'both.png'].map((fileId, n) => image(`i${n}`, n, fileId));
      const file = await seedBoard(dir, 'alpha', { elements, files: { 'both.png': fileEntry('both.png', 'image/png', blue) } });
      await put(dir, 'ok.png', red);
      await put(dir, 'cut.png', red.subarray(0, 60));
      await put(dir, 'both.png', red);
      const out = path.join(root, 'copy.excalidraw');
      const result = await full(file, '--out', out);
      assert.equal(result.code, 1);
      assert.equal(result.stdout, '');
      assert.deepEqual(result.stderr.split('\n'), [
        'pairsketch: export: image "i1": "missing.png": no picture, in the folder or in the drawing',
        'pairsketch: export: image "i2": "cut.png": it is cut: the end of the picture is missing',
        'pairsketch: export: image "i3": no fileId: no picture, in the folder or in the drawing',
        'pairsketch: export: image "i4": "both.png": the folder and the drawing hold two different pictures under this name',
        'pairsketch: export: nothing written', '',
      ]);
      assert.deepEqual(await readdir(root), ['boards']);
    });
  });

  test('refuses a board with invalid elements or duplicate ids, and one that cannot be read', async () => {
    const wrap = (elements) => JSON.stringify({ type: 'excalidraw', version: 2, elements, appState: {}, files: {} });
    for (const text of [wrap([rect('a'), { type: 'rectangle' }]), wrap([rect('a'), rect('a')]), '{ "type"']) {
      await withDir(async ({ root, dir }) => {
        const file = await seedBoard(dir, 'alpha', text);
        const result = await full(file, '--out', path.join(root, 'copy.excalidraw'));
        assert.equal(result.code, 1, text);
        assert.notEqual(result.stderr, '');
        assert.deepEqual(await readdir(root), ['boards']);
      });
    }
  });

  test('--out cannot be the source, by any path; a wrong use exits 2; a write that fails exits 1', async () => {
    await withDir(async ({ root, dir }) => {
      const file = await seedBoard(dir, 'alpha', base());
      const before = await readText(file);
      await symlink(file, path.join(root, 'link.excalidraw'));
      for (const out of [file, path.join(dir, '.', '..', 'boards', 'alpha.excalidraw'), path.join(root, 'link.excalidraw')]) {
        assert.equal((await full(file, '--out', out)).code, 2, out);
      }
      assert.equal(await readText(file), before);
      assert.equal((await runCli(['export', '--full'])).code, 2);
      assert.equal((await full(file, file)).code, 2);
      assert.equal((await full(file, '--colour')).code, 2);
      assert.equal((await full(path.join(dir, 'nowhere.excalidraw'))).code, 1);
      assert.equal((await full(file, '--out', path.join(root, 'nowhere', 'copy.excalidraw'))).code, 1);
    });
  });

  test('a copy above 32 MiB is written all the same, with a warning; one below has none', async () => {
    await withDir(async ({ root, dir }) => {
      const count = 7;
      const elements = Array.from({ length: count }, (_, n) => image(`i${n}`, n, `p${n}.png`));
      const file = await seedBoard(dir, 'alpha', { elements });
      const bytes = pngOfSize(4 * MIB, GREEN);
      for (let n = 0; n < count; n += 1) await put(dir, `p${n}.png`, bytes);
      const out = path.join(root, 'copy.excalidraw');
      const result = await full(file, '--out', out);
      assert.equal(result.code, 0, result.output);
      assert.equal(result.stderr, 'pairsketch: export: WARN the copy is larger than 32 MiB: pairsketch cannot open it\n');
      assert.ok((await stat(out)).size > 32 * MIB);
      assert.equal(Object.keys((await readJson(out)).files).length, count);
      const smaller = await seedBoard(dir, 'beta', { elements: elements.slice(0, 2) });
      await put(dir, 'p0.png', bytes, { slug: 'beta' });
      await put(dir, 'p1.png', noisePng(20, 20), { slug: 'beta' });
      assert.equal((await full(smaller, '--out', path.join(root, 'beta.excalidraw'))).stderr, '');
    });
  });
});
