import { useMemo } from 'react';
import { encodeCode128B } from '@/src/lib/utils/barcode';

interface Code128BarcodeSvgProps {
  value: string;
  heightPx?: number;
  className?: string;
}

export function Code128BarcodeSvg({
  value,
  heightPx = 38,
  className = '',
}: Code128BarcodeSvgProps) {
  const encoded = useMemo(() => {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      return encodeCode128B(trimmed);
    } catch {
      return null;
    }
  }, [value]);

  if (!encoded) {
    return (
      <div
        className={`flex items-center justify-center border border-dashed border-slate-300 dark:border-slate-700 text-[11px] font-mono text-slate-400 ${className}`}
        style={{ height: `${heightPx}px` }}
      >
        —
      </div>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${encoded.widthUnits} ${heightPx}`}
      preserveAspectRatio="none"
      className={`w-full block ${className}`}
      style={{ height: `${heightPx}px` }}
      role="img"
      aria-label={`Barcode ${encoded.value}`}
    >
      <rect x={0} y={0} width={encoded.widthUnits} height={heightPx} fill="#ffffff" />
      {encoded.bars.map((bar, idx) => (
        <rect
          key={`${bar.x}-${idx}`}
          x={bar.x}
          y={0}
          width={bar.width}
          height={heightPx}
          fill="#0f172a"
        />
      ))}
    </svg>
  );
}
