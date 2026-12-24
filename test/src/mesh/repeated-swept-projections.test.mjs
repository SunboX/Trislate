import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { RevolvedPatch } from '../helpers/revolved-patch.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const settings = { modelPrecision: 1e-7, lengthUnitScale: 1 }

/**
 * Transfers a face with holes of spline edges and runs an operation as within an import.
 * @param {string} support Name of the surface.
 * @param {(curves: object[], surface: object) => void} operation Operation on the curves of all edges that need a projection.
 * @returns {void}
 */
function withCurves(support, operation) {
    const { bytes } = WireCombinations.perforate(support, false, { count: 3, sides: 4 })
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() => {
            const [{ face, surface }] = transferFaces(bytes)
            const curves = face.bounds.flatMap((bound) => bound.edges).map((edge) => AnalyticGeometry.describeCurve(edge.curve))
            operation(
                curves.filter((curve) => curve.type === 'bspline_curve'),
                surface
            )
        })
    )
}

for (const support of ['extruded circle', 'extruded spline', 'revolved circle', 'revolved spline']) {
    test(`a repeated projection gives an equal parameter curve without new work: ${support}`, (t) => {
        const evaluations = ['evaluateDerivatives', 'evaluateParametricPosition'].map((name) => t.mock.method(BsplineCurve, name))
        withCurves(support, (curves, surface) => {
            assert.equal(curves.length, 12)
            // The transfer of an extruded face has already projected its edges.
            let isEvaluated = false
            for (const curve of curves) {
                const first = PcurveApproximation.build(curve, surface, settings)
                assert.equal(first.type, 'bspline_curve')
                isEvaluated ||= evaluations.some(({ mock }) => mock.callCount() > 0)
                const expected = structuredClone(first)
                evaluations.forEach(({ mock }) => mock.resetCalls())
                // Options that the projection does not read make no difference.
                const second = PcurveApproximation.build(curve, surface, { ...settings, faceChordTolerance: 0.1 })
                assert.deepEqual(second, expected)
                // Every caller owns its curve and can move it by a period.
                for (const point of first.controlPoints) {
                    point[0] += 2 * Math.PI
                }
                assert.deepEqual(second, expected)
                assert.deepEqual(PcurveApproximation.build(curve, surface, settings), expected)
                assert.ok(evaluations.every(({ mock }) => mock.callCount() === 0))
            }
            assert.ok(isEvaluated)
        })
    })

    test(`projections with other options are not mixed up: ${support}`, () => {
        /** @type {object[]} */
        const variants = [
            settings,
            { ...settings, modelPrecision: 1e-3 },
            { ...settings, modelPrecision: 1e-3, repairPrecision: 1e-7 },
            { ...settings, lengthUnitScale: 25.4 },
            { ...settings, reverseProjectionWalk: true },
            { ...settings, endpointProjectionSeeds: [[7, 0.5], null] },
            { ...settings, computedProjectionEndpointTolerances: [1e-3, 1e-3] }
        ]
        const fresh = variants.map((options) => {
            let results
            withCurves(support, (curves, surface) => {
                results = curves.map((curve) => PcurveApproximation.build(curve, surface, options))
            })
            return results
        })
        withCurves(support, (curves, surface) => {
            for (const [index, options] of [...variants.entries(), ...variants.entries()]) {
                assert.deepEqual(
                    curves.map((curve) => PcurveApproximation.build(curve, surface, options)),
                    fresh[index],
                    JSON.stringify(options)
                )
            }
        })
    })
}

test('an edge between two swept faces is projected once for each of them', async (t) => {
    const { mock } = t.mock.method(PcurveInterpolation, 'buildInterpolatedFromSamples')
    const [count, sides] = [5, 4]
    // The wire of an extrusion additionally projects the first edge of each hole to find its turn.
    for (const [support, extra] of [
        ['revolved circle', 0],
        ['revolved spline', 0],
        ['revolved closed spline', 0],
        ['extruded circle', 2 * count],
        ['extruded spline', 2 * count]
    ]) {
        mock.resetCalls()
        const { bytes, area, border } = WireCombinations.perforate(support, false, { count, sides, isFilled: true })
        const mesh = MeshMeasures.ofResult(await ReadStepFile(bytes, null))
        assert.ok(mock.callCount() > 0 && mock.callCount() <= 2 * count * sides + extra, `${support}: ${mock.callCount()} projections`)
        assert.ok(Math.abs(mesh.area - area) < 0.002 * area && Math.abs(mesh.border - border) < 0.002 * border, support)
    }
})

test('the tolerance of a vertex matters where the surface has a pole', () => {
    /**
     * Projects a nearly straight edge that starts where it passes the end of the meridian.
     * @param {number} radius Radius at this end. A pole lies on the axis.
     * @param {number[]} tolerances Tolerances of the vertices for each projection.
     * @returns {object[]} Parameter curves in the order of the tolerances.
     */
    const project = (radius, tolerances) => {
        const file = new GeneratedStepFaces()
        const patch = RevolvedPatch.cubic(file, [
            [radius, 3],
            [radius + 1.5, 3],
            [radius + 3, 2],
            [radius + 3, 0]
        ])
        /**
         * Places a point of the edge.
         * @param {number} share Share of its length.
         * @returns {number[]} XYZ position.
         */
        const place = (share) => patch.point(1 + Math.atan2(0.002, 0.5 * share), Math.hypot(0.002, 0.5 * share))
        const [start, end] = [place(0), place(1)]
        file.face(patch.revolution(), [[file.edge(file.interpolated(place, 0, 1, 12), start, end), file.line(end, start)]])
        return StepMeshingScope.withPrivateStepMeshingInputs(() =>
            withMeshEvaluationScope(() => {
                const [{ face, surface }] = transferFaces(file.bytes())
                const curve = AnalyticGeometry.describeCurve(face.bounds[0].edges[0].curve)
                return tolerances.map((tolerance) =>
                    PcurveApproximation.build(curve, surface, { ...settings, computedProjectionEndpointTolerances: [tolerance, tolerance] })
                )
            })
        )
    }
    const tolerances = [1e-7, 0.1, 1e-7]
    const [exact, coarse, repeated] = project(0, tolerances)
    // A coarse vertex reaches the pole, where the angle of the first point follows from the points behind it.
    assert.notDeepEqual(coarse.controlPoints[0], exact.controlPoints[0])
    assert.deepEqual(repeated, exact)
    tolerances.forEach((tolerance, index) => assert.deepEqual(project(0, [tolerance])[0], [exact, coarse, repeated][index]))
    const [first, second] = project(0.5, tolerances)
    assert.deepEqual(second, first)
})
