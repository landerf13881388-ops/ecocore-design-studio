interface IconProps {
  readonly size?: number;
}

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
});

export function UndoIcon({ size = 18 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  );
}

export function RedoIcon({ size = 18 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H10a6 6 0 0 0 0 12h3" />
    </svg>
  );
}

export function EyeIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function EyeOffIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M3 3l18 18" />
      <path d="M10.6 5.2A9.9 9.9 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3 3.7" />
      <path d="M6.3 6.4A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 4.2-.9" />
    </svg>
  );
}

export function ChevronIcon({ size = 12, open }: IconProps & { readonly open?: boolean }) {
  return (
    <svg {...base(size)} className={open === true ? 'ui-chevron is-open' : 'ui-chevron'}>
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

/** v36.7: the Shapes flyout trigger's little dropdown nudge. */
export function ChevronDownIcon({ size = 9 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function LockIcon({ size = 15 }: IconProps) {
  return (
    <svg {...base(size)}>
      <rect x="5" y="10" width="14" height="10" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

export function UnlockIcon({ size = 15 }: IconProps) {
  return (
    <svg {...base(size)}>
      <rect x="5" y="10" width="14" height="10" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 6.8-2.8" />
    </svg>
  );
}

export function TrashIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M4 7h16" />
      <path d="M10 11v6M14 11v6" />
      <path d="M6 7l1 13h10l1-13" />
      <path d="M9 7V4h6v3" />
    </svg>
  );
}

export function PlusIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function MinusIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function FitIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M4 9V4h5" />
      <path d="M20 9V4h-5" />
      <path d="M4 15v5h5" />
      <path d="M20 15v5h-5" />
    </svg>
  );
}

export function FrameIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M6 3v18M18 3v18M3 6h18M3 18h18" />
    </svg>
  );
}

export function GroupIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <rect x="3" y="3" width="8" height="8" rx="2" />
      <rect x="13" y="13" width="8" height="8" rx="2" />
    </svg>
  );
}

export function TextIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M5 6V4h14v2" />
      <path d="M12 4v16" />
      <path d="M9 20h6" />
    </svg>
  );
}

export function ShapeIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <rect x="3.5" y="3.5" width="11" height="11" rx="2.5" />
      <circle cx="15.5" cy="15.5" r="5" />
    </svg>
  );
}

export function LineIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M5 19L19 5" />
      <circle cx="5" cy="19" r="1.6" />
      <circle cx="19" cy="5" r="1.6" />
    </svg>
  );
}

export function PenIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="m5 19 1.5-5.5L16.8 3.2a1.7 1.7 0 0 1 2.4 2.4L8.4 16.5 5 19Z" />
      <path d="m14.8 5.2 4 4" />
      <circle cx="5" cy="19" r="1.2" />
    </svg>
  );
}

export function ImageIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <rect x="3.5" y="4" width="17" height="16" rx="2" />
      <circle cx="8.5" cy="9" r="1.4" />
      <path d="m4.5 17 4.6-4.8 3.2 3 2.3-2.2 4.9 4.8" />
    </svg>
  );
}

export function SelectIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M6 3.5 18.5 11l-7 1.8L8 19.5 6 3.5Z" />
    </svg>
  );
}

export function PanIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M12 3v18M3 12h18" />
      <path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9L3 12l3 3M18 9l3 3-3 3" />
    </svg>
  );
}

export function RectangleIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <rect x="4" y="5.5" width="16" height="13" rx="1.5" />
    </svg>
  );
}

export function EllipseIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <ellipse cx="12" cy="12" rx="8.5" ry="6.5" />
    </svg>
  );
}

/**
 * Stroke alignment glyph: a hairline box marking the shape's edge with the
 * stroke band drawn inside, on, or outside it — the same picture whichever
 * mode is pressed.
 */
