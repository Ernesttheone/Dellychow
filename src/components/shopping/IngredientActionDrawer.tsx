import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  ScanSearch,
  Search,
  Sparkles,
  Upload,
  X,
  AlertTriangle,
  ArrowLeft,
} from 'lucide-react';
import { ShoppingListItem } from '../../types';

interface ReverseSearchResult {
  identifiedName: string;
  brandOrVariety?: string;
  matchesIngredient: boolean;
  confidence: 'high' | 'medium' | 'low';
  summary: string;
  visualDetails: string[];
  buyingTips: string[];
  suggestedSearchQuery: string;
  publicImageUrl?: string;
  googleLensUrl?: string;
}

interface IngredientActionDrawerProps {
  item: ShoppingListItem | null;
  onClose: () => void;
}

type DrawerStep = 'actions' | 'image-choice' | 'camera' | 'searching' | 'results';

function detectMobileOrTablet(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isCoarsePointer = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const isMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const isIpadOs = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  return isCoarsePointer || isMobileUa || isIpadOs;
}

async function compressImageBlobToDataUrl(fileOrBlob: Blob, maxDimension = 1280): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(fileOrBlob);
    const img = new window.Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
        const targetW = Math.max(1, Math.round(img.width * scale));
        const targetH = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('Could not initialize image canvas.'));
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
        URL.revokeObjectURL(objectUrl);
        resolve(dataUrl);
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to load the selected photo.'));
    };
    img.src = objectUrl;
  });
}

