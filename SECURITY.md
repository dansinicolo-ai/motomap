# Sicurezza

## Segnalare una vulnerabilità

Non aprire una issue pubblica. Usa **Security → Report a vulnerability** in questo repository (segnalazione privata di GitHub).
Indica come riprodurre il problema e l'impatto. Rispondiamo entro 7 giorni.

## Cosa è nel perimetro

- L'app pubblicata su GitHub Pages (`https://dansinicolo-ai.github.io/motomap/`) e il suo codice in `src/`.
- La cifratura dei profili protetti da PIN (`src/app/storage.ts`).
- La gestione dei dati ricevuti da servizi esterni (`src/engine/osm-tiles.ts`, `src/app/geocode.ts`).

Le misure in vigore sono descritte in [docs/sicurezza-privacy.md](docs/sicurezza-privacy.md).
