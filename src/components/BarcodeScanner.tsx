import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, X } from "lucide-react";
import { BrowserMultiFormatReader, DecodeHintType, BarcodeFormat } from "@zxing/library";

/**
 * Escáner de códigos de barras con la cámara (web/PWA).
 * - Modo simple: detecta un código y avisa (onDetected).
 * - Modo continuo: sigue escaneando (inventario), con dedupe por código
 *   repetido dentro de 1.2 s y pitido de confirmación.
 * Requiere contexto seguro (https o localhost) para getUserMedia.
 */
export default function BarcodeScanner({
  open,
  title,
  continuous = false,
  onClose,
  onDetected,
  footer,
}: {
  open: boolean;
  title: string;
  continuous?: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
  footer?: React.ReactNode;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const lastCodeRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const audioRef = useRef<AudioContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSeen, setLastSeen] = useState<string | null>(null);
  const [manual, setManual] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let readerRef: BrowserMultiFormatReader | undefined;
    let stream: MediaStream | undefined;
    setError(null);
    setLastSeen(null);

    function beep() {
      try {
        if (!audioRef.current) {
          audioRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        }
        const ctx = audioRef.current;
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.frequency.value = 880;
        gain.gain.value = 0.08;
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start();
        oscillator.stop(ctx.currentTime + 0.09);
      } catch {
        // Sin audio: no bloquea el escaneo.
      }
    }

    function handleCode(code: string) {
      const clean = code.trim();
      if (!clean) return;
      const now = Date.now();
      if (clean === lastCodeRef.current.code && now - lastCodeRef.current.at < 1200) {
        return;
      }
      lastCodeRef.current = { code: clean, at: now };
      setLastSeen(clean);
      beep();
      try {
        navigator.vibrate?.(60);
      } catch {
        // Sin vibración en escritorio.
      }
      onDetected(clean);
    }

    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Este navegador no permite usar la cámara (se requiere HTTPS).");
        }
        const hints = new Map();
        hints.set(DecodeHintType.TRY_HARDER, true);
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
          BarcodeFormat.QR_CODE,
          BarcodeFormat.ITF,
        ]);
        const reader = new BrowserMultiFormatReader(hints, 250);
        readerRef = reader;
        await reader.decodeFromVideoDevice(null, videoRef.current ?? null, (result) => {
          if (cancelled || !result) return;
          handleCode(result.getText());
        });
        stream = videoRef.current?.srcObject as MediaStream | undefined;
        if (cancelled) {
          reader.reset();
        }
      } catch (reason) {
        if (!cancelled) {
          setError(
            reason instanceof Error && reason.name === "NotAllowedError"
              ? "Permiso de cámara denegado. Actívalo en los permisos del navegador para este sitio."
              : "No se pudo abrir la cámara. Revisa los permisos del navegador (la cámara requiere HTTPS o localhost).",
          );
        }
      }
    }

    void start();
    return () => {
      cancelled = true;
      try {
        readerRef?.reset();
      } catch {
        // Ya detenido.
      }
      stream?.getTracks().forEach((track) => track.stop());
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, continuous]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" role="presentation">
      <div className="modal scanner-modal" role="dialog" aria-modal="true" aria-label={title}>
        <button type="button" className="modal-close" onClick={onClose} aria-label="Cerrar escáner">
          <X size={18} />
        </button>
        <h2>
          <Camera size={18} /> {title}
        </h2>
        <p className="modal-subtitle">
          {continuous
            ? "Apunta la cámara al código de barras de cada producto. Sigue escaneando; al terminar, ajusta el stock."
            : "Apunta la cámara al código de barras del producto."}
        </p>

        <div className="scanner-frame">
          <video ref={videoRef} className="scanner-video" playsInline muted />
          <div className="scanner-reticle" aria-hidden="true" />
        </div>

        {error ? (
          <div className="inline-alert">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
        ) : null}
        {lastSeen ? (
          <div className="scanner-last">
            Último código: <strong className="mono">{lastSeen}</strong>
          </div>
        ) : null}

        <form
          className="scanner-manual"
          onSubmit={(event) => {
            event.preventDefault();
            const clean = manual.trim();
            if (!clean) return;
            setManual("");
            onDetected(clean);
          }}
        >
          <input
            type="text"
            value={manual}
            onChange={(event) => setManual(event.target.value)}
            placeholder="O escribe el código y pulsa Enter…"
            aria-label="Código de barras manual"
          />
          <button type="submit" className="secondary-button">
            Agregar
          </button>
        </form>

        {footer}

        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            Cerrar escáner
          </button>
        </div>
      </div>
    </div>
  );
}
