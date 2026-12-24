interface IconProps {
  readonly size?: number;
}

export function SkipStartIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.5" y="3" width="1.8" height="10" rx="0.9" fill="currentColor" />
      <path d="M12.8 3.6a.7.7 0 0 1 1 .62v7.56a.7.7 0 0 1-1 .62L6.2 8.62a.7.7 0 0 1 0-1.24l6.6-3.78Z" fill="currentColor" />
    </svg>
  );
}

export function PrevKeyIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M5.5 8L2.5 5.2v5.6L5.5 8Z" fill="currentColor" />
      <rect x="10.2" y="4.2" width="5.4" height="5.4" rx="1" transform="rotate(45 10.2 4.2)" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function NextKeyIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5.8" y="4.2" width="5.4" height="5.4" rx="1" transform="rotate(45 5.8 4.2)" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.5 8l3-2.8v5.6L10.5 8Z" fill="currentColor" />
    </svg>
  );
}

export function PauseIcon({ size = 12 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="3.5" y="2.8" width="3.2" height="10.4" rx="1" fill="currentColor" />
      <rect x="9.3" y="2.8" width="3.2" height="10.4" rx="1" fill="currentColor" />
    </svg>
  );
}

export function LoopIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 6.5A3.5 3.5 0 0 1 6.5 3h5.2M10.2 1.5L12 3l-1.8 1.5M13 9.5A3.5 3.5 0 0 1 9.5 13H4.3M5.8 11.5L4 13l1.8 1.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function MotionPathIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 12.5C4.5 5 11.5 11 13 3.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeDasharray="2.2 2"
        strokeLinecap="round"
      />
      <rect x="3" y="10.5" width="2.8" height="2.8" rx="0.5" transform="rotate(45 3 10.5)" fill="currentColor" />
      <rect x="13" y="1.5" width="2.8" height="2.8" rx="0.5" transform="rotate(45 13 1.5)" fill="currentColor" />
    </svg>
  );
}

export function OnionSkinIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="6.2" cy="8" r="3.8" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.8" opacity="0.65" />
      <circle cx="9.8" cy="8" r="3.8" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function DopeSheetIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <line x1="2.5" y1="5" x2="13.5" y2="5" stroke="currentColor" strokeWidth="1.2" opacity="0.45" />
      <line x1="2.5" y1="11" x2="13.5" y2="11" stroke="currentColor" strokeWidth="1.2" opacity="0.45" />
      <rect x="5" y="3" width="2.8" height="2.8" rx="0.5" transform="rotate(45 5 3)" fill="currentColor" />
      <rect x="11" y="3" width="2.8" height="2.8" rx="0.5" transform="rotate(45 11 3)" fill="currentColor" />
      <rect x="8" y="9" width="2.8" height="2.8" rx="0.5" transform="rotate(45 8 9)" fill="currentColor" />
    </svg>
  );
}

export function CurveGraphIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 13C6.5 13 6 3 13.5 3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="2.5" cy="13" r="1.4" fill="currentColor" />
      <circle cx="13.5" cy="3" r="1.4" fill="currentColor" />
    </svg>
  );
}

export function EyeVisibleIcon({ size = 12, muted = false }: IconProps & { readonly muted?: boolean }) {
  if (muted) {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M2.2 8c1.5-2.6 3.6-4 5.8-4 1.1 0 2.1.3 3 .9M13.8 8c-.9 1.5-2 2.6-3.3 3.3M2.5 2.5l11 11"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M1.8 8C3.3 5.2 5.4 3.8 8 3.8S12.7 5.2 14.2 8c-1.5 2.8-3.6 4.2-6.2 4.2S3.3 10.8 1.8 8Z"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <circle cx="8" cy="8" r="1.8" fill="currentColor" />
    </svg>
  );
}

export function DiamondKeyIcon({ size = 11, filled = false }: IconProps & { readonly filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <rect
        x="6"
        y="1.4"
        width="6.5"
        height="6.5"
        rx="1.1"
        transform="rotate(45 6 1.4)"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function ExportMotionIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.5v7.2M5.2 5.3L8 2.5l2.8 2.8M3 10.2v2.1a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2v-2.1"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CloseSmallIcon({ size = 11 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function PanelCollapseIcon({
  size = 13,
  side = 'left',
}: IconProps & { readonly side?: 'left' | 'right' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.3" />
      {side === 'left' ? (
        <path d="M5.8 2.8v10.4" stroke="currentColor" strokeWidth="1.3" />
      ) : (
        <path d="M10.2 2.8v10.4" stroke="currentColor" strokeWidth="1.3" />
      )}
    </svg>
  );
}

