import assert from 'node:assert/strict'
import test from 'node:test'
import { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/eligibility.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

test('a foreign descriptor or observable support first sees the trimmed curve copied, then the ordinary surface dispatch', () => {
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        for (const privateCurve of [false, true]) {
            for (const privateSurface of [false, true]) {
                const reads = []
                const curve = {
                    type: 'bspline_curve',
                    domain: [0, 10],
                    /** @returns {number} Observable source property copied by the adaptor constructor. */
                    get occurrence() {
                        reads.push('curve copy')
                        return 3
                    }
                }
                const stop = new Error('stop at first surface access')
                const surface = {
                    /**
                     * Records the existing dispatcher read and stops before geometric evaluation.
                     * @returns {never} Always throws the observer sentinel.
                     * @throws {Error} The sentinel identifying the first type read.
                     */
                    get type() {
                        reads.push('surface type')
                        throw stop
                    }
                }
                const ownedCurve = privateCurve
                    ? StepGeometryScope.resolveDescriptor('curve', { linkedArgs: retainLinkedStepArguments([]) }, () => curve)
                    : curve
                const ownedSurface = privateSurface
                    ? StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => surface)
                    : surface
                assert.throws(() => ProjectedCurveOnSurface.buildEvaluation(ownedCurve, ownedSurface, { trimmedDomain: [2, 7] }), stop)
                assert.deepEqual(reads, ['curve copy', 'surface type'])
            }
        }
    }))
})
