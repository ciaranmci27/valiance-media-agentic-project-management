'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { Loader2, ZoomIn, ZoomOut } from 'lucide-react';
import Modal from './Modal';

interface AvatarCropModalProps {
  file: File | null;
  startFilled?: boolean;
  onCrop: (blob: Blob) => void;
  onCancel: () => void;
}

const OUTPUT_SIZE = 256;
const QUALITY = 0.8;
const CONTAINER_SIZE = 280;
const MAX_ZOOM = 3;

export function AvatarCropModal(props: AvatarCropModalProps) {
  return props.file ? <PictureCrop {...props} file={props.file} /> : null;
}

function PictureCrop({ file, onCrop, onCancel, startFilled = false }: AvatarCropModalProps & { file: File }) {
  const [imgSrc, setImgSrc] = useState<string | null>(null);
  const [naturalW, setNaturalW] = useState(0);
  const [naturalH, setNaturalH] = useState(0);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef({ startX: 0, startY: 0, panStartX: 0, panStartY: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  // Load file into image
  useEffect(() => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setImgSrc(url);
      setNaturalW(img.naturalWidth);
      setNaturalH(img.naturalHeight);
      imgRef.current = img;
      // Profiles fill the circle by default. Keep zooming out available for logos.
      const containZoom = Math.min(img.naturalWidth, img.naturalHeight) / Math.max(img.naturalWidth, img.naturalHeight);
      setZoom(startFilled ? 1 : Math.max(0.4, containZoom));
    };
    img.onerror = () => setFailed(true);
    img.src = url;

    return () => {
      img.onload = img.onerror = null;
      URL.revokeObjectURL(url);
    };
  }, [file, startFilled]);

  const baseScale = naturalW && naturalH
    ? CONTAINER_SIZE / Math.min(naturalW, naturalH)
    : 1;

  // Dynamic min zoom: show the full image (contain), floored at 0.4
  const minZoom = naturalW && naturalH
    ? Math.max(0.4, Math.min(naturalW, naturalH) / Math.max(naturalW, naturalH))
    : 1;

  const clampPan = useCallback((px: number, py: number, z: number) => {
    if (!naturalW || !naturalH) return { x: 0, y: 0 };
    const es = (CONTAINER_SIZE / Math.min(naturalW, naturalH)) * z;
    const maxPanX = Math.max(0, (naturalW * es - CONTAINER_SIZE) / 2);
    const maxPanY = Math.max(0, (naturalH * es - CONTAINER_SIZE) / 2);
    return {
      x: Math.max(-maxPanX, Math.min(maxPanX, px)),
      y: Math.max(-maxPanY, Math.min(maxPanY, py)),
    };
  }, [naturalW, naturalH]);

  // Pointer handlers
  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    setDragging(true);
    dragRef.current = { startX: e.clientX, startY: e.clientY, panStartX: pan.x, panStartY: pan.y };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const { startX, startY, panStartX, panStartY } = dragRef.current;
    setPan(clampPan(panStartX + e.clientX - startX, panStartY + e.clientY - startY, zoom));
  };

  const handlePointerUp = () => setDragging(false);

  const handleZoom = useCallback((z: number) => {
    const clamped = Math.max(minZoom, Math.min(MAX_ZOOM, z));
    setZoom(clamped);
    setPan(prev => clampPan(prev.x, prev.y, clamped));
  }, [clampPan, minZoom]);

  // Wheel zoom uses a native listener so we can preventDefault (React wheel is passive)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.15 : 0.15;
      handleZoom(zoom + delta);
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, [handleZoom, imgSrc, zoom]);

  const handleSave = () => {
    const img = imgRef.current;
    if (!img) return;

    const es = baseScale * zoom;
    const viewSize = CONTAINER_SIZE / es;
    // Map viewport center to image coordinates, accounting for pan
    const sx = naturalW / 2 - (CONTAINER_SIZE / 2 + pan.x) / es;
    const sy = naturalH / 2 - (CONTAINER_SIZE / 2 + pan.y) / es;

    // Preserve transparency for PNG inputs
    const isPng = file.type === 'image/png';
    const outMime = isPng ? 'image/png' : 'image/jpeg';

    const canvas = document.createElement('canvas');
    canvas.width = OUTPUT_SIZE;
    canvas.height = OUTPUT_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return setFailed(true);

    // For JPEG, fill white background first (no transparency support)
    if (!isPng) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
    }

    ctx.drawImage(img, sx, sy, viewSize, viewSize, 0, 0, OUTPUT_SIZE, OUTPUT_SIZE);

    canvas.toBlob(
      (blob) => { if (blob) onCrop(blob); else setFailed(true); },
      outMime,
      isPng ? undefined : QUALITY
    );
  };

  if (failed) return (
    <Modal isOpen onClose={onCancel} title="Could not open picture" size="sm"
      primaryAction={{ label: 'Close', onClick: onCancel }}>
      <p role="alert" className="text-sm text-zinc-300">Choose another JPEG, PNG or WebP image.</p>
    </Modal>
  );

  const es = baseScale * zoom;

  return (
    <Modal isOpen onClose={onCancel} title="Crop picture" size="sm" primaryAction={{ label: 'Use picture', onClick: handleSave, disabled: !naturalW }}>
      <div className="space-y-4">
        {/* Circular crop area */}
        <div className="flex justify-center">
          <div
            ref={containerRef}
            className="relative overflow-hidden rounded-full bg-zinc-900 cursor-grab active:cursor-grabbing select-none touch-none"
            style={{ width: CONTAINER_SIZE, height: CONTAINER_SIZE }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            {!imgSrc && <div role="status" aria-label="Loading picture" className="grid h-full place-items-center">
              <Loader2 aria-hidden="true" size={22} className="animate-spin text-zinc-400" />
            </div>}
            {imgSrc && (
              // eslint-disable-next-line @next/next/no-img-element -- local blob sized to the crop viewport
              <img
                src={imgSrc}
                alt="Crop preview"
                draggable={false}
                className="absolute pointer-events-none"
                style={{
                  width: naturalW * es,
                  height: naturalH * es,
                  maxWidth: 'none',
                  maxHeight: 'none',
                  left: '50%',
                  top: '50%',
                  transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px)`,
                }}
              />
            )}
          </div>
        </div>

        {/* Zoom slider */}
        <div className="flex items-center gap-3 px-2">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => handleZoom(zoom - 0.25)}
            className="p-1 rounded text-zinc-500 hover:text-zinc-300 transition-colors"
          >
            <ZoomOut size={18} />
          </button>
          <input
            type="range"
            aria-label="Picture zoom"
            min={minZoom}
            max={MAX_ZOOM}
            step={0.01}
            value={zoom}
            onChange={(e) => handleZoom(parseFloat(e.target.value))}
            className="flex-1 accent-brand-600 h-1.5"
          />
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => handleZoom(zoom + 0.25)}
            className="p-1 rounded text-zinc-500 hover:text-zinc-300 transition-colors"
          >
            <ZoomIn size={18} />
          </button>
        </div>

        <p className="text-xs text-zinc-500 text-center">Drag to reposition. Scroll or use slider to zoom.</p>

      </div>
    </Modal>
  );
}