export function StageGridIcon({ size = 13 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 5.8h11M2.5 10.2h11M5.8 2.5v11M10.2 2.5v11"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ExpandTimelineIcon({
  size = 13,
  expanded = false,
}: IconProps & { readonly expanded?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {expanded ? (
        <path
          d="M4.5 6.5L8 10l3.5-3.5M4.5 11.5h7"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M4.5 9.5L8 6l3.5 3.5M4.5 4.5h7"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/** Bespoke micro-diagrams for the 8 one-click Motion Presets. */
export function PresetGlyph({
  id,
  size = 18,
}: {
  readonly id:
    | 'fade-in'
    | 'fade-out'
    | 'slide-up'
    | 'slide-right'
    | 'pop-in'
    | 'bounce'
    | 'spin-360'
    | 'pulse-glow'
    | 'auto-type';
  readonly size?: number;
}) {
  switch (id) {
    case 'fade-in':
      return (
        <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <rect x="2" y="5" width="4" height="8" rx="1" fill="currentColor" opacity="0.22" />
          <rect x="7" y="5" width="4" height="8" rx="1" fill="currentColor" opacity="0.55" />
          <rect x="12" y="5" width="4" height="8" rx="1" fill="currentColor" />
        </svg>
      );
    case 'fade-out':
      return (
        <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <rect x="2" y="5" width="4" height="8" rx="1" fill="currentColor" />
          <rect x="7" y="5" width="4" height="8" rx="1" fill="currentColor" opacity="0.55" />
          <rect x="12" y="5" width="4" height="8" rx="1" fill="currentColor" opacity="0.22" />
        </svg>
      );
    case 'slide-up':
      return (
        <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M9 14V4.5M5.5 7.8L9 4.2l3.5 3.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="4.5" y1="15" x2="13.5" y2="15" stroke="currentColor" strokeWidth="1.2" opacity="0.38" strokeLinecap="round" />
        </svg>
      );
    case 'slide-right':
      return (
        <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M4 9h9.5M10.2 5.5L13.8 9l-3.6 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="3" y1="5" x2="3" y2="13" stroke="currentColor" strokeWidth="1.2" opacity="0.38" strokeLinecap="round" />
        </svg>
      );
    case 'pop-in':
      return (
        <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <rect x="6" y="6" width="6" height="6" rx="1.2" stroke="currentColor" strokeWidth="1.2" opacity="0.4" />
          <rect x="3" y="3" width="12" height="12" rx="2.4" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case 'bounce':
      return (
        <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M2.5 13.5C5 4.5 9.5 4.5 11.5 13.5C12.8 9 14.5 9 15.8 13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="7" cy="6.2" r="1.5" fill="currentColor" />
        </svg>
      );
    case 'spin-360':
      return (
        <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M13.8 9a4.8 4.8 0 1 1-1.3-3.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M13 3.2v2.8h-2.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'pulse-glow':
      return (
        <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <circle cx="9" cy="9" r="6.2" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2 2" opacity="0.5" />
          <circle cx="9" cy="9" r="3.4" fill="currentColor" />
        </svg>
      );
    case 'auto-type':
      return (
        <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M3.5 5H10.5M7 5V13.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <line x1="13.5" y1="4" x2="13.5" y2="14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.85" />
        </svg>
      );
  }
}

/** Blender-style Transform properties icon (bounding box with corner ticks) */
export function RailTransformIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
      <path d="M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Material & Appearance droplet swatch icon */
export function RailMaterialIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.1C8 2.1 3.3 7.1 3.3 10.1a4.7 4.7 0 0 0 9.4 0C12.7 7.1 8 2.1 8 2.1Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path
        d="M5.7 10.2a2.4 2.4 0 0 0 2.1 2.3"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Blender-style Motion Presets / Action icon */
export function RailPresetsIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2.2L10 6l3.8 2L10 10l-2 3.8L6 10 2.2 8 6 6l2-3.8Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
    </svg>
  );
}

/** Blender-style Design / Layout & Typography properties icon */
export function RailDesignIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <line x1="2.5" y1="4.5" x2="13.5" y2="4.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="5.5" cy="4.5" r="1.6" fill="currentColor" />
      <line x1="2.5" y1="8.2" x2="13.5" y2="8.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="10.5" cy="8.2" r="1.6" fill="currentColor" />
      <line x1="2.5" y1="11.9" x2="13.5" y2="11.9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="7" cy="11.9" r="1.6" fill="currentColor" />
    </svg>
  );
}

/** Classic After Effects Stopwatch icon (hollow = static, filled/accent = armed) */
export function StopwatchIcon({ size = 12, armed = false }: IconProps & { readonly armed?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6.2 1.8h3.6M8 1.8v1.9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle
        cx="8"
        cy="9"
        r="5.1"
        stroke="currentColor"
        strokeWidth="1.35"
        fill={armed ? 'currentColor' : 'none'}
        fillOpacity={armed ? '0.18' : undefined}
      />
      <path d="M8 6.4V9l2 1.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** After Effects Solo switch dot icon */
export function SoloIcon({ size = 11, active = false }: IconProps & { readonly active?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="4.6" stroke="currentColor" strokeWidth="1.3" />
      {active ? <circle cx="7" cy="7" r="2.2" fill="currentColor" /> : null}
    </svg>
  );
}

/** Compact timeline Lock switch icon */
export function LockSmallIcon({ size = 11, locked = false }: IconProps & { readonly locked?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <rect
        x="3"
        y="6.2"
        width="8"
        height="5.6"
        rx="1.2"
        stroke="currentColor"
        strokeWidth="1.25"
        fill={locked ? 'currentColor' : 'none'}
        fillOpacity={locked ? '0.2' : undefined}
      />
      <path
        d={locked ? 'M4.8 6.2V4.6a2.2 2.2 0 0 1 4.4 0v1.6' : 'M4.8 6.2V4.6a2.2 2.2 0 0 1 4.2-.8'}
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Minimal left/right keyframe jump chevron */
export function StepArrowIcon({ size = 9, dir }: IconProps & { readonly dir: 'prev' | 'next' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path
        d={dir === 'prev' ? 'M6.8 2L3.2 5l3.6 3' : 'M3.2 2L6.8 5l-3.6 3'}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}


