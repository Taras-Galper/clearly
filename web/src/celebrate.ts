/**
 * A small burst of confetti from a checkbox when a task is completed. Pure DOM
 * and CSS, nothing to load; skipped when the person prefers reduced motion.
 */

const COLORS = ['#0f9b8e', '#e0a526', '#e0568b', '#3b82f6', '#3fa34d', '#f0803c'];

export function celebrate(from: Element | null, color?: string) {
  if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = from.getBoundingClientRect();
  const layer = document.createElement('div');
  layer.className = 'burst';
  layer.style.left = `${r.left + r.width / 2}px`;
  layer.style.top = `${r.top + r.height / 2}px`;
  const n = 14;
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    const angle = (Math.PI * 2 * i) / n + Math.random() * 0.4;
    const dist = 22 + Math.random() * 20;
    p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    p.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
    p.style.setProperty('--rot', `${Math.random() * 360}deg`);
    p.style.background = i % 3 === 0 && color ? color : COLORS[i % COLORS.length];
    if (i % 2) p.className = 'dot';
    layer.appendChild(p);
  }
  const ring = document.createElement('b');
  if (color) ring.style.borderColor = color;
  layer.appendChild(ring);
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 700);
}

/** Run a view change inside a View Transition where the browser supports it. */
export function smoothly(update: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    doc.startViewTransition(update);
  } else update();
}
