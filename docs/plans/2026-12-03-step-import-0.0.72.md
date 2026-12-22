# STEP-Import 0.0.72: weniger Allokation, gleiche Geometrie

0.0.72 senkt die Speicheranlage beim Import von SRC deutlich, ohne die Ausgabe zu verändern. Alle 233 Galeriemodelle liefern mit den drei Prüfparametersätzen bitgleiche Ergebnisse wie 0.0.71. In Chrome läuft der warme Import der neun Modelle aus der früheren Gruppe M 7,0 % schneller, die drei schwersten Messmodelle zusammen 11,0 % schneller. WASM bleibt schneller. [Bericht zu 0.0.71](2026-11-28-step-import-0.0.71.md) · [Browser-Benchmark und Chrome-Profiler](../browser-benchmarking.md)

## Warum Allokation der Hebel ist

Im Chrome-Profil von 0.0.71 hatten bei Gruppe M etwa 45 % der Stichproben keinen JavaScript-Stack. Ein Kontrolltest auf derselben Seite ordnete diesen Anteil der Speicherbereinigung zu: Reine Rechenschleifen erzeugten 0 % solcher Stichproben, allokationsintensive Schleifen 73–89 %. Chrome arbeitet mit einer kleineren jungen Generation als Node. Node zeigt dasselbe Verhalten mit `--max-semi-space-size=1`: M8, tork und LQFP64 brauchten so zusammen 8,9 s statt 6,5 s mit 64 MB. Ein Import von tork legte 5,6 GB an, rear 8,6 GB und LQFP64 4,9 GB. Schnellere Rechenkerne allein bewegten die Chrome-Zeit kaum; eine bitgleiche, allokationsfreie Winkelreduktion brachte dort keinen messbaren Gewinn.

## Änderungen

Jede Änderung führt dieselben binary64-Operationen in derselben Reihenfolge aus. Ergebnisse, die an Aufrufer gehen oder registriert werden, bleiben neue Objekte. Wiederverwendeter Zwischenspeicher wird nur innerhalb eines synchronen Aufrufs gelesen.

- **Winkelreduktion** (`brep/surfaces/analytic/numeric/trigonometry.mjs`): Quadrant und Reste der π/2-Reduktion nach musl `__rem_pio2` liegen in einem statischen `Float64Array`; `sinCosInto()` schreibt in ein Ziel des Aufrufers.
- **Analytische Flächen und Kurven** (`brep/surfaces/analytic/`, `brep/transfer/line-direction.mjs`, `brep/planar/geometry/analytic-pcurve.mjs`): Ebene, Zylinder, Kegel, Kugel, Torus und Rotationsflächen werten Position und Normale mit Skalaren aus (`evaluation/surface-sample.mjs`). Kreis, Ellipse, Projektionen und die Linienrichtung kommen ohne temporäre Vektoren aus. `Math.hypot` und die Reihenfolge der Normierungsschritte bleiben erhalten.
- **B-Spline-Auswertung** (`brep/surfaces/bspline/`): Polblöcke, Knotenfenster, homogene Punkte und Ableitungszeilen nutzen wiederverwendbaren Zwischenspeicher. Rationale Kurvenableitungen werden direkt in kartesische Vektoren umgerechnet. Das Extrema-Gitter schreibt in das typisierte Array seines Arbeitsbereichs. Die Newton-Projektion rechnet skalar und überspringt eine Punktauswertung, die die unmittelbar vorangehende Auswertung an derselben UV-Stelle wiederholte. Span-Polynome bleiben wie bisher je Adaptor beziehungsweise Deskriptor gespeichert.
- **Delaunay-Triangulation** (`mesh/sampler/bspline/polygons/`): Das Entfernen der drei Hilfsdreiecke wandelt den kompakten Elementspeicher nicht mehr in eine Map um. Umkreise liegen als Zahlenblöcke vor; die diagnostische Map entsteht erst beim ersten Lesen. Der normale Einfügepfad baut pro Kavitätskante weder Entscheidungsobjekt noch Knotenarray. Kleine Integer-Maps sortieren stabil per Einfügesortierung in derselben Reihenfolge.
- **Kopien und Schlüssel** (23 Dateien unter `brep/` und `mesh/sampler/`): Kopierpläne zurückbehaltener Owner-Pcurves werden einmal und bei Bedarf kompiliert. `resolveOwnerEvaluation` kopiert das Einstellungsobjekt mit rund 67 Schlüsseln nur noch auf dem Pfad, der es braucht. Tangentiale Deflektion, Polygonüberschneidung und Kontrollhüllen rechnen ohne Zwischenarrays.
- **Zwischenstand der Netzreparatur** (`mesh/sampler/bspline/shared-wire-healing.mjs`): Der letzte Schritt der Topologiereparatur wertet für B-Spline-, Kreis- und Ellipsenkanten nur Anfang und Ende jedes Kantenintervalls aus. Der Healer liest nur geheilte Pcurves und die Wire-Reihenfolge, die sich allein aus den UV-Koordinaten der Endpunkte ergibt. Linien behalten den vollständigen Sampler, weil ihr Endparameter aus Parameterdatensätzen stammen kann, die dieser schreibt. Fordert später jemand das volle Polygon an, werden alle geänderten Intervalle neu abgetastet.
- **Torus mit Loch** (`mesh/sampler/torus/trimmed-faces/`): Der V-Bereich der Randkurve wird einmal statt pro Knoten bestimmt.

