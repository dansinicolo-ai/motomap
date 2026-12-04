// Festività che sospendono Area B / Area C. Fonte delle date: calendario civile italiano.
// La festa del patrono di Milano (7 dicembre, Sant'Ambrogio) è inclusa per l'area IT-MI:
// che Area B/C siano spente quel giorno è da verificare sull'ordinanza vigente (vedi data/sources.json).
// Il 4 ottobre (San Francesco) è festività nazionale dal 2026 secondo la legge del 2025: anch'esso da verificare.

function easterSunday(y: number): Date {
  // Algoritmo di Meeus/Jones/Butcher
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
}

const fixed = ['01-01', '01-06', '04-25', '05-01', '06-02', '08-15', '11-01', '12-08', '12-25', '12-26'];

/** Calendari festivi che sappiamo calcolare. Per gli altri paesi i festivi sono "non noti". */
export function supportsCalendar(calendar: string | null): calendar is string {
  return calendar === 'IT' || calendar === 'IT-MI';
}

export function isHoliday(ymd: string, calendar = 'IT-MI'): boolean {
  const [y, m, d] = ymd.split('-').map(Number);
  const md = ymd.slice(5);
  if (fixed.includes(md)) return true;
  if (y >= 2026 && md === '10-04') return true;
  const e = easterSunday(y);
  const em = new Date(e.getTime() + 864e5); // Lunedì dell'Angelo
  if (em.getUTCMonth() + 1 === m && em.getUTCDate() === d) return true;
  if (calendar === 'IT-MI' && md === '12-07') return true;
  return false;
}
