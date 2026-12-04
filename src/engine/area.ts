// Contesto dell'area in cui si valutano le regole: fuso orario, calendario festivo, senso di circolazione.
// Il motore era nato per Milano (Europe/Rome, festività italiane): ora ogni area caricata imposta il suo contesto.
// Default: Milano, così i test e il pacchetto città esistente si comportano come prima.

export interface AreaContext {
  /** Codice ISO 3166-1 alpha-2 del paese, se noto (es. "IT"). */
  country: string | null;
  /** Fuso orario IANA in cui leggere gli orari delle regole (es. "Europe/Rome"). */
  tz: string;
  /** Calendario delle festività ("IT", "IT-MI"); null = non lo conosciamo: le regole che dipendono dai festivi diventano incerte. */
  calendar: string | null;
  /** Circolazione a sinistra (Regno Unito, Giappone, …): cambia il costo delle svolte. */
  leftHand: boolean;
}

export const MILANO_CONTEXT: AreaContext = { country: 'IT', tz: 'Europe/Rome', calendar: 'IT-MI', leftHand: false };

let current: AreaContext = MILANO_CONTEXT;

export function setArea(c: AreaContext): void { current = c; }
export function area(): AreaContext { return current; }
/** Esegue fn con un contesto temporaneo (es. per valutare le zone di un'altra area). */
export function withArea<T>(c: AreaContext, fn: () => T): T {
  const prev = current;
  current = c;
  try { return fn(); } finally { current = prev; }
}