## Geometrische Gleichheit

Geprüft wurde der zusammengeführte Stand mit dem SHA-256 des vollständigen Importergebnisses für alle 233 Modelle der acht Galerien, jeweils in einem Prozess nacheinander importiert:

| Parameter                                               | Ergebnis          |
| ------------------------------------------------------- | ----------------- |
| `null` (Millimeter, relative Deflektion 0,001, 0,5 rad) | 233/233 identisch |
| Millimeter, absolute Deflektion 15, 3 rad               | 233/233 identisch |
| Zoll, relative Deflektion 0,001, 0,65 rad               | 233/233 identisch |

Jede Teiländerung bestand dieselbe Prüfung auch einzeln. Die Analytik-Änderungen wurden zusätzlich mit 1,6 Millionen zufälligen Eingaben einschließlich Sonderwerten gegen die alten Funktionen verglichen, die Winkelreduktion mit 2 Millionen Eingaben, jeweils ohne Abweichung. Zwei Dateien hatten zwei Teiländerungen gleichzeitig umgeschrieben; dort gilt die Fassung der Analytik-Änderung, und der Gesamtstand wurde danach erneut geprüft.

Unabhängige Reviews jeder Teiländerung suchten gezielt nach Eingaben außerhalb der Galerie. Sie fanden eine echte Abweichung in der Delaunay-Änderung: Der schnelle Pfad zum Entfernen der Hilfsdreiecke lief auch für einen bereits veröffentlichten Elementspeicher. Die Reihenfolge der Einträge in seiner Hashtabelle hängt von früheren Größenänderungen ab, sodass die Löschreihenfolge von einem frischen Neuaufbau abweichen und über wiederverwendete Link-IDs spätere Dreiecke verändern kann. Die Galerie traf diesen Fall zufällig nicht. Der schnelle Pfad gilt jetzt nur für einen nicht veröffentlichten Speicher (`ElementDomain.published`); ein Regressionstest belegt den Reihenfolgeunterschied. Ein zweiter Befund betraf die B-Spline-Änderung: Sie teilte Span-Polynome über die Identität des Polarrays und kompakte Knoten über die des Knotenarrays. Ein neuer Adaptor nach einer Änderung an den Polen verwendete dadurch veraltete Koeffizienten; der bestehende Test zur Drahtorientierung nach einer Kurvenänderung schlug fehl. Beide Caches sind zurückgenommen, Span-Polynome hängen wieder an Adaptor oder Deskriptor. Offen bleibt ein kleiner Befund für Eingaben, die die STEP-Übertragung ablehnt: Für Flächen vom Grad 0 liefert die lokale zweite Ableitung leere statt NaN-Vektoren.

Neue Tests decken die Winkelreduktion einschließlich `sinCosInto`, die skalaren analytischen Flächenpfade, die Reihenfolge des Elementspeichers und die Endpunkt-Wiedergabe des Netzreparaturschritts ab.

## Zeiten in Chrome

Chrome 156.0.8078.100 im eingebetteten Browser einer Desktop-App, Apple-Rechner mit 16 Kernen. `base` ist 0.0.71 mit der neuen Winkelreduktion (`59f0ac0e`), `current` ist 0.0.72; beide wurden mit den Produktionseinstellungen gebündelt. Jede Engine importiert in einem neuen Worker pro Runde; die Reihenfolge wechselt zwischen den Runden. Angegeben sind Millisekunden, die Summe der Modellmediane.

