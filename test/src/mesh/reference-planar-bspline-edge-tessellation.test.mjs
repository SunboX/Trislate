import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { RuledBoundarySampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/loop-and-edge-sampling.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print: () => {},
    printErr: () => {}
})

/**
 * Builds one curved boundary with an independently subdivided straight side.
 * @param {number} turn Spline control-point displacement.
 * @param {number} subdivisions Number of edges along the straight side.
 * @returns {Uint8Array} Synthetic planar STEP file.
 */
function buildPlanarSplineWire(turn, subdivisions) {
    const points = [
        [0, 0, 0],
        [4, 0, 0]
    ]
    for (let index = 1; index <= subdivisions; index += 1) points.push([4, (3 * index) / subdivisions, 0])
    points.push([0, 3, 0])
    const descriptor = {
        type: 'bspline',
        degree: 3,
        poles: [
            [0, 0, 0],
            [1.3, -turn, 0],
            [2.7, -turn, 0],
            [4, 0, 0]
        ]
    }
    return createPlanarWireFixture(points, [points.map((unused, index) => index)], { edgeCurves: [descriptor] }).bytes
}

test('planar B-spline edges follow reference tessellation independently of unrelated wire subdivisions', async () => {
    const reference = await referencePromise
    for (const turn of [0.05, 0.4, 1.1]) {
        let original = null
        for (const subdivisions of [1, 2, 4]) {
            const bytes = buildPlanarSplineWire(turn, subdivisions)
            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const semantic = SemanticDocumentBuilder.build(linked)
            const { faces, settings } = getRootFaces(linked, semantic)
            const face = faces[0]
            const edges = face.bounds[0].edges
            const edge = edges.find((value) => value.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
            assert.ok(edge)
            const trace = reference.ReadStepFileWithTrace(bytes, null, { edgeIds: [edge.id], traceOnly: true })
            assert.equal(trace.success, true)
            const referenceEdge = trace.trace.edges.find((value) => value.edgeId === edge.id)
            assert.ok(referenceEdge?.finalPoints.length >= 2)
            const actual = RuledBoundarySampling.sampleInitialEdgePoints(
                edge,
                AnalyticGeometry.describeSurface(face.surface.entity),
                settings,
                false,
                false,
                false,
                edges.length,
                edges.length - 1
            )
            assert.deepEqual(actual, referenceEdge.finalPoints, `turn ${turn}, subdivisions ${subdivisions}`)
            if (original) assert.deepEqual(actual, original, 'subdividing another edge must not change this edge polygon')
            else original = actual
        }
    }
})
