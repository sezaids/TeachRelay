import React, { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { Pen, Square, Circle, Type, Undo2, Trash2, ArrowUpRight, Eraser } from 'lucide-react';

export interface WhiteboardHandle {
  getSnapshotDataUrl: () => string | null;
}

type Tool = 'pen' | 'rect' | 'circle' | 'arrow' | 'text' | 'eraser';

interface DrawAction {
  tool: Tool;
  color: string;
  size: number;
  points?: Array<{ x: number; y: number }>;
  start?: { x: number; y: number };
  end?: { x: number; y: number };
  text?: string;
}

interface WhiteboardCanvasProps {
  className?: string;
  onRemoteStroke?: (op: any) => void;
  onRemoteUndo?: () => void;
  onRemoteClear?: () => void;
  externalOps?: any[];
}

export const WhiteboardCanvas = forwardRef<WhiteboardHandle, WhiteboardCanvasProps>(
  ({ className = '', onRemoteStroke, onRemoteUndo, onRemoteClear, externalOps }, ref) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [tool, setTool] = useState<Tool>('pen');
    const [color, setColor] = useState('#1e293b');
    const [actions, setActions] = useState<DrawAction[]>([]);
    const [drawing, setDrawing] = useState(false);
    const currentAction = useRef<DrawAction | null>(null);
    const [textInput, setTextInput] = useState<{ x: number; y: number; value: string } | null>(null);

    useImperativeHandle(ref, () => ({
      getSnapshotDataUrl: () => {
        if (!canvasRef.current) return null;
        return canvasRef.current.toDataURL('image/png');
      },
    }));

    const redraw = (list: DrawAction[], preview?: DrawAction | null) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Subtle dot grid for academic clarity
      ctx.fillStyle = '#e2e8f0';
      for (let gx = 24; gx < canvas.width; gx += 28) {
        for (let gy = 24; gy < canvas.height; gy += 28) {
          ctx.fillRect(gx, gy, 1.5, 1.5);
        }
      }

      const drawOne = (a: DrawAction) => {
        ctx.save();
        ctx.strokeStyle = a.tool === 'eraser' ? '#ffffff' : a.color;
        ctx.fillStyle = a.color;
        ctx.lineWidth = a.tool === 'eraser' ? 18 : a.size;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if ((a.tool === 'pen' || a.tool === 'eraser') && a.points && a.points.length > 0) {
          ctx.beginPath();
          ctx.moveTo(a.points[0].x, a.points[0].y);
          for (let i = 1; i < a.points.length; i++) {
            ctx.lineTo(a.points[i].x, a.points[i].y);
          }
          ctx.stroke();
        } else if (a.tool === 'rect' && a.start && a.end) {
          ctx.strokeRect(a.start.x, a.start.y, a.end.x - a.start.x, a.end.y - a.start.y);
        } else if (a.tool === 'circle' && a.start && a.end) {
          const rx = Math.abs(a.end.x - a.start.x) / 2;
          const ry = Math.abs(a.end.y - a.start.y) / 2;
          const cx = (a.start.x + a.end.x) / 2;
          const cy = (a.start.y + a.end.y) / 2;
          ctx.beginPath();
          ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if (a.tool === 'arrow' && a.start && a.end) {
          ctx.beginPath();
          ctx.moveTo(a.start.x, a.start.y);
          ctx.lineTo(a.end.x, a.end.y);
          ctx.stroke();
          const angle = Math.atan2(a.end.y - a.start.y, a.end.x - a.start.x);
          const headLen = 12;
          ctx.beginPath();
          ctx.moveTo(a.end.x, a.end.y);
          ctx.lineTo(
            a.end.x - headLen * Math.cos(angle - Math.PI / 6),
            a.end.y - headLen * Math.sin(angle - Math.PI / 6)
          );
          ctx.lineTo(
            a.end.x - headLen * Math.cos(angle + Math.PI / 6),
            a.end.y - headLen * Math.sin(angle + Math.PI / 6)
          );
          ctx.closePath();
          ctx.fill();
        } else if (a.tool === 'text' && a.start && a.text) {
          ctx.font = '600 18px "DM Sans", sans-serif';
          ctx.fillText(a.text, a.start.x, a.start.y);
        }
        ctx.restore();
      };

      list.forEach(drawOne);
      if (preview) drawOne(preview);
    };

    useEffect(() => {
      redraw(actions);
    }, [actions]);

    useEffect(() => {
      if (externalOps && externalOps.length >= 0) {
        setActions(externalOps);
      }
    }, [externalOps]);

    const getCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current!;
      const rect = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / rect.width) * canvas.width,
        y: ((e.clientY - rect.top) / rect.height) * canvas.height,
      };
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const pt = getCoords(e);
      if (tool === 'text') {
        setTextInput({ x: pt.x, y: pt.y, value: '' });
        return;
      }
      setDrawing(true);
      const action: DrawAction =
        tool === 'pen' || tool === 'eraser'
          ? { tool, color, size: 3, points: [pt] }
          : { tool, color, size: 2.5, start: pt, end: pt };
      currentAction.current = action;
      redraw(actions, action);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!drawing || !currentAction.current) return;
      const pt = getCoords(e);
      if (currentAction.current.tool === 'pen' || currentAction.current.tool === 'eraser') {
        currentAction.current.points?.push(pt);
      } else {
        currentAction.current.end = pt;
      }
      redraw(actions, currentAction.current);
    };

    const finishStroke = () => {
      if (!drawing || !currentAction.current) return;
      const completed = { ...currentAction.current };
      setDrawing(false);
      currentAction.current = null;
      setActions((prev) => [...prev, completed]);
      onRemoteStroke?.({ ...completed, id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` });
    };

    const commitText = () => {
      if (!textInput || !textInput.value.trim()) {
        setTextInput(null);
        return;
      }
      const action: DrawAction = {
        tool: 'text',
        color,
        size: 3,
        start: { x: textInput.x, y: textInput.y },
        text: textInput.value.trim(),
      };
      setActions((prev) => [...prev, action]);
      onRemoteStroke?.({ ...action, id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` });
      setTextInput(null);
    };

    const handleUndo = () => {
      setActions((prev) => prev.slice(0, -1));
      onRemoteUndo?.();
    };
    const handleClear = () => {
      setActions([]);
      onRemoteClear?.();
    };

    const palette = ['#1e293b', '#4f46e5', '#0d9488', '#dc2626', '#d97706'];

    return (
      <div className={`flex flex-col h-full bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden ${className}`}>
        {/* Toolbar */}
        <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-900">
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'pen', label: 'Pen', icon: Pen },
                { id: 'arrow', label: 'Arrow', icon: ArrowUpRight },
                { id: 'rect', label: 'Rectangle', icon: Square },
                { id: 'circle', label: 'Circle', icon: Circle },
                { id: 'text', label: 'Text', icon: Type },
                { id: 'eraser', label: 'Eraser', icon: Eraser },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTool(id)}
                title={label}
                aria-label={label}
                className={`p-2 rounded-md transition-colors ${
                  tool === id
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-4 h-4" />
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 mr-1">
              {palette.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  aria-label={`Color ${c}`}
                  className={`w-5 h-5 rounded-full border-2 transition-transform ${
                    color === c ? 'border-indigo-500 scale-110' : 'border-slate-300 dark:border-slate-700'
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={handleUndo}
              disabled={actions.length === 0}
              title="Undo"
              aria-label="Undo"
              className="p-2 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-30"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleClear}
              disabled={actions.length === 0}
              title="Clear whiteboard"
              aria-label="Clear whiteboard"
              className="p-2 rounded-md text-slate-600 dark:text-slate-300 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 disabled:opacity-30"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Canvas */}
        <div className="relative flex-1 min-h-[280px] bg-white overflow-hidden">
          <canvas
            ref={canvasRef}
            width={1000}
            height={600}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishStroke}
            onPointerLeave={finishStroke}
            className="w-full h-full object-contain touch-none cursor-crosshair block"
          />

          {textInput && (
            <div
              className="absolute z-10 flex items-center gap-1.5 bg-white border border-indigo-400 shadow-lg rounded-lg p-1.5"
              style={{
                left: `${Math.min(72, (textInput.x / 1000) * 100)}%`,
                top: `${Math.min(82, (textInput.y / 600) * 100)}%`,
              }}
            >
              <input
                autoFocus
                type="text"
                value={textInput.value}
                onChange={(e) => setTextInput((t) => (t ? { ...t, value: e.target.value } : null))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitText();
                  if (e.key === 'Escape') setTextInput(null);
                }}
                placeholder="Type label..."
                className="text-xs px-2 py-1 w-36 outline-none text-slate-900"
              />
              <button
                type="button"
                onClick={commitText}
                className="px-2 py-1 rounded bg-indigo-600 text-white text-xs font-medium"
              >
                Add
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }
);
WhiteboardCanvas.displayName = 'WhiteboardCanvas';
