type CV = import("@techstark/opencv-js").CV;
type CropCorners = import("./types").CropCorners;
type Point = import("./types").Point;
type ProcessingMode = import("./types").ProcessingMode;

interface ProcessJob {
  id: number;
  blob: Blob;
  mode: ProcessingMode;
  rotation: number;
  crop?: CropCorners | null;
  opencvUrl: string;
}

let cvPromise: Promise<{ runtime: CV }> | undefined;

function getOpenCv(opencvUrl: string) {
  if (!cvPromise) {
    cvPromise = new Promise((resolve, reject) => {
      try {
        importScripts(opencvUrl);
        const runtime = globalThis.cv;
        if (runtime.Mat) {
          resolve({ runtime });
        } else {
          const timer = setTimeout(() => reject(new Error("Nepavyko paleisti dokumentų atpažinimo.")), 20_000);
          runtime.onRuntimeInitialized = () => {
            clearTimeout(timer);
            resolve({ runtime });
          };
        }
      } catch (error) {
        reject(error);
      }
    });
  }
  return cvPromise;
}

function orderCorners(points: Point[]): CropCorners | null {
  const sum = (p: Point) => p.x + p.y;
  const diff = (p: Point) => p.x - p.y;
  const corners: CropCorners = [
    points.reduce((a, b) => sum(a) < sum(b) ? a : b),
    points.reduce((a, b) => diff(a) > diff(b) ? a : b),
    points.reduce((a, b) => sum(a) > sum(b) ? a : b),
    points.reduce((a, b) => diff(a) < diff(b) ? a : b),
  ];
  return new Set(corners).size === 4 ? corners : null;
}

function findDocumentCorners(cv: CV, image: OffscreenCanvas): CropCorners | null {
  const scale = Math.min(1, 1000 / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const sample = new OffscreenCanvas(width, height);
  const sampleContext = sample.getContext("2d", { willReadFrequently: true });
  if (!sampleContext) throw new Error("Nepavyko paruošti dokumento aptikimui.");
  sampleContext.drawImage(image, 0, 0, width, height);
  const source = cv.matFromImageData(sampleContext.getImageData(0, 0, width, height));
  const gray = new cv.Mat();
  const blurred = new cv.Mat();
  const edges = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7));
  let best: CropCorners | null = null;
  let bestArea = 0;
  const inspectContours = (edgeMap: InstanceType<typeof cv.Mat>) => {
    cv.findContours(edgeMap, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    for (let index = 0; index < contours.size(); index += 1) {
      const contour = contours.get(index);
      const approx = new cv.Mat();
      try {
        const area = Math.abs(cv.contourArea(contour));
        if (area < width * height * 0.12 || area >= width * height * 0.98 || area <= bestArea) continue;
        cv.approxPolyDP(contour, approx, 0.02 * cv.arcLength(contour, true), true);
        if (approx.rows !== 4 || !cv.isContourConvex(approx)) continue;
        const points = Array.from({ length: 4 }, (_, i) => ({
          x: approx.intAt(i, 0) / width,
          y: approx.intAt(i, 1) / height,
        }));
        const frameCorners = points.filter((point) =>
          Math.min(point.x, point.y, 1 - point.x, 1 - point.y) < 0.045,
        ).length;
        if (frameCorners >= 3) continue;
        const ordered = orderCorners(points);
        if (ordered) {
          best = ordered;
          bestArea = area;
        }
      } finally {
        contour.delete();
        approx.delete();
      }
    }
  };
  const thresholded = new cv.Mat();
  const closed = new cv.Mat();
  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);
    for (const [low, high] of [[5, 20], [12, 42], [25, 75], [50, 120]]) {
      cv.Canny(blurred, edges, low, high);
      cv.dilate(edges, edges, kernel);
      inspectContours(edges);
    }

    cv.threshold(blurred, thresholded, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
    inspectContours(thresholded);
    cv.threshold(blurred, thresholded, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);
    inspectContours(thresholded);

    cv.adaptiveThreshold(blurred, thresholded, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 31, 5);
    cv.morphologyEx(thresholded, closed, cv.MORPH_CLOSE, kernel);
    inspectContours(closed);
    cv.adaptiveThreshold(blurred, thresholded, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, 31, 5);
    cv.morphologyEx(thresholded, closed, cv.MORPH_CLOSE, kernel);
    inspectContours(closed);
  } finally {
    source.delete();
    gray.delete();
    blurred.delete();
    edges.delete();
    contours.delete();
    hierarchy.delete();
    kernel.delete();
    thresholded.delete();
    closed.delete();
  }
  return best;
}

