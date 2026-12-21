import type { ScanProject } from "./types";

const DATABASE_NAME = "blitz-scanner";
const STORE_NAME = "projects";
const PROJECT_ID = "active";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Nepavyko atverti vietinės saugyklos."));
  });
}

export async function loadProject(): Promise<ScanProject | null> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(PROJECT_ID);
    request.onsuccess = () => resolve((request.result as ScanProject | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error("Nepavyko atkurti projekto."));
    request.transaction?.addEventListener("complete", () => database.close());
  });
}

export async function saveProject(project: ScanProject): Promise<void> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(project);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error ?? new Error("Nepavyko išsaugoti projekto."));
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error ?? new Error("Projekto išsaugojimas nutrauktas."));
    };
  });
}