export function StrokeAlignIcon({
  align,
  size = 16,
}: IconProps & { readonly align: 'inside' | 'center' | 'outside' }) {
  const band = align === 'inside' ? 4.5 : align === 'center' ? 3.5 : 2.5;
  return (
    <svg {...base(size)}>
      <rect
        x="3.5"
        y="3.5"
        width="17"
        height="17"
        rx="2.5"
        strokeWidth="1"
        opacity="0.35"
      />
      <rect
        x={band}
        y={band}
        width={24 - band * 2}
        height={24 - band * 2}
        rx="2.5"
        strokeWidth="2.4"
      />
    </svg>
  );
}

/** Small geometry glyphs for the multi-selection alignment controls. */
export type AlignIconKind =
  | 'left'
  | 'h-center'
  | 'right'
  | 'top'
  | 'v-center'
  | 'bottom'
  | 'h-distribute'
  | 'v-distribute';

export function AlignIcon({ kind, size = 16 }: IconProps & { readonly kind: AlignIconKind }) {
  const horizontal = kind.startsWith('h-') || kind === 'left' || kind === 'right';
  const distribute = kind.endsWith('distribute');
  const anchor =
    kind === 'left' || kind === 'top' ? 5 : kind === 'right' || kind === 'bottom' ? 19 : 12;
  if (distribute) {
    return (
      <svg {...base(size)}>
        {horizontal ? (
          <>
            <path d="M5 3v18" opacity="0.55" />
            <rect x="4" y="6" width="3" height="12" rx="1" />
            <rect x="10.5" y="4" width="3" height="16" rx="1" />
            <rect x="17" y="7" width="3" height="10" rx="1" />
          </>
        ) : (
          <>
            <path d="M3 5h18" opacity="0.55" />
            <rect x="6" y="4" width="12" height="3" rx="1" />
            <rect x="4" y="10.5" width="16" height="3" rx="1" />
            <rect x="7" y="17" width="10" height="3" rx="1" />
          </>
        )}
      </svg>
    );
  }
  const bars = horizontal
    ? [
        { x: anchor === 19 ? 11 : anchor === 12 ? 8 : 5, y: 5, width: anchor === 12 ? 8 : 12 },
        { x: anchor === 19 ? 8 : anchor === 12 ? 10 : 5, y: 10, width: anchor === 12 ? 5 : anchor === 19 ? 11 : 8 },
        { x: anchor === 19 ? 11 : anchor === 12 ? 8 : 5, y: 15, width: anchor === 12 ? 8 : 12 },
      ]
    : [
        { x: 5, y: anchor === 19 ? 11 : anchor === 12 ? 8 : 5, height: anchor === 12 ? 8 : 12 },
        { x: 10, y: anchor === 19 ? 8 : anchor === 12 ? 10 : 5, height: anchor === 12 ? 5 : anchor === 19 ? 11 : 8 },
        { x: 15, y: anchor === 19 ? 11 : anchor === 12 ? 8 : 5, height: anchor === 12 ? 8 : 12 },
      ];
  return (
    <svg {...base(size)}>
      {horizontal ? <path d={`M${anchor} 3v18`} opacity="0.55" /> : <path d={`M3 ${anchor}h18`} opacity="0.55" />}
      {horizontal
        ? bars.map((bar, index) => <rect key={index} {...bar} height="3" rx="1" />)
        : bars.map((bar, index) => <rect key={index} {...bar} width="3" rx="1" />)}
    </svg>
  );
}

export function SettingsIcon({ size = 17 }: IconProps) {
  return (
    <svg {...base(size)}>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.09a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.09a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.02Z" />
    </svg>
  );
}

export function PaletteIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M12 21a9 9 0 1 1 9-9c0 2.2-1.5 3.4-3.2 3.4h-1.9a2.1 2.1 0 0 0-1.5 3.6c.4.4.6.9.6 1.4 0 .9-.9 1.6-2 1.6Z" />
      <circle cx="7.6" cy="12.4" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="9.3" cy="8.4" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="13.6" cy="7" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="17.2" cy="9.9" r="1.15" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function DropletIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M12 3.2s6 6.2 6 10.3a6 6 0 0 1-12 0C6 9.4 12 3.2 12 3.2Z" />
      <path d="M9.2 13.8a2.9 2.9 0 0 0 2.6 3" />
    </svg>
  );
}