| Modelle          | Runden × Messungen      |  0.0.71 |  0.0.72 | Änderung |    WASM |
| ---------------- | ----------------------- | ------: | ------: | -------: | ------: |
| Gruppe M (9) | 3 × 3, 2 Aufwärmimporte | 1.086,6 | 1.010,1 |   −7,0 % |   762,2 |
| tork             | 2 × 1, 1 Aufwärmimport  | 2.361,0 | 1.995,0 |  −15,5 % |   708,9 |
| rear             | 2 × 1, 1 Aufwärmimport  | 3.384,8 | 2.995,8 |  −11,5 % | 2.274,0 |
| LQFP64           | 2 × 1, 1 Aufwärmimport  | 1.861,8 | 1.780,4 |   −4,4 % | 1.421,5 |

Nach der Rücknahme der B-Spline-Caches (`59875244`) wurde der Endstand erneut gegen 0.0.71 gemessen: Gruppe M, tork, rear und LQFP64 zusammen 8.809,5 ms gegenüber 7.832,2 ms (−11,1 %). Einzeln: tork 2.332,9 → 1.963,9 ms, rear 3.354,3 → 3.057,3 ms, LQFP64 1.943,2 → 1.729,5 ms. Die Rücknahme kostet also keinen messbaren Anteil des Gewinns.

Während der Messung liefen auf dem Rechner Review-Agenten mit geringer Last, aber keine Tests oder anderen Benchmarks. Die Messung der schweren Modelle hat wenige Wiederholungen; die Richtung stimmt mit den Allokationsmessungen überein. Eine vollständige Galerie mit frischen Navigationen wurde für 0.0.72 nicht wiederholt.

Das Beispiel verwendet die generierten STEP-Szenen. Die historischen Messwerte gelten für die damaligen Eingaben.

```bash
npm run bench:bundle -- current
```

```text
http://127.0.0.1:8091/tools/browser-bench/bench.html?engines=dist,current,wasm&folders=step-scenes&rounds=3&warm=2&runs=3
```

## Allokation in Node

Gemessen mit Heap-Sampling, das auch bereits eingesammelte Objekte zählt, in Megabyte pro Import. Die Zahlen stammen aus den Einzelmessungen der Teiländerungen gegen 0.0.71; die Einsparungen überlappen sich nicht vollständig und lassen sich nicht einfach addieren.

| Teiländerung           |          tork |          rear |        LQFP64 |            M8 |
| ---------------------- | ------------: | ------------: | ------------: | ------------: |
| B-Spline-Auswertung    | 5.601 → 4.423 | 9.347 → 8.692 | 4.799 → 4.169 |   1.107 → 891 |
| Kopien und Schlüssel   | 5.596 → 5.128 | 8.509 → 7.964 | 4.817 → 4.326 |   1.051 → 991 |
| Analytische Auswertung |             – | 8.543 → 7.405 |             – | 1.057 → 1.046 |
| Zwischenstand der Netzreparatur   | 5.604 → 5.269 |             – | 4.811 → 4.767 | 1.102 → 1.101 |

Die Delaunay-Änderung senkte die Allokation in ihren eigenen Modulen bei rear, M9 und turbine zusammen von 1.706 auf 1.476 MB.

## Zweite Runde

Sechs kleinere Allokationsquellen wurden anschließend einzeln beseitigt, jeweils mit Paritätsprüfung und unabhängigem Review ohne Befund:

| Änderung                                                                   | Datei                                                            | Allokation (MB, tork / rear) |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------: |
| Stützflächen-Schlüssel je Geometriezustand statt nur für die letzte Fläche | `brep/surfaces/analytic/exact-operation-geometry-keys.mjs`       |                     −28 / −5 |
| Doppelte UV-Punkte über ein wiederverwendetes Hash-Raster                  | `mesh/sampler/geometry/uv-point-lookup.mjs`                      |                    −34 / −86 |
| Kreispolygone ohne Arbeitskopie, solange kein Innenpunkt sie braucht       | `mesh/sampler/periodic/circular-working-polygon.mjs`             |                     ±0 / −86 |
| Wire-Fläche wertet UVs in einen Puffer aus                                 | `brep/topology/wires/wire-area.mjs`                              |                      – / −47 |
| Konstante Optionsobjekte `{ clampUv: false }` einmal je Modul              | 16 Dateien unter `mesh/sampler/`                                 |                    −11 / −49 |
| Direkte B-Spline-Punktauswertung ohne `flatMap`                            | `brep/surfaces/bspline/evaluation/surface-direct-evaluation.mjs` |                      −13 / – |

