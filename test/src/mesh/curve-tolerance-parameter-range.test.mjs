import {
    MeshingBoundingGap,
    resolveTrimmedCurveParameterRange
} from '../../../src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'

import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

/** Creates a canonical periodic conic used to verify reference transferred parameter direction. */
function periodicCurve(type) {
    return {
        type,
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius: 2,
        majorRadius: 2,
        minorRadius: 1
    }
}

test('curve-on-surface tolerance scans use the increasing reference periodic edge interval', () => {
    for (const type of ['circle', 'ellipse']) {
        const curve = periodicCurve(type)
        const edge = { start: [2, 0, 0], end: [-2, 0, 0], curveMatchesEdgeOrientation: false }
        assert.deepEqual(resolveTrimmedCurveParameterRange(edge, curve), [Math.PI, 2 * Math.PI])
        const forward = { ...edge, start: edge.end, end: edge.start, curveMatchesEdgeOrientation: true }
        assert.deepEqual(resolveTrimmedCurveParameterRange(forward, curve), [Math.PI, 2 * Math.PI])
        const closed = { ...forward, start: [2, 0, 0], end: [2, 0, 0] }
        assert.deepEqual(resolveTrimmedCurveParameterRange(closed, curve), [0, 2 * Math.PI])
    }
})

test('curve-on-surface tolerance scans retain healed intervals independently of topological vertices', () => {
    const curve = periodicCurve('circle')
    const edge = {
        start: [2, 0, 0], end: [-2, 0, 0], curveMatchesEdgeOrientation: false,
        transferredParameterRange: [0.3, 0.8]
    }
    assert.deepEqual(resolveTrimmedCurveParameterRange(edge, curve), [0.3, 0.8])
})

test('line tolerance ranges match unbounded reference supporting lines independently of vector magnitude', async () => {
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {}, printErr: () => {}
    })
    const points = [[20, 30, 0], [27, 30, 0], [27, 33, 0], [20, 33, 0]]
    for (const offset of [-140, 200]) {
        for (const magnitude of [1, 7]) {
            const fixture = createPlanarWireFixture(points, [[0, 1, 2, 3]], {
                lineParameterOffset: offset, lineVectorMagnitude: magnitude
            })
            const reference = referenceBuild.TraceStepTopology(fixture.bytes, { faceIds: [fixture.faceId] })
            assert.equal(reference.success, true)
            const referenceEdges = reference.faces[0].wires.flatMap((wire) => wire.edges)
            for (let index = 0; index < points.length; index += 1) {
                const start = points[index]
                const end = points[(index + 1) % points.length]
                const unitDirection = end.map((value, axis) => value - start[axis])
                const length = Math.hypot(...unitDirection)
                for (let axis = 0; axis < 3; axis += 1) unitDirection[axis] /= length
                const origin = start.map((value, axis) => value - offset * unitDirection[axis])
                const curve = { type: 'line', origin, direction: unitDirection.map((value) => value * magnitude) }
                const expected = referenceEdges.find((edge) => edge.curveLineLocation.every((value, axis) => value === origin[axis]))
                assert.ok(expected)
                for (const edge of [{ start, end }, { start: end, end: start }]) {
                    assert.deepEqual(resolveTrimmedCurveParameterRange(edge, curve), [expected.firstParameter, expected.lastParameter])
                }
            }
        }
    }
})

test('retained physical line ranges evaluate normalized geometry during owner tolerance scans', () => {
    const surface = bicubicSurface()
    const edge = {
        start: [0, 0.5, 0], end: [1, 0.5, 0], transferredParameterRange: [200, 201],
        curve: {
            name: 'LINE', linkedArgs: ['',
                { name: 'CARTESIAN_POINT', linkedArgs: ['', [-200, 0.5, 0]] },
                { name: 'VECTOR', linkedArgs: ['', { name: 'DIRECTION', linkedArgs: ['', [1, 0, 0]] }, 7] }
            ]
        }
    }
    assert.ok(MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, surface) < 1e-12)
})

/** Creates a smooth bicubic support with reference unrestricted unit parameter bounds. */
function bicubicSurface() {
    return {
        type: 'bspline_surface', sourceKind: 'complex', uDegree: 3, vDegree: 3,
        uDomain: [0, 1], vDomain: [0, 1],
        uKnotVector: [0, 0, 0, 0, 1, 1, 1, 1], vKnotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: Array.from({ length: 4 }, (_, u) => Array.from({ length: 4 }, (_, v) => [u / 3, v / 3, 0])),
        weights: null
    }
}

test('NURBS initial intervals use the reference clamped support range without snapping interior trims', async () => {
    const { BsplineGridControls } = await import(
        '../../../src/mesh/sampler/bspline/grids/trimmed-grid-controls.mjs'
    )
    const surface = bicubicSurface()
    const settings = { linearDeflection: 0.001, minimumCurveLength: 0.0001 }
    const options = { preservePrecision: true }
    const extended = [{ uv: [-Number.EPSILON, 0] }, { uv: [1 + Number.EPSILON, 1] }]
    assert.deepEqual(BsplineGridControls.buildComplexBsplineRangeParams(surface, extended, settings, 0, options), [1 / 3, 2 / 3])
    const upper = 1 - Number.EPSILON
    const interior = [{ uv: [0, 0] }, { uv: [upper, 1] }]
    assert.deepEqual(BsplineGridControls.buildComplexBsplineRangeParams(surface, interior, settings, 0, options), [upper / 3, 2 * (upper / 3)])
})
