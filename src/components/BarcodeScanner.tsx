import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, Flashlight, FlashlightOff, ImagePlus, RefreshCw, SwitchCamera, X } from "lucide-react";
import { BrowserMultiFormatReader } from "@zxing/browser";
import { BarcodeFormat, DecodeHintType } from "@zxing/library";

/**
 * Escáner de códigos de barras con la cámara (web/PWA).
 *
 * Estrategia (en orden):
 * 1. `BarcodeDetector` nativo del navegador (Chrome/Edge en Android y
 *    escritorio): rápido, con enfoque continuo del sistema y sin bloquear
 *    la UI. Es el camino principal en móviles.
 * 2. ZXing (`BrowserMultiFormatReader`) como respaldo (Safari/Firefox),
 *    decodificando desde un `MediaStream` pedido explícitamente con la
 *    cámara TRASERA, resolución Full HD y foco continuo — antes se usaba
 *    `decodeFromVideoDevice(null, …)`, que en muchos teléfonos abría la
 *    cámara frontal/superior y sin control de resolución ni foco.
 *
 * - Modo simple: detecta un código una sola vez y avisa (onDetected). El
 *   cierre/confirmación queda en manos del padre.
 * - Modo continuo: sigue escaneando (inventario/compras), con deduplicación
 *   del código repetido dentro de 1.5 s y pitido + vibración.
 * - Controles: cambiar de cámara (si hay más de una), linterna (si el
 *   equipo la soporta), reintentar y leer un código desde una foto.
 * - Entrada manual y lectores USB/Bluetooth (tecleo rápido + Enter) en el
 *   campo manual.
 *
 * Requiere contexto seguro (https o localhost) para getUserMedia.
 */

const NATIVE_FORMATS = [
  "ean_13",
  "ean_8",
  "upc_a",
  "upc_e",
  "code_128",
  "code_39",
  "code_93",
  "itf",
  "codabar",
  "qr_code",
  "data_matrix",
  "aztec",
  "pdf417",
];

type ScannerProps = {
  open: boolean;
  title: string;
  continuous?: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
  footer?: React.ReactNode;
};

function friendlyCameraError(reason: unknown): string {
  if (reason instanceof DOMException) {
    if (reason.name === "NotAllowedError" || reason.name === "PermissionDeniedError") {
      return "Permiso de cámara denegado. Actívalo en los permisos del navegador para este sitio y pulsa Reintentar.";
    }
    if (reason.name === "NotFoundError" || reason.name === "OverconstrainedError") {
      return "No se encontró una cámara utilizable en este dispositivo.";
    }
    if (reason.name === "NotReadableError" || reason.name === "TrackStartError") {
      return "La cámara está ocupada por otra aplicación o pestaña. Ciérrala y pulsa Reintentar.";
    }
  }
  if (typeof window !== "undefined" && !window.isSecureContext) {
    return "La cámara requiere una conexión segura (HTTPS o localhost). Abre el sistema desde la dirección https.";
  }
  return "No se pudo abrir la cámara. Revisa los permisos del navegador (la cámara requiere HTTPS o localhost).";
}

function preferBackCamera(devices: MediaDeviceInfo[]): MediaDeviceInfo | undefined {
  const backLabel = /back|rear|environment|trasera|principal|world/i;
  return (
    devices.find((d) => backLabel.test(d.label || "")) ??
    devices.find((d) => /front|selfie|user/i.test(d.label || "") === false) ??
    devices[0]
  );
}

