// Independently implemented overlapping tiles. Keep half of the overlap on
// either side of each seam. RGB floats use the models' NCHW layout in [0,1].
export function tiles(width, height, size = 256, overlap = 80) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || size <= overlap || overlap % 2) throw new Error('Invalid tile dimensions.');
  const result = [], step = size - overlap;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
    const w = Math.min(size, width - x), h = Math.min(size, height - y);
    const left = x ? overlap / 2 : 0, top = y ? overlap / 2 : 0;
    const right = x + w < width ? overlap / 2 : 0, bottom = y + h < height ? overlap / 2 : 0;
    if (w > left + right && h > top + bottom) result.push({ x, y, w, h, left, top, right, bottom });
    if (x + w === width) break;
    }
    if (y + Math.min(size, height - y) === height) break;
  }
  return result;
}
export function tensorInput(pixels, width, height, tile, even) {
  const w = tile.w + (even ? tile.w % 2 : 0), h = tile.h + (even ? tile.h % 2 : 0);
  const plane = w * h, data = new Float32Array(plane * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const source = (Math.min(tile.y + y, height - 1) * width + Math.min(tile.x + x, width - 1)) * 3;
    const pixel = y * w + x;
    for (let channel = 0; channel < 3; channel++) data[channel * plane + pixel] = pixels[source + channel] / 255;
  }
  return { data, w, h };
}
export function stitch(output, outputWidth, prediction, inputW, inputH, tile, scale) {
  const width = inputW * scale, height = inputH * scale, plane = width * height;
  if (prediction.length !== plane * 3) throw new Error('AI returned unexpected image dimensions.');
  for (let y = tile.top * scale; y < (tile.h - tile.bottom) * scale; y++) for (let x = tile.left * scale; x < (tile.w - tile.right) * scale; x++) {
    const target = ((tile.y * scale + y) * outputWidth + tile.x * scale + x) * 3;
    for (let channel = 0; channel < 3; channel++) {
      const value = prediction[channel * plane + y * width + x];
      if (!Number.isFinite(value)) throw new Error('AI produced invalid pixels. The original has been kept.');
      output[target + channel] = Math.round(Math.min(1, Math.max(0, value)) * 255);
    }
  }
}