function rectify(cv: CV, image: OffscreenCanvas, crop: CropCorners) {
  const points = crop.map((p) => ({ x: p.x * image.width, y: p.y * image.height }));
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const width = Math.round(Math.max(distance(points[0], points[1]), distance(points[3], points[2])));
  const height = Math.round(Math.max(distance(points[0], points[3]), distance(points[1], points[2])));
  const crosses = points.map((point, i) => {
    const next = points[(i + 1) % 4];
    const after = points[(i + 2) % 4];
    return (next.x - point.x) * (after.y - next.y) - (next.y - point.y) * (after.x - next.x);
  });
  if (width < 10 || height < 10 || crosses.some((cross) => cross <= 0)) {
    throw new Error("Netinkamos apkirpimo ribos. Sudėkite kampus aplink dokumentą eilės tvarka.");
  }
  const context = image.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Nepavyko perskaityti vaizdo.");
  const source = cv.matFromImageData(context.getImageData(0, 0, image.width, image.height));
  const destination = new cv.Mat();
  const sourcePoints = cv.matFromArray(4, 1, cv.CV_32FC2, points.flatMap((p) => [p.x, p.y]));
  const destinationPoints = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, width - 1, 0, width - 1, height - 1, 0, height - 1]);
  const transform = cv.getPerspectiveTransform(sourcePoints, destinationPoints);
  try {
    cv.warpPerspective(source, destination, transform, new cv.Size(width, height), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    const output = new OffscreenCanvas(width, height);
    const outputContext = output.getContext("2d");
    if (!outputContext) throw new Error("Nepavyko apkirpti dokumento.");
    outputContext.putImageData(new ImageData(new Uint8ClampedArray(destination.data), width, height), 0, 0);
    return output;
  } finally {
    source.delete();
    destination.delete();
    sourcePoints.delete();
    destinationPoints.delete();
    transform.delete();
  }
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
    const { width, height } = canvas;
    const stride = width + 1;
    const integral = new Uint32Array(stride * (height + 1));
    const grayscale = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
      let rowSum = 0;
      for (let x = 0; x < width; x += 1) {
        const pixel = (y * width + x) * 4;
        const gray = Math.round(pixels[pixel] * 0.299 + pixels[pixel + 1] * 0.587 + pixels[pixel + 2] * 0.114);
        grayscale[y * width + x] = gray;
        rowSum += gray;
        integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + rowSum;
      }
    }

    const radius = Math.max(4, Math.round(Math.min(width, height) / 80));
    for (let y = 0; y < height; y += 1) {
      const top = Math.max(0, y - radius);
      const bottom = Math.min(height, y + radius + 1);
      for (let x = 0; x < width; x += 1) {
        const left = Math.max(0, x - radius);
        const right = Math.min(width, x + radius + 1);
        const localSum = integral[bottom * stride + right] - integral[top * stride + right]
          - integral[bottom * stride + left] + integral[top * stride + left];
        const localMean = localSum / ((bottom - top) * (right - left));
        const gray = grayscale[y * width + x];

        let sharpSum = 0;
        let sharpCount = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const neighborY = y + dy;
            const neighborX = x + dx;
            if (neighborY >= 0 && neighborY < height && neighborX >= 0 && neighborX < width) {
              sharpSum += grayscale[neighborY * width + neighborX];
              sharpCount += 1;
            }
          }
        }
        const sharpMean = sharpSum / sharpCount;
        const enhanced = Math.max(0, Math.min(255,
          gray + (gray - localMean) * 0.9 + (255 - localMean) * 0.38 + (gray - sharpMean) * 0.45,
        ));
        const pixel = (y * width + x) * 4;
        pixels[pixel] = enhanced;
        pixels[pixel + 1] = enhanced;
        pixels[pixel + 2] = enhanced;
      }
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

async function processPage(blob: Blob, mode: ProcessingMode, rotation: number, opencvUrl: string, selectedCrop?: CropCorners | null) {
  if (mode === "original" && rotation % 360 === 0 && !selectedCrop) {
    return { processed: blob, thumbnail: await makeThumbnail(blob), crop: null };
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

  let crop = selectedCrop ?? null;
  if (mode !== "original" || crop) {
    const { runtime } = await getOpenCv(opencvUrl);
    if (selectedCrop === undefined && mode !== "original") crop = findDocumentCorners(runtime, output);
    if (crop) output = rectify(runtime, output, crop);
  }
  enhance(output, mode);
  const processed = await output.convertToBlob({ type: "image/jpeg", quality: 0.94 });
  return { processed, thumbnail: await makeThumbnail(processed), crop };
}

self.onmessage = async (event: MessageEvent<ProcessJob>) => {
  const { id, blob, mode, rotation, crop, opencvUrl } = event.data;
  try {
    const result = await processPage(blob, mode, rotation, opencvUrl, crop);
    self.postMessage({ id, ...result });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : "Nepavyko apdoroti nuotraukos." });
  }
};
