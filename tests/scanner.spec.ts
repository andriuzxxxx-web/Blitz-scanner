import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

async function uploadDocument(
  page: Page,
  blank = false,
  contrast: "normal" | "low" | "very-low" = "normal",
  surface: "normal" | "white-on-black" | "black-on-white" = "normal",
  fadedText = false,
  frameDistractor = false,
) {
  await page.goto("./");
  await page.locator("input[type=file]").waitFor({ state: "attached" });
  await page.evaluate(async ({ blankImage, contrast, surface, fadedText, frameDistractor }) => {
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 1100;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.fillStyle = surface === "white-on-black"
      ? "#111"
      : surface === "black-on-white"
        ? "#fff"
        : contrast === "very-low" ? "rgb(220,220,220)" : contrast === "low" ? "rgb(205,205,205)" : "#777";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (frameDistractor) {
      ctx.strokeStyle = "#bbb";
      ctx.lineWidth = 8;
      ctx.strokeRect(12, 12, 876, 1076);
    }
    if (!blankImage) {
      ctx.fillStyle = surface === "white-on-black"
        ? "#eee"
        : surface === "black-on-white"
          ? "#222"
          : contrast === "very-low" ? "rgb(235,235,235)" : contrast === "low" ? "rgb(235,235,235)" : "#d3d3cc";
      ctx.beginPath();
      ctx.moveTo(160, 105);
      ctx.lineTo(720, 160);
      ctx.lineTo(785, 945);
      ctx.lineTo(110, 900);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = fadedText ? "#c7c7c7" : "#333";
      ctx.font = fadedText ? "bold 34px sans-serif" : "30px sans-serif";
      ctx.fillText(fadedText ? "Sunkiai įskaitomas tekstas" : "Testinis dokumentas", 240, 260);
    }
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Cannot create image")), "image/png");
    });
    const input = document.querySelector<HTMLInputElement>("input[type=file]");
    if (!input) throw new Error("Upload input not found");
    const files = new DataTransfer();
    files.items.add(new File([blob], "testas.png", { type: "image/png" }));
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, { blankImage: blank, contrast, surface, fadedText, frameDistractor });
}

async function getSavedPage(page: Page) {
  await expect(page.getByText("Išsaugota", { exact: true })).toBeVisible();
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("blitz-scanner");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const project = await new Promise<{ pages: Array<{ crop: Array<{ x: number; y: number }> | null; original: Blob; processed: Blob }> }>((resolve, reject) => {
      const request = db.transaction("projects").objectStore("projects").get("active");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const saved = project.pages[0];
    const image = await createImageBitmap(saved.processed);
    const result = {
      crop: saved.crop,
      width: image.width,
      height: image.height,
      originalSize: saved.original.size,
      textContrast: (() => {
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Canvas unavailable");
        context.drawImage(image, 0, 0);
        const pixels = context.getImageData(0, 0, image.width, image.height).data;
        const histogram = new Uint32Array(256);
        for (let pixel = 0; pixel < pixels.length; pixel += 4) {
          const gray = Math.round(pixels[pixel] * 0.299 + pixels[pixel + 1] * 0.587 + pixels[pixel + 2] * 0.114);
          histogram[gray] += 1;
        }
        const percentile = (fraction: number) => {
          const target = image.width * image.height * fraction;
          let count = 0;
          for (let gray = 0; gray < histogram.length; gray += 1) {
            count += histogram[gray];
            if (count >= target) return gray;
          }
          return 255;
        };
        return percentile(0.5) - percentile(0.02);
      })(),
    };
    image.close();
    db.close();
    return result;
  });
}

test("automatically crops and straightens a tilted document", async ({ page }) => {
  await uploadDocument(page);
  await expect(page.getByText("1 puslapis pridėtas.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Išsaugota", { exact: true })).toBeVisible();
  const saved = await getSavedPage(page);
  expect(saved.crop).toHaveLength(4);
  const expected = [[160, 105], [720, 160], [785, 945], [110, 900]];
  saved.crop!.forEach((point, index) => {
    expect(Math.abs(point.x * 900 - expected[index][0])).toBeLessThan(20);
    expect(Math.abs(point.y * 1100 - expected[index][1])).toBeLessThan(20);
  });
  expect(saved.width).toBeLessThan(720);
  expect(saved.height).toBeLessThan(900);
  expect(saved.originalSize).toBeGreaterThan(0);
});

test("detects a light document on a light background", async ({ page }) => {
  await uploadDocument(page, false, "low");
  await expect(page.getByText("1 puslapis pridėtas.")).toBeVisible({ timeout: 30_000 });
  const saved = await getSavedPage(page);
  expect(saved.crop).toHaveLength(4);
  expect(saved.width).toBeLessThan(720);
  expect(saved.height).toBeLessThan(900);
});

test("detects a very low-contrast page edge", async ({ page }) => {
  await uploadDocument(page, false, "very-low");
  await expect(page.getByText("1 puslapis pridėtas.")).toBeVisible({ timeout: 30_000 });
  const saved = await getSavedPage(page);
  expect(saved.crop).toHaveLength(4);
  expect(saved.width).toBeLessThan(720);
  expect(saved.height).toBeLessThan(900);
});

