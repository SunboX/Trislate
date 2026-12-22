import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

/** Builds a C0 support with a representably close parameter on the lower side of its internal knot. */
function createSurface() {
    const knots = [-1, 0.5, 1]
    const mults = [3, 2, 3]
    const flat = knots.flatMap((v, i) => Array(mults[i]).fill(v))
    return {
        type: 'bspline_surface',
        uDegree: 2, vDegree: 2,
        uKnots: knots, vKnots: knots, uMultiplicities: mults, vMultiplicities: mults,
        uKnotVector: flat, vKnotVector: flat.slice(),
        uDomain: [-1, 1], vDomain: [-1, 1],
        controlPoints: Array.from({ length: 5 }, (_, u) =>
            Array.from({ length: 5 }, (_, v) => [u * 0.19, v * 0.27, 0.4 * Math.sin(u - v)]))
    }
}

/** Counts surface point evaluations. Each measured operation owns a separate descriptor scope. */
function measure(surface, startU, settings, owned) {
    return StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => {
        if (owned) StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => surface)
        return withBsplineSurfaceEvaluationContext(surface, (context) => {
            const entry = context.resolveSurface(surface)
            const select = entry.resolveAdaptorSpans.bind(entry)
            const selectAt = entry.resolveAdaptorSpansAt.bind(entry)
            let calls = 0
            entry.resolveAdaptorSpans = (u, v) => {
                calls++
                return select(u, v)
            }
            // Packed-parameter evaluators select spans through the storage-reading variant.
            entry.resolveAdaptorSpansAt = (parameters) => {
                calls++
                return selectAt(parameters)
            }
            const range = BsplineRangeScale.buildSurfaceRangeScale(surface, [[startU, -0.23], [0.97, 0.81]], settings)
            return { range, calls }
        })
    }))
}

test('coincident source and working range traversals retain reference cache history, frame form and diagnostics', () => {
    const surface = createSurface()
    const transform = [[0, -1, 0, 3], [1, 0, 0, -2], [0, 0, 1, 0.2], [0, 0, 0, 1]]
    const same = { supportTransform: transform, workingSurfaceTransform: transform.map((row) => row.slice()) }
    const shifted = { ...same, workingSurfaceTransform: transform.map((row) => row.slice()) }
    shifted.workingSurfaceTransform[1][3] = 0.17
    const factored = { ...same, workingSurfaceTransform: transform.map((row) => row.slice()) }
    factored.workingSurfaceTransform.homogeneousRotation = transform.slice(0, 3).map((row) => row.slice(0, 3))
    factored.workingSurfaceTransform.uniformScale = 0.375
    for (const [start, settings, expectedCalls] of [[0.13, same, 126], [0.5 - Number.EPSILON / 4, same, 252], [0.13, shifted, 252], [0.13, factored, 252]]) {
        const external = measure(surface, start, settings, false)
        const privateResult = measure(surface, start, settings, true)
        assert.equal(external.calls, 252)
        assert.equal(privateResult.calls, expectedCalls)
        assert.deepStrictEqual(privateResult.range, external.range)
    }
    const segments = []
    const measured = measure(surface, 0.13, { ...same, debugSegments: segments }, true)
    assert.equal(measured.calls, 252)
    assert.equal(segments.length, 240)
    surface.controlPoints[1][2][2] += 0.03
    assert.deepStrictEqual(measure(surface, 0.13, same, true).range, measure(surface, 0.13, same, false).range)
})
