# Copertura mondiale

Motomap funziona in qualsiasi punto del mondo con due livelli di dati.

| Livello | Dove | Dati | Affidabilità |
| --- | --- | --- | --- |
| **Pacchetto città** | Riquadri elencati in `public/data/regions.json` (oggi: Comune di Milano) | Rete OSM preparata + dataset ufficiali del comune + regole redatte a mano con fonte | Verificato / Dato ufficiale |
| **Area a richiesta** | Ovunque | Strade, divieti di svolta, ZTL (`boundary=limited_traffic_zone`) e zone a basse emissioni (`boundary=low_emission_zone`) da OpenStreetMap, scaricati da Overpass solo lungo il percorso | Fonte secondaria; dove mancano regole, **incerto** |

## Come funziona l'area a richiesta

1. Il mondo è diviso in celle fisse di 0,05° (≈ 5,5 × 4 km). Per un percorso servono le celle lungo la linea partenza-arrivo, più 2,5 km di margine (`corridorTiles` in `src/engine/osm-tiles.ts`). Limite: 28 celle, circa 40 km in linea d'aria.
2. Il worker (`src/app/worker.ts`) cerca le celle nella cache del dispositivo (IndexedDB, 30 giorni) e scarica solo quelle mancanti, due alla volta, da `overpass-api.de` con riserva su `overpass.private.coffee`. Serve il consenso dell'utente.
3. Ogni risposta viene validata e ridotta ai tag usati dal motore (`parseOverpass`), poi le celle si uniscono (`mergeTiles`) e si costruisce il grafo.
4. Se il corridoio tocca un pacchetto città, le sue zone ufficiali sostituiscono quelle OSM nel suo riquadro.
5. Il contesto dell'area (`src/engine/area.ts`) dà al motore il fuso orario del posto (`@photostructure/tz-lookup`), il paese e il senso di circolazione (`@rapideditor/country-coder`), tutto offline.

## Regole fuori dai pacchetti città

- Tag OSM di accesso, sensi unici, condizioni orarie `:conditional`: come a Milano.
- ZTL OSM: si leggono `vehicle`, `motor_vehicle`, `motorcycle`, `moped` e le loro varianti `:conditional`. Se la zona non dice chi può entrare → **incerta**. Se gli orari sono solo nel testo → considerata sempre attiva, e l'app lo dice.
- Zone a basse emissioni: le regole per classe Euro non sono leggibili in modo affidabile → **incerte**, con il testo OSM mostrato all'utente.
- Festività: calendario italiano. Negli altri paesi le regole che citano i festivi (`PH`) diventano incerte.
- Ciclomotori in autostrada: in Italia art. 175 CdS; altrove esclusi per prudenza (vietati quasi ovunque).
- Arrivo in un centro storico chiuso strada per strada: ci si ferma al punto raggiungibile più vicino (entro 1,5 km) e l'app indica il tratto a piedi.
- Limiti `maxspeed` in mph convertiti; costo delle svolte invertito dove si guida a sinistra.

## Provato su dati reali

`test/world.test.ts` usa una cella reale di Firenze scaricata con la query dell'app (workflow `fetch-test-tiles`): ZTL Settore A attiva lunedì alle 10, spenta alle 21, attiva la domenica e l'8 dicembre secondo il tag OSM; Scudo Verde incerta; percorso sui viali; Duomo raggiunto a piedi per l'ultimo tratto.

## Limiti noti e passi per la produzione

- **I server Overpass pubblici sono lenti e a volte saturi** (nelle prove: da 2 a 40 secondi per cella, alcuni errori 502). Vanno bene per provare l'app con pochi utenti, non per un servizio pubblico. Per crescere: celle pre-generate da un estratto OSM (Geofabrik) con una GitHub Action e pubblicate su un CDN, oppure un server Overpass/Valhalla proprio. Entrambe le strade richiedono un servizio esterno (vedi la decisione aperta nella pull request).
- Interfaccia e istruzioni vocali solo in italiano.
- Nuovi pacchetti città (dati ufficiali verificati): si aggiungono a `regions.json` con lo stesso schema di Milano.
