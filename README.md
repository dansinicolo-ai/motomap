# Motomap (MVP)

Navigatore per scooter, ciclomotori e moto. Calcola il percorso più veloce **tra quelli consentiti al veicolo configurato**, a quell'ora, e dice da quale fonte viene ogni regola e quanto è affidabile.

Copertura: **tutto il mondo**. A Milano con dati ufficiali verificati (pacchetto città); altrove con strade e zone di OpenStreetMap scaricate al volo, solo lungo il percorso e con il consenso dell'utente. Dettagli in [docs/copertura-mondiale.md](docs/copertura-mondiale.md).

Privacy e sicurezza: dati solo sul dispositivo, profili separati con PIN e cifratura, servizi esterni spenti finché l'utente non li attiva. Specifiche in [docs/sicurezza-privacy.md](docs/sicurezza-privacy.md), informativa in `public/privacy.html`.

## Cosa fa davvero

| Funzione | Come | Dove nel codice |
| --- | --- | --- |
| Profilo veicolo (tipo, cilindrata, alimentazione, 2/4 tempi, Euro, omologazione, permessi, targa facoltativa) | "Non so" è ammesso: le regole che dipendono da quel dato diventano *incerte*, mai indovinate | `src/engine/vehicle.ts`, `src/app/main.ts` |
| Divieti stradali per categoria | Tag OpenStreetMap: `access`, `motor_vehicle`, `motorcycle`, `moped`, sensi unici (anche `oneway:moped`), aree pedonali, corsie bus, condizioni orarie `:conditional`, divieti di svolta | `src/engine/osm-access.ts` |
| ZTL, aree pedonali, divieti di transito, corsie riservate | Dataset ufficiale del Comune di Milano/AMAT "Aree pedonali e ZTL" (CC BY): perimetri + testo delle deroghe, letto in modo prudente | `src/engine/zones.ts`, `docs/revisione-zone.md` |
| Area B e Area C | Regole redatte a mano con fonti e date (incluse quelle future: 1/10/2027, 2028, 2030) | `data/rules/milano-areas.json`, `data/sources.json` |
| Orari e giorni | Regole valutate all'ora di **arrivo** sul tratto; festività; ±10 minuti dal cambio di fascia → incerto | `src/engine/opening-hours.ts`, `src/engine/holidays.ts` |
| Tre modalità | Più veloce, Più semplice (meno svolte), Alternativo (niente tratti incerti né deroghe) | `src/engine/router.ts` |
| Nessun percorso legale | Lo dice, cita la regola e indica da che ora si può passare | `src/engine/router.ts` |
| Navigazione | Istruzioni vocali, ETA, distanza, velocità, avvisi zona a 300 m, ricalcolo automatico se fuori percorso (2 posizioni > 35 m) | `src/engine/navigator.ts` |
| Copertura mondiale | Pacchetti città + celle OSM di ~5 km scaricate a richiesta da Overpass, in cache sul dispositivo; fuso orario, paese e senso di circolazione calcolati offline | `src/engine/osm-tiles.ts`, `src/engine/area.ts`, `src/app/worker.ts` |
| Profili | Più persone sullo stesso telefono, dati separati; PIN facoltativo con cifratura AES-GCM; esporta/importa | `src/app/storage.ts` |
| Privacy | Calcolo sul dispositivo, servizi esterni solo con consenso, nessun account online, nessun tracciamento, informativa GDPR, cancellazione dei dati | `docs/sicurezza-privacy.md`, `public/privacy.html`, `index.html` (CSP) |

Livelli di affidabilità mostrati all'utente: **Verificato** (atto del Comune letto), **Dato ufficiale** (open data del Comune, con la sua data), **Fonte secondaria** (stampa, OpenStreetMap), **Incerto** (fonti in disaccordo o dato mancante). Se OpenStreetMap e il dataset ufficiale si contraddicono, il tratto è dichiarato incerto.

## Cosa NON fa (ancora)

- Dati ufficiali verificati fuori da Milano: altrove le regole vengono da OpenStreetMap (fonte secondaria) e le zone a basse emissioni sono indicate come incerte.
- Percorsi oltre ~40 km in linea d'aria fuori dai pacchetti città.
- Traffico in tempo reale: i tempi sono stime su velocità medie urbane.
- Cantieri e chiusure temporanee, se non sono in OpenStreetMap. Nessuna segnalazione della community (prevista in v1).
- ZTL non presenti nel dataset del Comune (il file è del 02/05/2023: manca ad esempio la ZTL Isola) e deroghe MoVe-In.
- Il dataset ufficiale non sempre indica gli orari: in quel caso la zona è trattata come sempre attiva, e l'app lo dice.
- Nomi delle strade sulla mappa (la mappa di base offline disegna solo la rete; i nomi compaiono in ricerca e istruzioni).
- Non è un parere legale: la segnaletica sul posto prevale sempre.

## Avvio

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 65 test: criteri di accettazione, unità, dati reali di Milano e Firenze, profili e cifratura
npm run build      # sito statico in dist/
```

La navigazione reale usa il GPS del telefono; "Simula la guida" percorre il tragitto senza GPS e permette di simulare una svolta sbagliata per vedere il ricalcolo.

## Dati

1. La GitHub Action `fetch-raw-data` scarica OSM (Overpass) e gli open data del Comune nel branch `data-snapshots`.
2. `npm run build-data` genera `public/data/*` da `data/raw/` (estrarre la snapshot: `git archive origin/data-snapshots data/raw | tar -x`).
3. `npx tsx scripts/review-zones.ts` rigenera la tabella di revisione delle zone.

Licenze dei dati: © OpenStreetMap contributors (ODbL 1.0); Comune di Milano/AMAT (CC BY). Le fonti delle regole sono in `data/sources.json`.
