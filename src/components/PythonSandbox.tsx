import React, { useEffect, useRef, useState } from 'react';
import { Play, Loader2, RotateCcw } from 'lucide-react';

interface PythonSandboxProps {
  code: string;
  onChangeCode: (next: string) => void;
  output: string;
  onOutputChange: (next: string) => void;
  starterCode: string;
}

declare global {
  interface Window {
    loadPyodide?: (config: { indexURL: string }) => Promise<any>;
  }
}

export const PythonSandbox: React.FC<PythonSandboxProps> = ({
  code,
  onChangeCode,
  output,
  onOutputChange,
  starterCode,
}) => {
  const pyodideRef = useRef<any>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'running' | 'error'>('idle');

  const ensurePyodide = async () => {
    if (pyodideRef.current) return pyodideRef.current;
    setStatus('loading');
    if (!window.loadPyodide) {
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js';
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Could not load browser Python runtime (Pyodide). Check network connectivity.'));
        document.head.appendChild(script);
      });
    }
    const instance = await window.loadPyodide!({
      indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/',
    });
    pyodideRef.current = instance;
    setStatus('ready');
    return instance;
  };

  useEffect(() => {
    return () => {
      pyodideRef.current = null;
    };
  }, []);

  const handleRun = async () => {
    try {
      const py = await ensurePyodide();
      setStatus('running');
      const captured: string[] = [];
      py.setStdout({
        batched: (msg: string) => captured.push(msg),
      });
      py.setStderr({
        batched: (msg: string) => captured.push(`[stderr] ${msg}`),
      });
      await py.runPythonAsync(code);
      onOutputChange(captured.length > 0 ? captured.join('\n') : '(Program finished with no printed output)');
      setStatus('ready');
    } catch (err: any) {
      onOutputChange(`Error:\n${err?.message || String(err)}`);
      setStatus('error');
    }
  };

  return (
    <div className="flex flex-col h-full bg-slate-950 text-slate-100 rounded-xl border border-slate-800 overflow-hidden">
      <div className="px-4 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-slate-300 font-mono">
          <span>main.py</span>
          <span className="text-slate-600">·</span>
          <span>Python 3 (Browser WebAssembly)</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onChangeCode(starterCode)}
            className="px-2.5 py-1.5 rounded-md text-xs text-slate-300 hover:bg-slate-800 inline-flex items-center gap-1"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset
          </button>
          <button
            type="button"
            onClick={handleRun}
            disabled={status === 'loading' || status === 'running'}
            className="px-3.5 py-1.5 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            {status === 'loading' || status === 'running' ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {status === 'loading' ? 'Loading Python…' : 'Running…'}
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 fill-current" />
                Run Python
              </>
            )}
          </button>
        </div>
      </div>

      <textarea
        value={code}
        onChange={(e) => onChangeCode(e.target.value)}
        spellCheck={false}
        aria-label="Python code editor"
        className="flex-1 min-h-[200px] w-full p-4 bg-slate-950 text-slate-100 font-mono text-sm leading-relaxed outline-none resize-none"
      />

      <div className="border-t border-slate-800 bg-slate-900/90 p-3 min-h-[96px] max-h-[160px] overflow-y-auto">
        <div className="text-xs font-mono text-slate-400 mb-1">Output</div>
        <pre className="text-xs font-mono text-teal-300 whitespace-pre-wrap break-words">
          {output || 'Click "Run Python" to execute real Python code securely inside your browser.'}
        </pre>
      </div>
    </div>
  );
};
