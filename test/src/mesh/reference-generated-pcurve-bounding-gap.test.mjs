import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { MeshingBoundingGap } from '../../../src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { createBsplineCurveEntity } from './synthetic-spline-boundary.helpers.mjs'

test('analytic trim bounds stop on the first failed chord sample and retain the complete direct gap', (context) => {
    const evaluation = context.mock.method(AnalyticGeometry, 'evaluateSurface')
    for (const type of ['cone', 'cylinder']) {
        const surface = {
            type,
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            radius: 1,
            semiAngle: Math.PI / 4
        }
        // A straight generator with quadratic speed. The endpoint chord differs
        // tangentially by t(1 - t)/2 times its length, peaking at t = 1/2.
        const radial = type === 'cone' ? 1 : 0
        const start = [1, 0, 0]
        const end = [1 + radial, 0, 1]
        const edge = {
            id: 1,
            start,
            end,
            curve: createBsplineCurveEntity([start, [1 + radial / 4, 0, 0.25], end]),
            transferredParameterRange: [0, 1]
        }
        const callerPoints = new Map()
        const direct = MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, surface, {
            useLinearEndpointPcurveBsplineGap: false,
            computedPointProjectionCache: callerPoints
        })
        assert.equal(callerPoints.size, 23)
        StepGeometryScope.withScope(() =>
            StepMeshingScope.withPrivateStepMeshingInputs(() => {
                const entity = { linkedArgs: retainLinkedStepArguments([]) }
                const owner = StepGeometryScope.resolveDescriptor('surface', entity, () => structuredClone(surface))
                const options = { modelPrecision: 0.001, computedPointProjectionCache: new Map() }
                evaluation.mock.resetCalls()
                assert.equal(MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, owner, options), direct)
                // Boundary construction checks all 23 direct samples. The chord misses at the first interior sample.
                assert.equal(evaluation.mock.callCount(), 23 + 2)
                assert.equal(options.computedPointProjectionCache.size, 2)

                evaluation.mock.resetCalls()
                options.modelPrecision = 0.5
                const accepted = MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, owner, options)
                assert.equal(evaluation.mock.callCount(), 23 + 23)
                assert.ok(Math.abs(accepted - (Math.hypot(radial, 1) / 8) * 1.00001) < 1e-14)

                StepMeshingScope.exposeGeometry()
                assert.equal(MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, owner, options), accepted)
                assert.deepEqual(options.computedPointProjectionCache, callerPoints)
            })
        )
    }
})
