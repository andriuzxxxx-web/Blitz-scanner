import type { ProcessingMode } from "./types";

interface ProcessJob {
  id: number;
  blob: Blob;
  mode: ProcessingMode;
  rotation: number;
}

function findDocumentBounds(image: OffscreenCanvas) {
  const scale = Math.min(1, 720 / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const sample = new OffscreenCanvas(width, height);
  const sampleContext = sample.getContext("2d", { willReadFrequently: true });
  if (!sampleContext) throw new Error("Nepavyko paruošti dokumento aptikimui.");
  sampleContext.drawImage(image, 0, 0, width, height);

  const imageData = sampleContext.getImageData(0, 0, width, height);
  const { data } = imageData;
  const horizontal = new Uint16Array(height);
  const vertical = new Uint16Array(width);
  const luminance = (x: number, y: number) => {
    const offset = (y * width + x) * 4;
    return data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114;
  };
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (Math.abs(luminance(x, y + 1) - luminance(x, y - 1)) > 52) horizontal[y] += 1;
      if (Math.abs(luminance(x + 1, y) - luminance(x - 1, y)) > 52) vertical[x] += 1;
    }
  }
  const strongest = (values: Uint16Array, start: number, end: number, minimum: number) => {
    let bestIndex = -1;
    let bestValue = minimum;
    for (let index = start; index < end; index += 1) {
      if (values[index] > bestValue) {
        bestValue = values[index];
        bestIndex = index;
      }
    }
    return bestIndex;
  };
  const top = strongest(horizontal, 1, Math.floor(height * 0.46), width * 0.32);
  const bottom = strongest(horizontal, Math.floor(height * 0.54), height - 1, width * 0.32);
  const left = strongest(vertical, 1, Math.floor(width * 0.46), height * 0.32);
  const right = strongest(vertical, Math.floor(width * 0.54), width - 1, height * 0.32);
  if (top < 0 || bottom < 0 || left < 0 || right < 0) return null;
  if (bottom - top < height * 0.24 || right - left < width * 0.24) return null;
  const paddingX = Math.round(width * 0.008);
  const paddingY = Math.round(height * 0.008);
  return {
    x: Math.max(0, Math.round((left - paddingX) / scale)),
    y: Math.max(0, Math.round((top - paddingY) / scale)),
    width: Math.min(image.width, Math.round((right + paddingX) / scale)) - Math.max(0, Math.round((left - paddingX) / scale)),
    height: Math.min(image.height, Math.round((bottom + paddingY) / scale)) - Math.max(0, Math.round((top - paddingY) / scale)),
  };
}

function enhance(canvas: OffscreenCanvas, mode: ProcessingMode) {
  if (mode === "original") return;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Nepavyko pagerinti vaizdo.");
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const pixels = image.data;
  if (mode === "color") {
    for (let i = 0; i < pixels.length; i += 4) {
      for (let channel = 0; channel < 3; channel += 1) {
        pixels[i + channel] = Math.max(0, Math.min(255, (pixels[i + channel] - 128) * 1.08 + 132));
      }
    }
  } else {
    for (let i = 0; i < pixels.length; i += 4) {
      const gray = pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114;
      const enhanced = Math.max(0, Math.min(255, (gray - 118) * 1.14 + 132));
      pixels[i] = enhanced;
      pixels[i + 1] = enhanced;
      pixels[i + 2] = enhanced;
    }
  }
  context.putImageData(image, 0, 0);
}

async function makeThumbnail(blob: Blob): Promise<Blob> {
  const image = await createImageBitmap(blob);
  const scale = Math.min(1, 480 / Math.max(image.width, image.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const context = canvas.getContext("2d");
  if (!context) {
    image.close();
    throw new Error("Nepavyko paruošti puslapio miniatiūros.");
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.78 });
}

async function processPage(blob: Blob, mode: ProcessingMode, rotation: number) {
  if (mode === "original" && rotation % 360 === 0) {
    return { processed: blob, thumbnail: await makeThumbnail(blob) };
  }
  const image = await createImageBitmap(blob);
  const scale = Math.min(1, 2600 / Math.max(image.width, image.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    image.close();
    throw new Error("Nepavyko sukurti vaizdo apdorojimo konteksto.");
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();

  let output = canvas;
  if (rotation % 360 !== 0) {
    const rotated = new OffscreenCanvas(
      Math.abs(rotation % 180) === 90 ? canvas.height : canvas.width,
      Math.abs(rotation % 180) === 90 ? canvas.width : canvas.height,
    );
    const rotateContext = rotated.getContext("2d");
    if (!rotateContext) throw new Error("Nepavyko pasukti puslapio.");
    rotateContext.translate(rotated.width / 2, rotated.height / 2);
    rotateContext.rotate(rotation * Math.PI / 180);
    rotateContext.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
    output = rotated;
  }

  if (mode !== "original") {
    const bounds = findDocumentBounds(output);
    if (bounds) {
      const cropped = new OffscreenCanvas(bounds.width, bounds.height);
      const cropContext = cropped.getContext("2d");
      if (!cropContext) throw new Error("Nepavyko apkirpti dokumento.");
      cropContext.drawImage(output, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
      output = cropped;
    }
    enhance(output, mode);
  }
  const processed = await output.convertToBlob({ type: "image/jpeg", quality: 0.94 });
  return { processed, thumbnail: await makeThumbnail(processed) };
}

self.onmessage = async (event: MessageEvent<ProcessJob>) => {
  const { id, blob, mode, rotation } = event.data;
  try {
    const result = await processPage(blob, mode, rotation);
    self.postMessage({ id, ...result });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : "Nepavyko apdoroti nuotraukos." });
  }
};
