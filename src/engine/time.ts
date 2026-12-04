// Ora locale dell'area in cui valgono le regole (vedi area.ts), indipendente dal fuso del dispositivo.
import { area } from './area';
export interface LocalTime {
  ymd: string; // YYYY-MM-DD
  weekday: number; // 0 = lunedì … 6 = domenica
  minutes: number; // minuti dalla mezzanotte
  month: number; // 1–12
}

const fmts = new Map<string, Intl.DateTimeFormat>();
function fmtFor(tz: string): Intl.DateTimeFormat {
  let f = fmts.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
    } catch { f = fmtFor('UTC'); }
    fmts.set(tz, f);
  }
  return f;
}
const WD: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

export function localTime(d: Date, tz = area().tz): LocalTime {
  const p = Object.fromEntries(fmtFor(tz).formatToParts(d).map(x => [x.type, x.value]));
  return {
    ymd: `${p.year}-${p.month}-${p.day}`,
    weekday: WD[p.weekday as string],
    minutes: Number(p.hour) * 60 + Number(p.minute),
    month: Number(p.month),
  };
}

/** Il giorno prima (serve per le fasce orarie che scavalcano la mezzanotte). */
export function previousDay(d: Date): Date {
  return new Date(d.getTime() - 864e5);
}

export function fmtHM(min: number): string {
  const h = Math.floor(min / 60) % 24, m = Math.round(min % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