test("ignores a near-frame rectangular background when cropping a document", async ({ page }) => {
  await uploadDocument(page, false, "normal", "normal", false, true);
  await expect(page.getByText("1 puslapis pridėtas.")).toBeVisible({ timeout: 30_000 });
  const saved = await getSavedPage(page);
  expect(saved.crop).toHaveLength(4);
  const expected = [[160, 105], [720, 160], [785, 945], [110, 900]];
  saved.crop!.forEach((point, index) => {
    expect(Math.abs(point.x * 900 - expected[index][0])).toBeLessThan(20);
    expect(Math.abs(point.y * 1100 - expected[index][1])).toBeLessThan(20);
  });
  expect(saved.width).toBeLessThan(720);
  expect(saved.height).toBeLessThan(900);
});

test("reconstructs a document with broken edges on a busy light background", async ({ page }) => {
  await page.goto("./");
  await page.locator("input[type=file]").waitFor({ state: "attached" });
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 1100;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.fillStyle = "#d2d2d2";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#858585";
    ctx.lineWidth = 3;
    ctx.strokeRect(20, 45, 180, 160);
    ctx.font = "22px sans-serif";
    ctx.fillStyle = "#777";
    ctx.fillText("Background", 30, 95);
    const segment = (x1: number, y1: number, x2: number, y2: number) => {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    segment(20, 320, 250, 278);
    segment(420, 247, 670, 200);
    segment(20, 320, 55, 500);
    segment(105, 760, 150, 1000);
    segment(670, 200, 730, 500);
    segment(770, 700, 840, 930);
    segment(170, 1045, 400, 1006);
    segment(600, 980, 840, 930);
    for (let y = 450; y <= 900; y += 55) segment(100, y, 700, y - 110);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Cannot create image")), "image/png");
    });
    const input = document.querySelector<HTMLInputElement>("input[type=file]");
    if (!input) throw new Error("Upload input not found");
    const files = new DataTransfer();
    files.items.add(new File([blob], "broken.png", { type: "image/png" }));
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.getByText("1 puslapis pridėtas.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/ribos nustatytos apytiksliai/)).toBeVisible();
  await expect(page.getByText("Išsaugota", { exact: true })).toBeVisible();
  const { crop } = await getSavedPage(page);
  expect(crop).toHaveLength(4);
  const expected = [[20, 320], [670, 200], [840, 930], [170, 1045]];
  crop!.forEach((point, index) => {
    expect(Math.abs(point.x * 900 - expected[index][0])).toBeLessThan(80);
    expect(Math.abs(point.y * 1100 - expected[index][1])).toBeLessThan(80);
  });
});

test("increases contrast for faded text in document mode", async ({ page }) => {
  await uploadDocument(page, false, "normal", "normal", true);
  await expect(page.getByText("1 puslapis pridėtas.")).toBeVisible({ timeout: 30_000 });
  const enhancedContrast = (await getSavedPage(page)).textContrast;
  await page.locator(".pdf-controls select").first().selectOption("original");
  await page.getByRole("button", { name: "Apdoroti iš naujo" }).click();
  await expect(page.getByText("„testas“ apdorotas.")).toBeVisible();
  await expect(page.getByText("Išsaugota", { exact: true })).toBeVisible();
  const originalContrast = (await getSavedPage(page)).textContrast;
  expect(enhancedContrast).toBeGreaterThan(originalContrast * 1.15);
});

test("detects a light document on a dark background", async ({ page }) => {
  await uploadDocument(page, false, "normal", "white-on-black");
  await expect(page.getByText("1 puslapis pridėtas.")).toBeVisible({ timeout: 30_000 });
  const saved = await getSavedPage(page);
  expect(saved.crop).toHaveLength(4);
  expect(saved.width).toBeLessThan(720);
  expect(saved.height).toBeLessThan(900);
});

test("detects a dark document on a light background", async ({ page }) => {
  await uploadDocument(page, false, "normal", "black-on-white");
  await expect(page.getByText("1 puslapis pridėtas.")).toBeVisible({ timeout: 30_000 });
  const saved = await getSavedPage(page);
  expect(saved.crop).toHaveLength(4);
  expect(saved.width).toBeLessThan(720);
  expect(saved.height).toBeLessThan(900);
});

test("allows manual crop when no document edges are found and preserves it on reload", async ({ page }) => {
  await uploadDocument(page, true);
  await expect(page.getByText(/ribų aptikti nepavyko/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Peržiūrėti testas" }).click();
  await page.getByRole("button", { name: "Taisyti apkirpimą" }).click();
  const topLeft = page.getByRole("button", { name: "Viršutinis kairysis kampas" });
  await topLeft.focus();
  for (let i = 0; i < 10; i += 1) await page.keyboard.press("ArrowRight");
  await page.getByRole("button", { name: "Apkirpti", exact: true }).click();
  await expect(page.getByText("„testas“ apkirptas.")).toBeVisible();
  await expect(page.getByText("Išsaugota", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Apdoroti iš naujo" }).click();
  await expect(page.getByText("„testas“ apdorotas.")).toBeVisible();
  await expect(page.getByText("Išsaugota", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Apkirpti puslapį" })).toBeVisible();
  const saved = await getSavedPage(page);
  expect(saved.crop?.[0].x).toBeCloseTo(0.1, 2);
  expect(saved.originalSize).toBeGreaterThan(0);
});

test("shows the current build version", async ({ page }) => {
  await page.goto("./");
  await expect(page.locator("footer")).toContainText(/v\d+\.\d+\.\d+\+(local|[0-9a-f]{8})/);
});
