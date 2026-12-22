# STEP-Import 0.0.73: weniger Zwischenobjekte, weniger verpackte Zahlen

0.0.73 senkt die Speicheranlage beim Import von SRC weiter, ohne die Ausgabe zu verändern. Sieben schwere Modelle legen zusammen 19,9 GB statt 23,0 GB an (−13,6 %). In Chrome importieren 14 Messmodelle zusammen 5,3 % schneller als mit 0.0.72, die neun Modelle der früheren Gruppe M 7,3 % schneller. Alle 233 Galeriemodelle liefern mit den drei Prüfparametersätzen bitgleiche Ergebnisse wie 0.0.72. WASM bleibt schneller. [Bericht zu 0.0.72](2026-12-03-step-import-0.0.72.md) · [Browser-Benchmark und Chrome-Profiler](../browser-benchmarking.md)

## Ausgangspunkt

Das Chrome-Profil von 0.0.72 nannte `GeometryMath.findBsplineSpan` als nächstes Ziel. Drei direkte Messungen in Chrome widerlegten das: Die Suche kostet etwa 0,2 % der Importzeit, ihr Aufrufer `BsplineCurve.evaluateParametricPosition` höchstens 5 % statt der angezeigten 22 %. Der Profiler belastet kleine, häufig aufgerufene Funktionen mit Zeit, die woanders anfällt. Die Einzelheiten stehen im Bericht zu 0.0.72 und in `docs/browser-benchmarking.md`.

Damit blieb die Speicherbereinigung der Hebel. Eine Messreihe in Node mit 1 MB junger Generation (das Verhalten von Chrome) ergab ein einfaches Kostenmodell:

- Die Bereinigung braucht 26 bis 32 % der Importzeit. Ihre Kosten hängen fast nur von der Zahl der Durchläufe ab: rund 0,25 ms fest je Durchlauf plus 0,29 ms je kopiertem Megabyte. Etwa 80 % der Pausenzeit sind der feste Anteil.
- Ein angelegtes Megabyte kostet damit etwa 0,4 ms. 100 MB weniger je Import sind rund 40 ms, bei tork etwa 1 %.
- Das Kopieren überlebender Objekte macht etwa 20 % der Pausenzeit aus; Remembered Sets und WeakMaps kosten fast nichts. Ein Versuch, Span-Polynome inhaltsgleich zu teilen, entfernte 83 % der größten Quelle langlebiger Objekte und bewegte die Bereinigung um höchstens 4 %.
- Kleine Zwischenwerte in `Float64Array` zu verlegen hilft nicht: 128-Byte-Puffer brauchen gleich viele Durchläufe bei etwa zehnfacher Pause. Erst Puffer ab 8 KB gewinnen.

Die Arbeit richtet sich deshalb nach angelegten Megabyte je Funktion, nicht nach überlebenden Objekten.

## Verpackte Gleitkommazahlen

Objekte mit 16 Byte machten 5,0 von 25,6 GB der Speicheranlage über acht schwere Modelle aus (19,5 %). Das sind Gleitkommazahlen, die V8 als eigenes Heap-Objekt anlegt. Gemessen wurden diese Auslöser:

- Eine Gleitkommazahl trifft an einer Verzweigung auf `undefined` oder `null`: `werte?.[i] ?? 0`, `gitterU ?? berechnet`, eine mit `undefined` vorbelegte Variable.
- Ein eingebauter Aufruf erhält die Zahl als Argument: `Object.is(a, b)`, `Number.isFinite(x)`, `array.every(Number.isFinite)`, `Math.min(...werte)`.
- Ein Aufruf, den V8 nicht einbettet, erhält sie als Argument. Funktionen über 460 Bytecodes werden nie eingebettet.

Das Heap-Profil schreibt die Zahlen der äußersten optimierten Funktion zu, auch wenn sie in eingebettetem Code entstehen. Der Eigenanteil einer Funktion, die nur andere aufruft, nennt deshalb oft die falsche Stelle; jede Änderung wurde einzeln mit einem neuen Profil belegt. Mehrere naheliegende Umschreibungen änderten nichts oder verschlechterten das Profil und wurden zurückgenommen.

## Änderungen

Jede Änderung führt dieselben binary64-Operationen in derselben Reihenfolge aus. Prädikate wurden nur durch Formen ersetzt, die für jede Eingabe dasselbe Ergebnis liefern, einschließlich NaN, −0 und fehlender Werte.

