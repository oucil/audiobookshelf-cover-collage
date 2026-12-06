/* Copyright (C) 2026 Kevin Farley. SPDX-License-Identifier: AGPL-3.0-or-later */
// Capture the report's laid-out images, solid fills and text runs in paint order.
// Positions come from the live HTML, including wraps and responsive chart columns.
function snapshot(report) {
  const origin = report.getBoundingClientRect();
  const items = [];
  function add(rect, draw) {
    if (rect.width && rect.height) items.push({
      x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, height: rect.height, draw
    });
  }
  const walker = document.createTreeWalker(report, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let current;
  while ((current = walker.nextNode())) {
    if (current.nodeType === Node.ELEMENT_NODE) {
      const rect = current.getBoundingClientRect();
      const style = getComputedStyle(current);
      const fill = style.backgroundColor;
      if (fill !== 'rgba(0, 0, 0, 0)' && fill !== 'transparent') {
        add(rect, (ctx, box) => { ctx.fillStyle = fill; ctx.fillRect(box.x, box.y, box.width, box.height); });
      }
      if (current instanceof HTMLImageElement) {
        const image = current, contain = style.objectFit === 'contain';
        add(rect, (ctx, box) => {
          const sx = box.width / image.naturalWidth, sy = box.height / image.naturalHeight;
          const scale = contain ? Math.min(sx, sy) : Math.max(sx, sy);
          const w = scale * image.naturalWidth, h = scale * image.naturalHeight;
          ctx.save();
          ctx.beginPath();
          ctx.rect(box.x, box.y, box.width, box.height);
          ctx.clip();
          ctx.drawImage(image, box.x + (box.width - w) / 2, box.y + (box.height - h) / 2, w, h);
          ctx.restore();
        });
      }
    } else if (current.textContent.trim()) {
      const style = getComputedStyle(current.parentElement);
      const font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');
      const color = style.color;
      const clip = current.parentElement.closest('.tile')?.getBoundingClientRect();
      const range = document.createRange();
      const text = current.textContent;
      function run(start, end) {
        range.setStart(current, start);
        range.setEnd(current, end);
        const rects = range.getClientRects();
        if (rects.length > 1 && end - start > 1) {
          let split = start + Math.floor((end - start) / 2);
          const space = text.lastIndexOf(' ', split);
          if (space >= start && space + 1 < end) split = space + 1;
          run(start, split);
          run(split, end);
          return;
        }
        const value = text.slice(start, end);
        if (!value.trim() || !rects.length) return;
        add(rects[0], (ctx, box) => {
          ctx.font = font;
          ctx.fillStyle = color;
          const metrics = ctx.measureText(value);
          const ascent = metrics.fontBoundingBoxAscent ?? metrics.actualBoundingBoxAscent;
          const descent = metrics.fontBoundingBoxDescent ?? metrics.actualBoundingBoxDescent;
          if (clip) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(clip.x - origin.x, clip.y - origin.y, clip.width, clip.height);
            ctx.clip();
          }
          ctx.fillText(value, box.x, box.y + (box.height + ascent - descent) / 2);
          if (clip) ctx.restore();
        });
      }
      run(0, text.length);
    }
  }
  return { items, width: origin.width, height: origin.height };
}

export async function captureReport(report, requestedWidth, auto, signal) {
  await document.fonts.ready;
  signal.throwIfAborted();
  const layout = snapshot(report);
  const pageBackground = getComputedStyle(report.ownerDocument.documentElement).backgroundColor;
  const aspect = layout.height / layout.width;
  const width = auto ? Math.max(1, Math.min(requestedWidth, Math.floor(Math.sqrt(16000000 / aspect)), Math.floor(16384 / aspect))) : requestedWidth;
  const scale = width / layout.width;
  const height = Math.max(1, Math.floor(layout.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  function band(top, h) {
    signal.throwIfAborted();
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = pageBackground;
    ctx.fillRect(0, 0, width, h);
    ctx.setTransform(scale, 0, 0, scale, 0, -top);
    for (const box of layout.items) {
      if (box.y * scale < top + h && (box.y + box.height) * scale > top) box.draw(ctx, box);
    }
    return ctx;
  }
  try {
    if (width * height <= 16000000 && height <= 16384) {
      band(0, height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('The browser could not encode this image.');
      return blob;
    }
    const { encodePngStrips } = await import('./png.js');
    function* strips() {
      const step = Math.min(1024, Math.max(1, Math.floor(4000000 / width)));
      for (let top = 0; top < height; top += step) yield band(top, Math.min(step, height - top));
    }
    return await encodePngStrips(width, height, strips(), signal);
  } finally {
    canvas.width = canvas.height = 0;
  }
}
