import opencvUrl from "@techstark/opencv-js/dist/opencv.js?url";
import type { CropCorners, ProcessingMode } from "./types";

interface ProcessJob {
  id: number;
  blob: Blob;
  mode: ProcessingMode;
  rotation: number;
  crop?: CropCorners | null;
  opencvUrl: string;
}

interface ProcessResult {
  id: number;
  processed?: Blob;
  thumbnail?: Blob;
  crop?: CropCorners | null;
  estimated?: boolean;
  error?: string;
}

type PageResult = { processed: Blob; thumbnail: Blob; crop: CropCorners | null; estimated: boolean };
let worker: Worker | undefined;
let nextJobId = 0;
const pendingJobs = new Map<number, {
  resolve: (value: PageResult) => void;
  reject: (error: Error) => void;
  timer: number;
}>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./image.worker.ts", import.meta.url), { type: "classic" });
    worker.onmessage = (event: MessageEvent<ProcessResult>) => {
      const job = pendingJobs.get(event.data.id);
      if (!job) return;
      pendingJobs.delete(event.data.id);
      window.clearTimeout(job.timer);
      if (event.data.error || !event.data.processed || !event.data.thumbnail) {
        job.reject(new Error(event.data.error ?? "Nepavyko apdoroti nuotraukos."));
      } else {
        job.resolve({ processed: event.data.processed, thumbnail: event.data.thumbnail, crop: event.data.crop ?? null, estimated: event.data.estimated ?? false });
      }
    };
    worker.onerror = (event) => {
      const error = new Error(event.message || "Vaizdo apdorojimo procesas nutrūko.");
      for (const job of pendingJobs.values()) {
        window.clearTimeout(job.timer);
        job.reject(error);
      }
      pendingJobs.clear();
      worker?.terminate();
      worker = undefined;
    };
  }
  return worker;
}

export function processPage(blob: Blob, mode: ProcessingMode, rotation = 0, crop?: CropCorners | null): Promise<PageResult> {
  return new Promise((resolve, reject) => {
    const id = ++nextJobId;
    const timer = window.setTimeout(() => {
      pendingJobs.delete(id);
      worker?.terminate();
      worker = undefined;
      reject(new Error("Vaizdo apdorojimas užtruko per ilgai. Pabandykite mažesnę nuotrauką arba originalų režimą."));
    }, 30_000);
    pendingJobs.set(id, { resolve, reject, timer });
    try {
      getWorker().postMessage({ id, blob, mode, rotation, crop, opencvUrl: new URL(opencvUrl, window.location.href).href } satisfies ProcessJob);
    } catch (error) {
      window.clearTimeout(timer);
      pendingJobs.delete(id);
      reject(error instanceof Error ? error : new Error("Nepavyko pradėti vaizdo apdorojimo."));
    }
  });
}

export async function makeThumbnail(blob: Blob): Promise<Blob> {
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
