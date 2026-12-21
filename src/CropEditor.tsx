import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import type { CropCorners, ScanPage } from "./types";

const fullImage = (): CropCorners => [
  { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 },
];

export default function CropEditor({ page, onCancel, onSave, saveError }: {
  page: ScanPage;
  onCancel: () => void;
  onSave: (corners: CropCorners) => void;
  saveError: string;
}) {
  const [corners, setCorners] = useState<CropCorners>(() => page.crop ?? fullImage());
  const [error, setError] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    void createImageBitmap(page.original).then((image) => {
      if (!active || !canvasRef.current) {
        image.close();
        return;
      }
      const quarterTurn = Math.abs(page.rotation % 180) === 90;
      const scale = Math.min(1, 1400 / Math.max(image.width, image.height));
      const width = Math.max(1, Math.round(image.width * scale));
      const height = Math.max(1, Math.round(image.height * scale));
      const canvas = canvasRef.current;
      canvas.width = quarterTurn ? height : width;
      canvas.height = quarterTurn ? width : height;
      const context = canvas.getContext("2d");
      if (!context) {
        image.close();
        setError("Nepavyko parodyti originalios nuotraukos.");
        return;
      }
      context.translate(canvas.width / 2, canvas.height / 2);
      context.rotate(page.rotation * Math.PI / 180);
      context.drawImage(image, -width / 2, -height / 2, width, height);
      image.close();
    }).catch(() => {
      if (active) setError("Nepavyko perskaityti originalios nuotraukos.");
    });
    return () => { active = false; };
  }, [page]);

  function moveCorner(event: PointerEvent<HTMLButtonElement>, index: number) {
    if (!areaRef.current) return;
    const bounds = areaRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height));
    setCorners((current) => current.map((corner, i) => i === index ? { x, y } : corner) as CropCorners);
  }

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <section className="preview-modal crop-modal" role="dialog" aria-modal="true" aria-label="Apkirpti dokumentą" onClick={(event) => event.stopPropagation()}>
        <header><div><span className="eyebrow">APKIRPIMAS</span><h3>Pažymėkite dokumento kampus</h3></div><button className="modal-close" onClick={onCancel} aria-label="Uždaryti">×</button></header>
        <p className="crop-instruction">Nutempkite keturis taškus ant dokumento kampų. Originali nuotrauka išliks.</p>
        <div className="crop-image-container">
          <div className="crop-image" ref={areaRef}>
            <canvas ref={canvasRef} aria-label="Originali nuotrauka apkirpimui" />
            <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
              <polygon points={corners.map((corner) => `${corner.x * 1000},${corner.y * 1000}`).join(" ")} />
            </svg>
            {corners.map((corner, index) => (
              <button
                key={index}
                className="crop-handle"
                style={{ left: `${corner.x * 100}%`, top: `${corner.y * 100}%` }}
                aria-label={["Viršutinis kairysis kampas", "Viršutinis dešinysis kampas", "Apatinis dešinysis kampas", "Apatinis kairysis kampas"][index]}
                onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); moveCorner(event, index); }}
                onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) moveCorner(event, index); }}
                onKeyDown={(event) => {
                  const deltas: Record<string, [number, number]> = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] };
                  const delta = deltas[event.key];
                  if (!delta) return;
                  event.preventDefault();
                  setCorners((current) => current.map((point, i) => i === index
                    ? { x: Math.max(0, Math.min(1, point.x + delta[0])), y: Math.max(0, Math.min(1, point.y + delta[1])) }
                    : point) as CropCorners);
                }}
              />
            ))}
          </div>
        </div>
        {(error || saveError) && <p className="crop-error" role="alert">{error || saveError}</p>}
        <div className="crop-actions">
          <button className="button button-secondary" onClick={() => setCorners(fullImage())}>Visa nuotrauka</button>
          <button className="button button-primary" disabled={!!error} onClick={() => onSave(corners)}>Apkirpti</button>
        </div>
      </section>
    </div>
  );
}
