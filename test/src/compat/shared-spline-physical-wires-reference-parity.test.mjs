import test from 'node:test'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import { assertSharedRail, compareShellFaces, shellImportCases } from '../helpers/periodic-shell-comparisons.mjs'

for (const options of [
    { railSplits: [[1, 2], []], quarterTurns: [1, 0], uvSwapped: false, reverseFace: false },
    { railSplits: [[1], [1]], quarterTurns: [1, 3], uvSwapped: true, reverseFace: true }
]) {
    test(`shared spline wires propagate an interior seam cut to the planar cap with reversed face ${options.reverseFace}`, async () => {
        // The two sets of authored quarter-turn vertices are disjoint. A common meridian must
        // therefore split a spline edge on at least one of the planar owners.
        const model = buildSplitPeriodicBsplineBandFixture(options)
        for (const variant of shellImportCases(model)) {
            const [side, ...caps] = await compareShellFaces(variant, 3)
            for (const cap of caps) {
                assertSharedRail(side, cap)
            }
        }
    })
}
