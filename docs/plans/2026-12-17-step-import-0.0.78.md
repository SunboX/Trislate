# STEP import in 0.0.78: closer to the comparison build on damaged and unusual files

0.0.77 already matched WASM on the gallery wherever WASM is right. This round compared SRC with the shipped WASM build on all STEP files under `test/testfiles` and added the missing transfer and validation rules. It also includes two small performance improvements. The tools and the workflow are described in [performance-tooling.md](../performance-tooling.md), the previous round in [the 0.0.77 notes](2026-12-17-step-import-0.0.77.md).

## Output parity

The historical digest comparison reported `compared 699, differing 0` against the baseline at that revision (233 gallery models, three parameter sets). Of the 233 models, 228 matched WASM exactly. `filler`, `piston`, `socks`, `st203-bapl` and `tork` keep the source-correct output.

The `perf:reference` run compared [2,791 historical STEP inputs](evidence/README.md#archived-recovery-inputs) with WASM using the same three parameter sets. WASM returned a result for 8,344 of the 8,373 combinations.

| | 0.0.77 | 0.0.78 |
| --- | ---: | ---: |
| Exactly equal to WASM | 7004 | 7505 |

501 combinations were gained and none was lost. 24 others changed but differ from WASM before and after. Two combinations ran into the time limit of 60 s.

## What changed in SRC

The following decisions depend on the STEP entities, their relationships and the geometric validity of their parameters.

- **Faces without a readable wire** stay in their shell on an unbounded support (plane, cylinder, cone, extrusion, some surfaces of revolution) and give an empty mesh (STEP face transfer, natural boundary insertion, surface bounds). This only applies when the edge transfer reports "not done", not when reference code raises an exception.
- **Bounds of an unknown type**, such as `FACE_INNER_BOUND`, are skipped like an unreadable bound (AP214 schema reader, STEP advanced face reader).
- **Curve construction.** The importer discards the affected shape item if a B-spline edge has invalid knots, multiplicities, weights or pole count. Missing vertex points, extrusions without length and a `FACETED_BREP` without a closed shell have the same effect.
- **Inverted solids** are turned around (solid construction from a shell, classification of the point at infinity). If the faces of a shell contradict each other, the reference answer depends on a random start point. Such a shell keeps its orientation.
- **Units.** Without an assigned length unit, coordinates count in the requested unit (representation unit selection). If a context assigns several length units, the last one counts (unit conversion factor calculation).
- **Root order.** Free shape representations are appended in the reference order.
- **Speed.** Each linked pcurve record is described once per import, and projected owners of stored pcurves are kept instead of rebuilt.

## Timings

First import in the browser (one round, headless Chrome on 2026-12-17):

| Folder | SRC ms | WASM ms | Ratio | Exactly equal |
| --- | ---: | ---: | ---: | ---: |
| pcb-components | 5159.8 | 6133.6 | 0.84 | 34/34 |
| steptools-ap203 | 14584.7 | 14823.4 | 0.98 | 49/54 |
| Retired group B | 1235.6 | 987.2 | 1.25 | 74/74 |
| Retired group S | 1142.6 | 907.9 | 1.26 | 30/30 |
| Retired group M | 1356.4 | 993.7 | 1.36 | 9/9 |
| nist-pmi-ap203-geometry-only | 3056.2 | 2435.7 | 1.25 | 11/11 |
| nist-pmi-ap203-with-pmi | 1893.0 | 1906.4 | 0.99 | 5/5 |
| nist-pmi-ap242-with-pmi | 4594.9 | 6039.7 | 0.76 | 16/16 |
| TOTAL | 33023.2 | 34227.6 | 0.96 | 228/233 |

The goal is therefore not met on the first import of the three retired groups and of `nist-pmi-ap203-geometry-only`.

Warm imports of all 233 models in one Chrome worker per engine (one run, second import of each model), sums in ms: 0.0.77 24085, 0.0.78 23830, WASM 30318. That is 0.79 × WASM, and 0.989 × 0.0.77. A single run has no control, so small differences between the two versions mean nothing.

## Final checks

- Gallery digest, comparison with WASM and gallery pages: see above.
- Full test suite (1155 files): the run in a copy of the tree was stopped at the slow file `tools/reference-original-meshing-pass.test.mjs` (2.5 minutes on its own). That file and the seven after it were run in the checkout and pass. The only failure before it was the file length check, which needs a Git repository and passes in the checkout.

## Rejected

- **Letting the browser cache the example pages.** With cached modules only the first WASM import gets faster (1020 to 850 ms on group B), SRC stays the same. The benchmark therefore retained its disabled HTTP cache.

## Not included

The patches are in the ignored folder `build/pending-after-0.0.78/`. They replace those in `build/pending-after-0.0.77/`. `1` and `2` apply to 0.0.78 with `patch -p1 -E`, each on its own.

- `1-curved-faces`: the rework of curved faces with holes, now with repairs. It matches 156 more combinations, and `Tfa105`, `Tfa220` and one setting of `Gp116` are fixed. Open points:
    - Four measured models import 4 to 9% slower in Chrome (`unterlaf`, `clevis22`, `clevis21`, `nist_ctc_04_rd`).
    - `Tfa221` and `Gs050` take 20 s and more. The time goes into `applyReplayFrontierAdjust` and `findNextPolygonEdge`.
    - `Gp116`, `Gs050` and `Gs096` each still lose one setting that 0.0.78 matches.
    - A torus face in `rear` differs by one unit in the last place when the output unit is foot.
    - The combined patch has passed neither the full suite nor the gallery digest.
- `2-multi-connected-shells`: shell repair for shells whose edges belong to more than two faces. It matches 34 more combinations. It is held back because edges are then repaired in the order of the split shells. Reference code repairs all faces in source order first and splits afterwards. `mesh/reference-shared-toroidal-circle-wire.test.mjs` shows the difference.
- `reference-unreadable-geometry`: a second solution for faces without readable wires, written against the curved-face rework. It does not apply to 0.0.78. It matches about 150 further combinations, but splits `Tsh162` wrongly and partly relies on observed output instead of reference source.

## Follow-up proposed for 0.0.78

1. Repair all faces of a shell in source order, then add `2-multi-connected-shells`.
2. Transfer the parts of `reference-unreadable-geometry` that have a reference source: missing vertices, wrong pole counts and parameter counts.
3. Finish the curved-face rework: running time of `Tfa221`, speed on cones, then the full suite.
4. Discretize each edge once per import. Measured shares and an order of work for `ph4m3-st`, `filler`, `B15` and `M9`:
    - Keep one record per stored pcurve, support and edge range for `buildStoredPcurveEvaluation` (about 10% on `ph4m3-st`).
    - Share `prepareBsplineSharedWireHealing` between bounds, healing and the final mesh (about 20% on `ph4m3-st`, 8% on `filler`).
    - Hand the polygons of `inspectMeshRepairComponent` to face sampling when nothing was amplified (9 to 10% on three models).
    - Share `buildProjectedPcurveWires`, which runs 233 times for 110 distinct inputs on `M9`.
