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

function findBrokenDocumentEdges(cv: CV, blurred: InstanceType<typeof cv.Mat>, width: number, height: number): CropCorners | null {
  const edges = new cv.Mat();
  const lines = new cv.Mat();
  try {
    cv.Canny(blurred, edges, 12, 42);
    cv.HoughLinesP(edges, lines, 1, Math.PI / 180, 40, Math.min(width, height) * 0.1, 12);
    const segments: { x1: number; y1: number; x2: number; y2: number; angle: number; length: number }[] = [];
    for (let i = 0; i < lines.rows; i += 1) {
      const [x1, y1, x2, y2] = Array.from(lines.data32S.slice(i * 4, i * 4 + 4));
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const normalized = ((angle + Math.PI * 1.5) % Math.PI) - Math.PI / 2;
      segments.push({ x1, y1, x2, y2, angle: normalized, length: Math.hypot(x2 - x1, y2 - y1) });
    }

    const binSize = Math.PI / 36;
    let dominantAngle = 0;
    let dominantWeight = 0;
    for (let angle = -Math.PI / 4; angle <= Math.PI / 4; angle += binSize) {
      const weight = segments.reduce((sum, segment) =>
        sum + (Math.abs(segment.angle - angle) < binSize ? segment.length : 0), 0);
      if (weight > dominantWeight) {
        dominantWeight = weight;
        dominantAngle = angle;
      }
    }
    if (dominantWeight < width * 2) return null;

    type Line = { slope: number; intercept: number; position: number; length: number };
    const horizontal: Line[] = [];
    const vertical: Line[] = [];
    for (const segment of segments) {
      const { x1, y1, x2, y2, angle, length } = segment;
      if (Math.abs(angle - dominantAngle) < binSize * 0.65 && x1 !== x2) {
        const slope = (y2 - y1) / (x2 - x1);
        const intercept = y1 - slope * x1;
        const position = intercept + slope * width / 2;
        if (position > height * 0.03 && position < height * 0.98) {
          horizontal.push({ slope, intercept, position, length });
        }
      } else if (Math.abs(Math.abs(angle - dominantAngle) - Math.PI / 2) < binSize * 1.5 && y1 !== y2) {
        const slope = (x2 - x1) / (y2 - y1);
        const intercept = x1 - slope * y1;
        const position = intercept + slope * height / 2;
        if (position > width * 0.01 && position < width * 0.99) {
          vertical.push({ slope, intercept, position, length });
        }
      }
    }

    const choose = (candidates: Line[], limit: number, span: number, first: boolean) => {
      const eligible = candidates.filter((line) => first ? line.position < limit / 2 : line.position > limit / 2);
      eligible.sort((a, b) => first ? a.position - b.position : b.position - a.position);
      return eligible.find((line) => {
        const support = eligible.reduce((sum, other) =>
          sum + (Math.abs(other.position - line.position) < limit * 0.02 ? other.length : 0), 0);
        return support >= span * 0.1;
      });
    };
    const top = choose(horizontal, height, width, true);
    const bottom = choose(horizontal, height, width, false);
    const left = choose(vertical, width, height, true);
    const right = choose(vertical, width, height, false);
    if (!top || !bottom || !left || !right) return null;
    if (bottom.position - top.position < height * 0.3 || right.position - left.position < width * 0.3) return null;

    const intersection = (h: Line, v: Line): Point => {
      const x = (v.slope * h.intercept + v.intercept) / (1 - v.slope * h.slope);
      const y = h.slope * x + h.intercept;
      return { x: Math.max(0, Math.min(1, x / width)), y: Math.max(0, Math.min(1, y / height)) };
    };
    const corners: CropCorners = [intersection(top, left), intersection(top, right), intersection(bottom, right), intersection(bottom, left)];
    const center = corners.reduce((sum, point) => ({ x: sum.x + point.x / 4, y: sum.y + point.y / 4 }), { x: 0, y: 0 });
    const expand = (point: Point): Point => ({
      x: Math.max(0, Math.min(1, center.x + (point.x - center.x) * 1.04)),
      y: Math.max(0, Math.min(1, center.y + (point.y - center.y) * 1.04)),
    });
    const expanded: CropCorners = [expand(corners[0]), expand(corners[1]), expand(corners[2]), expand(corners[3])];
    const valid = expanded.every((point, index) => {
      const next = expanded[(index + 1) % 4];
      const after = expanded[(index + 2) % 4];
      return (next.x - point.x) * (after.y - next.y) - (next.y - point.y) * (after.x - next.x) > 0.001;
    });
    return valid ? expanded : null;
  } finally {
    edges.delete();
    lines.delete();
  }
}

function findDocumentCorners(cv: CV, image: OffscreenCanvas): { crop: CropCorners | null; estimated: boolean } {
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
  let estimated = false;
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
    if (!best) {
      best = findBrokenDocumentEdges(cv, blurred, width, height);
      estimated = !!best;
    }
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
  return { crop: best, estimated };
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
    return { processed: blob, thumbnail: await makeThumbnail(blob), crop: null, estimated: false };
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
  let estimated = false;
  if (mode !== "original" || crop) {
    const { runtime } = await getOpenCv(opencvUrl);
    if (selectedCrop === undefined && mode !== "original") {
      const detected = findDocumentCorners(runtime, output);
      crop = detected.crop;
      estimated = detected.estimated;
    }
    if (crop) output = rectify(runtime, output, crop);
  }
  enhance(output, mode);
  const processed = await output.convertToBlob({ type: "image/jpeg", quality: 0.94 });
  return { processed, thumbnail: await makeThumbnail(processed), crop, estimated };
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
