# STEP-Import 0.0.71 in Chrome

Verglichen werden der JavaScript-Importer SRC 0.0.71, die vorherige Version 0.0.70 und die ausgelieferte WASM-Version. Die acht Galerien enthalten insgesamt 233 STEP-Modelle. Der Vergleich umfasst den Import, die Zeit bis zur vollständigen Anzeige sowie die öffentlich zurückgegebene Geometrie und die gerenderten Bilder. Der gemessene Bibliotheksstand ist `a2c3799c109127d96c1df7bfb7caa3367ac096ba`, die Vorversion `359c0fead06cfb62babd722a5d313a9248122d45`. Produktionscommit 0.0.71 (`a2c3799c1091`) · Reihenfolge der Kantenübertragung (`5695e95187c6`) · [Bericht zu 0.0.70](2026-11-27-step-import-0.0.70.md)

Bei Gruppe M verkürzte 0.0.71 den warmen Import gegenüber 0.0.70 im unabhängigen Siebenfachvergleich um 6,4 %. Allein für die neun Modelle beträgt der verbleibende Abstand zu WASM 454,1 ms. Die vollständige Galerie erschien in elf von zwölf frischen Navigationen auf der JS-Seite zuerst. [Warme Einzelmessungen](evidence/README.md#2026-11-28-071-nine-model-warm-csv) · [Frische Navigationen](evidence/README.md#2026-11-28-071-nine-model-cold-csv)

## Was die beiden Zeitangaben messen

**Warmer Import.** Jede Engine erhält dieselben STEP-Bytes und Vernetzungsparameter in einem eigenen aufgewärmten Worker. Der Zeitgeber umschließt den Aufruf des Importers. Der fertige Modellcache wird umgangen. Die vollständige Galerieprüfung wechselt die Ausführungsreihenfolge und misst jedes Modell dreimal nach einem Aufwärmimport. Die Zeit einer Galerie ist die Summe ihrer Modellmediane. Der gesonderte Vergleich für die neun Modelle von Gruppe M verwendet zwei Aufwärmimporte und sieben gemessene Importe pro Modell und Engine. Die zusätzliche Worker-Rundlaufzeit umfasst auch Nachrichten, Verpacken und Datenbeschaffung.

**Frische Galerie.** Jede Navigation erhält einen neuen Browserkontext. Die normale Galerie startet auf dem Vergleichsrechner zwei SRC-Worker und einen WASM-Worker. Die Anzeigezeit endet zwei Animationsframes nach Fertigstellung der letzten Karte der jeweiligen Engine. Sie enthält den Start, die Warteschlangen, den Import und die Übergabe an den Viewer. Für die Gesamtdauer werden die acht Galerien je Runde addiert und anschließend der Median über sieben Runden gebildet. Der zusätzliche Test von Gruppe M vergleicht beide Engines auf derselben Seite paarweise. Ein beschleunigter Seitenaufbau kann mit einem langsameren einzelnen Import zusammenfallen.

Für einen Aufruf ohne Parameter verwenden beide Reader Millimeter, eine lineare Deflektion von 0,001 relativ zur Größe der Bounding Box und eine Winkeldeflektion von 0,5 rad. Beide Engines erhalten pro Modell dieselben Eingaben. Die weiteren Vergleiche verwenden Millimeter mit absoluter linearer Deflektion 15 und Winkeldeflektion 3 rad, Zoll mit relativer linearer Deflektion 0,001 und Winkeldeflektion 0,65 rad sowie Zentimeter, Meter und Fuß mit relativen und absoluten Einstellungen. [JS-Standardwerte](../../src/mesh/settings/step-meshing-parameters.mjs)

<!-- BEGIN VERIFIED RESULTS -->
## Ergebnisse der acht Galerien

Chrome 158.0.8127.38 auf einem Apple M3 Max. Die WebGL-Kontexte meldeten ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Unspecified Version). Die Zeitangaben in der Tabelle sind Sekunden. Die Verweise in der Tabelle führen zu den damaligen Eingabedateien.

