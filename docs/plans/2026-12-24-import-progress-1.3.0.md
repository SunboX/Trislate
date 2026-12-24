# Import progress in 1.3.0

A progress bar that follows `onProgress` now moves with the time that passes. The import worker sends the progress to the page when
the request asks for it.

## Before

The callback received the finished faces of the mesh. An import reaches its first face only after 58% of its time: until then it reads
the file, connects the faces, repairs their wires, measures the shapes and prepares the mesh settings. The reported value stayed at a few
percent during all of this and then passed the rest quickly. A page could not see any of it, because callbacks cannot be sent to a worker.

## Where the time goes

The table shows the shares of the processor time for the 117 component models of four circuit boards, imported one after another in Node.js 22.

| Step | Share | Reported range |
| --- | ---: | ---: |
| Decode, parse and link the file, build its document | 4% | 0 to 0.04 |
| Transfer the faces and connect their wires | 36% | 0.04 to 0.39 |
| Repair the wires | 2% | 0.39 to 0.41 |
| Measure the shapes | 8% | 0.41 to 0.50 |
| Prepare the mesh settings | 10% | 0.50 to 0.59 |
| Mesh the faces | 40% | 0.59 to 0.995 |
| Write the result | below 1% | 0.995 to 1 |

Each step has this fixed range. Within a step, the [loops over faces and edges](../../src/brep/transfer/step-meshing-scope.mjs) count what they
have done, and the [mesh builder](../../src/mesh/mesh-builder.mjs) turns the count into the reported value. Every face counts the same.
Weights by the kind of surface or the number of edges did not bring the value closer to the elapsed time.

In a serial import, the mesh of a face is used again for further occurrences of a part. This takes 5 µs instead of 0.5 ms, so these
faces do not move the progress. They still count in `completedFaces`.

## Result

The longest pause is the longest time without a report. The deviation is the difference between the reported value and the elapsed share
of the time, averaged over the import. Both columns show the median of the models in a row.

| Duration of the import | Models | Longest pause, 1.2.2 | 1.3.0 | Deviation, 1.2.2 | 1.3.0 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Up to 0.1 s | 51 | 19 ms | 21 ms | 25% | 15% |
| 0.1 to 0.5 s | 56 | 90 ms | 51 ms | 26% | 10% |
| 0.5 to 3 s | 9 | 357 ms | 70 ms | 26% | 7% |
| 19.1 s, a file of 28 MB | 1 | 6,792 ms | 559 ms | 18% | 4% |

The interval between two reports is 50 ms, which leaves only a few of them for a small model. All results are the same as before, number
for number, in three sets of import parameters. The import takes the same time with a callback, without one and before the change.