- **Delaunay-Triangulation** (`mesh/sampler/bspline/polygons/`): Die Umkreissuche liest den Radius nur noch aus einem vorhandenen Zahlenblock; die frühere Form `werte?.[offset + 2] ?? 0` verpackte eine Zahl je geprüftem Kreis. Die Bindereihenfolge für die diagnostische Map wird erst aufgezeichnet, wenn eine ID nicht aufsteigend gebunden wird. Das Zellraster liest Mittelpunkt und Radius aus dem Zahlenblock und berechnet den Zellindex im üblichen Wertebereich an Ort und Stelle. Die Lageprüfung eines Punkts im Dreieck rechnet die drei Seiten skalar. Link-Datensätze erhalten ihre Form und eine Elementliste mit zwei Plätzen schon beim Anlegen, und das Entfernen einer Kante aus der Knoteninzidenz kopiert die Liste einmal. Kantenmengen und Kantenreihenfolgen der Randbedingungen entstehen ohne Zwischenlisten.
- **Verfeinerung** (`mesh/sampler/bspline/refinement/`): Der Kandidatendurchlauf übergibt Positionsargumente statt eines Optionsobjekts, baut das Knotentripel nur für die Reihenfolge `inserted_first` und legt für die sequenzielle Reihenfolge keine Offsetliste an.
- **B-Spline-Flächen und -Kurven** (`brep/surfaces/bspline/`): Die Gitterfüllung bestimmt den Adaptor-Kontext einmal je Gitter und wertet Gitterpunkte über die beiden Achsenzustände aus. Kompakte Knoten der Randabfrage liegen in Arbeitsspeicher der Klasse. Bereichsgrenzen, die dritte Polkoordinate kubischer Kurven, lokale Spankoordinaten und die Stationssuche der Segmentprojektion kommen ohne Verzweigung mit `undefined` aus. Der 2×2-Löser der Extrema arbeitet in Arbeitszeilen des Moduls, und der Löseraufruf berechnet keinen Newton-Schritt mehr, den niemand liest.
- **Pcurves** (`mesh/sampler/bspline/projected-pcurves/`, `mesh/sampler/bspline/rails/`, `mesh/sampler/pcurves/`, `mesh/sampler/cylinder/`): Das Bandsystem der Interpolation füllt seine Vektoren mit Schleifen. Der Projektionslauf legt Rückruf, Optionsobjekte und UV-Paare einmal statt je Abtastpunkt an. Projektionskurven mit Skalierung 1 werden ohne skalierte Kopie ausgewertet. Die Ellipsenprojektion auf Zylinder faltet ihre Extrema in einer Schleife und leiht das zurückbehaltene 23-Punkte-Gitter, statt es zu kopieren.
- **Analytische Abtastung** (`mesh/sampler/geometry/`, `mesh/sampler/periodic/`, `mesh/sampler/sampling/`, `api/step-importer.mjs`): `Object.is`, `Number.isFinite` und `every` auf Gleitkommazahlen sind durch gleichwertige Vergleiche ersetzt.
- **Topologie und Schnitte** (`brep/intersections/`, `brep/topology/faces/`): Die Polygonüberschneidung hält ihre Segmentboxen in einem `Float64Array` der Klasse. C1-Intervalle entstehen in `c1-intervals.mjs` ohne Kopie je Knoten. Die drei WeakMaps je Schnitt werden erst beim ersten Schreiben angelegt (`lazy-weak-table.mjs`).
- **Schlüssel, Parser und Snapshot** (`runtime/exact-data-key.mjs`, `step/parser.mjs`, `mesh/sampler/wires/mesh-repair-snapshot.mjs`): Exakte Schlüssel schreiben bis zu vier Zahlen je `String.fromCharCode`-Aufruf und prüfen Zyklen über einen Pfadstapel statt eines Sets. Der Parser baut jeden Datensatz einmal. Der Healer-Snapshot kopiert gewöhnliche Datensätze per Spread.

## Geometrische Gleichheit

Geprüft wurde der zusammengeführte Stand mit dem SHA-256 des vollständigen Importergebnisses für alle 233 Modelle der acht Galerien:

| Parameter                                               | Ergebnis          |
| ------------------------------------------------------- | ----------------- |
| `null` (Millimeter, relative Deflektion 0,001, 0,5 rad) | 233/233 identisch |
| Millimeter, absolute Deflektion 15, 3 rad               | 233/233 identisch |
| Zoll, relative Deflektion 0,001, 0,65 rad               | 233/233 identisch |

Jede Teiländerung bestand dieselbe Prüfung auch einzeln. Die 13 Teiländerungen der ersten Runde erhielten je zwei unabhängige Reviews: eines suchte Eingaben, bei denen alte und neue Fassung abweichen, das andere prüfte Tests, Dokumentation und die Regeln aus `AGENTS.md`. Die Teiländerungen der zweiten Runde erhielten je ein kombiniertes Review.

