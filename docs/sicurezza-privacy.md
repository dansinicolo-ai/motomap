# Sicurezza e privacy: specifiche

Principio: **i dati personali non lasciano il dispositivo**. Motomap non ha un backend, non ha account online, non usa cookie, analytics o pubblicità. Ogni requisito qui sotto ha uno stato e il punto del codice che lo implementa.

## Dati personali

| # | Requisito | Stato | Dove |
| --- | --- | --- | --- |
| P1 | Profilo, veicoli, targa, percorsi, preferiti e cronologia restano sul dispositivo | Fatto | `src/app/storage.ts` |
| P2 | Posizione GPS chiesta solo quando serve (partenza del percorso, navigazione, pulsante "centra"), mai salvata né inviata | Fatto | `src/app/main.ts` (`gpsFix`, `startNav`) |
| P3 | Profili separati per più persone sullo stesso telefono | Fatto | `profiles` in `storage.ts` |
| P4 | PIN facoltativo per profilo: dati cifrati AES-GCM 256, chiave PBKDF2-SHA256 600.000 iterazioni, sale casuale di 16 byte, IV nuovo a ogni salvataggio; PIN mai salvato | Fatto | `storage.ts` |
| P5 | Protezione dai tentativi: dal 5° PIN sbagliato attesa crescente (30 s → 1 h) | Fatto | `profiles.open` |
| P6 | Cancellazione: profilo singolo, o tutti i dati dell'app (profili, impostazioni, cache delle strade) | Fatto | Impostazioni |
| P7 | Portabilità (art. 20 GDPR): esportazione JSON del profilo e importazione validata | Fatto | `exportJson`, `importJson` |
| P8 | Minimizzazione: ultima vista mappa arrotondata (~10 m) e disattivabile; cronologia max 15 voci, disattivabile | Fatto | `store.saveView`, `addHistory` |
| P9 | Informativa privacy completa (artt. 13-14 GDPR), raggiungibile dall'onboarding e dalle impostazioni | Fatto | `public/privacy.html` |

## Servizi esterni

| Servizio | Cosa riceve | Default | Base giuridica |
| --- | --- | --- | --- |
| GitHub Pages | Richieste dei file dell'app (IP, user agent) | Sempre (hosting) | Legittimo interesse a fornire l'app |
| Overpass (OSM) | Indice di celle fisse di ~5 km | **Spento**, consenso al primo uso o nell'onboarding | Consenso |
| Photon (komoot) | Testo cercato, centro mappa arrotondato a 0,1° | **Spento**, consenso al primo uso | Consenso |
| OpenFreeMap | Tessere della zona visualizzata | **Spento** | Consenso |

Regole: caselle mai preselezionate; consenso revocabile in Impostazioni → Privacy; nessun referrer (`<meta name="referrer" content="no-referrer">` e `referrerPolicy: 'no-referrer'`), nessuna credenziale (`credentials: 'omit'`); mai inviare la posizione GPS esatta.

## Sicurezza dell'app

| # | Misura | Dove |
| --- | --- | --- |
| S1 | Content Security Policy: solo script propri, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `frame-src 'none'`, rete limitata ai servizi della tabella sopra | `index.html` |
| S2 | Tutti i testi da fonti esterne o da file importati passano da `esc()` prima di finire nell'HTML | `src/app/main.ts` |
| S3 | Risposte di Overpass e Photon validate: tipi, coordinate nei limiti, testi troncati, solo tag necessari, dimensione massima 120 MB, timeout | `parseOverpass`, `geocode.ts`, `worker.ts` |
| S4 | File importati: max 5 MB, formato verificato, ogni campo ripulito | `sanitize` in `storage.ts` |
| S5 | Azioni irreversibili con doppio tocco, senza finestre di dialogo del browser | `confirmBtn` |
| S6 | Dipendenze: `npm audit` bloccante in CI, Dependabot settimanale | `.github/workflows/ci.yml`, `.github/dependabot.yml` |
| S7 | Segnalazione vulnerabilità privata | `SECURITY.md` |
| S8 | HTTPS sempre (GitHub Pages con HSTS), `upgrade-insecure-requests` | `index.html` |

Limiti dichiarati: GitHub Pages non permette intestazioni HTTP personalizzate, quindi niente `frame-ancestors` né `Permissions-Policy` (la CSP via `<meta>` non le supporta). Un profilo senza PIN è leggibile da chi ha il telefono sbloccato. Il file di esportazione non è cifrato.

## Se in futuro servirà un account online

Solo per sincronizzare i dati tra dispositivi. Requisiti minimi: server in UE, cifratura lato client (il server vede solo dati cifrati), accesso con link via email o passkey (niente password da custodire), cancellazione dell'account dall'app, registro dei trattamenti e nomina del fornitore come responsabile (art. 28 GDPR).