Zusammen sind das in Node etwa 3 % weniger Allokation bei tork und rear. In Chrome war kein Unterschied messbar: Gruppe M, rear und tork brauchten 6.518,0 ms vor und 6.516,6 ms nach der zweiten Runde (drei Runden, je ein Aufwärm- und zwei Messimporte). Die Hash-Tabelle der UV-Suche behält nach einem Import ihre typisierten Arrays in der Größe des größten bisherigen Registers; sie wächst nicht weiter. Zwei weitere Kandidaten wurden verworfen: ein geteiltes Flag-Objekt der B-Spline-Diagnose änderte die Allokation nicht messbar, und eine Puffer-API für `evaluateSurfacePosition` sparte nur 16 MB.

## Nicht umgesetzt

- **Gemeinsame Topologiereparatur für Begrenzung, Flächenkorrektur und Vernetzung.** Die drei Läufe unterscheiden sich im Inhalt, nicht nur in der Gruppierung: Healer und Vernetzung haben in 11 Flächendatensätzen unterschiedliche Toleranzzustände, Bounds und Vernetzung in 26 Datensätzen unterschiedliche UVs. Mehrere Nebencaches sind an Objektidentität gebunden.
- **Memo für die periodischen Naht- und Torus-Wiedergaben.** Die Wiederholung ist real (bis zu 309 Aufrufe für 4 Flächen bei M9), aber die Eingaben ändern sich zwischen Wiederholungen mit gleichem Schlüssel: Das Register der End-UVs gespeicherter Pcurves (`bspline/rails/sampling-core.mjs`) gilt nach dem Prinzip „letzter Schreiber gewinnt“ und erhielt in 126 von 553 wiederholten Aufrufen andere Werte. Ein Memo würde zudem Schreibzugriffe überspringen, die spätere Leser brauchen. Voraussetzung wäre ein reihenfolgeunabhängiges Register und Revisionszähler für Toleranzen und Bereiche.
- **Lazy Schlüssel in `runtime/exact-data-key.mjs`.** Verboten beziehungsweise von Tests ausgeschlossen, siehe die Messungen zu 0.0.71.

## Offene Punkte

- **`findBsplineSpan` ist kein Hotspot; das Chrome-Profil überzeichnet ihn.** Das Profil von 0.0.72 (Gruppe M) gab `GeometryMath.findBsplineSpan` 11,7 bis 15,4 % Eigenzeit und dem Aufrufer `BsplineCurve.evaluateParametricPosition` 18 bis 22 % Gesamtzeit. Drei direkte Messungen in Chrome widerlegen das: Ohne den globalen Span-Hinweis bleibt die Zeit gleich (994,5 gegenüber 993,6 ms). Die zehnfach wiederholte Suche kostet 1,8 % mehr, eine Suche also etwa 0,2 %. Mit `performance.now()` aufsummiert braucht `evaluateParametricPosition` 286 ms für 539.096 Aufrufe einschließlich Messaufwand, bei 3.653 ms Stichprobenzeit: höchstens 5 %. Pro Durchlauf der neun Modelle gibt es nur rund 105.000 Suchen. Der Profiler belastet kleine, häufig aufgerufene Funktionen mit Zeit, die woanders anfällt. Der gemeldete Rückgang des Anteils ohne JS-Stack von 45 % auf 28,3 % ist deshalb ebenfalls nicht belastbar. Wie sich ein Kandidat vor der Arbeit prüfen lässt, steht in `docs/browser-benchmarking.md`.
- Das Register „letzter Schreiber gewinnt“ in `missing-seam.mjs` macht Ergebnisse grundsätzlich von der Aufrufreihenfolge abhängig. Die Galerie zeigt keine Abweichung, die Abhängigkeit sollte aber unabhängig von der Leistung beseitigt werden.
- `hasDiagnosticFlag` und die Trace-Flags der B-Spline-Auswertung lesen bei jedem Aufruf `process.env`. Im Browser kostet das nichts, verzerrt aber Node-Messungen (bei rear etwa 2,3 % CPU und 136 MB).
- Größte verbleibende Allokationen liegen in Ergebnissen, die an Aufrufer gehen (`evaluateSurfacePosition`, B-Spline-Punkte für Rails und Wire-Flächen). Dafür bräuchten die Aufrufer APIs, die in einen übergebenen Puffer schreiben.
