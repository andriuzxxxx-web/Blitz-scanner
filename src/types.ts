export type ProcessingMode = "original" | "color" | "document";
export type PdfQuality = "high" | "balanced" | "small";

export interface ScanPage {
  id: string;
  name: string;
  original: Blob;
  processed: Blob;
  thumbnail: Blob;
  mode: ProcessingMode;
  group: number;
  rotation: number;
}

export interface ScanProject {
  id: "active";
  title: string;
  pages: ScanPage[];
  updatedAt: number;
}