/** Pipette — the pick-colour-from-screen affordance on paint rows. */
export function EyedropperIcon({ size = 13 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="m2 22 1-1h3l9-9" />
      <path d="M3 21v-3l9-9" />
      <path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z" />
    </svg>
  );
}

export function InfoIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 11v5" />
      <circle cx="12" cy="7.9" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function PlayIcon({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6.5 4.8a1.2 1.2 0 0 1 1.84-1.02l11.4 7.2a1.2 1.2 0 0 1 0 2.04l-11.4 7.2A1.2 1.2 0 0 1 6.5 19.2V4.8Z" />
    </svg>
  );
}

export function PauseIcon({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="5.5" y="4.5" width="4.5" height="15" rx="1.2" />
      <rect x="14" y="4.5" width="4.5" height="15" rx="1.2" />
    </svg>
  );
}

export function RestartIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

export function ArrowLeftIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M19 12H5" />
      <path d="m12 19-7-7 7-7" />
    </svg>
  );
}

export function DuplicateIcon({ size = 14 }: IconProps) {
  return (
    <svg {...base(size)}>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M5.5 15.5H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8.5a2 2 0 0 1 2 2v.5" />
    </svg>
  );
}

/** Figma-style uniform Scale (K) tool icon: diagonal opposing scale arrows. */
export function ScaleIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base(size)}>
      <path d="M14 4h6v6" />
      <path d="M20 4 13.5 10.5" />
      <path d="M10 20H4v-6" />
      <path d="M4 20 10.5 13.5" />
    </svg>
  );
}

export function TextAlignIcon({
  align,
  size = 14,
}: IconProps & { readonly align: 'left' | 'center' | 'right' }) {
  return (
    <svg {...base(size)} aria-hidden="true">
      {align === 'left' ? (
        <>
          <path d="M4 6h16" />
          <path d="M4 12h11" />
          <path d="M4 18h14" />
        </>
      ) : align === 'center' ? (
        <>
          <path d="M4 6h16" />
          <path d="M6.5 12h11" />
          <path d="M5 18h14" />
        </>
      ) : (
        <>
          <path d="M4 6h16" />
          <path d="M9 12h11" />
          <path d="M6 18h14" />
        </>
      )}
    </svg>
  );
}

export function VerticalAlignIcon({
  align,
  size = 14,
}: IconProps & { readonly align: 'top' | 'middle' | 'bottom' }) {
  return (
    <svg {...base(size)} aria-hidden="true">
      {align === 'top' ? (
        <>
          <path d="M5 5h14" />
          <path d="M12 9v10" />
          <path d="m8.5 12.5 3.5-3.5 3.5 3.5" />
        </>
      ) : align === 'middle' ? (
        <>
          <path d="M5 12h14" />
          <path d="M12 4v5" />
          <path d="m9.5 6.5 2.5 2.5 2.5-2.5" />
          <path d="M12 20v-5" />
          <path d="m9.5 17.5 2.5-2.5 2.5 2.5" />
        </>
      ) : (
        <>
          <path d="M5 19h14" />
          <path d="M12 15V5" />
          <path d="m8.5 11.5 3.5 3.5 3.5-3.5" />
        </>
      )}
    </svg>
  );
}

export function RotationIcon({ size = 13 }: IconProps) {
  return (
    <svg {...base(size)} aria-hidden="true">
      <path d="M5 19h14" />
      <path d="M5 19 16 6" />
      <path d="M11.5 19a6.5 6.5 0 0 0-2.4-5" />
    </svg>
  );
}

export function CornerRadiusIcon({ size = 13 }: IconProps) {
  return (
    <svg {...base(size)} aria-hidden="true">
      <path d="M5 19V11a6 6 0 0 1 6-6h8" />
    </svg>
  );
}

export function OpacityIcon({ size = 13 }: IconProps) {
  return (
    <svg {...base(size)} aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" stroke="none" opacity="0.45" />
    </svg>
  );
}
