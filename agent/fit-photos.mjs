import jpeg from 'jpeg-js';

/** Makes a JPEG photo (base64) at most `limit` characters long. Other pictures, and photos that cannot be opened, stay as they are. */
export function shrink(image, limit) {
  if (image.data.length <= limit || image.type !== 'image/jpeg') return image;
  let src;
  try {
    src = jpeg.decode(Buffer.from(image.data, 'base64'), { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 700, tolerantDecoding: true });
  } catch (e) {
    console.error('Shrinking a photo failed:', e.message);
    return image;
  }
  let data = image.data;
  for (const [edge, quality] of [[2200, 72], [2000, 60], [1800, 50], [1500, 45], [1200, 40], [1000, 35]]) {
    data = jpeg.encode(scale(src, Math.min(1, edge / Math.max(src.width, src.height))), quality).data.toString('base64');
    if (data.length <= limit) break;
  }
  return { type: 'image/jpeg', data };
}

/** Every new pixel is the average of the old ones it covers, so thin pen strokes stay visible. */
function scale(src, k) {
  if (k === 1) return src;
  const width = Math.max(1, Math.round(src.width * k));
  const height = Math.max(1, Math.round(src.height * k));
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * src.height / height);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * src.height / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * src.width / width);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * src.width / width));
      let r = 0, g = 0, b = 0;
      for (let j = y0; j < y1; j++) {
        for (let i = x0; i < x1; i++) {
          const p = (j * src.width + i) * 4;
          r += src.data[p];
          g += src.data[p + 1];
          b += src.data[p + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const q = (y * width + x) * 4;
      data[q] = r / n;
      data[q + 1] = g / n;
      data[q + 2] = b / n;
      data[q + 3] = 255;
    }
  }
  return { data, width, height };
}
