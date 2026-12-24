import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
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
            for (const curve of curves) {
                const first = PcurveApproximation.build(curve, surface, settings)
                assert.equal(first.type, 'bspline_curve')
                assert.ok(evaluations.some(({ mock }) => mock.callCount() > 0))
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
