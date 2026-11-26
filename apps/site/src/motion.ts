import { useEffect, useRef, useState, type RefObject } from 'react';

/** True when index.html decided motion is welcome (no "reduce motion" preference). */
export function motionOn(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('motion');
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * Reveals every `[data-reveal]` element once it scrolls into view by adding `.is-in`.
 * `data-i` staggers siblings. The stagger is applied here (not as a CSS transition-delay)
 * so hover transitions on the same element stay instant afterwards.
 */
export function useRevealOnScroll(): void {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));
    if (!motionOn() || !('IntersectionObserver' in window)) {
      els.forEach((el) => el.classList.add('is-in'));
      return;
    }
    const timers: number[] = [];
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          io.unobserve(el);
          const delay = Number(el.dataset.i ?? 0) * 90;
          timers.push(window.setTimeout(() => el.classList.add('is-in'), delay));
        }
      },
      { threshold: 0.15, rootMargin: '0px 0px -6% 0px' },
    );
    els.forEach((el) => io.observe(el));
    return () => {
      io.disconnect();
      timers.forEach(clearTimeout);
    };
  }, []);
}

/** Observes one element. With `once`, it latches true the first time the element is seen. */
export function useInView<T extends Element>(once = true, threshold = 0.3): [RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !('IntersectionObserver' in window)) {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.isIntersecting) {
          setInView(true);
          if (once) io.disconnect();
        } else if (!once) {
          setInView(false);
        }
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [once, threshold]);
  return [ref, inView];
}

/**
 * Counts from 0 up to `target` once `run` turns true. Without motion it returns the target straight away,
 * so the real number is always what renders first for reduced-motion users.
 */
export function useCountUp(target: number, run: boolean, duration = 1400, delay = 0): number {
  const [value, setValue] = useState(() => (motionOn() ? 0 : target));
  useEffect(() => {
    if (!motionOn()) {
      setValue(target);
      return;
    }
    if (!run) return;
    let raf = 0;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now;
      const t = Math.min(1, (now - start) / duration);
      setValue(Math.round(target * easeOut(t)));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    const timer = window.setTimeout(() => (raf = requestAnimationFrame(tick)), delay);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [target, run, duration, delay]);
  return value;
}

export const naira = (n: number) => '₦' + n.toLocaleString('en-US');
