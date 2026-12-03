// Tipi condivisi del motore Motomap.

/** Esito di una verifica di accesso. "uncertain" = non sappiamo dimostrare né il divieto né il permesso. */
export type Status = 'allow' | 'deny' | 'uncertain';

/** Classe giuridica usata dalle regole. "car" esiste solo per i test di confronto auto/moto. */
export type LegalClass = 'moped' | 'motorcycle' | 'car';

export type VehicleKind = 'ciclomotore' | 'scooter' | 'moto' | 'auto';
export type Propulsion = 'benzina' | 'elettrico' | 'ibrido' | 'diesel';
export type Stroke = '2T' | '4T';
export type Homologation = 'L1e' | 'L3e' | 'L5e' | 'M1';

export interface VehicleProfile {
  kind: VehicleKind;
  /** Cilindrata in cc; null = non indicata (irrilevante per gli elettrici). */
  displacementCc: number | null;
  propulsion: Propulsion;
  /** Tempi del motore termico; null = "non so". */
  stroke: Stroke | null;
  /** Classe Euro 0–5; null = "non so". */
  euro: number | null;
  homologation: Homologation | null;
  /** Id delle zone per cui l'utente dichiara di avere un'autorizzazione (residente, box, permesso). */
  permits: string[];
  /** Facoltativa, conservata solo sul dispositivo e mai usata dal routing. */
  plate?: string;
  /** Modello scelto dal catalogo (Wikidata). Solo per riconoscere il veicolo: il routing usa i campi sopra. */
  model?: { id: string; name: string; brand: string | null; img?: { s: number; i: number }; credit?: { author: string; license: string; url: string } };
  /** Nome libero del veicolo nel garage. */
  nickname?: string;
}

/** Livello di affidabilità di una regola, mostrato all'utente. */
export type Confidence =
  | 'verified' //   letta in un atto ufficiale con numero e data
  | 'official-dataset' // open data ufficiale, con la sua data (può essere non aggiornato)
  | 'secondary' //  stampa, siti specializzati, tag OpenStreetMap
  | 'uncertain'; // fonti in disaccordo o dato mancante

export interface SourceRef {
  id: string;
  publisher: string;
  title: string;
  url: string;
  /** Data dell'atto o della pubblicazione (YYYY-MM-DD). */
  date: string;
  /** Data in cui la fonte è stata consultata da noi. */
  retrieved: string;
  primary: boolean;
}

/** Perché un tratto ha un certo stato: sempre tracciabile a una regola e a una fonte. */
export interface Reason {
  status: Status;
  ruleId: string;
  /** Spiegazione breve in italiano, mostrabile all'utente. */
  text: string;
  confidence: Confidence;
  sourceIds: string[];
  zoneId?: string;
  /** Ipotesi prudenziali fatte dal motore (es. orari non indicati → sempre attiva). */
  assumptions?: string[];
}

export interface Decision {
  status: Status;
  reasons: Reason[];
}

export type LatLon = [number, number]; // [lat, lon]