export default function BarcodeScanner({ open, title, continuous = false, onClose, onDetected, footer }: ScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const lastCodeRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const latchedRef = useRef(false);
  const audioRef = useRef<AudioContext | null>(null);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const [lastSeen, setLastSeen] = useState<string | null>(null);
  const [scanCount, setScanCount] = useState(0);
  const [manual, setManual] = useState("");
  const [engine, setEngine] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  function beep() {
    try {
      if (!audioRef.current) {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioRef.current = new Ctor();
      }
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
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

  function handleCode(rawCode: string) {
    const clean = rawCode.trim();
    if (!clean) return;
    if (!continuous && latchedRef.current) return;
    const now = Date.now();
    if (clean === lastCodeRef.current.code && now - lastCodeRef.current.at < (continuous ? 1500 : 1200)) {
      return;
    }
    lastCodeRef.current = { code: clean, at: now };
    if (!continuous) latchedRef.current = true;
    setLastSeen(clean);
    setScanCount((n) => n + 1);
    beep();
    try {
      navigator.vibrate?.(60);
    } catch {
      // Sin vibración en escritorio.
    }
    onDetectedRef.current(clean);
  }

  // Arranque de cámara + decodificador. Se reinicia al abrir/cerrar, al
  // cambiar de cámara, al reintentar y al alternar continuo/simple.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let generation = 0;
    let controls: { stop: () => void } | null = null;
    let stream: MediaStream | null = null;
    let nativeTimer: number | null = null;

    latchedRef.current = false;
    lastCodeRef.current = { code: "", at: 0 };
    setError(null);
    setStarting(true);
    setLastSeen(null);
    setScanCount(0);
    setTorchOn(false);
    setTorchSupported(false);
    setEngine(null);
    const myGeneration = ++generation;

    function stopAll() {
      cancelled = true;
      if (nativeTimer !== null) window.clearInterval(nativeTimer);
      nativeTimer = null;
      try {
        controls?.stop();
      } catch {
        // Ya detenido.
      }
      controls = null;
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      const video = videoRef.current;
      if (video) video.srcObject = null;
    }

    async function refreshDevices(activeStream: MediaStream | null) {
      try {
        const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
        if (cancelled) return;
        setDevices(list);
        const activeTrack = activeStream?.getVideoTracks()[0];
        const settings = activeTrack?.getSettings();
        if (settings?.deviceId) setActiveDeviceId(settings.deviceId);
        const caps = activeTrack?.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean } | undefined;
        setTorchSupported(caps?.torch === true);
      } catch {
        // Sin enumeración: el cambio de cámara simplemente no se ofrece.
      }
    }

    function buildConstraints(): MediaStreamConstraints {
      return {
        audio: false,
        video: selectedDeviceId
          ? {
              deviceId: { exact: selectedDeviceId },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
              frameRate: { ideal: 30 },
            }
          : {
              facingMode: { ideal: "environment" },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
              frameRate: { ideal: 30 },
            },
      };
    }

    async function tryContinuousFocus(activeStream: MediaStream) {
      try {
        const track = activeStream.getVideoTracks()[0];
        await track?.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] });
      } catch {
        // El navegador no expone foco continuo: se escanea tal cual.
      }
    }

    async function startNativeDetector(video: HTMLVideoElement, activeStream: MediaStream): Promise<boolean> {
      const Detector = (window as unknown as { BarcodeDetector?: new (o?: { formats: string[] }) => { detect: (s: CanvasImageSource) => Promise<Array<{ rawValue: string }>> } }).BarcodeDetector;
      if (typeof Detector !== "function") return false;
      let formats = NATIVE_FORMATS;
      try {
        const supported = await (Detector as unknown as { getSupportedFormats?: () => Promise<string[]> }).getSupportedFormats?.();
        if (supported?.length) formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
      } catch {
        // Se usa la lista completa; si un formato no existe, el constructor falla y cae a ZXing.
      }
      let detector: { detect: (s: CanvasImageSource) => Promise<Array<{ rawValue: string }>> };
      try {
        detector = formats.length ? new Detector({ formats }) : new Detector();
      } catch {
        return false;
      }
      setEngine("Detector nativo");
      let busy = false;
      const tick = async () => {
        if (cancelled || busy || document.hidden || video.readyState < 2) return;
        busy = true;
        try {
          const results = await detector.detect(video);
          if (!cancelled && results.length > 0) handleCode(results[0].rawValue);
        } catch {
          // Frame aún no listo / sin decodificar: se sigue intentando.
        } finally {
          busy = false;
        }
      };
      nativeTimer = window.setInterval(() => void tick(), 120);
      return true;
    }

    async function startZxing(video: HTMLVideoElement): Promise<boolean> {
      const hints = new Map<DecodeHintType, unknown>();
      hints.set(DecodeHintType.TRY_HARDER, true);
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.EAN_13,
        BarcodeFormat.EAN_8,
        BarcodeFormat.UPC_A,
        BarcodeFormat.UPC_E,
        BarcodeFormat.CODE_128,
        BarcodeFormat.CODE_39,
        BarcodeFormat.CODE_93,
        BarcodeFormat.QR_CODE,
        BarcodeFormat.ITF,
        BarcodeFormat.CODABAR,
        BarcodeFormat.DATA_MATRIX,
      ]);
      const reader = new BrowserMultiFormatReader(hints, {
        delayBetweenScanAttempts: 140,
        delayBetweenScanSuccess: 350,
        tryPlayVideoTimeout: 5000,
      });
      setEngine("ZXing");
      const scannerControls = await reader.decodeFromConstraints(buildConstraints(), video, (result) => {
        if (cancelled || !result) return;
        handleCode(result.getText());
      });
      if (cancelled) {
        try {
          scannerControls.stop();
        } catch {
          // Ya detenido.
        }
        return false;
      }
      controls = scannerControls;
      return true;
    }

    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Este navegador no permite usar la cámara (se requiere HTTPS).");
        }
        const video = videoRef.current;
        if (!video) throw new Error("No se pudo preparar la vista de la cámara.");

        // 1) Detector nativo sobre un stream propio (permite elegir cámara,
        //    resolución Full HD, foco continuo y linterna).
        const DetectorAvailable = typeof (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector === "function";
        if (DetectorAvailable) {
          stream = await navigator.mediaDevices.getUserMedia(buildConstraints());
          if (cancelled || generation !== myGeneration) {
            stream.getTracks().forEach((t) => t.stop());
            stream = null;
            return;
          }
          video.srcObject = stream;
          await video.play().catch(() => undefined);
          setStarting(false);
          await tryContinuousFocus(stream);
          void refreshDevices(stream);
          const ok = await startNativeDetector(video, stream);
          if (ok) return;
          // Si el motor nativo no arrancó, se libera este stream y sigue ZXing.
          stream.getTracks().forEach((t) => t.stop());
          stream = null;
          video.srcObject = null;
          if (cancelled) return;
        }

        // 2) Respaldo ZXing, también con constraints explícitos (trasera + HD).
        const ok = await startZxing(video);
        if (!ok) return;
        stream = (video.srcObject as MediaStream | null) ?? null;
        if (cancelled) return;
        setStarting(false);
        if (stream) {
          await tryContinuousFocus(stream);
          void refreshDevices(stream);
        }
      } catch (reason) {
        // Un deviceId exacto puede dejar de ser válido (cámara desconectada):
        // se reintenta una vez con facingMode antes de rendirse.
        if (!cancelled && selectedDeviceId && reason instanceof DOMException && reason.name === "OverconstrainedError") {
          setSelectedDeviceId(null);
          return;
        }
        if (!cancelled) {
          setStarting(false);
          setError(friendlyCameraError(reason));
        }
      }
    }

    void start();
    return () => {
      stopAll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, continuous, selectedDeviceId, retryToken]);

  // Escape para cerrar; también reset del latch al reabrir en modo simple.
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  async function toggleTorch() {
    const video = videoRef.current;
    const activeStream = streamFromVideo(video) ?? videoStreamRef();
    const track = activeStream?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      try {
        await BrowserMultiFormatReader.mediaStreamSetTorch(track, next);
        setTorchOn(next);
      } catch {
        setError("Este dispositivo no permite encender la linterna desde el navegador.");
      }
    }
  }

  function videoStreamRef(): MediaStream | null {
    const video = videoRef.current;
    return (video?.srcObject as MediaStream | null) ?? null;
  }
  function streamFromVideo(video: HTMLVideoElement | null): MediaStream | null {
    return (video?.srcObject as MediaStream | null) ?? null;
  }

  function switchCamera() {
    if (devices.length < 2) return;
    const ordered = devices;
    const currentId = activeDeviceId ?? selectedDeviceId;
    const idx = Math.max(0, ordered.findIndex((d) => d.deviceId === currentId));
    const preferred = !selectedDeviceId ? preferBackCamera(ordered) : undefined;
    if (preferred && preferred.deviceId !== currentId) {
      setSelectedDeviceId(preferred.deviceId);
      return;
    }
    const next = ordered[(idx + 1) % ordered.length];
    setSelectedDeviceId(next.deviceId || null);
  }

  async function decodeFromFile(file: File) {
    setError(null);
    try {
      const Detector = (window as unknown as { BarcodeDetector?: new (o?: { formats: string[] }) => { detect: (s: CanvasImageSource) => Promise<Array<{ rawValue: string }>> } }).BarcodeDetector;
      if (typeof Detector === "function") {
        const bitmap = await createImageBitmap(file);
        try {
          const detector = new Detector({ formats: NATIVE_FORMATS });
          const results = await detector.detect(bitmap);
          if (results.length > 0) {
            handleCode(results[0].rawValue);
            return;
          }
        } catch {
          // Cae a ZXing con la misma imagen.
        } finally {
          bitmap.close?.();
        }
      }
      const url = URL.createObjectURL(file);
      try {
        const hints = new Map<DecodeHintType, unknown>();
        hints.set(DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints);
        const result = await reader.decodeFromImageElement(url);
        handleCode(result.getText());
        return;
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      setError("No se reconoció ningún código en la foto. Intenta con más luz y el código entero dentro de la imagen.");
    }
  }

  if (!open) return null;

  const hasMultipleCameras = devices.length > 1;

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
            : "Apunta la cámara al código de barras del producto, con buena luz y sin mover el teléfono."}
        </p>

        <div className="scanner-frame">
          <video ref={videoRef} className="scanner-video" playsInline muted autoPlay disablePictureInPicture />
          <div className="scanner-reticle" aria-hidden="true" />
          {starting && !error ? (
            <div className="scanner-starting">
              <RefreshCw size={20} className="spin" /> Abriendo la cámara…
            </div>
          ) : null}
        </div>

        <div className="scanner-toolbar">
          <span className="scanner-status" aria-live="polite">
            {error
              ? "Cámara no disponible"
              : starting
                ? "Iniciando…"
                : continuous
                  ? `Escaneando… ${scanCount ? `${scanCount} lectura(s)` : "apunta al código"}`
                  : "Escaneando…"}
            {engine ? <small> · Motor: {engine}</small> : null}
          </span>
          <span className="scanner-tools">
            <button
              type="button"
              className="icon-button"
              onClick={() => setRetryToken((n) => n + 1)}
              title="Reiniciar la cámara"
              aria-label="Reiniciar la cámara"
            >
              <RefreshCw size={16} />
            </button>
            {torchSupported ? (
              <button
                type="button"
                className={`icon-button${torchOn ? " active" : ""}`}
                onClick={() => void toggleTorch()}
                title={torchOn ? "Apagar linterna" : "Encender linterna"}
                aria-label={torchOn ? "Apagar linterna" : "Encender linterna"}
                aria-pressed={torchOn}
              >
                {torchOn ? <FlashlightOff size={16} /> : <Flashlight size={16} />}
              </button>
            ) : null}
            {hasMultipleCameras ? (
              <button
                type="button"
                className="icon-button"
                onClick={switchCamera}
                title="Cambiar de cámara"
                aria-label="Cambiar de cámara"
              >
                <SwitchCamera size={16} />
              </button>
            ) : null}
            <button
              type="button"
              className="icon-button"
              onClick={() => fileRef.current?.click()}
              title="Leer un código desde una foto"
              aria-label="Leer un código desde una foto"
            >
              <ImagePlus size={16} />
            </button>
          </span>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void decodeFromFile(file);
          }}
        />

        {error ? (
          <div className="inline-alert">
            <AlertTriangle size={16} />
            <span>{error}</span>
            <button type="button" className="secondary-button tiny-button" onClick={() => setRetryToken((n) => n + 1)}>
              Reintentar
            </button>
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
            // En modo simple el latch ya pudo dispararse con la cámara; la
            // entrada manual es una acción explícita del usuario.
            latchedRef.current = false;
            handleCode(clean);
          }}
        >
          <input
            type="text"
            value={manual}
            onChange={(event) => setManual(event.target.value)}
            placeholder="O escribe / pega el código y pulsa Enter…"
            aria-label="Código de barras manual"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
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