export const IngredientActionDrawer: React.FC<IngredientActionDrawerProps> = ({
  item,
  onClose,
}) => {
  const isMobileOrTablet = useMemo(() => detectMobileOrTablet(), []);

  const [step, setStep] = useState<DrawerStep>('actions');
  const [captureSource, setCaptureSource] = useState<'camera' | 'upload' | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [result, setResult] = useState<ReverseSearchResult | null>(null);
  const [fallbackLensUrl, setFallbackLensUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const cameraCaptureInputRef = useRef<HTMLInputElement | null>(null);

  const stopCameraStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore track cleanup errors
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  };

  // Reset state when a different ingredient is opened or drawer closes
  useEffect(() => {
    stopCameraStream();
    setStep('actions');
    setCaptureSource(null);
    setPreviewDataUrl(null);
    setResult(null);
    setFallbackLensUrl(null);
    setErrorMsg(null);
    setCameraError(null);
    return () => {
      stopCameraStream();
    };
  }, [item?.id]);

  // Close on Escape key
  useEffect(() => {
    if (!item) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopCameraStream();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [item, onClose]);

  if (!item) return null;

  const plainIngredientQuery = item.name.trim();
  const plainNameSearchUrl = `https://www.google.com/search?q=${encodeURIComponent(plainIngredientQuery)}`;

  const runReverseImageSearch = async (dataUrl: string, source: 'camera' | 'upload') => {
    setCaptureSource(source);
    setPreviewDataUrl(dataUrl);
    setResult(null);
    setFallbackLensUrl(null);
    setErrorMsg(null);
    setStep('searching');

    try {
      const response = await fetch('/api/shopping/ai/reverse-image-search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          imageDataUrl: dataUrl,
          ingredientName: item.name,
          quantity: item.quantity,
          unit: item.unit,
          category: item.category,
        }),
      });

      const payload = await response.json().catch(() => ({}));

      if (payload?.googleLensUrl) {
        setFallbackLensUrl(payload.googleLensUrl);
      }

      if (!response.ok) {
        throw new Error(payload?.error || 'Reverse image search failed. Please try again.');
      }

      setResult(payload as ReverseSearchResult);
      setStep('results');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not complete reverse image search.');
      setStep('results');
    }
  };

  const handleFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>,
    source: 'camera' | 'upload'
  ) => {
    const file = e.target.files?.[0];
    // Reset input value so picking the same file again still triggers onChange
    e.target.value = '';
    if (!file) return;

    try {
      const compressed = await compressImageBlobToDataUrl(file);
      await runReverseImageSearch(compressed, source);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to process the selected image.');
      setStep('results');
    }
  };

  const startLiveCamera = async (preferredFacing: 'environment' | 'user' = facingMode) => {
    stopCameraStream();
    setCameraError(null);
    setStep('camera');

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Live camera access is unavailable in this browser. Use device camera or upload a photo instead.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: preferredFacing },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });
      streamRef.current = stream;
      // Wait a tick for video element to mount if switching into camera step
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {
            // autoplay muted playsInline fallback
          });
        }
      });
    } catch (err: any) {
      setCameraError(
        err?.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access or choose a photo from your device.'
          : 'No active camera stream could be opened. You can capture or upload a photo below.'
      );
    }
  };

  const handleCaptureFromLiveCamera = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      setCameraError('Camera is still warming up. Please try again in a moment.');
      return;
    }

    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    stopCameraStream();
    await runReverseImageSearch(dataUrl, 'camera');
  };

  const handleCloseDrawer = () => {
    stopCameraStream();
    onClose();
  };

  const activeGoogleLensUrl = result?.googleLensUrl || fallbackLensUrl;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-stone-950/55 backdrop-blur-xs animate-in fade-in"
      onClick={handleCloseDrawer}
      role="dialog"
      aria-modal="true"
      aria-label={`Ingredient actions for ${item.name}`}
    >
      {/* Pop-up Side Holder */}
      <aside
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md h-full bg-white border-l border-stone-200 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-stone-200 bg-stone-50/80 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-700">
              <Sparkles className="w-3.5 h-3.5" />
              Ingredient Actions
            </span>
            <h3 className="font-serif-display text-xl font-bold text-stone-900 mt-0.5 truncate">
              {item.name}
            </h3>
            <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-stone-500">
              <span className="font-semibold text-stone-700">
                {item.quantity} {item.unit}
              </span>
              <span>•</span>
              <span>{item.category}</span>
              {item.recipeSource && (
                <>
                  <span>•</span>
                  <span className="truncate max-w-[180px]">From {item.recipeSource}</span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleCloseDrawer}
            className="p-2 rounded-xl text-stone-400 hover:text-stone-700 hover:bg-stone-200/60 transition-colors shrink-0 cursor-pointer"
            aria-label="Close ingredient side holder"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Hidden file inputs */}
        <input
          ref={uploadInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => handleFileSelected(e, 'upload')}
        />
        <input
          ref={cameraCaptureInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => handleFileSelected(e, 'camera')}
        />

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* STEP 1: Main Side Holder Actions (Name Search & Image Search) */}
          {step === 'actions' && (
            <div className="space-y-3">
              <p className="text-xs text-stone-500">
                Choose how you want to look up <strong className="text-stone-800">{item.name}</strong>:
              </p>

              {/* Name Search: opens a new tab with a plain name search of the ingredient */}
              <a
                href={plainNameSearchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full p-4 rounded-2xl border border-stone-200 bg-white hover:border-amber-400 hover:bg-amber-50/40 transition-all flex items-center justify-between gap-3 group"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-11 h-11 rounded-2xl bg-stone-100 group-hover:bg-amber-100 text-stone-700 group-hover:text-amber-700 flex items-center justify-center shrink-0 transition-colors">
                    <Search className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-stone-900">Name Search</p>
                    <p className="text-xs text-stone-500 truncate">
                      Open a new tab searching "{plainIngredientQuery}"
                    </p>
                  </div>
                </div>
                <ExternalLink className="w-4 h-4 text-stone-400 group-hover:text-amber-700 shrink-0" />
              </a>

              {/* Image Search: opens choice between Take a Photo or Upload a Photo */}
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setStep('image-choice');
                }}
                className="w-full p-4 rounded-2xl border border-stone-200 bg-white hover:border-amber-400 hover:bg-amber-50/40 transition-all flex items-center justify-between gap-3 text-left group cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                    <ScanSearch className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-stone-900">Image Search</p>
                    <p className="text-xs text-stone-500">
                      Take a photo or upload an image for AI &amp; Google Lens search
                    </p>
                  </div>
                </div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700 shrink-0">
                  Start
                </span>
              </button>
            </div>
          )}

          {/* STEP 2: Take a Photo vs Upload a Photo prompt */}
          {step === 'image-choice' && (
            <div className="space-y-4 animate-in fade-in">
              <button
                type="button"
                onClick={() => setStep('actions')}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-500 hover:text-stone-900 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to actions</span>
              </button>

              <div>
                <h4 className="font-serif-display text-lg font-bold text-stone-900">
                  Reverse Image Search
                </h4>
                <p className="text-xs text-stone-500 mt-0.5">
                  Would you like to take a photo now or upload an existing photo?
                </p>
              </div>

              <div className="space-y-3">
                {/* Take a Photo */}
                {isMobileOrTablet ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => cameraCaptureInputRef.current?.click()}
                      className="w-full p-4 rounded-2xl border border-amber-300 bg-amber-50/60 hover:bg-amber-50 transition-all flex items-center gap-3.5 text-left cursor-pointer"
                    >
                      <div className="w-11 h-11 rounded-2xl bg-amber-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                        <Camera className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-stone-900">Take a Photo</p>
                        <p className="text-xs text-stone-600">
                          Opens camera &amp; immediately runs Google Lens visual search
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => startLiveCamera('environment')}
                      className="w-full py-2 px-3 rounded-xl border border-stone-200 text-xs font-semibold text-stone-600 hover:bg-stone-50 transition-colors cursor-pointer"
                    >
                      Or open live in-app camera viewfinder
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => startLiveCamera('environment')}
                    className="w-full p-4 rounded-2xl border border-amber-300 bg-amber-50/60 hover:bg-amber-50 transition-all flex items-center gap-3.5 text-left cursor-pointer"
                  >
                    <div className="w-11 h-11 rounded-2xl bg-amber-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                      <Camera className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-stone-900">Take a Photo</p>
                      <p className="text-xs text-stone-600">
                        Opens camera &amp; immediately searches via Google Lens when captured
                      </p>
                    </div>
                  </button>
                )}

                {/* Upload a Photo (Gallery on mobile/tablet, File Explorer on desktop) */}
                <button
                  type="button"
                  onClick={() => uploadInputRef.current?.click()}
                  className="w-full p-4 rounded-2xl border border-stone-200 bg-white hover:border-amber-400 hover:bg-stone-50 transition-all flex items-center gap-3.5 text-left cursor-pointer"
                >
                  <div className="w-11 h-11 rounded-2xl bg-stone-100 text-stone-700 flex items-center justify-center shrink-0">
                    {isMobileOrTablet ? (
                      <ImageIcon className="w-5 h-5" />
                    ) : (
                      <FolderOpen className="w-5 h-5" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-stone-900">Upload a Photo</p>
                    <p className="text-xs text-stone-500">
                      {isMobileOrTablet
                        ? 'Open your photo gallery to pick an ingredient photo'
                        : 'Open file explorer to choose an ingredient image'}
                    </p>
                  </div>
                  <Upload className="w-4 h-4 text-stone-400 shrink-0" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: Live Camera Viewfinder */}
          {step === 'camera' && (
            <div className="space-y-4 animate-in fade-in">
              <button
                type="button"
                onClick={() => {
                  stopCameraStream();
                  setStep('image-choice');
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-500 hover:text-stone-900 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>

              {cameraError ? (
                <div className="p-4 rounded-2xl border border-amber-200 bg-amber-50 text-xs text-amber-900 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <p>{cameraError}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => startLiveCamera(facingMode)}
                      className="px-3.5 py-2 rounded-xl bg-amber-600 text-white font-bold text-xs cursor-pointer"
                    >
                      Retry Camera
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        stopCameraStream();
                        cameraCaptureInputRef.current?.click();
                      }}
                      className="px-3.5 py-2 rounded-xl bg-white border border-stone-300 text-stone-800 font-semibold text-xs cursor-pointer"
                    >
                      {isMobileOrTablet ? 'Open Device Camera' : 'Choose Image File'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="relative rounded-2xl overflow-hidden bg-stone-950 aspect-[4/3] border border-stone-200">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between pointer-events-none">
                      <span className="px-2.5 py-1 rounded-lg bg-stone-950/70 text-white text-[11px] font-medium">
                        Point camera at "{item.name}"
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCaptureFromLiveCamera}
                      className="flex-1 py-3 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                    >
                      <Camera className="w-4 h-4" />
                      <span>Capture &amp; Search with Google Lens</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = facingMode === 'environment' ? 'user' : 'environment';
                        setFacingMode(next);
                        startLiveCamera(next);
                      }}
                      className="p-3 rounded-xl border border-stone-200 text-stone-700 hover:bg-stone-100 cursor-pointer"
                      title="Switch camera"
                      aria-label="Switch camera"
                    >
                      <RefreshCw className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STEP 4: Searching Loading State */}
          {step === 'searching' && (
            <div className="space-y-4 animate-in fade-in">
              {previewDataUrl && (
                <div className="rounded-2xl overflow-hidden border border-stone-200 bg-stone-100 aspect-[4/3]">
                  <img
                    src={previewDataUrl}
                    alt={`Captured photo for ${item.name}`}
                    className="w-full h-full object-cover"
                  />
                </div>
              )}

              <div className="p-5 rounded-2xl border border-amber-200 bg-amber-50/70 text-center space-y-2.5">
                <Loader2 className="w-7 h-7 text-amber-700 animate-spin mx-auto" />
                <p className="text-sm font-bold text-stone-900">
                  {captureSource === 'camera'
                    ? 'Running Google Lens & AI Reverse Image Search...'
                    : 'Analyzing Photo with Reverse Image Search AI...'}
                </p>
                <p className="text-xs text-stone-600">
                  Identifying the item and comparing it to "{item.name}".
                </p>
              </div>
            </div>
          )}

          {/* STEP 5: Reverse Image Search AI & Google Lens Results */}
          {step === 'results' && (
            <div className="space-y-4 animate-in fade-in">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setStep('image-choice')}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-500 hover:text-stone-900 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Try another photo</span>
                </button>
                <a
                  href={plainNameSearchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 hover:text-amber-800"
                >
                  <span>Name Search</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              {previewDataUrl && (
                <div className="rounded-2xl overflow-hidden border border-stone-200 bg-stone-100 aspect-[4/3]">
                  <img
                    src={previewDataUrl}
                    alt={`Photo search for ${item.name}`}
                    className="w-full h-full object-cover"
                  />
                </div>
              )}

              {/* Direct Google Lens Action */}
              {activeGoogleLensUrl && (
                <a
                  href={activeGoogleLensUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full py-3 px-4 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm"
                >
                  <ScanSearch className="w-4 h-4 text-amber-400" />
                  <span>Open Photo in Google Lens</span>
                  <ExternalLink className="w-3.5 h-3.5 text-stone-400" />
                </a>
              )}

              {errorMsg && (
                <div className="p-4 rounded-2xl border border-rose-200 bg-rose-50 text-xs text-rose-800 space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <p className="leading-relaxed">{errorMsg}</p>
                  </div>
                  {previewDataUrl && (
                    <button
                      type="button"
                      onClick={() => runReverseImageSearch(previewDataUrl, captureSource || 'upload')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-800 font-semibold hover:bg-rose-100/60 transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Retry AI Search</span>
                    </button>
                  )}
                </div>
              )}

              {result && (
                <div className="space-y-3.5">
                  {/* Match Status & Identified Name */}
                  <div className="p-4 rounded-2xl border border-stone-200 bg-stone-50/70 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                          AI Visual Identification
                        </span>
                        <h4 className="font-serif-display text-lg font-bold text-stone-900 leading-snug">
                          {result.identifiedName}
                        </h4>
                        {result.brandOrVariety && (
                          <p className="text-xs text-stone-500">{result.brandOrVariety}</p>
                        )}
                      </div>

                      <span
                        className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border shrink-0 flex items-center gap-1 ${
                          result.matchesIngredient
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        {result.matchesIngredient ? 'Matches List' : 'Different Item'}
                      </span>
                    </div>

                    <p className="text-xs text-stone-700 leading-relaxed">{result.summary}</p>
                  </div>

                  {/* Visual Observations */}
                  {Array.isArray(result.visualDetails) && result.visualDetails.length > 0 && (
                    <div className="p-4 rounded-2xl border border-stone-200 bg-white space-y-2">
                      <h5 className="text-[11px] font-bold uppercase tracking-wider text-stone-700">
                        Visual Details Observed
                      </h5>
                      <ul className="space-y-1.5 text-xs text-stone-600">
                        {result.visualDetails.map((detail, idx) => (
                          <li key={idx} className="flex items-start gap-2">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-600 mt-1.5 shrink-0" />
                            <span>{detail}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Grocery Selection / Substitution Tips */}
                  {Array.isArray(result.buyingTips) && result.buyingTips.length > 0 && (
                    <div className="p-4 rounded-2xl border border-amber-200/80 bg-amber-50/40 space-y-2">
                      <h5 className="text-[11px] font-bold uppercase tracking-wider text-amber-900">
                        Shopping &amp; Selection Tips
                      </h5>
                      <ul className="space-y-1.5 text-xs text-stone-700">
                        {result.buyingTips.map((tip, idx) => (
                          <li key={idx} className="flex items-start gap-2">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-600 mt-1.5 shrink-0" />
                            <span>{tip}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Follow-up Plain Web Search for the Visually Identified Product */}
                  {result.suggestedSearchQuery && (
                    <a
                      href={`https://www.google.com/search?q=${encodeURIComponent(result.suggestedSearchQuery)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full p-3.5 rounded-2xl border border-stone-200 bg-white hover:border-amber-400 hover:bg-amber-50/30 transition-all flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Search className="w-4 h-4 text-amber-700 shrink-0" />
                        <span className="font-semibold text-stone-800 truncate">
                          Search "{result.suggestedSearchQuery}" on Google
                        </span>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 text-stone-400 shrink-0" />
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
