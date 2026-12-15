import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/**
 * Drag-and-drop for the board that works with a mouse, a finger or a pen.
 *
 * The browser's native drag events never fire on a touchscreen, so this drives
 * everything from pointer events instead. On touch you press and hold a card to
 * pick it up, which leaves normal scrolling alone until then; with a mouse a
 * small movement starts the drag. A floating copy follows the pointer, the board
 * auto-scrolls near its edges, and dropping commits the move.
 */

const LONG_PRESS_MS = 200; // touch: hold this long to pick a card up
const TOUCH_CANCEL = 12; // touch: moving more than this before the hold means "scroll, not drag"
const MOUSE_START = 5; // mouse/pen: start the drag after this much movement
const EDGE = 56; // within this many px of the board edge, auto-scroll
const EDGE_SPEED = 18; // px per frame at the very edge

export interface CardDrop {
  sectionId: string;
  index: number;
}

export interface Ghost {
  html: string;
  w: number;
  h: number;
  x: number;
  y: number;
}

export interface BoardDrag {
  cardId: string | null;
  columnId: string | null;
  cardDrop: CardDrop | null;
  columnDrop: number | null;
  ghost: Ghost | null;
  startCard: (e: ReactPointerEvent, id: string) => void;
  startColumn: (e: ReactPointerEvent, id: string) => void;
}

interface Commit {
  card: (sectionId: string, index: number, id: string) => void;
  column: (index: number, id: string) => void;
}

interface Pending {
  kind: 'card' | 'column';
  id: string;
  el: HTMLElement;
  pointerId: number;
  touch: boolean;
  startX: number;
  startY: number;
  offX: number; // pointer position inside the element, so the copy sits under the finger
  offY: number;
  w: number;
  h: number;
  html: string;
  active: boolean;
  timer: number;
}

/** The column element under a point, and the card slot within it. */
function cardTargetAt(x: number, y: number, draggedId: string): CardDrop | null {
  const col = document.elementsFromPoint(x, y).find((el) => el.matches('.column[data-col]')) as HTMLElement | undefined;
  if (!col) return null;
  const sectionId = col.getAttribute('data-col')!;
  const cards = [...col.querySelectorAll<HTMLElement>('.card[data-card]')].filter(
    (c) => c.getAttribute('data-card') !== draggedId,
  );
  let index = cards.findIndex((c) => {
    const r = c.getBoundingClientRect();
    return y < r.top + r.height / 2;
  });
  if (index < 0) index = cards.length;
  return { sectionId, index };
}

/** Which gap between columns a point sits over. */
function columnTargetAt(board: HTMLElement, x: number, draggedId: string): number {
  const cols = [...board.querySelectorAll<HTMLElement>('.column[data-col]')].filter(
    (c) => c.getAttribute('data-col') !== draggedId,
  );
  const i = cols.findIndex((c) => {
    const r = c.getBoundingClientRect();
    return x < r.left + r.width / 2;
  });
  return i < 0 ? cols.length : i;
}

