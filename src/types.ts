export type ProcessingMode = "original" | "color" | "document";
export type PdfQuality = "high" | "balanced" | "small";
export type Point = { x: number; y: number };
export type CropCorners = [Point, Point, Point, Point];

export interface ScanPage {
  id: string;
  name: string;
  original: Blob;
  processed: Blob;
  thumbnail: Blob;
  mode: ProcessingMode;
  group: number;
  rotation: number;
  crop?: CropCorners | null;
}

export interface ScanProject {
  id: "active";
  title: string;
  pages: ScanPage[];
  updatedAt: number;
}
