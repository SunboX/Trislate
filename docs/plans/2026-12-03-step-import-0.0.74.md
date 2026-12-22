# STEP-Import 0.0.74: Mesh-Worker, die nicht starten

Mit `parallelMesh` scheiterte ein Import bisher vollständig, wenn der Browser die Mesh-Worker nicht starten konnte. Seit 0.0.74 übernehmen die übrigen Worker oder der aufrufende Thread deren Arbeit, mit gleichem Ergebnis. Die serielle Vernetzung ist unverändert. [Bericht zu 0.0.73](2026-12-03-step-import-0.0.73.md) · [Worker-Einstellungen](2026-11-18-gallery-reference-performance.md#workers-that-cannot-start) · [Browser-Benchmark](../browser-benchmarking.md)

## Ursache

Im eingebetteten Browser einer Desktop-App (Chromium 156) startet kein Worker, der aus einem Worker heraus mit einer `http:`-URL erzeugt wird, auch ein leeres Skript nicht. `new Worker()` wirft nicht, aber etwa eine Millisekunde später feuert am Worker-Objekt ein einfaches `error`-Ereignis ohne Meldung. `MeshJobDispatch` behandelte jedes `error` als Fehlschlag der ganzen Verteilung, und `ReadStepFile` gab `{ success: false }` ohne Grund zurück. Betroffen waren alle Modelle, nicht nur `jack_in_the_box.stp` und `ESP_12.step`, die im Bericht zu 0.0.73 genannt sind. Vom Hauptthread aus und in Chrome 158 auch aus einem Worker heraus starten die Worker normal.

Dasselbe Bild ergibt eine fehlende `mesh-worker.mjs` (404), ein falscher MIME-Typ oder eine CSP-Sperre: Nach dem Algorithmus „run a worker“ des HTML-Standards kehrt der Konstruktor normal zurück, und das `error` folgt später. Abgefangen war bisher nur ein Konstruktor, der selbst wirft.

## Regel

Ein Worker gilt als nicht verfügbar, wenn sein `error` eintrifft, bevor er irgendeine Nachricht geschickt hat. Die Regel hängt nur von der Reihenfolge der Ereignisse ab, nicht von der Form des Ereignisses oder vom Browser. Ein Skript, das vor seiner ersten Nachricht wirft, fällt ebenfalls darunter.

- Der Worker wird beendet, seine Handler werden gelöst, und das Ereignis wird mit `preventDefault()` als behandelt markiert.
- Sein Job geht an den Anfang der Warteschlange. Ein untätiger Worker erhält ihn sofort, ein beschäftigter mit seiner nächsten Antwort.
- Ist kein Worker mehr übrig, vernetzt der aufrufende Thread den Rest, auch ohne `includeCaller`. Zwischen seinen Jobs wartet er dann nicht mehr auf `setTimeout(0)`, weil niemand mehr eine Zuteilung braucht.
- Nachrichten und Ereignisse eines beendeten Workers werden verworfen. Ein Einzelergebnis von einem Worker, der keinen Job hält, ist ein Protokollfehler.

Wie bisher scheitern: ein `error` nach der ersten Nachricht, `messageerror`, ein werfendes `postMessage`, eine `{ type: 'error' }`-Nachricht, ein fehlerhaftes Gruppenergebnis und eine Ausnahme auf dem aufrufenden Thread, jeweils mit unveränderter Meldung. Ein Job, der überall wirft, lässt den Import deshalb weiterhin scheitern, spätestens auf dem aufrufenden Thread.

## Bericht an den Aufrufer

Das Importergebnis bleibt unverändert, auch `diagnostics`. Wer wissen will, wie verteilt wurde, übergibt `parallelMesh.onLaneReport`. Der Rückruf erhält einmal je Verteilung:

```js
{ jobCount, plannedWorkers, lostWorkers, workerJobs, callerJobs, losses: [{ signal: 'start' | 'construct', message }], failure }
```

`failure` ist die Fehlermeldung, wenn die Verteilung scheitert, sonst `null`. Eine Ausnahme oder ein abgelehntes Promise des Rückrufs ändert den Import nicht. Ohne Worker-Konstruktor und mit eigenem `runMeshJobs` gibt es keinen Bericht.

## Kosten

Die Übernahme ist langsamer als ein serieller Import, weil die Jobs schon für die Worker vorbereitet und im Gruppenprotokoll an jeden Worker kopiert waren. In Node mit vier ausgefallenen Workern:

| Modell                |  Seriell | Alle Worker ausgefallen | Faktor |
| --------------------- | -------: | ----------------------: | -----: |
| `as1-oc-214.stp`      |   347 ms |                  562 ms |   1,62 |
| `jack_in_the_box.stp` | 2.039 ms |                2.447 ms |   1,20 |

Eine Anwendung, die einen Bericht mit `lostWorkers === plannedWorkers` erhält, kann für spätere Importe auf `parallelMesh` verzichten.

## Prüfung

- **Tests:** 24 Ausfallszenarien in `test/src/mesh/browser-mesh-lane-loss.test.mjs`, 6 Berichtstests in `browser-mesh-lane-report.test.mjs`, ein Importtest mit Workern, die nicht starten (Ergebnis gleich dem seriellen), und ein verschärfter bestehender Worker-Test, der jetzt `lostWorkers === 0` verlangt. Die 18 bestehenden Tests der Verteilung laufen unverändert. Gegen den alten Stand bestehen die neuen Szenarien nicht.
- **Mutationen:** Von 60 absichtlich eingebauten Fehlern erkennen die Tests alle bis auf fünf gleichwertige Varianten, die das Verhalten nicht ändern.
- **Zufallstest:** 110.000 zufällig verschachtelte Abläufe mit beiden Protokollen, 1 bis 5 Workern und Ausfällen zu beliebigen Zeitpunkten ergaben keinen hängenden Import, keinen verlorenen oder doppelten Job und keinen doppelt beendeten Worker. Gegen den alten Stand schlägt derselbe Test sofort an.
- **Normalfall:** In 9.856 Szenarien ohne Ausfall laufen alter und neuer Stand Nachricht für Nachricht gleich. Der einzige Unterschied ist das fehlende `setTimeout(0)`, wenn kein Worker mehr läuft. 600 Fehlerfälle liefern dieselben Meldungen wie vorher.
- **Echte Imports:** Mit `node:worker_threads` und der unveränderten `mesh-worker.mjs` ergaben `as1-oc-214.stp` (Gruppenprotokoll) und `jack_in_the_box.stp` (Einzelnachrichten) in allen Ausfallszenarien dasselbe Ergebnis wie der serielle Import, ebenso 180 Kombinationen aus Optionen und Ausfällen.
- **Browser:** Im eingebetteten Browser einer Desktop-App gelingt der parallele Import aus einem Worker jetzt; das Ergebnis ist gleich dem seriellen, der Bericht meldet alle Worker verloren und alle Jobs auf dem aufrufenden Thread. In Chrome 158 laufen die Worker, und der Benchmark mit `fix:parallel4` endet ohne Verlust.

## Benchmark

`tools/browser-bench` wurde dabei an drei Stellen strenger:

- Eine Engine `:parallelN` muss beweisen, dass ihre Worker liefen. Der Benchmark-Worker beobachtet jeden Worker, den das Bündel erzeugt, und bricht mit `ERROR` ab, wenn keiner erzeugt wurde, ein Konstruktor warf oder ein Worker `error` meldete. Das gilt auch für Bündel älterer Stände.
- `:parallelN` übergibt zusätzlich `maxWorkerCount: N`. Ohne diesen Wert deckelt der Importer bei vier Workern; `:parallel8` startete bisher nur vier.
- Bench- und Profilseite melden `UNRELIABLE`, wenn die Seite während der Messung verdeckt war. Ein verdeckter Tab importierte im Versuch 6- bis 15-mal langsamer, WASM eingeschlossen.

## Offene Punkte

- **Gültige Zeitmessung des parallelen Pfads aus einem Worker.** In Chrome 158 möglich, aber noch nicht bei sichtbarer Seite und ruhigem Rechner gemessen.
- **Worker über `blob:`-URLs.** Im eingebetteten Browser einer Desktop-App starten verschachtelte Worker aus einer `blob:`-URL, und ein solcher Modul-Worker, der die `http:`-URL von `mesh-worker.mjs` importiert, antwortete nach rund 200 ms. Echte Parallelität wäre dort also auf diesem Weg erreichbar. Das ist nicht umgesetzt.
- **Stumme Worker.** Ein Worker, der weder antwortet noch `error` meldet, lässt die Verteilung weiterhin hängen. Eine Zeitgrenze lässt sich aus dem Protokoll nicht ableiten, weil ein einzelner Job Sekunden dauern kann.
- **Kopien vor dem Ausfall.** Im Gruppenprotokoll wird der gemeinsame Kantengraph an jeden Worker kopiert, bevor dessen Startfehler bekannt ist. Ein Handschlag vor dem Versand würde das vermeiden, ändert aber das Protokoll des Normalfalls.