export function useBoardDrag(boardRef: RefObject<HTMLElement | null>, commit: Commit): BoardDrag {
  const [cardId, setCardId] = useState<string | null>(null);
  const [columnId, setColumnId] = useState<string | null>(null);
  const [cardDrop, setCardDrop] = useState<CardDrop | null>(null);
  const [columnDrop, setColumnDrop] = useState<number | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);

  const commitRef = useRef(commit);
  commitRef.current = commit;
  // The effect fills these in; the returned callbacks delegate to them so they
  // stay stable while all the moving parts live in one place.
  const starters = useRef<{ card: BoardDrag['startCard']; column: BoardDrag['startColumn'] }>({
    card: () => {},
    column: () => {},
  });

  useEffect(() => {
    let pend: Pending | null = null;
    const point = { x: 0, y: 0 };
    const drop: { card: CardDrop | null; column: number | null } = { card: null, column: null };
    let raf = 0;

    const stopTouchScroll = (e: TouchEvent) => e.preventDefault();

    const teardown = () => {
      if (pend) {
        clearTimeout(pend.timer);
        try {
          pend.el.releasePointerCapture(pend.pointerId);
        } catch {
          /* already released */
        }
      }
      pend = null;
      drop.card = null;
      drop.column = null;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      document.removeEventListener('touchmove', stopTouchScroll);
      document.body.classList.remove('board-dragging');
      setCardId(null);
      setColumnId(null);
      setCardDrop(null);
      setColumnDrop(null);
      setGhost(null);
    };

    const autoScroll = () => {
      raf = 0;
      const board = boardRef.current;
      if (!pend?.active || !board) return;
      const r = board.getBoundingClientRect();
      const x = point.x;
      let dx = 0;
      if (x < r.left + EDGE) dx = -EDGE_SPEED * Math.min(1, (r.left + EDGE - x) / EDGE);
      else if (x > r.right - EDGE) dx = EDGE_SPEED * Math.min(1, (x - (r.right - EDGE)) / EDGE);
      if (dx) board.scrollLeft += dx;
      raf = requestAnimationFrame(autoScroll);
    };

    const update = () => {
      const board = boardRef.current;
      if (!pend?.active || !board) return;
      setGhost({ html: pend.html, w: pend.w, h: pend.h, x: point.x - pend.offX, y: point.y - pend.offY });
      if (pend.kind === 'card') {
        const t = cardTargetAt(point.x, point.y, pend.id);
        drop.card = t;
        setCardDrop(t);
      } else {
        const t = columnTargetAt(board, point.x, pend.id);
        drop.column = t;
        setColumnDrop(t);
      }
    };

    const activate = () => {
      if (!pend || pend.active) return;
      pend.active = true;
      document.body.classList.add('board-dragging');
      document.addEventListener('touchmove', stopTouchScroll, { passive: false });
      try {
        pend.el.setPointerCapture(pend.pointerId);
      } catch {
        /* capture is best-effort */
      }
      if (pend.kind === 'card') setCardId(pend.id);
      else setColumnId(pend.id);
      if (pend.touch && navigator.vibrate) navigator.vibrate(8);
      update();
      raf = requestAnimationFrame(autoScroll);
    };

    const onMove = (e: PointerEvent) => {
      if (!pend || e.pointerId !== pend.pointerId) return;
      point.x = e.clientX;
      point.y = e.clientY;
      if (pend.active) {
        update();
        return;
      }
      const dist = Math.hypot(e.clientX - pend.startX, e.clientY - pend.startY);
      if (pend.touch) {
        if (dist > TOUCH_CANCEL) teardown(); // a scroll, not a pickup
      } else if (dist > MOUSE_START) {
        activate();
      }
    };

    const onUp = (e: PointerEvent) => {
      if (!pend || e.pointerId !== pend.pointerId) return;
      if (pend.active) {
        if (pend.kind === 'card' && drop.card) {
          commitRef.current.card(drop.card.sectionId, drop.card.index, pend.id);
        } else if (pend.kind === 'column' && drop.column !== null) {
          commitRef.current.column(drop.column, pend.id);
        }
      }
      teardown();
    };

    const begin = (kind: 'card' | 'column', e: ReactPointerEvent, id: string) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return; // left button only
      if (pend) return;
      const el = e.currentTarget as HTMLElement;
      const r = el.getBoundingClientRect();
      const touch = e.pointerType === 'touch';
      point.x = e.clientX;
      point.y = e.clientY;
      pend = {
        kind,
        id,
        el,
        pointerId: e.pointerId,
        touch,
        startX: e.clientX,
        startY: e.clientY,
        offX: e.clientX - r.left,
        offY: e.clientY - r.top,
        w: r.width,
        h: r.height,
        html: el.outerHTML,
        active: false,
        timer: 0,
      };
      if (touch) pend.timer = window.setTimeout(activate, LONG_PRESS_MS);
    };

    starters.current = {
      card: (e, id) => begin('card', e, id),
      column: (e, id) => begin('column', e, id),
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', teardown);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', teardown);
      teardown();
    };
  }, [boardRef]);

  return {
    cardId,
    columnId,
    cardDrop,
    columnDrop,
    ghost,
    startCard: (e, id) => starters.current.card(e, id),
    startColumn: (e, id) => starters.current.column(e, id),
  };
}
