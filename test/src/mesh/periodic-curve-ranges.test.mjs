import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { TransferredEdgeRange } from '../../../src/brep/transfer/edge-ranges.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { PeriodicReplacementRange } from '../../../src/mesh/sampler/periodic/seam-edge-sampling.mjs'
import { SharedRings } from '../helpers/shared-rings.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'

const TAU = 2 * Math.PI
const spline = { type: 'bspline_curve', periodic: true, domain: [100, 148] }

/**
 * Compares two intervals.
 * @param {number[]} actual Measured interval.
 * @param {number[]} expected Expected interval.
 * @returns {void}
 */
function assertRange(actual, expected) {
    assert.ok(actual.length === 2 && actual.every((value, index) => Math.abs(value - expected[index]) < 1e-9), `${actual} ${expected}`)
}

test('a part of a closed curve lies in the natural interval of its curve', () => {
    assertRange(PeriodicReplacementRange.copyRange(1, 1 + TAU, 5, 7, TAU), [5, 7])
    assertRange(PeriodicReplacementRange.copyRange(1, 1 + TAU, 6.5, 7, TAU), [6.5 - TAU, 7 - TAU])
    // The knots of a periodic spline can start anywhere.
    assertRange(PeriodicReplacementRange.copyRange(130, 178, 140, 160, 48, 100), [140, 160])
    assertRange(PeriodicReplacementRange.copyRange(130, 178, 150, 160, 48, 100), [102, 112])
    const line = { type: 'line', origin: [0, 0], direction: [1, 0] }
    const { domain } = PeriodicReplacementRange.copyPeriodicPcurveRange(line, [130, 178], [150, 160], 48, false, 100)
    assertRange(domain, [102, 112])
})

test('a part of a closed curve finds its place on the whole edge', () => {
    for (const type of ['circle', 'ellipse']) {
        assert.equal(PeriodicReplacementRange.measureTurns({ type }, 2, [1, 1 + TAU]), 0)
        assert.equal(PeriodicReplacementRange.measureTurns({ type }, 0.5, [1, 1 + TAU]), TAU)
        assert.equal(PeriodicReplacementRange.measureTurns({ type }, 6, [-1, 0]), -TAU)
    }
    assert.equal(PeriodicReplacementRange.measureTurns(spline, 105, [130, 178]), 48)
    assert.equal(PeriodicReplacementRange.measureTurns(spline, 140, [130, 178]), 0)
    // An open curve has no turns.
    for (const curve of [{ type: 'line' }, { ...spline, periodic: false }]) {
        assert.equal(PeriodicReplacementRange.measureTurns(curve, 105, [1300, 1780]), 0)
    }
})

test('a part of an edge does not keep the working interval of the whole edge', () => {
    const edge = { id: 7, transferredParameterRange: [0, 5], workingParameterRange: [0, 4.9], workingParameterScale: 1 }
    const part = TransferredEdgeRange.limitEdge(edge, [1, 2])
    assert.equal(part.id, 7)
    assert.deepEqual(TransferredEdgeRange.resolveEdgeParameterRange(part), [1, 2])
    assert.equal(TransferredEdgeRange.resolveWorkingEdgeParameterRange(part, 1), null)
    assert.deepEqual(TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, 1), [0, 4.9])
})

test('the projection of a curve along the closed border of a spline surface continues across its seam', () => {
    for (const isWhole of [true, false]) {
        // Both splines follow the same circle within 0.0000001. The curve meets the seam of the wall at a quarter of its length.
        const { bytes } = SharedRings.wall('cylinder', { isRuled: true, seam: 0.9 }, { start: 2.2, curve: -0.8 })
        StepMeshingScope.withPrivateStepMeshingInputs(() =>
            withMeshEvaluationScope(() => {
                const { face, surface } = transferFaces(bytes).find((entry) => entry.surface.type === 'bspline_surface')
                const [edge] = face.bounds.flatMap((bound) => bound.edges)
                const ring = AnalyticGeometry.describeCurve(edge.curve)
                const [first, last] = ring.domain
                const domain = isWhole ? ring.domain : [first + 0.1 * (last - first), first + 0.6 * (last - first)]
                // With a finer precision, a straight line between the ends of the projection is not enough.
                const options = { modelPrecision: 1e-9, lengthUnitScale: 1 }
                const { controlPoints } = PcurveApproximation.build({ ...ring, domain }, surface, options)
                const period = surface.uDomain[1] - surface.uDomain[0]
                const steps = controlPoints.slice(1).map((point, index) => point[0] - controlPoints[index][0])
                assert.ok(Math.max(...steps.map(Math.abs)) < 0.25 * period, `${isWhole}: ${steps}`)
                const turn = controlPoints.at(-1)[0] - controlPoints[0][0]
                const expected = isWhole ? period : 0.5 * period
                assert.ok(Math.abs(Math.abs(turn) - expected) < 1e-3 * period, `${isWhole}: ${turn}`)
            })
        )
    }
})
