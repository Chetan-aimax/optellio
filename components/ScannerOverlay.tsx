import React, { useEffect, useState } from 'react';

interface ScannerOverlayProps {
  onScan: (barcode: string) => void;
  onClose: () => void;
}

export const ScannerOverlay: React.FC<ScannerOverlayProps> = ({ onScan, onClose }) => {
  const [error, setError] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);

  useEffect(() => {
    // @ts-ignore
    const html5QrCode = new window.Html5Qrcode("optillio-scanner-container");
    
    const config = { 
      fps: 15, 
      qrbox: { width: 280, height: 160 },
      aspectRatio: 1.0
    };

    html5QrCode.start(
      { facingMode: "environment" }, 
      config, 
      (decodedText: string) => {
        onScan(decodedText);
        html5QrCode.stop();
      },
      (errorMessage: string) => {
        // Silently fail frame-by-frame errors unless initialization failed
      }
    ).then(() => {
      setIsInitializing(false);
    }).catch((err: any) => {
      setError('Camera access denied or unavailable. Please ensure permissions are granted.');
      setIsInitializing(false);
    });

    return () => {
      if (html5QrCode.isScanning) {
        html5QrCode.stop().catch(() => {});
      }
    };
  }, [onScan]);

  const handleManualDemo = () => {
    onScan('OPTILLIO-MUM-10101');
  };

  return (
    <div className="fixed inset-0 bg-slate-950 z-[200] flex flex-col items-center justify-center p-6">
      <div className="relative w-full max-w-md aspect-[3/4] bg-slate-900 rounded-[40px] overflow-hidden border-2 border-indigo-500/50 shadow-2xl">
        <div id="optillio-scanner-container" className="w-full h-full"></div>
        
        {isInitializing && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900 text-white">
            <div className="w-10 h-10 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mb-4"></div>
            <p className="text-[10px] font-black uppercase tracking-widest italic animate-pulse">Initializing Optics...</p>
          </div>
        )}

        {error && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/90 text-white p-8 text-center flex-col gap-4">
            <svg className="w-12 h-12 text-rose-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <p className="font-bold text-sm italic">{error}</p>
          </div>
        )}

        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
          <div className="w-64 h-32 border-2 border-indigo-400/50 rounded-2xl relative">
            <div className="absolute top-0 left-0 w-6 h-6 border-t-4 border-l-4 border-white -translate-x-1 -translate-y-1 rounded-tl-lg"></div>
            <div className="absolute top-0 right-0 w-6 h-6 border-t-4 border-r-4 border-white translate-x-1 -translate-y-1 rounded-tr-lg"></div>
            <div className="absolute bottom-0 left-0 w-6 h-6 border-b-4 border-l-4 border-white -translate-x-1 translate-y-1 rounded-bl-lg"></div>
            <div className="absolute bottom-0 right-0 w-6 h-6 border-b-4 border-r-4 border-white translate-x-1 translate-y-1 rounded-br-lg"></div>
            <div className="absolute top-1/2 left-0 w-full h-0.5 bg-rose-500 animate-bounce shadow-[0_0_15px_rgba(244,63,94,0.8)] opacity-60"></div>
          </div>
        </div>
      </div>

      <div className="mt-12 flex flex-col items-center gap-6 w-full max-w-md">
        <p className="text-indigo-200 font-black uppercase tracking-[0.4em] text-[10px] animate-pulse italic">Scanning Surface Active</p>
        
        <div className="flex gap-4 w-full">
          <button 
            onClick={handleManualDemo}
            className="flex-1 py-5 bg-indigo-600 text-white rounded-3xl font-black uppercase tracking-widest text-[10px] shadow-xl shadow-indigo-900/50 italic active:scale-95 transition-all"
          >
            Manual Simulation
          </button>
          <button 
            onClick={onClose}
            className="px-10 py-5 bg-white/10 text-white border border-white/20 rounded-3xl font-black uppercase tracking-widest text-[10px] italic active:scale-95 transition-all"
          >
            Abort
          </button>
        </div>
      </div>
    </div>
  );
};
