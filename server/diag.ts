/** Tiny ring buffer of recent server activity, printed when the event loop stalls. */
const recent: string[] = [];
export function mark(label: string) {
  recent.push(`${new Date().toISOString().slice(11, 23)} ${label}`);
  if (recent.length > 12) recent.shift();
}
export const recentActivity = () => recent.join('\n    ');
