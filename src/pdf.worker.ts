import { PDFDocument } from "pdf-lib";
import type { PdfQuality, ScanPage } from "./types";

interface PdfJob {
  id: number;
  pages: ScanPage[];
  quality: PdfQuality;
}

const qualitySettings: Record<PdfQuality, { jpeg: number; scale: number }> = {
  high: { jpeg: 0.96, scale: 1 },
  balanced: { jpeg: 0.84, scale: 0.82 },
  small: { jpeg: 0.68, scale: 0.64 },
};

self.onmessage = async (event: MessageEvent<PdfJob>) => {
  const { id, pages, quality } = event.data;
  try {
    const pdf = await PDFDocument.create();
    const settings = qualitySettings[quality];
    for (let index = 0; index < pages.length; index += 1) {
      const bitmap = await createImageBitmap(pages[index].processed);
      const width = Math.max(1, Math.round(bitmap.width * settings.scale));
      const height = Math.max(1, Math.round(bitmap.height * settings.scale));
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Nepavyko paruošti puslapio PDF failui.");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      bitmap.close();
      const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: settings.jpeg });
      const embedded = await pdf.embedJpg(await jpeg.arrayBuffer());
      const page = pdf.addPage([595.28, 841.89]);
      const margin = 24;
      const fit = Math.min((595.28 - margin * 2) / embedded.width, (841.89 - margin * 2) / embedded.height);
      const drawWidth = embedded.width * fit;
      const drawHeight = embedded.height * fit;
      page.drawImage(embedded, {
        x: (595.28 - drawWidth) / 2,
        y: (841.89 - drawHeight) / 2,
        width: drawWidth,
        height: drawHeight,
      });
      self.postMessage({ id, progress: Math.round(((index + 1) / pages.length) * 100) });
    }
    const bytes = await pdf.save();
    self.postMessage({ id, bytes }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : "PDF generavimas nepavyko." });
  }
};