Kein Review fand eine Abweichung im Ergebnis. Zehn Teiländerungen wurden nachgebessert: Sechs erhielten zusätzliche Tests, weil die neuen Tests Mutationen der geänderten Zeilen durchließen. Vier Testdateien in drei Teiländerungen waren falsch formatiert, zwei Quelldateien einer Teiländerung enthielten überlange Zeilen, und ein Kommentar sowie eine Funktionsdokumentation stimmten nicht mit dem Code überein. Zwei Änderungen wurden zurückgenommen: Ein statisches Register, das Flächenparameter an einem Aufruf vorbei übergab, widersprach der Regel, Aufrufparameter lokal zu halten (etwa 30 MB bei tork). Ein hochgezogenes Skalierungspaar im Zylinder-Frontier ließ sich nicht durch einen Test belegen (etwa 9 MB bei nasty_cheese).

30 neue Testdateien vergleichen die geänderten Pfade mit unabhängigen Referenzfassungen, darunter Sonderwerte, fehlende Koordinaten und die Reihenfolge diagnostischer Aufzeichnungen.

## Zeiten in Chrome

Chrome 156.0.8078.100 im eingebetteten Browser einer Desktop-App, Apple-Rechner mit 16 Kernen. `0.0.72` ist der Stand `d4430f04`, beide Stände wurden mit den Produktionseinstellungen gebündelt. Drei Runden mit je einem neuen Worker je Engine, wechselnde Reihenfolge, ein Aufwärmimport und zwei Messimporte je Modell. Angegeben sind Millisekunden.

| Modelle          |   0.0.72 |   0.0.73 | Änderung |    WASM |
| ---------------- | -------: | -------: | -------: | ------: |
| Gruppe M (9) |  1.091,2 |  1.011,7 |   −7,3 % |   777,2 |
| tork             |  1.986,8 |  1.892,4 |   −4,8 % |   683,1 |
| rear             |  3.072,0 |  2.915,1 |   −5,1 % | 2.188,4 |
| LQFP64           |  1.717,0 |  1.678,0 |   −2,3 % | 1.356,0 |
| jack_in_the_box  |  2.002,6 |  1.905,6 |   −4,8 % | 1.193,3 |
| socks            |  1.270,0 |  1.149,5 |   −9,5 % |   590,3 |
| Summe            | 11.139,6 | 10.552,3 |   −5,3 % | 6.788,3 |

Während der Messung liefen keine Tests und keine Agenten; die Spotlight-Indizierung des Systems belegte etwa zwei Kerne. Die Zeiten für Gruppe M liegen höher als im Bericht zu 0.0.72, weil dort zwei Aufwärmimporte liefen.

Die Tabelle entstand, bevor der Benchmark das Importergebnis prüfte. Ein Kontrolllauf mit dieser Prüfung (eine Runde, ein Aufwärmimport, ein Messimport) bestätigt, dass alle seriellen Importe gelingen: dieselben 14 Modelle brauchten 11.461,6 ms mit 0.0.72 und 10.821,1 ms mit 0.0.73 (−5,6 %). Zusätzlich gemessen: `ESP_12.step` 970,6 → 875,3 ms (WASM 962,3 ms) und `1206.step` 3,4 → 2,9 ms (WASM 6,2 ms).

Das Beispiel vergleicht die generierten STEP-Szenen mit einem ausgecheckten Stand von 0.0.72. Die historischen Messwerte gelten für die damaligen Eingaben.

```bash
npm run bench:bundle -- base --source /path/to/0.0.72/checkout
```

```text
http://127.0.0.1:8091/tools/browser-bench/bench.html?engines=base,dist,wasm&folders=step-scenes&rounds=3&warm=1&runs=2
```

## Allokation in Node

Gemessen mit Heap-Sampling, das auch bereits eingesammelte Objekte zählt, in Megabyte je Import nach einem Aufwärmimport. Die Zahlen hängen nicht von der Rechnerlast ab; zwischen zwei Läufen schwanken sie um etwa 20 bis 100 MB. Die Summen sind aus ungerundeten Werten gebildet.

| Modell          | 0.0.72 | 0.0.73 | Änderung |
| --------------- | -----: | -----: | -------: |
| tork            |  3.666 |  3.217 |  −12,2 % |
| rear            |  5.818 |  5.327 |   −8,4 % |
| LQFP64          |  3.346 |  3.008 |  −10,1 % |
| jack_in_the_box |  3.283 |  2.593 |  −21,0 % |
| socks           |  1.968 |  1.363 |  −30,7 % |
| nasty_cheese    |  2.201 |  1.930 |  −12,3 % |
| st203-bapl      |  2.748 |  2.466 |  −10,3 % |
| Summe           | 23.030 | 19.902 |  −13,6 % |

Die größten Einzelbeiträge: die Umkreissuche (socks 1.993 → 1.524 MB, jack_in_the_box 3.259 → 3.015 MB), die Lageprüfung, die Link-Datensätze und die Kantenlisten der Delaunay-Nachbildung (zusammen jack_in_the_box −8,9 %, socks −5,3 %, rear −3,9 %), die Vergleiche der analytischen Abtastung (rear −121 MB), die Ellipsenprojektion auf Zylinder (nasty_cheese −100 MB) und die Gitterfüllung der B-Spline-Flächen (tork −80 MB, LQFP64 −66 MB).

