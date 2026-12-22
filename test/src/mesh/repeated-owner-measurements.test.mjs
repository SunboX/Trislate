import assert from 'node:assert/strict'
import test from 'node:test'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { GeometryBoundsCacheKeys } from '../../../src/mesh/sampler/geometry/bounds/cache-keys.mjs'
import { MeshingBoundingGap } from '../../../src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import { SphericalEdgeAmplification } from '../../../src/mesh/sampler/sphere/edge-amplification.mjs'

/**
 * Formats one key number as the tolerance cache key always did.
 * @param {unknown} value Budget or precision.
 * @returns {string} Round-trip decimal text, or `none`.
 */
function referenceText(value) {
    const number = Number(value)
    return Number.isFinite(number) ? number.toPrecision(17) : 'none'
}

test('tolerance cache keys follow every change of budget and precision', () => {
    const values = [0.1, 0.1, -0, 0, undefined, NaN, 0.1 + 0.2, 0.3, Infinity, '0.3', null, 5e-324, 0.1]
    for (const linearDeflection of values) {
        for (const modelPrecision of values) {
            const options = { linearDeflection, modelPrecision }
            const key = GeometryBoundsCacheKeys.resolveToleranceCacheKey({ id: 4 }, { type: 'plane' }, options, 'support')
            const expected = `|deflection:${referenceText(linearDeflection)}|precision:${referenceText(modelPrecision)}|surface:support|owner:none`
            assert.ok(key.endsWith(expected), key)
        }
    }
})

test('box gaps are measured once for each edge, support, owner, precision and working scale', () => {
    const doc = StepEntityLinker.link(
        parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=PLANE('',#4);#6=PLANE('',#4);ENDSEC;END-ISO-10303-21;`)
    )
    const edge = { id: 9, curveType: 'CIRCLE' }
    /**
     * Builds a planar face with the shared edge.
     * @param {number} id Face identity.
     * @param {number} plane STEP identity of the support.
     * @returns {object} Topology face.
     */
    const face = (id, plane) => ({ id, surface: { entity: doc.entities.get(plane) }, bounds: [{ edges: [edge] }] })
    const original = MeshingBoundingGap.resolveCurveOnSurfaceEdgeTolerance
    const measured = []
    MeshingBoundingGap.resolveCurveOnSurfaceEdgeTolerance = (current, surface, options) => {
        measured.push(`${options.owningFace.id}:${options.modelPrecision}:${options.workingLengthScale}`)
        return measured.length
    }
    try {
        const box = { min: [0, 0, 0], max: [1, 1, 1] }
        const queries = [
            [face(1, 5), {}, 1],
            [face(2, 5), {}, 2],
            [face(1, 6), {}, 3],
            [face(1, 5), { modelPrecision: 0.5 }, 4],
            [face(1, 5), { modelPrecision: 0.5, workingLengthScale: 25.4 }, 5]
        ]
        for (const [target, options, expected] of queries) {
            assert.equal(MeshingBounds.resolveFacesBoxGap([target], options, box), expected)
            assert.equal(measured.length, expected)
        }
        // Repeated queries return the first measurement in any order.
        for (const [target, options, expected] of queries.toReversed()) {
            assert.equal(MeshingBounds.resolveFacesBoxGap([target], options, box), expected)
        }
        assert.equal(MeshingBounds.resolveFacesBoxGap([face(1, 5)], { modelPrecision: NaN }, box), 1)
        assert.equal(measured.length, queries.length)
    } finally {
        MeshingBoundingGap.resolveCurveOnSurfaceEdgeTolerance = original
    }
})

test('a spherical face without a checker wire is projected once per budget', () => {
    let projections = 0
    const edges = [1, 2, 3].map((id) => ({ id, curveType: 'ELLIPSE', curve: null }))
    const owner = {
        faceId: 8,
        surface: { type: 'sphere', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 2 },
        faceBoundEdges: [edges],
        /** Counts the faces assembled for a projection. */
        get faceBoundSameSenses() {
            projections += 1
            return [true]
        }
    }
    const settings = {
        linearDeflection: 0.1,
        angularDeflection: 0.5,
        edgeOwnerSamplingInputs: new Map(edges.map((edge) => [edge.id, [owner]])),
        faceShapeToleranceById: new Map()
    }
    for (const edge of [...edges, ...edges]) {
        assert.equal(SphericalEdgeAmplification.resolveSphericalEdgeAmplification(edge, settings), null)
    }
    assert.equal(SphericalEdgeAmplification.hasSphericalAmplificationFailure({ bounds: [{ edges }] }, settings), false)
    assert.equal(projections, 1)
    // Another budget and another tolerance publication start again.
    SphericalEdgeAmplification.resolveSphericalEdgeAmplification(edges[0], { ...settings, linearDeflection: 0.2 })
    assert.equal(projections, 2)
    SphericalEdgeAmplification.resolveSphericalEdgeAmplification(edges[0], { ...settings, faceShapeToleranceById: new Map() })
    assert.equal(projections, 3)
})
