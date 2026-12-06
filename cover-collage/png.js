/* Copyright (C) 2026 Kevin Farley. SPDX-License-Identifier: AGPL-3.0-or-later */
// PNG chunks carry a CRC-32 over their type and payload.
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

function chunk(type, bytes) {
  const output = new Uint8Array(12 + bytes.length);
  const view = new DataView(output.buffer);
  view.setUint32(0, bytes.length);
  output.set(new TextEncoder().encode(type), 4);
  output.set(bytes, 8);
  let crc = 0xffffffff;
  for (const byte of output.subarray(4, output.length - 4)) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  view.setUint32(output.length - 4, ~crc);
  return output;
}

export async function encodePngStrips(width, height, strips, signal) {
  if (!window.CompressionStream) throw new Error('The browser needs compression streams to export a large PNG. Update your browser or choose Automatic.');
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6], 8); // 8-bit RGBA, no interlacing.
  const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk('IHDR', header)];
  const compression = new CompressionStream('deflate');
  const writer = compression.writable.getWriter();
  const collect = compression.readable.pipeTo(new WritableStream({
    write(bytes) { parts.push(chunk('IDAT', bytes)); }
  }), { signal });
  async function writeRows() {
    try {
      for await (const ctx of strips) {
        const stride = 4 * width;
        for (let y = 0; y < ctx.canvas.height; y += 32) {
          signal.throwIfAborted();
          const count = Math.min(32, ctx.canvas.height - y);
          const pixels = ctx.getImageData(0, y, width, count).data;
          // Every scanline starts with one zero byte for PNG filter type None.
          const rows = new Uint8Array((stride + 1) * count);
          for (let i = 0; i < count; i++) {
            rows.set(pixels.subarray(i * stride, (i + 1) * stride), i * (stride + 1) + 1);
          }
          await writer.write(rows);
        }
      }
      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => {});
      throw error;
    }
  }
  await Promise.all([writeRows(), collect]);
  parts.push(chunk('IEND', new Uint8Array()));
  return new Blob(parts, { type: 'image/png' });
}
