import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface StudioSelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly meta?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export interface StudioSelectProps<T extends string = string> {
  readonly value: T;
  readonly options: readonly StudioSelectOption<T>[];
  readonly onChange: (nextValue: T) => void;
  readonly ariaLabel?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly size?: 'sm' | 'md' | undefined;
  readonly testId?: string | undefined;
}

/**
 * Unified Studio custom dropdown replacing unstyled browser-native `<select>` controls.
 * Portal-mounted with viewport clamping, keyboard navigation, and custom themed scrollbars.
 */
export function StudioSelect<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = 'Select…',
  disabled = false,
  className = '',
  size = 'md',
  testId,
}: StudioSelectProps<T>) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<{
    readonly top: number;
    readonly left: number;
    readonly minWidth: number;
    readonly maxHeight: number;
  }>({ top: 0, left: 0, minWidth: 160, maxHeight: 280 });

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value],
  );

  useEffect(() => {
    if (!open) return;
    const idx = options.findIndex((opt) => opt.value === value && !opt.disabled);
    setHighlightIndex(idx >= 0 ? idx : 0);
  }, [open, options, value]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (trigger === null) return;
    const rect = trigger.getBoundingClientRect();
    const margin = 8;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const desiredHeight = Math.min(280, Math.max(80, options.length * 32 + 12));
    const openUp = spaceBelow < Math.min(desiredHeight, 160) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(100, Math.min(280, openUp ? spaceAbove - 4 : spaceBelow - 4));
    const actualHeight = Math.min(desiredHeight, maxHeight);
    const top = openUp
      ? Math.max(margin, rect.top - actualHeight - 4)
      : Math.min(window.innerHeight - actualHeight - margin, rect.bottom + 4);
    const minWidth = Math.max(rect.width, 150);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - minWidth - margin));
    setMenuStyle({ top, left, minWidth, maxHeight });
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node) {
        if (triggerRef.current?.contains(target)) return;
        if (menuRef.current?.contains(target)) return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setHighlightIndex((cur) => {
          if (options.length === 0) return 0;
          for (let step = 1; step <= options.length; step++) {
            const next = (cur + step) % options.length;
            if (!options[next]?.disabled) return next;
          }
          return cur;
        });
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setHighlightIndex((cur) => {
          if (options.length === 0) return 0;
          for (let step = 1; step <= options.length; step++) {
            const next = (cur - step + options.length) % options.length;
            if (!options[next]?.disabled) return next;
          }
          return cur;
        });
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const picked = options[highlightIndex];
        if (picked !== undefined && !picked.disabled) {
          onChange(picked.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    const onScrollOrResize = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [highlightIndex, onChange, open, options]);

  useEffect(() => {
    if (!open || menuRef.current === null) return;
    const item = menuRef.current.querySelector<HTMLElement>(`[data-opt-index="${highlightIndex}"]`);
    if (typeof item?.scrollIntoView === 'function') {
      item.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightIndex, open]);

  const menu = open ? (
    <div
      ref={menuRef}
      className="studio-select-menu"
      role="listbox"
      aria-label={ariaLabel}
      style={{
        top: menuStyle.top,
        left: menuStyle.left,
        minWidth: menuStyle.minWidth,
        maxHeight: menuStyle.maxHeight,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {options.length === 0 ? (
        <div className="studio-select-empty">No options</div>
      ) : (
        options.map((opt, idx) => {
          const isSelected = opt.value === value;
          const isHighlighted = idx === highlightIndex;
          return (
            <button
              key={`${opt.value}-${idx}`}
              type="button"
              role="option"
              aria-selected={isSelected}
              disabled={opt.disabled}
              data-opt-index={idx}
              className={`studio-select-option${isSelected ? ' is-selected' : ''}${
                isHighlighted ? ' is-highlighted' : ''
              }`}
              onMouseEnter={() => {
                if (!opt.disabled) setHighlightIndex(idx);
              }}
              onClick={() => {
                if (opt.disabled) return;
                onChange(opt.value);
                setOpen(false);
                triggerRef.current?.focus();
              }}
            >
              <span className="studio-select-option-check" aria-hidden="true">
                {isSelected ? (
                  <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                    <path
                      d="M2.2 6.3L4.8 8.9L9.8 3.5"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                ) : null}
              </span>
              <span className="studio-select-option-label">{opt.label}</span>
              {opt.meta !== undefined ? (
                <span className="studio-select-option-meta">{opt.meta}</span>
              ) : null}
            </button>
          );
        })
      )}
    </div>
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-testid={testId}
        disabled={disabled}
        className={`studio-select-trigger is-${size}${open ? ' is-open' : ''}${
          className ? ` ${className}` : ''
        }`}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className={`studio-select-value${selectedOption === undefined ? ' is-placeholder' : ''}`}>
          {selectedOption?.label ?? placeholder}
        </span>
        <span className="studio-select-chevron" aria-hidden="true">
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
            <path
              d="M3 4.5L6 7.5L9 4.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>
      {menu !== null && typeof document !== 'undefined' && document.body !== null
        ? createPortal(menu, document.body)
        : menu}
    </>
  );
}
