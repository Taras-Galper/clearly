/** Local-date helpers. Due dates are plain YYYY-MM-DD strings in local time. */

export function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function today(): string {
  return toISODate(new Date());
}

export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return toISODate(new Date(y, m - 1, d + n));
}

export function fromISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** "Today", "Tomorrow", "Fri", "Mar 4", "Mar 4, 2027". */
export function formatDue(date: string | null, time?: string | null): string {
  if (!date) return '';
  const t = today();
  let label: string;
  if (date === t) label = 'Today';
  else if (date === addDays(t, 1)) label = 'Tomorrow';
  else if (date === addDays(t, -1)) label = 'Yesterday';
  else {
    const d = fromISODate(date);
    const diff = (d.getTime() - fromISODate(t).getTime()) / 86_400_000;
    if (diff > 0 && diff < 7) label = d.toLocaleDateString(undefined, { weekday: 'short' });
    else
      label = d.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
      });
  }
  return time ? `${label} ${time}` : label;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
