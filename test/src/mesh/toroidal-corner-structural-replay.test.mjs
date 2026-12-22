import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PlanarGeometry } from '../../../src/mesh/sampler/planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import { TorusStoredWire } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/stored-pcurve-wire.mjs'
import { buildToroidalPolygonSample } from '../../../src/mesh/sampler/torus/trimmed-faces/polygon-sample.mjs'
import { TorusRangeReplay } from '../../../src/mesh/sampler/torus/trimmed-faces/range-replay.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


/**
 * Creates a torus with no fixture-derived radii or placement.
 *
 * @param {number} scale Uniform geometric scale.
 * @returns {object} Analytic torus descriptor.
 */
function createTorus(scale = 1) {
    return {
        type: 'torus',
        origin: [2 * scale, -3 * scale, 4 * scale],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        majorRadius: 3 * scale,
        minorRadius: scale
    }
}

/**
 * Creates a rectangular trim frontier with a variable number of edge samples.
 *
 * @param {object} surface Analytic torus descriptor.
 * @param {number} segments Segments per boundary side.
 * @param {number[][]} [corners] UV corners of the trim polygon.
 * @returns {{position: number[], uv: number[]}[]} Ordered boundary samples.
 */
function createBoundary(
    surface,
    segments,
    corners = [[0.2, 0.3], [1.4, 0.3], [1.4, 1.1], [0.2, 1.1]]
) {
    return corners.flatMap((start, side) => {
        const end = corners[(side + 1) % corners.length]
        return Array.from({ length: segments }, (unused, index) => {
            const ratio = index / segments
            const uv = start.map((value, axis) => value + (end[axis] - value) * ratio)
            return { position: AnalyticGeometry.evaluateSurface(surface, uv).position, uv }
        })
    })
}

/**
 * Meshes a closed UV frontier with the importer's torus range splitter, wire triangulation and node collection.
 *
 * @param {object} surface Analytic torus descriptor.
 * @param {{position: number[], uv: number[]}[]} boundary Ordered boundary samples in either orientation.
 * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled torus patch.
 */
function sampleFrontier(surface, boundary, settings) {
    const frontierLoop = PlanarGeometry.orientLoopSamples(boundary, 1)
    const links = frontierLoop.map((unused, index) => [index, (index + 1) % frontierLoop.length])
    const interiorUvs = TorusRangeReplay.resolveInteriorUvs(boundary, frontierLoop.map((sample) => sample.uv), surface, settings)
    const geometryScale = TorusRangeReplay.buildRangeScale(boundary, surface, settings)
    const wire = { frontierLoop, constraintEdges: links, boundaryConstraintEdges: links }
    const triangulation = TorusStoredWire.triangulateWire(wire, geometryScale, interiorUvs)
    return buildToroidalPolygonSample(surface, true, frontierLoop, triangulation, settings, { triangleOrientation: 'face-winding' })
}

test('toroidal replay preserves sampled frontiers below and above the former boundary quota', () => {
    for (const segments of [3, 7]) {
        const surface = createTorus()
        const boundary = createBoundary(surface, segments)
        const sample = sampleFrontier(surface, boundary, {
            linearDeflection: 0.04,
            angularDeflection: 0.5
        })

        assert.ok(sample.indices.length > 0)
        for (const entry of boundary) {
            assert.ok(sample.positions.some((position) => position.every((value, axis) => value === entry.position[axis])))
        }
        assert.ok(sample.indices.every((index) => Number.isInteger(index) && index >= 0 && index < sample.positions.length))
    }
})

test('torus range candidates retain reference U-major order and uniform deflection scaling', () => {
    const candidates = [1, 4].map((scale) => {
        const surface = createTorus(scale)
        const boundary = createBoundary(surface, 5)
        return TorusRangeReplay.resolveInteriorUvs(
            boundary,
            boundary.map((sample) => sample.uv),
            surface,
            { linearDeflection: 0.03 * scale, angularDeflection: 0.5 }
        )
    })

    assert.ok(candidates[0].length > 1)
    assert.deepEqual(candidates[0], candidates[1])
    assert.deepEqual(candidates[0], candidates[0].slice().sort((left, right) => left[0] - right[0] || left[1] - right[1]))
})

test('torus range candidates are the lattice nodes strictly inside the wire and outside every hole', () => {
    const surface = createTorus()
    const settings = { linearDeflection: 0.004, angularDeflection: 0.2 }
    const boundary = createBoundary(surface, 9, [[0.2, 0.3], [1.4, 0.5], [0.9, 0.7], [1.3, 1.1], [0.3, 1]])
    const polygon = boundary.map((sample) => sample.uv)
    /** Returns the candidates of the same parameter samples classified by another wire. */
    const candidates = (wire, holes) => TorusRangeReplay.resolveInteriorUvs(boundary, wire, surface, settings, holes)
    // A wire around the whole range keeps the complete lattice, so the separate predicates can filter it here.
    const lattice = candidates([[-1, -1], [4, -1], [4, 4], [-1, 4]], [])
    // Lattice nodes lie on an edge, on a vertex and on both sides of this hole.
    const [first, second] = [lattice[Math.floor(lattice.length / 3)], lattice[Math.floor(lattice.length / 2)]]
    const hole = [first, [second[0], first[1]], second, [first[0], second[1]]]
    for (const holes of [[], [hole], [hole, [[0.4, 0.5], [0.5, 0.5], [0.5, 0.6]]]]) {
        const expected = lattice.filter(
            (uv) =>
                PlanarGeometry.pointInsidePolygon(uv, polygon) &&
                !StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, polygon) &&
                !holes.some((loop) => PlanarGeometry.pointInsidePolygon(uv, loop) || StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, loop))
        )
        assert.ok(expected.length > 0 && expected.length < lattice.length)
        assert.deepEqual(candidates(polygon, holes), expected)
    }
})

test('toroidal output excludes unreferenced range nodes rejected near the trim frontier', () => {
    const surface = createTorus()
    const boundary = createBoundary(surface, 5, [[0.2, 0.3], [1.4, 0.6], [1.2, 1.1], [0.4, 1]])
    const sample = sampleFrontier(surface, boundary, {
        linearDeflection: 0.03,
        angularDeflection: 0.5
    })

    assert.ok(sample.indices.length > 0)
    assert.equal(sample.positions.length, new Set(sample.indices).size)
})

test('toroidal classifier frontiers retain the enclosed patch for either source wire orientation', () => {
    const surface = createTorus()
    const boundary = createBoundary(surface, 5, [[0.2, 0.3], [1.4, 0.6], [1.2, 1.1], [0.4, 1]])
    const settings = { linearDeflection: 0.03, angularDeflection: 0.5 }
    const forward = sampleFrontier(surface, boundary, settings)
    const reversed = sampleFrontier(surface, boundary.slice().reverse(), settings)

    assert.ok(forward.indices.length > 0)
    assert.equal(reversed.positions.length, forward.positions.length)
    assert.equal(reversed.indices.length, forward.indices.length)
    for (const entry of boundary) {
        assert.ok(reversed.positions.some((position) => position.every((value, axis) => value === entry.position[axis])))
    }
})
