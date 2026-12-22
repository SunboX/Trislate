import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('private alternating iso projections reuse unchanged stations while observed solves visit every reference candidate', async (context) => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const text = `ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=CARTESIAN_POINT('',(0.,1.,0.));
        #3=CARTESIAN_POINT('',(1.,0.,0.));#4=CARTESIAN_POINT('',(1.,1.,0.));
        #5=B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((#1,#2),(#3,#4)),.UNSPECIFIED.,.F.,.F.,.F.,
          (2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);ENDSEC;END-ISO-10303-21;`
    const entity = StepEntityLinker.link(parseStep(text)).entities.get(5)
    const calls = context.mock.method(BsplineIsoProjection, 'projectPointToIsoLine')
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const surface = AnalyticGeometry.describeSurface(entity)
        // The reference diagnostic represents an unweighted spline by omitting the weight table.
        const { weights, ...effectiveSupportSurface } = surface
        assert.equal(weights, null)
        const seedUv = [0.12, 0.6]
        for (const point of [[0.3, 0.7, 0.1], [0.8, 0.2, -0.12]]) {
            const expected = reference.TraceBSplineSurfaceNewton({ surface: effectiveSupportSurface, point, seedUv, precision: 1e-7, traceValueOfUv: true })
            assert.equal(expected.success, true)
            const counts = []
            const traced = {
                /**
                 * Checks that the observer sees the actual alternating-search record.
                 * @param {{iterations: object[]}} trace Completed Isocurve projection candidate trace.
                 * @returns {void}
                 */
                onTrace(trace) {
                    assert.ok(trace.iterations.length)
                }
            }
            for (const options of [{}, traced]) {
                calls.mock.resetCalls()
                const result = withBsplineSurfaceEvaluationContext(surface, () =>
                    BsplineIsoProjection.refineBsplineSurfaceProjectionByIsoCurves(surface, point, seedUv, 20, options)
                )
                assert.deepEqual(result.uv, expected.solutionUv)
                assert.equal(Math.sqrt(result.distance), expected.distance)
                counts.push(calls.mock.callCount())
            }
            assert.ok(counts[0] < counts[1], 'the private solve omits duplicate evaluations of an unchanged iso')
            for (const inherited of [false, true]) {
                let reads = 0
                let traces = 0
                const observer = {
                    /**
                     * Supplies a callback only on the first read. Isocurve projection observes it after completing the candidate trace.
                     * @returns {(function(object): void)|undefined} First-read trace sink or no callback on subsequent reads.
                     */
                    get onTrace() {
                        reads++
                        if (reads === 1) {
                            return () => { traces++ }
                        }
                        return undefined
                    }
                }
                const options = inherited ? Object.create(observer) : observer
                const before = calls.mock.callCount()
                withBsplineSurfaceEvaluationContext(surface, () => {
                    BsplineIsoProjection.refineBsplineSurfaceProjectionByIsoCurves(surface, point, seedUv, 20, options)
                })
                assert.equal(reads, 1)
                assert.equal(traces, 1)
                assert.equal(calls.mock.callCount() - before, counts[1])
            }
        }
    }))
})