Der Zeitgewinn in Chrome entspricht dem Kostenmodell nur ungefähr: Bei tork wären aus 449 MB rund 180 ms zu erwarten, gemessen sind 94 ms.

## Nicht übernommen

- **Drei geprüfte Teiländerungen mit sehr kleinem Gewinn.** Umschreibungen in `brep/transfer/edge-parameter.mjs`, `brep/planar/geometry/bspline-bounds.mjs`, `brep/intersections/curve-intersection-polygons.mjs`, `brep/surfaces/bspline/projection/` und `mesh/sampler/bspline/refinement/candidate-collection.mjs` sparten jeweils unter 15 MB je Modell. Zwei der drei brachten keine eigenen Tests mit und ersetzten lesbare Prädikate durch längere Formen; die dritte überschnitt sich mit einer Nachbesserung derselben Datei. Ebenfalls nicht übernommen ist die Min/Max-Faltung in `boundary-triangles.mjs` (6 MB bei rear), die die Datei auf 999 Zeilen gebracht hätte.
- **Planare Wires.** Vier Umschreibungen in `resolveFaceLeastEdgeSize` änderten das Profil nicht (8,7 MB vorher, 8,6 bis 8,9 MB nachher). Die Quelle der rund zehn verpackten Zahlen je Kantenbesuch ist nicht gefunden.
- **Gepackte ganzzahlige Zellschlüssel im UV-Knotenregister.** Bitgleich und getestet, aber nur etwa 6 MB bei rear.

## Offene Punkte

Keine dieser Änderungen ist begonnen. Die Megabyte-Angaben stammen aus den Heap-Profilen von 0.0.72.

- **Pcurve-Kopierpläne werden doppelt kompiliert.** Der Plan aus `cache/pcurve.mjs` wird bei tork, LQFP64 und rear nie aufgerufen; der zweite entsteht in `brep/pcurves/retained-owner-pcurve.mjs`. Geschätzt rund 100 MB bei tork.
- **`wirePcurveKey` als Zeichenkette.** `snapshotLackingPcurveTolerances` erzeugt bis zu 83 MB Schlüsseltext bei tork; ein flacher numerischer Snapshot mit exaktem Vergleich würde ihn ersetzen.
- **Elementspeicher ab ID 3232.** `ElementDomain` veröffentlicht in eine kompakte Hashtabelle, sobald eine Element-ID 3232 erreicht. Ab dann ist jedes Dreieck ein Datensatz mit zwei Arrays, und das Einfügen läuft über den allgemeinen Pfad. Das ist der größte verbleibende Block bei jack_in_the_box und socks.
- **Ergebnisobjekte der Auswerter.** `evaluateCachePolynomial`, `evaluateCartesianCubic`, `evaluateCachedDerivativeState` und rund 15 Aufrufstellen mit `evaluateAdaptorPoint(...).slice(0, 2)` geben neue Arrays zurück. Dafür bräuchten die Aufrufer Varianten, die in einen übergebenen Puffer schreiben.
- **Span-Polynome je Abfrage.** Aufrufer legen je Abfrage einen neuen Kurvendeskriptor an und erzwingen damit den Neuaufbau der Span-Polynome (228 MB über acht Modelle). Inhaltsgleiches Teilen je Import sparte im Versuch 50 MB bei tork.
- **Einstellungsobjekte.** `resolveEdgeGateMeshingSettings` kopiert an über 20 Aufrufstellen ein Objekt mit 56 bis 58 Feldern (99 MB über acht Modelle).
- **Tokenizer.** `scanRecords` legt je Token ein Objekt an (70 MB bei rear); das zu ändern verlangt einen neuen Vertrag zwischen Tokenizer und Parser.
- **`parallelMesh` in Chrome.** Vom Hauptthread aus importiert jack_in_the_box mit vier Mesh-Workern in 1.206 bis 1.283 ms statt 2.340 ms, mit gleichem Ergebnis (56 Meshes, 170.888 Dreiecke). Aus einem Worker heraus gestartet liefert derselbe Import für jack_in_the_box und ESP_12 `success: false` ohne Fehlermeldung, in 0.0.72 ebenso wie in 0.0.73. Der Benchmark importiert immer in einem Worker; seine Engine `<bundle>:parallelN` zählte solche Fehlschläge bisher als sehr schnelle Importe. Er bricht jetzt mit dem Modellnamen ab. Ursache und Behebung stehen im [Bericht zu 0.0.74](2026-12-03-step-import-0.0.74.md); eine gültige Zeitmessung des parallelen Pfads steht noch aus.
