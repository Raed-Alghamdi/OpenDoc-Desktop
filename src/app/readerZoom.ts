import { useEffect, useRef, type RefObject } from 'react';

// The reader's zoom: the sizes of its list, and Ctrl with the wheel (or a pinch on a trackpad, which the browser reports
// the same way), which steps through them as other PDF readers do.

export const zoomSizes = ['0.75', '1', '1.25', '1.5', '2', '3'] as const;
export const zoomItems = [{ value: 'fit', label: 'Fit width' }, ...zoomSizes.map(value => ({ value, label: `${Number(value) * 100}%` }))];

/** The next size up (1) or down (-1) from a choice; `shown` is the scale of the pages now, which "Fit width" needs. */
export function zoomStep(zoom: string, shown: number, direction: 1 | -1) {
  const scale = zoom === 'fit' ? shown : Number(zoom);
  const next = direction > 0 ? zoomSizes.find(size => Number(size) > scale + 0.005) : [...zoomSizes].reverse().find(size => Number(size) < scale - 0.005);
  return next ?? zoom;
}

/** One mouse notch is about 100; a pinch arrives in many small parts, which are added up to this. */
const notch = 40;

export function useWheelZoom(target: RefObject<HTMLElement | null>, shown: number, setZoom: (update: (zoom: string) => string) => void) {
  const scale = useRef(shown);
  scale.current = shown;
  useEffect(() => {
    const element = target.current;
    if (!element) return;
    let travelled = 0;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      travelled += event.deltaMode ? event.deltaY * notch : event.deltaY;
      if (Math.abs(travelled) < notch) return;
      const direction = travelled < 0 ? 1 : -1;
      travelled = 0;
      setZoom(zoom => zoomStep(zoom, scale.current, direction));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [target, setZoom]);
}
