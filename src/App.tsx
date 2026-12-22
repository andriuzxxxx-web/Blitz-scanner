import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import CropEditor from "./CropEditor";
import { makeThumbnail, processPage } from "./scanner";
import { loadProject, saveProject } from "./storage";
import type { CropCorners, PdfQuality, ProcessingMode, ScanPage, ScanProject } from "./types";

type Screen = "home" | "camera";
type PdfMessage = { id: number; progress?: number; bytes?: Uint8Array; error?: string };

const emptyProject = (): ScanProject => ({
  id: "active",
  title: "Mano dokumentas",
  pages: [],
  updatedAt: Date.now(),
});

function Icon({ children }: { children: ReactNode }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" className="icon">{children}</svg>;
}

function PageImage({ blob, alt }: { blob: Blob; alt: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);
  return url ? <img src={url} alt={alt} /> : null;
}

function App() {
  const [project, setProject] = useState<ScanProject | null>(null);
  const [screen, setScreen] = useState<Screen>("home");
  const [loaded, setLoaded] = useState(false);
  const [processingMode, setProcessingMode] = useState<ProcessingMode>("document");
  const [quality, setQuality] = useState<PdfQuality>("balanced");
  const [splitPdfs, setSplitPdfs] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pdfProgress, setPdfProgress] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<{ page: ScanPage; original: boolean } | null>(null);
  const [editingCrop, setEditingCrop] = useState<ScanPage | null>(null);
  const [cropError, setCropError] = useState("");
  const [streamError, setStreamError] = useState("");
  const [torchOn, setTorchOn] = useState(false);
  const [retakePageId, setRetakePageId] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const pages = project?.pages ?? [];
  const groupNumbers = useMemo(() => [...new Set(pages.map((page) => page.group))].sort((a, b) => a - b), [pages]);

  useEffect(() => {
    let active = true;
    loadProject()
      .then((saved) => {
        if (active) setProject(saved ?? emptyProject());
      })
      .catch(() => {
        if (active) {
          setProject(emptyProject());
          setNotice("Nepavyko atkurti ankstesnio darbo. Galite tęsti skenavimą.");
        }
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!loaded || !project) return;
    setSaving(true);
    const timeout = window.setTimeout(() => {
      saveProject({ ...project, updatedAt: Date.now() })
        .then(() => setSaving(false))
        .catch(() => {
          setSaving(false);
          setNotice("Nepavyko išsaugoti šiame įrenginyje. Patikrinkite laisvą vietą naršyklės saugykloje.");
        });
    }, 100);
    return () => window.clearTimeout(timeout);
  }, [project, loaded]);

  useEffect(() => {
    if (screen !== "camera") return;
    let cancelled = false;
    setStreamError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setStreamError("Ši naršyklė nepalaiko kameros. Galite įkelti nuotraukas iš įrenginio.");
      return;
    }
    navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 3840 },
        height: { ideal: 2160 },
      },
    }).then((stream) => {
      if (cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      const track = stream.getVideoTracks()[0];
      void track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
    }).catch((error: unknown) => {
      if (!cancelled) {
        setStreamError(error instanceof Error && error.name === "NotAllowedError"
          ? "Kameros leidimas išjungtas. Leiskite kamerą naršyklės nustatymuose arba įkelkite nuotraukas."
          : "Nepavyko įjungti kameros. Patikrinkite leidimus ir bandykite dar kartą.");
      }
    });
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, [screen]);

  const updatePages = useCallback((nextPages: ScanPage[]) => {
    setProject((current) => current ? { ...current, pages: nextPages, updatedAt: Date.now() } : current);
  }, []);

  const addImages = useCallback(async (files: FileList | File[]) => {
    const images = Array.from(files).filter((file) => file.type.startsWith("image/"));
    if (!images.length) {
      setNotice("Pasirinkite nuotraukų failus.");
      return;
    }
    setBusy(true);
    setNotice("");
    const added: ScanPage[] = [];
    let hadProcessingError = false;
    let undetected = 0;
    let estimated = 0;
    for (const [index, file] of images.entries()) {
      try {
        const result = await processPage(file, processingMode);
        if (processingMode !== "original" && !result.crop) undetected += 1;
        if (result.estimated) estimated += 1;
        added.push({
          id: crypto.randomUUID(),
          name: file.name.replace(/\.[^.]+$/, "") || `Puslapis ${pages.length + index + 1}`,
          original: file,
          processed: result.processed,
          thumbnail: result.thumbnail,
          mode: processingMode,
          group: 1,
          rotation: 0,
          crop: result.crop,
        });
      } catch (error) {
        hadProcessingError = true;
        const thumbnail = await makeThumbnail(file);
        added.push({
          id: crypto.randomUUID(),
          name: file.name.replace(/\.[^.]+$/, "") || `Puslapis ${pages.length + index + 1}`,
          original: file,
          processed: file,
          thumbnail,
          mode: "original",
          group: 1,
          rotation: 0,
        });
        setNotice(`Puslapis išsaugotas originalus, bet apdoroti nepavyko: ${error instanceof Error ? error.message : "nežinoma klaida"}`);
      }
    }
    setProject((current) => current ? { ...current, pages: [...current.pages, ...added], updatedAt: Date.now() } : current);
    setBusy(false);
    if (added.length && !hadProcessingError) {
      const messages = [`${added.length} ${added.length === 1 ? "puslapis pridėtas" : "puslapiai pridėti"}.`];
      if (undetected) messages.push(`${undetected} puslapių ribų aptikti nepavyko — paspauskite „Apkirpti“.`);
      if (estimated) messages.push(`${estimated} puslapių ribos nustatytos apytiksliai — patikrinkite ir, jei reikia, paspauskite „Apkirpti“.`);
      setNotice(messages.join(" "));
    }
  }, [pages.length, processingMode]);

  function choosePhotos(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) void addImages(event.target.files);
    event.target.value = "";
  }

  async function capturePhoto() {
    const video = videoRef.current;
    if (!video?.videoWidth || !video.videoHeight) {
      setStreamError("Kamera dar ruošiama. Palaukite akimirką ir bandykite dar kartą.");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    const photo = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.96));
    if (!photo) {
      setNotice("Nepavyko išsaugoti nuotraukos. Bandykite dar kartą.");
      return;
    }
    if (retakePageId) {
      const currentPage = pages.find((page) => page.id === retakePageId);
      if (!currentPage) {
        setRetakePageId(null);
        setNotice("Puslapis, kurį norėjote fotografuoti iš naujo, neberastas.");
        return;
      }
      setBusy(true);
      try {
        const result = await processPage(photo, currentPage.mode);
        setProject((current) => current ? {
          ...current,
          pages: current.pages.map((page) => page.id === retakePageId
            ? { ...page, original: photo, processed: result.processed, thumbnail: result.thumbnail, rotation: 0, crop: result.crop }
            : page),
          updatedAt: Date.now(),
        } : current);
        setNotice(result.estimated
          ? `„${currentPage.name}“ ribos nustatytos apytiksliai — patikrinkite apkirpimą.`
          : result.crop || currentPage.mode === "original"
            ? `„${currentPage.name}“ nufotografuotas iš naujo.`
            : `„${currentPage.name}“ nufotografuotas, bet ribų aptikti nepavyko — paspauskite „Apkirpti“.`);
        setRetakePageId(null);
      } catch (error) {
        setNotice(`Pakartotinis fotografavimas nepavyko: ${error instanceof Error ? error.message : "nežinoma klaida"}`);
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    try {
      await addImages([new File([photo], `Puslapis ${pages.length + 1}.jpg`, { type: "image/jpeg" })]);
    } finally {
      setBusy(false);
    }
  }

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0] as (MediaStreamTrack & {
      getCapabilities?: () => MediaTrackCapabilities & { torch?: boolean };
    }) | undefined;
    const capabilities = track?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
    if (!track || !capabilities?.torch) {
      setNotice("Šioje kameroje blykstė nepalaikoma.");
      return;
    }
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] });
      setTorchOn((value) => !value);
    } catch {
      setNotice("Nepavyko pakeisti blykstės nustatymo.");
    }
  }

  async function reprocess(page: ScanPage, mode: ProcessingMode) {
    setBusy(true);
    try {
      const result = await processPage(page.original, mode, page.rotation, page.crop ?? undefined);
      updatePages(pages.map((item) => item.id === page.id
        ? { ...item, processed: result.processed, thumbnail: result.thumbnail, crop: result.crop, mode }
        : item));
      setNotice(result.estimated
        ? `„${page.name}“ ribos nustatytos apytiksliai — patikrinkite apkirpimą.`
        : result.crop || mode === "original"
          ? `„${page.name}“ apdorotas.`
          : `„${page.name}“ ribų aptikti nepavyko — paspauskite „Apkirpti“.`);
    } catch (error) {
      setNotice(`Apdorojimas nepavyko: ${error instanceof Error ? error.message : "nežinoma klaida"}`);
    } finally {
      setBusy(false);
    }
  }

  async function rotatePage(page: ScanPage) {
    setBusy(true);
    try {
      const rotation = (page.rotation + 90) % 360;
      const rotatedCrop: CropCorners | undefined = page.crop
        ? [page.crop[3], page.crop[0], page.crop[1], page.crop[2]].map((point) => ({ x: 1 - point.y, y: point.x })) as CropCorners
        : undefined;
      const result = await processPage(page.original, page.mode, rotation, rotatedCrop);
      updatePages(pages.map((item) => item.id === page.id
        ? { ...item, rotation, processed: result.processed, thumbnail: result.thumbnail, crop: result.crop }
        : item));
    } catch (error) {
      setNotice(`Pasukti nepavyko: ${error instanceof Error ? error.message : "nežinoma klaida"}`);
    } finally {
      setBusy(false);
    }
  }

  async function saveCrop(page: ScanPage, corners: CropCorners) {
    setBusy(true);
    setCropError("");
    try {
      const result = await processPage(page.original, page.mode, page.rotation, corners);
      setProject((current) => current ? {
        ...current,
        pages: current.pages.map((item) => item.id === page.id
          ? { ...item, processed: result.processed, thumbnail: result.thumbnail, crop: result.crop }
          : item),
        updatedAt: Date.now(),
      } : current);
      setEditingCrop(null);
      setNotice(`„${page.name}“ apkirptas.`);
    } catch (error) {
      setCropError(error instanceof Error ? error.message : "Nepavyko apkirpti dokumento.");
    } finally {
      setBusy(false);
    }
  }

  function movePage(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= pages.length) return;
    const reordered = [...pages];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    updatePages(reordered);
  }

  function createGroup(page: ScanPage) {
    const nextGroup = Math.max(0, ...groupNumbers) + 1;
    updatePages(pages.map((item) => item.id === page.id ? { ...item, group: nextGroup } : item));
  }

  function renamePage(page: ScanPage, name: string) {
    updatePages(pages.map((item) => item.id === page.id ? { ...item, name } : item));
  }

  async function generatePdfs() {
    if (!pages.length || pdfProgress !== null) return;
    setPdfProgress(0);
    setNotice("");
    const groups = splitPdfs
      ? groupNumbers.map((group) => pages.filter((page) => page.group === group))
      : [pages];
    const filteredGroups = groups.filter((group) => group.length > 0);
    const worker = new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module" });
    try {
      for (let index = 0; index < filteredGroups.length; index += 1) {
        const bytes = await new Promise<Uint8Array>((resolve, reject) => {
          const id = Date.now() + index;
          worker.onmessage = (event: MessageEvent<PdfMessage>) => {
            if (event.data.id !== id) return;
            if (event.data.error) reject(new Error(event.data.error));
            else if (event.data.bytes) resolve(event.data.bytes);
            else if (event.data.progress !== undefined) {
              setPdfProgress(Math.round(((index + event.data.progress / 100) / filteredGroups.length) * 100));
            }
          };
          worker.onerror = () => reject(new Error("PDF darbininkas sustojo netikėtai."));
          worker.postMessage({ id, pages: filteredGroups[index], quality });
        });
        const blob = new Blob([bytes as BlobPart], { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        const baseName = (project?.title || "Blitz-skenavimas").trim().replace(/[\\/:*?"<>|]+/g, "-") || "Blitz-skenavimas";
        anchor.href = url;
        anchor.download = splitPdfs ? `${baseName}-${index + 1}.pdf` : `${baseName}.pdf`;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      setNotice(filteredGroups.length > 1 ? `${filteredGroups.length} PDF failai paruošti.` : "PDF failas paruoštas.");
    } catch (error) {
      setNotice(`PDF generavimas nepavyko: ${error instanceof Error ? error.message : "nežinoma klaida"}`);
    } finally {
      worker.terminate();
      setPdfProgress(null);
    }
  }

  function startFresh() {
    if (pages.length && !window.confirm("Pradėti naują dokumentą? Dabartiniai puslapiai bus pašalinti.")) return;
    setProject(emptyProject());
    setNotice("");
    setScreen("camera");
  }

  if (!loaded || !project) {
    return <main className="loading-screen"><span className="brand-mark">B</span><p>Ruošiame jūsų skenerį…</p></main>;
  }

  if (screen === "camera") {
    return (
      <main className="camera-screen">
        <video ref={videoRef} autoPlay playsInline muted className="camera-video" />
        {!streamError && <div className="camera-frame"><span /><span /><span /><span /></div>}
        <header className="camera-header">
          <button className="round-button" onClick={() => { setRetakePageId(null); setScreen("home"); }} aria-label="Grįžti">
            <Icon><path d="m15 18-6-6 6-6" /></Icon>
          </button>
          <span className="camera-count">{pages.length} {pages.length === 1 ? "puslapis" : "puslapiai"}</span>
          <button className={`round-button ${torchOn ? "active" : ""}`} onClick={() => void toggleTorch()} aria-label="Blykstė">
            <Icon><path d="m13 2-3 8h6l-5 12 1-9H7l6-11Z" /></Icon>
          </button>
        </header>
        <div className="camera-bottom">
          {streamError && <div className="camera-error">{streamError}</div>}
          {busy && <div className="camera-processing"><span className="spinner" /> Apdorojamas puslapis…</div>}
          {!busy && notice && <div className="camera-processing" role="status">{notice}</div>}
          <div className="camera-actions">
            <button className="camera-gallery" onClick={() => importRef.current?.click()} aria-label="Įkelti nuotraukas">
              <Icon><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="8.5" cy="9" r="1.5" /><path d="m21 15-5-5L5 20" /></Icon>
            </button>
            <button className="shutter" onClick={() => void capturePhoto()} disabled={busy || !!streamError} aria-label="Fotografuoti">
              <span />
            </button>
            <button className="camera-done" onClick={() => { setRetakePageId(null); setScreen("home"); }}>Baigti</button>
          </div>
          <p className="camera-tip">Laikykite dokumentą kadro viduje</p>
        </div>
        <input ref={importRef} className="visually-hidden" type="file" accept="image/*" multiple onChange={choosePhotos} />
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href={import.meta.env.BASE_URL} aria-label="Blitz Scanner pradžia">
          <span className="brand-mark">B</span><span>blitz<span className="brand-light">scan</span></span>
        </a>
        <div className="privacy-badge"><span /> Tik šiame įrenginyje</div>
      </header>
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">DOKUMENTŲ SKENERIS</span>
          <h1>Popierius.<br /><span>Skaitmeninis.</span></h1>
          <p>Skenuokite, tvarkykite ir išsaugokite dokumentus. Jūsų failai lieka tik jūsų įrenginyje.</p>
          <div className="hero-actions">
            <button className="button button-primary" onClick={startFresh}>
              <Icon><path d="M12 5v14M5 12h14" /></Icon> Naujas skenavimas
            </button>
            <button className="button button-secondary" onClick={() => importRef.current?.click()} disabled={busy}>
              <Icon><path d="M12 16V4m0 0L8 8m4-4 4 4M4 16v4h16v-4" /></Icon> Įkelti nuotraukas
            </button>
            <input ref={importRef} className="visually-hidden" type="file" accept="image/*" multiple onChange={choosePhotos} />
          </div>
          <div className="hero-footnote"><span className="checkmark">✓</span> Veikia neprisijungus prie serverio</div>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="glow" />
          <div className="paper paper-back" />
          <div className="paper paper-front">
            <div className="paper-top"><span>INVOICE</span><span>№ 0248</span></div>
            <div className="paper-rule" />
            <div className="paper-lines"><i /><i /><i /><i /><i /><i /></div>
            <div className="paper-total"><span>TOTAL</span><b>€ 248.00</b></div>
            <div className="paper-stamp">PAID</div>
          </div>
          <div className="scan-corner corner-tl" /><div className="scan-corner corner-tr" />
          <div className="scan-corner corner-bl" /><div className="scan-corner corner-br" />
          <span className="art-label">01 / SKENUOTA</span>
        </div>
      </section>

      <section className="workspace">
        <div className="section-heading">
          <div><span className="eyebrow">JŪSŲ DARBO VIETA</span><h2>{pages.length ? "Dabartinis dokumentas" : "Pradėkite čia"}</h2></div>
          {pages.length > 0 && <span className="saved-state"><span className="save-dot" /> {saving ? "Saugoma…" : "Išsaugota"}</span>}
        </div>
        {pages.length === 0 ? (
          <div className="empty-project">
            <div className="empty-icon"><Icon><path d="M7 3h7l5 5v13H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" /><path d="M14 3v6h6M9 14h6m-6 4h6" /></Icon></div>
            <div><h3>Dar nėra puslapių</h3><p>Fotografuokite dokumentą arba įkelkite nuotraukas, kad sukurtumėte pirmą PDF.</p></div>
            <button className="text-button" onClick={startFresh}>Pradėti skenavimą <span>→</span></button>
          </div>
        ) : (
          <div className="project-card">
            <div className="project-toolbar">
              <div className="project-title-wrap">
                <input className="project-title" value={project.title} onChange={(event) => setProject({ ...project, title: event.target.value })} aria-label="Dokumento pavadinimas" />
                <span>{pages.length} {pages.length === 1 ? "puslapis" : "puslapiai"} · {groupNumbers.length} {groupNumbers.length === 1 ? "grupė" : "grupės"}</span>
              </div>
              <button className="small-button" onClick={() => setScreen("camera")} disabled={busy}>
                <Icon><path d="M14 5h5a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-5M10 19H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5m-2 7h8m-3-3 3 3-3 3" /></Icon> Tęsti
              </button>
            </div>
            <div className="page-grid">
              {pages.map((page, index) => (
                <article className="page-card" key={page.id}>
                  <button className="page-preview" onClick={() => setPreview({ page, original: false })} aria-label={`Peržiūrėti ${page.name}`}>
                    <PageImage blob={page.thumbnail} alt={page.name} />
                    <span className="page-number">{String(index + 1).padStart(2, "0")}</span>
                    <span className="preview-hint">Peržiūrėti</span>
                  </button>
                  <div className="page-meta">
                    <input value={page.name} onChange={(event) => renamePage(page, event.target.value)} aria-label="Puslapio pavadinimas" />
                    <label className="group-select">
                      <span>Grupė</span>
                      <select value={page.group} onChange={(event) => updatePages(pages.map((item) => item.id === page.id ? { ...item, group: Number(event.target.value) } : item))}>
                        {groupNumbers.map((group) => <option value={group} key={group}>{group}</option>)}
                        {!groupNumbers.includes(page.group) && <option value={page.group}>{page.group}</option>}
                      </select>
                    </label>
                  </div>
                  <button className="new-group-button" onClick={() => createGroup(page)} disabled={busy}>+ Nauja grupė</button>
                  <div className="page-controls">
                    <button onClick={() => movePage(index, -1)} disabled={index === 0 || busy} aria-label="Perkelti aukštyn">↑</button>
                    <button onClick={() => movePage(index, 1)} disabled={index === pages.length - 1 || busy} aria-label="Perkelti žemyn">↓</button>
                    <button onClick={() => void rotatePage(page)} disabled={busy} aria-label="Pasukti">↻</button>
                    <button onClick={() => setPreview({ page, original: true })} aria-label="Rodyti originalą">Orig.</button>
                    <button onClick={() => { setCropError(""); setEditingCrop(page); }} disabled={busy} aria-label="Apkirpti puslapį">Apkirpti</button>
                    <button onClick={() => { setRetakePageId(page.id); setScreen("camera"); }} disabled={busy} aria-label="Fotografuoti puslapį iš naujo">Fotografuoti iš naujo</button>
                    <button onClick={() => void reprocess(page, processingMode)} disabled={busy} aria-label="Apdoroti iš naujo">↻ Filtras</button>
                    <button className="delete-page" onClick={() => updatePages(pages.filter((item) => item.id !== page.id))} disabled={busy} aria-label="Ištrinti puslapį">×</button>
                  </div>
                  <div className="page-mode">Režimas: {page.mode === "document" ? "Dokumentas" : page.mode === "color" ? "Spalvotas" : "Originalus"}</div>
                </article>
              ))}
              <button className="add-page-card" onClick={() => setScreen("camera")} disabled={busy}>
                <span className="add-page-icon">+</span><b>Pridėti puslapį</b><span>Fotografuoti dar vieną</span>
              </button>
            </div>
            <div className="pdf-panel">
              <div className="pdf-panel-heading"><span className="pdf-icon">PDF</span><div><h3>Eksportuoti dokumentą</h3><p>Paruoškite vieną arba kelis PDF failus</p></div></div>
              <div className="pdf-controls">
                <label className="field-label">Apdorojimas
                  <select value={processingMode} onChange={(event) => setProcessingMode(event.target.value as ProcessingMode)}>
                    <option value="original">Originalus</option><option value="color">Spalvotas</option><option value="document">Dokumentas</option>
                  </select>
                </label>
                <label className="field-label">Kokybė
                  <select value={quality} onChange={(event) => setQuality(event.target.value as PdfQuality)}>
                    <option value="high">Aukšta kokybė</option><option value="balanced">Subalansuota</option><option value="small">Mažesnis failas</option>
                  </select>
                </label>
                <label className="split-toggle"><input type="checkbox" checked={splitPdfs} onChange={(event) => setSplitPdfs(event.target.checked)} /><span className="toggle-track" /><span>PDF pagal grupes</span></label>
                <button className="button button-primary export-button" onClick={() => void generatePdfs()} disabled={pdfProgress !== null || busy}>
                  {pdfProgress !== null ? <><span className="spinner" /> {pdfProgress}%</> : <><Icon><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14" /></Icon> Generuoti PDF</>}
                </button>
              </div>
              {pdfProgress !== null && <div className="progress-track"><span style={{ width: `${pdfProgress}%` }} /></div>}
            </div>
          </div>
        )}
      </section>

      <footer className="footer">
        <span><span className="privacy-dot" /> Jūsų dokumentai apdorojami tik šiame įrenginyje.</span>
        <span>BLITZ SCANNER <b>·</b> v{__APP_VERSION__}</span>
      </footer>

      {busy && screen === "home" && <div className="busy-indicator"><span className="spinner" /> Apdorojama nuotrauka…</div>}
      {notice && <div className="toast" role="status"><span>{notice}</span><button onClick={() => setNotice("")} aria-label="Uždaryti">×</button></div>}
      {editingCrop && <CropEditor page={editingCrop} saveError={cropError} onCancel={() => { if (!busy) setEditingCrop(null); }} onSave={(corners) => { if (!busy) void saveCrop(editingCrop, corners); }} />}
      {preview && <div className="modal-backdrop" onClick={() => setPreview(null)}>
        <section className="preview-modal" onClick={(event) => event.stopPropagation()}>
          <header><div><span className="eyebrow">PUSLAPIO PERŽIŪRA</span><h3>{preview.page.name}</h3></div><button className="modal-close" onClick={() => setPreview(null)} aria-label="Uždaryti">×</button></header>
          <div className="preview-tabs">
            <button className={!preview.original ? "selected" : ""} onClick={() => setPreview({ ...preview, original: false })}>Apdorotas</button>
            <button className={preview.original ? "selected" : ""} onClick={() => setPreview({ ...preview, original: true })}>Originalas</button>
          </div>
          <div className="preview-image"><PageImage blob={preview.original ? preview.page.original : preview.page.processed} alt={preview.page.name} /></div>
          <div className="crop-actions">
            <button className="button button-secondary" disabled={busy} onClick={() => {
              setCropError("");
              setEditingCrop(preview.page);
              setPreview(null);
            }}>Taisyti apkirpimą</button>
          </div>
        </section>
      </div>}
    </main>
  );
}

export default App;
