// E9: no images in v0.1 (ADR-015 section 7, H10). No image tool, paste and drop
// are blocked, `files` on disk survive human writes untouched, and the server
// never sends `files` to the browser.

import {
  BoardFile,
  drawRectangle,
  expect,
  expectElementCount,
  imageElement,
  imageFile,
  openBoard,
  PNG_BASE64,
  rectangle,
  test,
  waitFor,
} from './helpers';

/** True when `key` appears as an object key anywhere in the JSON value. */
function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([name, inner]) => name === key || hasKey(inner, key));
  }
  return false;
}

test('E9 no image in v0.1: no tool, paste and drop blocked, files kept on disk, never sent to the browser', async ({
  page,
  dir,
  launch,
}) => {
  const board = new BoardFile(dir, 'board-images');
  const files = { 'file-pixel': imageFile('file-pixel') };
  const image = imageElement('image-pixel', 0, 300, 80, 'file-pixel');
  board.seed([image, rectangle('box-api', 1, 60, 80)], files);
  const server = await launch();

  const received: string[] = [];
  page.on('websocket', (socket) => {
    socket.on('framereceived', ({ payload }) => received.push(String(payload)));
  });

  const root = await openBoard(page, server, 'board-images');
  await expectElementCount(root, 2);
  const loaded = board.fingerprint();

  // The toolbar is there, without any image tool.
  await expect(page.getByTestId('toolbar-rectangle'), 'the toolbar must be present').toHaveCount(1);
  await expect(page.getByTestId('toolbar-image'), 'there must be no image tool').toHaveCount(0);

  // Paste a PNG, then drop a PNG file: nothing may be added.
  await page.evaluate((data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    const canvas = document.querySelector('canvas.interactive') as HTMLElement;
    canvas.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, PNG_BASE64);
  await page.evaluate((data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    const canvas = document.querySelector('canvas.interactive') as HTMLElement;
    const { left, top } = canvas.getBoundingClientRect();
    const position = { clientX: left + 500, clientY: top + 400, dataTransfer: transfer, bubbles: true, cancelable: true };
    canvas.dispatchEvent(new DragEvent('dragover', position));
    canvas.dispatchEvent(new DragEvent('drop', position));
  }, PNG_BASE64);
  await page.waitForTimeout(1_500);
  await expectElementCount(root, 2, 2_000);
  expect(board.fingerprint(), 'pasting or dropping an image must not touch the file').toEqual(loaded);

  // A human edit elsewhere: files and the image element survive the write.
  await drawRectangle(page, [600, 400], [720, 480]);
  await waitFor('the human rectangle reaches the file', () => board.load().elements.length === 3);
  const written = board.load();
  expect(written.files, 'files on disk must be kept exactly').toEqual(files);
  const kept = written.elements.find((element) => element.id === 'image-pixel');
  expect(kept, 'the image element must stay in the file').toBeDefined();
  for (const key of ['type', 'fileId', 'x', 'y', 'width', 'height', 'status', 'isDeleted']) {
    expect(kept?.[key], `image element field ${key}`).toEqual(image[key]);
  }

  // The server never sends `files` over the WebSocket.
  const frames = received.flatMap((payload) => {
    try {
      return [JSON.parse(payload)];
    } catch {
      return [];
    }
  });
  expect(
    frames.some((frame) => frame?.type === 'scene'),
    'the page must have received at least one scene frame',
  ).toBe(true);
  expect(
    frames.filter((frame) => hasKey(frame, 'files')),
    'no received frame may carry a files key',
  ).toEqual([]);
});
