// Genera docs/revisione-zone.md: come il motore interpreta ogni zona del dataset ufficiale.
// Serve a una revisione umana: ogni riga mostra il testo originale e la nostra lettura.
import { readFileSync, writeFileSync } from 'node:fs';
import { readDeroghe, readHours, ZONE_LABEL, type Zone } from '../src/engine/zones';

const { zones } = JSON.parse(readFileSync('public/data/zones-milano.json', 'utf8')) as { zones: Zone[] };
const L = { exempt: 'sì', 'not-exempt': 'no', ambiguous: '**incerto**' } as const;
const H = { none: 'sempre (nessun orario nel dataset)', parsed: '', unparsed: '**testo non interpretato → sempre, per prudenza**', event: '**solo eventi → incerto**' };
const rows = zones.filter(z => !z.type.startsWith('AREA')).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name)).map(z => {
  const d = readDeroghe(z.deroghe), h = readHours(z.note);
  const cell = (s: string | null) => (s ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
  return `| ${ZONE_LABEL[z.type]} | ${cell(z.name)} | ${cell(z.ordinanza)} | ${cell(z.deroghe)} | ${L[d.motorcycle]} | ${L[d.moped]} | ${d.permitBased ? 'sì' : 'no'} | ${h.status === 'parsed' ? h.schedule : H[h.status]} |`;
});
writeFileSync('docs/revisione-zone.md', `# Revisione delle zone (dataset ufficiale "Aree pedonali e ZTL")

Fonte: Comune di Milano / AMAT, open data ds51, file del 02/05/2023, licenza CC BY. Zone nell'area dell'MVP: ${rows.length} (più Area B e Area C, gestite con regole redatte a mano in \`data/rules/milano-areas.json\`).

Questa tabella è generata da \`scripts/review-zones.ts\` e mostra come il motore legge il testo libero delle deroghe.
Regole di lettura (prudenti): "motocicli"/"motoveicoli" → moto ammesse; "ciclomotori" → ciclomotori ammessi; "moto" generico → moto ammesse ma ciclomotori **incerti**;
nessuna menzione → vietato. "Residenti", "autorizzati", "box" → accesso con autorizzazione dichiarata dall'utente.
**Ogni riga va controllata da una persona prima di dichiarare la zona "verificata".**

| Tipo | Nome | Ordinanza | Deroghe (testo del Comune) | Moto | Ciclomotori | Con autorizzazione | Orari applicati |
| --- | --- | --- | --- | --- | --- | --- | --- |
${rows.join('\n')}
`);
console.log(`docs/revisione-zone.md: ${rows.length} zone`);