| Galerie | Modelle | Warm 0.0.70 | Warm 0.0.71 | Warm WASM | Frisch 0.0.71 | Frisch WASM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| PCB-Komponenten (`79b3499ecd01:test/testfiles/pcb-components`) | 34 | 7,109 | 6,655 | 5,919 | 4,422 | 6,655 |
| STEP Tools AP203 (`79b3499ecd01:test/testfiles/steptools-ap203`) | 54 | 21,471 | 21,024 | 14,641 | 13,474 | 15,387 |
| Frühere Gruppe B | 74 | 1,586 | 1,561 | 1,127 | 1,264 | 1,433 |
| Frühere Gruppe S | 30 | 1,319 | 1,268 | 0,931 | 1,118 | 1,235 |
| Frühere Gruppe M | 9 | 1,340 | 1,256 | 0,827 | 1,279 | 1,313 |
| NIST AP203, nur Geometrie (`79b3499ecd01:test/testfiles/nist-pmi/ap203-geometry-only`) | 11 | 3,411 | 3,527 | 2,220 | 2,550 | 2,680 |
| NIST AP203 mit PMI (`79b3499ecd01:test/testfiles/nist-pmi/ap203-with-pmi`) | 5 | 1,955 | 1,999 | 1,639 | 1,843 | 2,310 |
| NIST AP242 mit PMI (`79b3499ecd01:test/testfiles/nist-pmi/ap242-with-pmi`) | 16 | 6,453 | 6,239 | 6,019 | 4,526 | 6,860 |
| **Gesamt** | **233** | **44,645** | **43,529** | **33,323** | **31,259** | **38,894** |

Beim warmen Import erreichte oder unterbot SRC die Vergleichszeit in 0 von acht Galerien, bei der frischen Anzeige in 8 von acht. Die Worker erhielten je Engine für 233 Modelle dieselben Eingaben (`null` bei 233 Modellen). `null` aktiviert die Standardwerte beider Reader.

