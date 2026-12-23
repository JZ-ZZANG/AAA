import { useState } from "react";
import { ORIGINAL_EXTENSION } from "../../shared/image-formats";

type Format = "webp" | "avif" | "jpeg";
type Compression = Partial<Record<Format, { quality?: number; lossless?: boolean }>>;
type CompressionFieldsProps = {
  extension: string;
  value?: Compression;
  disabled?: boolean;
  onChange: (value: Compression) => void;
};

const labels = { webp: "WebP", avif: "AVIF", jpeg: "JPG/JPEG" };
const formats: Format[] = ["webp", "avif", "jpeg"];

export function CompressionFields({ extension, value = {}, disabled, onChange }: CompressionFieldsProps) {
  const [emptyField, setEmptyField] = useState<Format | null>(null);
  const original = extension === ORIGINAL_EXTENSION;
  const selected = extension === ".jpg" ? ".jpeg" : extension;
  const visibleFormats = formats.filter((format) => original || selected === "." + format);
  if (!visibleFormats.length) return null;
  return <div className="wide compression-fields">
    {visibleFormats.map((format) => {
      const current = value?.[format];
      const quality = current?.quality ?? 100;
      const lossless = format !== "jpeg" && current?.lossless !== false;
      const locked = disabled || lossless;
      const update = (patch: Compression[Format]) => onChange({ ...value, [format]: { ...current, ...patch } });
      const setQuality = (next: number) => {
        if (!Number.isFinite(next)) return setEmptyField(format);
        setEmptyField(null);
        update({ quality: Math.min(100, Math.max(1, Math.round(next))) });
      };
      return <div className="compression-row" key={format} role="group" aria-label={labels[format]}>
        <span>{labels[format]}</span>
        {format === "jpeg" ? <span>손실 압축</span> : <label className="checkbox-field">
          <input type="checkbox" aria-label={labels[format] + " 무손실"} checked={lossless} disabled={disabled}
            onChange={(event) => update({ lossless: event.target.checked })} />
          무손실
        </label>}
        <div className="compression-quality" aria-disabled={locked}>
          <span>품질</span>
          <input type="range" min="1" max="100" aria-label={labels[format] + " 품질 조절"} value={quality}
            disabled={locked} onChange={(event) => setQuality(event.target.valueAsNumber)} />
          <input type="number" min="1" max="100" aria-label={labels[format] + " 품질"} value={emptyField === format && !locked ? "" : quality}
            disabled={locked} onFocus={(event) => event.target.select()} onBlur={() => setEmptyField(null)}
            onChange={(event) => setQuality(event.target.valueAsNumber)} />
        </div>
      </div>;
    })}
  </div>;
}
