# Motomap Design System — Dark Premium / Racing Red

I token sono in `src/app/tokens.css`. Due livelli: **primitivi** (la palette ufficiale, `--c-*`) e **token semantici** (`--surface-1`, `--brand`, `--state-deny`…). I componenti usano solo i semantici: cambiare un colore del brand è una riga.

## Palette e ruoli

| Token primitivo | Valore | Ruolo semantico |
|---|---|---|
| `--c-black-900` | #090A0C | `--bg`, casing del percorso |
| `--c-black-800` | #141619 | `--surface-1` (pannelli, finestre) |
| `--c-black-700` | #202428 | `--surface-2` (card, pulsanti secondari) |
| `--c-grey-600` | #30363C | `--border` (solo decorativo) |
| `--c-grey-500` | #6B737B | `--border-control` (bordi di campi e controlli, ≥3:1) — aggiunto |
| `--c-red-900` | #5C1018 | `--brand-subtle` (fondo degli elementi selezionati) |
| `--c-red-700` | #8E1725 | `--brand-pressed`, avviso "zona vietata" in navigazione, "Termina" |
| `--c-red-500` | #C51F32 | `--brand` (azione primaria, indicatori di selezione, zone vietate) |
| `--c-red-400` | #F04452 | `--route`, `--focus-ring`, testo rosso (link) |
| `--c-grey-50` | #F2F3F4 | `--text` |
| `--c-grey-300` | #A4AAB0 | `--text-2` |
| `--c-green-500` | #35B982 | `--success`, zone consentite per deroga |
| `--c-amber-500` | #E7A63A | `--warning`, regole incerte |

## Contrasti misurati (WCAG 2.2)

| Coppia | Rapporto | Uso consentito |
|---|---|---|
| Testo primario su Background / Surface / Elevated | 17,8 / 16,3 / 14,1 | tutto |
| Testo secondario su Background / Surface / Elevated | 8,5 / 7,7 / 6,7 | tutto |
| Testo primario su Racing Red | 5,2 | testo dei pulsanti primari |
| Testo primario su Dark Crimson / Deep Burgundy | 8,2 / 12,3 | avvisi, elementi selezionati |
| Signal Red su Background / Surface | 5,3 / 4,9 | testo rosso (link) solo su queste superfici |
| Signal Red su Elevated | 4,2 | solo testo grande o icone |
| Racing Red su Background / Surface | 3,4 / 3,1 | solo elementi non testuali (bordi, barre, icone) |
| Testo primario su Signal Red | 3,3 | **vietato** per testo normale |
| Border #30363C su Background | 1,6 | solo separatori: per i campi si usa `--border-control` (3,5–4,1) |
| Background su Warning / Success | 9,4 / 7,9 | testo scuro su fondo giallo o verde |

## Regole d'uso

1. **Il nero domina.** Profondità con superfici stratificate (bg → surface-1 → surface-2), non con ombre. Ombre basse e scure, nessun glow.
2. **Rosso = identità e azione.** Racing Red per l'azione primaria e la selezione. Signal Red solo per il percorso, il fuoco della tastiera e i link.
3. **Mai solo colore.** Ogni stato ha anche forma o testo:
   - vietata → tratteggio diagonale sulla mappa, icona cerchio con barra, parola "Vietato";
   - incerta → bordo e percorso a trattini gialli, icona triangolo con "!";
   - consentita per deroga → bordo a puntini, icona con spunta;
   - modalità selezionata → fondo burgundy + barra inferiore + `aria-pressed`.
4. **Navigazione prima di tutto.** In navigazione niente animazioni decorative (classe `.navigating`), testo grande (distanza 40 px), contrasto massimo, aree di tocco di almeno 56 px (si usa con i guanti).
5. **Movimento.** Solo l'apertura ha un effetto "scenico" (scie in WebGL, circa 1,5 s, poi il contesto grafico viene liberato). Altrove: entrate brevi (0,18–0,6 s) con una sola curva (`--ease`). `prefers-reduced-motion` spegne tutto.
6. **Tipografia.** Unbounded (display: titoli, numeri, pulsante primario) e Inter (testo). Entrambe incluse nell'app, nessun font da server esterni.

## Scelte da confermare

- Il tema "Giorno" è stato rimosso per coerenza con la palette. Sotto il sole un'interfaccia scura con questi contrasti resta leggibile, ma un tema chiaro andrebbe provato su strada prima del lancio.
- Zone vietate (Racing Red tratteggiato) e percorso (Signal Red pieno con bordo nero) sono entrambi rossi: li distinguono il motivo e la luminosità. Se in prova su strada si confondono, il percorso può passare a bianco con bordo rosso.