Der warme SRC-Import ist über alle 233 Modelle um 1,116 s schneller als 0.0.70. Gegenüber WASM beträgt die Differenz JS minus WASM 10,206 s, zuvor 11,323 s im selben Lauf. Für die 228 direkt geometriegleichen Modelle summieren sich die Zeiten auf 37,970 s bei SRC und 30,497 s bei WASM. [Alle warmen Einzelimporte und Worker-Rundläufe](evidence/README.md#2026-11-28-071-gallery-worker-timings-csv) · [Sieben vollständige Navigationsrunden](evidence/README.md#2026-11-28-071-gallery-navigation-csv) · [Erste drei Runden](evidence/README.md#2026-11-28-071-gallery-navigation-first-three-csv)

Bei `WR-FPC0.5-24Z.step` lagen zwischen Senden und Empfang eines WASM-Aufrufs 2.308.208,1 ms. Der Worker erfasste für den Import selbst 479,8 ms. Geprüft wurden alle 233 Modelle auf einen Überschuss der Rundlaufzeit gegenüber dem zugehörigen Import von mehr als 10 s. Für das betroffene Modell wurden ein Aufwärm- und alle drei Messimporte sämtlicher Engines mit neuen Workern in der ursprünglichen Reihenfolge vollständig wiederholt. Die Tabelle verwendet die Wiederholung. 232 Modellmessungen blieben wie ursprünglich erfasst. [Alle neun Import- und Rundlaufwerte vor und nach der Wiederholung](evidence/2026-11-28-071-interrupted-worker-repeat.csv)

### Gruppe M und NIST AP242

Im unabhängigen Siebenfachtest von Gruppe M beträgt die Summe der neun warmen Modellmediane 1.340,10 ms für 0.0.70, 1.254,00 ms für 0.0.71 und 799,90 ms für WASM. Der Abstand der neuen JS-Version zu WASM beträgt 454,10 ms. Bei zwölf frischen Navigationen steht eine JS-Anzeigezeit von 1.329,10 ms einer WASM-Anzeigezeit von 1.362,45 ms gegenüber. Die gepaarte Mediandifferenz JS minus WASM ist -49,90 ms. SRC war 11-mal schneller, 0-mal gleich schnell und 1-mal langsamer. [63 vollständige warme Tripel](evidence/README.md#2026-11-28-071-nine-model-warm-csv) · [Zwölf frische Navigationspaare](evidence/README.md#2026-11-28-071-nine-model-cold-csv)

Bis zum WASM-Niveau müsste sich die warme Importzeit für Gruppe M gegenüber 0.0.71 um weitere 36,2 % verkürzen. Der Abstand im selben Lauf hat sich gegenüber 0.0.70 von 540,20 auf 454,10 ms geändert.

NIST CTC 05 AP242 benötigte in acht unabhängigen Worker-Sätzen mit vier Aufwärm- und sieben Messimporten 263,95, 250,05 bzw. 207,60 ms für 0.0.70, 0.0.71 und WASM. Die gepaarte Änderung der JS-Version beträgt -9,45 ms. 0.0.71 war in 45/56 Importpaaren und 8/8 Worker-Medianen schneller als 0.0.70. Bei allen Engines wurde derselbe vollständige Ergebnis-Digest ermittelt. [Alle 88 NIST-Importtripel](evidence/2026-11-28-071-nist-worker-repeats.csv)

Von 0.0.70 auf 0.0.71 änderten sich im korpusweiten Drei-Import-Lauf die Summen der Modellmediane für AP203 nur Geometrie von 3,411 auf 3,527 s, AP203 mit PMI von 1,955 auf 1,999 s, AP242 mit PMI von 6,453 auf 6,239 s. Die unabhängigen CTC-05- und Ausreißerprüfungen messen jeweils das benannte Einzelmodell.

Für M9 war bereits nach der eigenen Siebenfachmessung eine unabhängige Wiederholung vorgesehen. Der ursprüngliche Vergleich ergab 160,90 ms für 0.0.70, 174,50 ms für 0.0.71 und 67,10 ms für WASM. In vier neuen Worker-Paaren mit einem Aufwärmimport und drei Messimporten je Worker benötigten die JS-Versionen 157,20 bzw. 156,15 ms. Gepaarte Änderung -5,10 ms, davon 9/12 zugunsten von 0.0.71. [Unabhängige M9-Wiederholung](evidence/README.md#2026-11-28-071-m9-worker-repeats-csv)

Modelle mit einem Rückstand von mehr als 10 ms und zugleich mehr als 5 % gegenüber 0.0.70 im ersten Korpuslauf wurden ebenfalls in jeweils vier neuen Worker-Paaren geprüft. Negative gepaarte Differenzen stehen für einen schnelleren Import in 0.0.71. [Wiederholungen je Modell](evidence/2026-11-28-071-model-worker-repeats.csv)

| Modell | 0.0.70 in ms | 0.0.71 in ms | Gepaarte Differenz in ms | 0.0.71 schneller |
| --- | ---: | ---: | ---: | ---: |
| NIST AP203, nur Geometrie / `nist_ctc_04_asme1_rd.stp` | 565,80 | 551,60 | -14,20 | 9/12 |
| STEP Tools AP203 / `2827056.stp` | 510,85 | 483,25 | -19,75 | 11/12 |
| NIST AP203, nur Geometrie / `nist_ctc_02_asme1_rc.stp` | 954,40 | 932,65 | -17,55 | 8/12 |
| NIST AP203 mit PMI / `nist_ctc_04_asme1_ap203.stp` | 509,60 | 507,00 | 9,30 | 3/12 |
| NIST AP203, nur Geometrie / `nist_ftc_10_asme1_rb.stp` | 353,90 | 385,25 | 29,00 | 0/12 |
| STEP Tools AP203 / `vaccase_asm_solid.stp` | 314,05 | 311,25 | -1,30 | 6/12 |
| NIST AP242 mit PMI / `nist_ftc_09_asme1_ap242-e1.stp` | 215,20 | 210,50 | -2,40 | 9/12 |
| STEP Tools AP203 / `boeing_part_simple.stp` | 92,85 | 91,70 | -0,85 | 9/12 |
| STEP Tools AP203 / `1797609in.stp` | 155,00 | 156,00 | 0,00 | 6/12 |
| PCB-Komponenten / `SOIC-8.step` | 66,05 | 66,80 | -1,20 | 8/12 |

Zwei warme NIST-Rückstände blieben im gepaarten Median bestehen. FTC 10, AP203 nur Geometrie, um 29,00 ms (12 von 12 Importen langsamer), CTC 04, AP203 mit PMI, um 9,30 ms (9 von 12 Importen langsamer). Bei CTC 04 mit PMI liegen die getrennt berechneten Engine-Mediane dicht beieinander. Das Vorzeichen der gepaarten Differenz ergibt sich aus der Differenz jedes einzelnen Importpaares. Die beiden Rückstände stehen nach diesem Release weiter zur Untersuchung.

Ein zusätzlicher Chrome-Trace erfasste bei FTC 10 im Aufrufstapel für Zylinderflächen mit mehreren Drähten einschließlich Unteraufrufen 62,5 ms in 0.0.70 und 93,6 ms in 0.0.71. Bei CTC 04 mit PMI stieg die gemessene Netzvorbereitung von 161,8 auf 170,3 ms. Die Profile entstanden parallel zu den Testsuiten und grenzen die betroffenen Verarbeitungsphasen ein. Die Zeitvergleiche oben stammen aus den separat ausgeführten Worker-Paaren. [Chrome-Profile beider JS-Versionen auf FTC 10 und CTC 04](evidence/2026-11-28-071-nist-regression-profiles.csv)

### Chrome-CPU-Profile

Chrome zeichnete je Engine und Modell vier vollständige Worker-Importe nach drei Aufwärmimporten mit 500 µs Abtastintervall auf. Die Tabelle nennt geschätzte Millisekunden je Import für die ausgewiesenen Phasen. Die Bezeichnungen entsprechen den jeweiligen Importpfaden. Inklusive Aufrufstapel und einzelne Funktionsproben sind separat in der CSV enthalten. [Chrome-Profilergebnisse beider Engines](evidence/README.md#2026-11-28-071-chrome-cpu-samples-csv)

| Modell | JS Netzvorbereitung | JS Netzaufbau und Abtastung | WASM STEP-Übertragung | WASM Triangulierung |
| --- | ---: | ---: | ---: | ---: |
| M5 | 75,43 | 105,56 | 46,03 | 19,84 |
| M7 | 86,67 | 123,98 | 61,78 | 33,69 |
| M8 | 228,44 | 175,76 | 165,25 | 72,39 |
| M9 | 36,01 | 104,33 | 22,24 | 26,80 |

### Übereinstimmung von Geometrie und Bildern

| Parameter | Exakt zu 0.0.70 | Exakt zu WASM |
| --- | ---: | ---: |
| Galeriewerte | 233/233 | 228/233 |
| Millimeter, grobe absolute Deflektion | 233/233 | 228/233 |
| Zoll, relative Deflektion | 233/233 | 229/233 |
| Weitere Einheiten und Deflektionen | 102/102 | 96/102 |
| **Gesamt** | **801/801** | **781/801** |

Alle 801 frischen WASM-Importe reproduzierten die früheren Vergleichsergebnisse. Verglichen wurden Koordinaten, Normalen, Dreiecksindizes, Flächenbereiche, Hierarchie, Farben, Vorzeichen von Null und Reihenfolge der Objektschlüssel. Die 20 unterschiedlichen Ergebnisse verteilen sich auf 5 Modelle. [Vollständige Ergebnisvergleiche, Einstellungen und Eingabe-Hashes](evidence/README.md#2026-11-28-071-whole-result-parity-csv) · [Alle belegten Abweichungen](evidence/2026-11-28-071-reference-exceptions.csv)

Alle 466 Modellkarten wurden fertig. SRC und WASM waren in 229/233 festen 560 × 420-Pixel-Bildern und 229/233 sichtbaren Ansichten pixelgleich. Bei 231/233 Modellen stimmten die Kameras zwischen den Engines überein. Gegenüber 0.0.70 blieben für beide Engines bei allen 233 Modellen feste Bilder, sichtbare Ansichten und Kameras exakt gleich. Es gab keine leeren Karten, Browserfehler oder fehlgeschlagenen Ressourcenabrufe. Alle 37 kalibrierten Ansichten der fünf korrigierten STEP-Modelle und die unabhängigen Originalvorlagen stimmten pixelgenau mit der Vorversion überein. [Pixel, Kameras und Ergebnis-Digests je Modell](evidence/README.md#2026-11-28-071-gallery-rendering-csv) · [Alle kalibrierten Ansichten](evidence/2026-11-28-071-reference-poses.csv)

Zusätzlich wurden sieben Fälle für die Endstation geschlossener Toruskanten verglichen. Alle sieben endgültigen Importe und sechs der sieben Importe auf 0.0.70 stimmen vollständig mit dem ausgelieferten WASM überein. [Stationen von M5 und sechs generierten STEP-Importen](evidence/README.md#2026-11-28-071-terminal-stations-csv) · [Vollständige Vergleichsergebnisse und Eingabe-Hashes](evidence/README.md#2026-11-28-071-torus-full-results-csv)

Die 43 isolierten Versuchspaare vergleichen einzelne Zwischenstände vollständiger Modellimporte. Der Nettogewinn im ausgelieferten Build ist oben getrennt ausgewiesen. [Benchmark der einzelnen Kandidaten und Kontroll-Builds](evidence/README.md#2026-11-28-071-isolated-pilots-csv)
<!-- END VERIFIED RESULTS -->

## Welche Berechnungen sich geändert haben

**Flächenbesuche beim Heilen der STEP-Schale.** Bei der Reparatur der Topologie werden die Flächen der Reihe nach besucht. Ersetzte Kanten und ihre kopierten Parameterbereiche gelten ab dem Zeitpunkt, an dem der jeweilige Austausch erfolgt. SRC erzeugt die parametrische Kurve auf ihrer Trägerfläche während dieses Besuchs und beachtet die bis dahin veröffentlichten Ersetzungen. Bei M8 sank die Zahl der Anpassungen parametrischer B-Spline-Kurven von 177 auf 156, die Zahl der Extrema-Suchen von 616 auf 569 und die Zahl der Projektionen auf Isokurven von 438 auf 411. Alle 5.392 3D-Stützstellen der 156 Anpassungen und alle 569 Extrema-Zielpunkte stimmten in Reihenfolge und Koordinaten mit der Referenz überein. In zwölf gepaarten Chrome-Importen sparte diese Änderung allein bei M8 im Median 10,8 ms, bei M7 0,2 ms. [Veröffentlichung im Draht](../../src/brep/planar/wires/wire-publication.mjs) · [Vergleich der Flächenbesuche](../../test/src/mesh/reference-owner-face-visit.test.mjs)

**Offene und geschlossene Isokurven.** Beim Projizieren auf eine B-Spline-Isokurve bestimmt ihre Schließung den Suchbereich. Zur Prüfung vergleicht der Importer das Abstandsquadrat zwischen Anfangs- und Endpunkt mit der Maschinengenauigkeit für doppelte Präzision. SRC bestimmt die Kurvenendpunkte auf dieselbe Weise wie die Referenz. Bei voller Endknotenvielfachheit sind dies die jeweiligen Pole, andernfalls wertet der Adaptor die Kurve an ihrer natürlichen Grenze aus. Der bisherige globale JS-Projektor nahm zwei Oberflächenwerte und verwendete die Grenze `1e-14`. Unter 224 Projektionen nahe der Schwelle wählte er dadurch 64-mal ein anderes Suchintervall und lieferte 33 abweichende Projektionsparameter. Nach der Änderung stimmten alle 224 Schwellenproben und 48 weiteren Projektionen exakt mit der Referenz überein. Auf generierten STEP-Flächen veränderte diese Korrektur die öffentlichen Netzkoordinaten. Zwei Spaltmaße wurden in den beiden Flächenrichtungen geprüft. Im übernommenen Regressionstest mit Spalt 2⁻²⁵ wichen zuvor je Richtung 198 von 309 Positionswerten und 79 von 309 Normalenwerten ab. Alle 303 Indizes stimmten bereits. Mit der Korrektur ist das vollständige Importergebnis identisch mit WASM. [Schließungsregel für B-Splines](../../test/src/mesh/reference-bspline-iso-closure.test.mjs) · [JS-Projektion](../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs) · [Regression der Kurven und vollständigen STEP-Importe](../../test/src/mesh/reference-bspline-iso-closure.test.mjs)

**Nächster Punkt auf B-Spline-Flächen.** Die Abstandssuche legt zunächst den Suchbereich fest. Das Abtastgitter und die Parameter seiner Kanten bestimmen, in welcher Reihenfolge die lokale Suche die Gitterpunkte als Startwerte nutzt. SRC bereitet unveränderte Gitterdaten für die private Fläche einmal vor und behält die Auswahl- und Auswertungsreihenfolge bei. In der gesonderten M8-Aufzeichnung des früheren Zustands umfassten die 616 Suchen 31 geometrische Gitter, 1.162.376 Entscheidungen über Gitterflächen und 35.051 benötigte innere Punktauswertungen. Die Instrumentierung verglich die tatsächliche Reihenfolge. In zwölf vollständigen Chrome-Importen ergab sich für diese Änderung allein eine gepaarte Medianersparnis von 12,6 ms. Solche Einzelversuche messen verschiedene Zwischenstände. Ihre Zeitgewinne lassen sich nicht addieren. [Gitterbildung](../../src/brep/surfaces/bspline/extrema/extrema-grid.mjs) · [Regressionstest](../../test/src/mesh/extrema-initialization.test.mjs)

**B-Spline-Auswertung und Delaunay-Netz.** Für die Projektion auf einen Polygonzug wird die Kurve an aufeinanderfolgenden Parametern abgetastet. Bei privaten kartesischen Kurven behält der Adaptor das aktuelle Polynom und dessen Gültigkeitsintervall. An der Periodengrenze setzt der Grenzkurven-Adaptor das lokale Polfenster am anderen Ende der Kontrollpunktliste fort. Im privaten Delaunay-Netz führt SRC die vorzeichenbehafteten Kanten eines Dreiecks und die geordneten inzidenten Kanten eines Knotens in der durch das Netz vorgegebenen Reihenfolge. So kann die Einfügung lokaler Punkte die betroffenen Elemente nachschlagen. Der Einfügepfad bewahrt Reihenfolge und Orientierung auch beim Entfernen und Wiederverwenden von Elementen. [Kurvenprojektion](../../src/brep/surfaces/bspline/curves/projected-segment-sampler.mjs) · [Polfenster an der Grenze](../../src/mesh/sampler/geometry/bounds/bspline-bounds-adaptor.mjs) · [Dreieckselemente](../../src/mesh/sampler/bspline/polygons/element-domain.mjs) · [Knotenkanten](../../src/mesh/sampler/bspline/polygons/node-incidence.mjs)

**Deflektion während der Netzverfeinerung.** Für den Abstand eines Dreieckszentrums, Kantenmittelpunkts oder einer Mindestabstandsprobe fordert die Abstandsprüfung die 3D-Position des Flächenadaptors an. Der JS-Pfad ermittelt für diese Proben nur den Punkt. Die Winkelprüfung berechnet die Flächennormale, sobald sie benötigt wird. Der Test prüft beides getrennt, einschließlich der Einfügeentscheidung genau auf der Deflektionsschwelle. [Punkt- und Normalenauswertung](../../src/mesh/sampler/bspline/refinement/control-surface.mjs) · [Deflektionsregressionen](../../test/src/mesh/bspline-deflection-control.test.mjs)

**Zylindrische Flächen und ihre Randkurven.** Ein Zylinder kann eine reparierte Fläche unmittelbar veröffentlichen, sobald kein geplanter Schnitt einer gemeinsamen Kante mehr aussteht. Das gilt für Schnitte der Fläche selbst und für Schnitte ihrer Nachbarflächen. Bei M5 erfüllen zwei von sieben geprüften Flächenstücken diese Bedingung. Die fünf anderen benötigen die Reihenfolge der Ersetzungen beim Durchlaufen der gesamten Schale. Die Gegenprobe mit der Referenz erklärt die Einschränkung. Bei Fläche `#965` stimmten in der verfrühten Variante alle 22 Netzpunkte, doch eine Diagonale war anders verbunden. Bei zwei weiteren Zylindern entstanden dort je zwei Drähte. Die Referenz liefert jeweils einen Draht mit sechs Kanten. Beim Umdrehen eines Empfängerdrahtes folgt jedes Ersatzstück seinem Elternvorkommen, wobei die Vorwärtsreihenfolge der Kinder des jeweiligen Vorkommens erhalten bleibt. Für die Zuordnung von Löchern prüfen die Tests getrennte Grundflächen, tangentiale Berührung und Verschachtelung. [Zerlegung zylindrischer Drähte und Reihenfolge der Ersetzungen](2026-11-18-reference-cylindrical-wire-composition.md) · [Reihenfolge physischer Kantenkinder](../../test/src/mesh/reference-physical-replacement-order.test.mjs) · [Zuordnung innerer Drähte](../../test/src/mesh/reference-cylinder-patch-root-states.test.mjs)

**Unabhängige Prüfung der 2D-Kurven eines Drahtes.** Der private Prüfer rekonstruiert die auf der jeweiligen Fläche gespeicherten 2D-Kurven in der Reihenfolge, in der die Drähte registriert wurden. Erst danach diskretisiert er die physischen Kanten für die Reparatur der Netzgrenze. Der Prüfer arbeitet auf seiner eigenen Inzidenz- und Toleranzzuordnung. Im M8-Vergleich wurden alle 31 geprüften Drähte und 156 Kantenvorkommen berücksichtigt. Im gepaarten Chrome-Vorversuch sank die Importzeit um 10,7 ms. [Vorbereitung der 2D-Kurven](../../src/mesh/sampler/wires/spline-occurrences.mjs) · [Regressionen zu Reihenfolge und Parameterintervall](../../test/src/mesh/bspline-checker-occurrences.test.mjs)

**Parametergrenzen von Drähten auf einem Torus.** Die Bestimmung des 2D-Begrenzungsrechtecks folgt den C2-Intervallen und Koordinatenextrema der einzelnen Kurven. Zwei private Kopien können das Ergebnis wiederverwenden, wenn ihre Trimmbereiche und Koeffizienten für diesen Übertragungsschritt übereinstimmen. Der Test ändert eine Kopie nachträglich und prüft die neue Begrenzung unabhängig. [Begrenzung der Pkurven](../../src/mesh/sampler/torus/trimmed-faces/pcurves/spline-bounds.mjs) · [Referenztests](../../test/src/mesh/toroidal-spline-wire-bounds.test.mjs)

**Endstation geschlossener Toruskanten.** Die Abtastung der 2D-Kante übernimmt jeden gespeicherten Parameter der räumlichen Kante einmal in die jeweilige 2D-Kurve. Bei einer geschlossenen Kante können Start- und Endstation am selben 3D-Punkt liegen und dennoch verschiedene Parameter haben. Enthält das diskretisierte Polygon bereits seinen Endparameter, fügt SRC keine zweite Station mit diesem Parameter an. Die Netzreparatur kann dann die physische Endstation korrigieren, bevor das Netz seine Knoten registriert. Die unabhängige Zusatzprüfung umfasst M5 mit einer weiteren Zoll- und Deflektionseinstellung sowie sechs Importe generierter STEP-Geometrie. Alle sieben Vergleichsdrähte enthielten zuvor zwei Stationen zu viel. In der zusätzlichen M5-Zollprobe sank ihre Zahl von 96 auf den Referenzwert von 94. Erst dadurch stimmt dort auch das öffentliche Importergebnis vollständig mit WASM überein. Bei den sechs erzeugten Modellen stimmte das öffentliche Netz bereits, jetzt stimmt auch die interne Stationsfolge. Die sieben Fälle ergänzen die 801 Fälle der regulären Parametermatrix. Der fokussierte Regressionstestlauf für die Änderung bestand alle 83 Tests. [Abtastung geschlossener Kanten](../../src/mesh/sampler/periodic/closed-analytic-polygon-order.mjs) · [JS-Verarbeitung der Toruskante](../../src/mesh/sampler/torus/trimmed-faces/periodic-latitude-band.mjs) · Klassifikator-Draht und vollständige Vergleichsnetze (`79b3499ecd01:test/src/mesh/constant-v-torus-reference-classifier.test.mjs`)

## Warum Koordinaten und Entitätsverweise getrennte Arrays verwenden

Der STEP-Leser der Referenz liest `CARTESIAN_POINT.coordinates` als Liste reeller Zahlen. `EDGE_LOOP.edge_list` und die Kontrollpunkte einer B-Spline-Kurve liest er als referenzierte STEP-Entitäten. Eine B-Spline-Kurve mit Knoten enthält beides in verschiedenen Feldern. SRC verwendet deshalb im Tokenizer getrennte Allokationsstellen für reine numerische Aggregate und reine Verweislisten. Verweise lassen sich beim Linken in die referenzierten Objekte auflösen. Gemischte und verschachtelte Ausdrücke durchlaufen die allgemeine Grammatik. Der Parserfix ist bereits in 0.0.69 enthalten. [Tokenizer](../../src/step/tokenizer.mjs) · Parsertests (`79b3499ecd01:test/src/step/parser.test.mjs`) · [Linkertests](../../test/src/step/linker.test.mjs)

Im Vergleichsstand `8078ff55f285d1eec707c4f847653e4f444a6e1c` löst der Parser zuerst die verschachtelten Listen auf. Dann liest er die Koordinaten als reelle Zahlen und die Kanten und Kontrollpunkte als Verweise auf STEP-Entitäten. In der ursprünglichen kontrollierten Chrome-Messung auf NIST CTC 05 AP242 sanken die Medianzeiten beim Wechsel auf getrennte Allokationen von 288,25 auf 267,00 ms. Der gepaarte Median sank um 17,15 ms. Alle acht Worker-Mediane verbesserten sich und alle 176 kompletten Ergebnisse stimmten überein. Beim anschließenden unabhängigen Vergleich von 0.0.69, 0.0.70 und WASM lagen die Mediane bei 266,05, 253,35 und 201,75 ms. [Zahlen und Verweise](../../src/step/tokenizer.mjs) · [Auflösung der Verweise](../../src/step/linker.mjs) · [Kontrollpunkte und Knoten](../../src/brep/curves/bspline-curve-construction.mjs) · [Isolierter Parser-Vergleich](2026-11-27-step-import-0.0.69.md) · [Wiederholungen mit 0.0.70](evidence/2026-11-27-070-nist-worker-repeats.csv)

## Welche Geometrieunterschiede absichtlich erhalten bleiben

Auf den drei Modellen `filler`, `piston` und `tork` verliert der Vergleichsimporter Flächen, deren zugrunde liegende Fläche über `ORIENTED_FACE` erreichbar ist. SRC löst die Referenz einschließlich Orientierung auf. Dadurch bleiben 19 statt 11, 66 statt 38 und 529 statt 310 Flächen erhalten. Die Belege folgen den konkreten Quellreferenzen. [Orientierte Flächen im STEP-Dokument und beim Import](2026-11-19-oriented-step-face-references.md)

`socks` enthält eine Extrusion über 0,6 Zoll. 15,24 mm entsprechen der angegebenen Länge. Das ausgelieferte WASM erzeugt 0,6 mm. Bei `st203-bapl` wählt die Referenz auf vier Flächen das falsche Parameterende einer geschlossenen Kurve. Das Vergleichsnetz enthält dort Dreiecke, deren Zentren je nach Fläche mindestens 28 bis 52 mm neben der angegebenen STEP-Fläche liegen. Die Zentren der SRC-Dreiecke liegen höchstens 0,123 mm von ihrer jeweiligen Fläche entfernt. Als unabhängige Kontrolle erhielt der Vergleichsimporter die 15 mehrdeutigen Kanten im Speicher als explizite B-Spline-Abschnitte mit den ursprünglichen gerichteten Endpunkten. Der korrigierte Transfer hält an denselben 711 Flächen und 36 Drahtkurven fest. Es ändern sich Parameterbereiche und Geometrie. [Extrusionslänge und Drahtkurven](2026-11-19-step-extrusion-and-wire-reference.md) · [Kurvenenden und kalibrierte Ansichten](2026-11-19-step-wireframe-reference-views.md)

## Versuch zur Kantendiskretisierung

Nach der Diskretisierung der physischen Modellkanten verfeinert der Importer die beanstandeten Kanten und prüft die betroffenen Flächen erneut. Die Ablaufaufzeichnung des Vergleichsimporters erfasste bei M8 140 Kanten mit 1.088 Parameterstationen, bei M7 280 mit 2.355. Auf dem geprüften Teilpfad im JS-Healer liefen 40 bzw. 26 unterschiedliche Flächenprüfungen jeweils in der ersten Iteration, ohne identische Wiederholungen. Die engere Probe behielt den letzten exakt identischen Trägerflächenpunkt zweier benachbarter Intervalle bei. Alle 64 geprüften Resultate blieben identisch. Bei M8 sank die isolierte Stufe gepaart im Median um 4,10 ms. Der vollständige Chrome-Import benötigte mit dieser Änderung bei M8 2,85 ms mehr, bei M7 0,45 ms mehr. Diese Variante wurde verworfen. [Kantendiskretisierung](../../src/mesh/sampler/sampling/edge-settings.mjs) · [Prüfung der Randkurven](../../src/mesh/sampler/wires/mesh-repair-checker-wires.mjs)

## Importdeklarationen und öffentliche Exporte

<!-- BEGIN VERIFIED IMPORTS -->
Der abschließende statische Audit umfasste 1.988 Quellen, darunter 809 Module in `src`, 1.130 Tests und 3 eingebettete Beispielmodule. Geprüft wurden 12.436 Importbindungen in 11.668 statischen Importanweisungen. Darin enthalten waren 24 reine Initialisierungsimporte. Zusätzlich wurden 242 modulgebundene Reexports erfasst. Der Audit fand keine ungenutzten Importbindungen und keine doppelten Deklarationen. Beide gebündelten ESM-Einstiege exportieren dieselben acht Namen mit gleichem Werttyp und gleicher Funktionsarität. Ein zusätzlicher JSDoc-Abgleich erfasste 490 benannte Deklarationen in 49 geänderten Produktivmodulen. Bei allen 101 geänderten Funktionsrümpfen, darunter 54 neue oder geänderte Signaturen, waren Parametertypen, Beschreibungen und Rückgabeverträge vollständig. [Öffentlicher ESM-Einstieg](../../src/index.mjs)
<!-- END VERIFIED IMPORTS -->

## Automatisierte Tests

<!-- BEGIN VERIFIED TESTS -->
Die beiden vollständigen Testsuiten sind im lokalen Entwurf noch offen.
<!-- END VERIFIED TESTS -->

## Reproduktion im Checkout

Die Tests suchen die Referenzdateien standardmäßig unter `reference-builds/` im Checkout. Über `CAD_REFERENCE_ROOT` lässt sich ein anderes Stammverzeichnis wählen. Die Release-Dateien liegen darin unter `dist/`, die Diagnosedateien unter `build/wasm/Release/`.

```sh
npm install
npm run test:src
npm test
```

Die Messwerte oben beziehen sich auf die damaligen Eingaben.

So lässt sich das vollständige Importergebnis der generierten STEP-Szenen mit der Referenz vergleichen.

```sh
node tools/audit-gallery-reference-parity.mjs --folder step-scenes --exact-result
```

Für die Release-Messungen wurden folgende SHA-256-Prüfsummen festgehalten.

| Artefakt | SHA-256 |
| --- | --- |
| JavaScript 0.0.70, `dist/src/chunk.mjs` | `3f9e7c5d5f46b6976329363ee824f825c8a0d1d5d5423eacbe1d9ebcb0ee3b29` |
| JavaScript 0.0.71, `dist/src/chunk.mjs` | `00b6800be49f4d39b09b7f984d0f3fab163a74d8b9c15f6d8bfc3c8a4f03141d` |
| WASM-Referenz, `dist/comparison.wasm` | `e43c3ceb749c2e848d76f0b69cf23d43816ae56c73e1c645cf747fac6d70d6bf` |
