// Interprete di un sottoinsieme della sintassi OSM opening_hours, usato sia per i tag
// :conditional di OpenStreetMap sia per gli orari delle nostre regole.
// Tutto ciò che non riconosciamo restituisce 'unknown': il chiamante lo tratta come incerto.
import { isHoliday, supportsCalendar } from './holidays';
import { area } from './area';
import { localTime, previousDay, type LocalTime } from './time';

export type Tri = true | false | 'unknown';

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Rule { months: number[] | null; days: number[] | null; ph: boolean; off: boolean; ranges: [number, number][] }

function expandRange<T>(list: T[], a: number, b: number): number[] {
  const out: number[] = [];
  for (let i = a; ; i = (i + 1) % list.length) { out.push(i); if (i === b) break; }
  return out;
}

function parseTime(s: string): number | null {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 24 || mi > 59) return null;
  return h * 60 + mi;
}

/** Restituisce null se l'espressione contiene costrutti non supportati. */
export function parseOpeningHours(expr: string): Rule[] | null {
  const rules: Rule[] = [];
  for (const raw of expr.split(';')) {
    const part = raw.trim().replace(/\s*-\s*/g, '-').replace(/\s*,\s*/g, ',');
    if (!part) continue;
    const r: Rule = { months: null, days: null, ph: false, off: false, ranges: [] };
    for (const tok of part.split(/\s+/)) {
      if (tok === 'off' || tok === 'closed') { r.off = true; continue; }
      if (tok === '24/7') { r.ranges.push([0, 1440]); continue; }
      const items = tok.split(',');
      if (items.every(i => /^\d{1,2}[:.]\d{2}-\d{1,2}[:.]\d{2}$/.test(i))) {
        for (const i of items) {
          const [a, b] = i.split('-').map(parseTime);
          if (a == null || b == null) return null;
          r.ranges.push([a, b]);
        }
        continue;
      }
      if (items.every(i => /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))?$/.test(i))) {
        r.months = items.flatMap(i => { const [a, b] = i.split('-'); return expandRange(MONTHS, MONTHS.indexOf(a), MONTHS.indexOf(b ?? a)).map(x => x + 1); });
        continue;
      }
      if (items.every(i => /^(Mo|Tu|We|Th|Fr|Sa|Su|PH)(-(Mo|Tu|We|Th|Fr|Sa|Su))?$/.test(i))) {
        const ds: number[] = [];
        for (const i of items) {
          if (i === 'PH') { r.ph = true; continue; }
          const [a, b] = i.split('-');
          ds.push(...expandRange(DAYS, DAYS.indexOf(a), DAYS.indexOf(b ?? a)));
        }
        r.days = ds.length ? ds : r.ph ? [] : null;
        continue;
      }
      return null; // token sconosciuto: non fingiamo di capirlo
    }
    if (!r.off && r.ranges.length === 0) r.ranges.push([0, 1440]); // es. "Mo-Fr" = tutto il giorno
    rules.push(r);
  }
  return rules.length ? rules : null;
}

function applies(r: Rule, t: LocalTime, cal: string): boolean {
  if (r.months && !r.months.includes(t.month)) return false;
  const hol = isHoliday(t.ymd, cal);
  if (r.ph && hol) return true;
  if (r.days === null) return !r.ph;
  return r.days.includes(t.weekday);
}

/** La fascia oraria è attiva nell'istante d? */
/** Le regole citano i festivi (PH) ma non conosciamo il calendario dell'area: l'esito non è affidabile. */
export function needsUnknownHolidays(rules: Rule[], cal: string | null = area().calendar): boolean {
  return !supportsCalendar(cal) && rules.some(r => r.ph);
}

export function isActive(rules: Rule[], d: Date, cal: string = area().calendar ?? 'none'): boolean {
  const today = localTime(d), yest = localTime(previousDay(d));
  // Regola valida oggi: vince l'ultima che si applica al giorno (semantica OSM).
  let todayRule: Rule | null = null, yestRule: Rule | null = null;
  for (const r of rules) { if (applies(r, today, cal)) todayRule = r; if (applies(r, yest, cal)) yestRule = r; }
  if (todayRule && !todayRule.off) {
    for (const [a, b] of todayRule.ranges) {
      if (a < b ? today.minutes >= a && today.minutes < b : today.minutes >= a) return true;
    }
  }
  // Coda dopo mezzanotte di una fascia iniziata ieri (es. 20:00-07:00)
  if (yestRule && !yestRule.off) {
    for (const [a, b] of yestRule.ranges) if (a >= b && today.minutes < b) return true;
  }
  return false;
}

export function evalOpeningHours(expr: string, d: Date, cal: string | null = area().calendar): Tri {
  const rules = parseOpeningHours(expr);
  if (!rules || needsUnknownHolidays(rules, cal)) return 'unknown';
  return isActive(rules, d, cal ?? 'none');
}

/** Divide "no @ (Mo-Fr 07:30-19:30); yes @ (…)" rispettando parentesi e virgolette. */
export function splitConditional(v: string): { value: string; cond: string }[] {
  const parts: string[] = [];
  let depth = 0, q = false, cur = '';
  for (const ch of v) {
    if (ch === '"') q = !q;
    if (!q && ch === '(') depth++;
    if (!q && ch === ')') depth--;
    if (!q && depth === 0 && ch === ';') { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map(p => {
    const i = p.indexOf('@');
    if (i < 0) return { value: p.trim(), cond: '' };
    let cond = p.slice(i + 1).trim();
    if (cond.startsWith('(') && cond.endsWith(')')) cond = cond.slice(1, -1).trim();
    return { value: p.slice(0, i).trim(), cond };
  });
}

/** Valuta una condizione OSM: solo condizioni temporali, il resto è 'unknown'. */
export function evalCondition(cond: string, d: Date): Tri {
  if (!cond || /"|<|>|=|\bAND\b|\bEXCEPT\b|weight|emission|wet|event|stay|length|width|height/i.test(cond)) return 'unknown';
  return evalOpeningHours(cond, d);
}
