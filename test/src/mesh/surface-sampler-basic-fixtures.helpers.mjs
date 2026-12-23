import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import { PlanarGeometry } from '../../../src/mesh/sampler/planar/geometry-utils.mjs'
import { sampleCylinderFaceFrontier } from '../../../src/mesh/sampler/cylinder/multiwire-frontier.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'




import { sampleReferenceMixedBsplineBoundary } from './reference-mixed-bspline-test-helpers.mjs'



import { findClosestBsplineParameter } from '../../../src/mesh/sampler/bspline/segment-sampling.mjs'



import {
    countUniquePositions,
    getBoltBandRowSigns,
    getPartFaces,
    getRootFaces,
    loadSemanticFixture
} from './surface-sampler-test-helpers.mjs'

/**
 * Rounds one numeric coordinate and canonicalizes signed zero for stable assertions.
 *
 * @param {number} value Coordinate value.
 * @param {number} [decimalPlaces=6] Number of decimal places.
 * @returns {number} Rounded coordinate.
 */
function roundCoordinate(value, decimalPlaces = 6) {
    const rounded = Number(value.toFixed(decimalPlaces))
    return Object.is(rounded, -0) ? 0 : rounded
}

/**
 * Rounds one point to a stable coordinate tuple.
 *
 * @param {number[]} point Point coordinates.
 * @param {number} [decimalPlaces=6] Number of decimal places.
 * @returns {number[]} Rounded point.
 */
function roundPoint(point, decimalPlaces = 6) {
    return point.map((value) => roundCoordinate(value, decimalPlaces))
}

/**
 * Rounds a list of points to stable coordinate tuples.
 *
 * @param {number[][]} points Point coordinates.
 * @param {number} [decimalPlaces=6] Number of decimal places.
 * @returns {number[][]} Rounded points.
 */
function roundPoints(points, decimalPlaces = 6) {
    return points.map((point) => roundPoint(point, decimalPlaces))
}

/**
 * Collects rounded boundary positions from a sampled face.
 *
 * @param {{indices?: number[], positions?: number[][]}} sample Sampled face geometry.
 * @returns {string[]} Sorted rounded boundary position keys.
 */
function summarizeBoundaryPositionsFromSample(sample) {
    const edgeCounts = new Map()

    for (let index = 0; index < (sample.indices?.length ?? 0); index += 3) {
        const triangle = [sample.indices[index], sample.indices[index + 1], sample.indices[index + 2]]
        for (const [first, second] of [
            [triangle[0], triangle[1]],
            [triangle[1], triangle[2]],
            [triangle[2], triangle[0]]
        ]) {
            const key = first < second ? `${first}:${second}` : `${second}:${first}`
            edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
        }
    }

    const boundaryVertices = new Set()
    for (const [key, count] of edgeCounts.entries()) {
        if (count !== 1) {
            continue
        }

        const [first, second] = key.split(':').map(Number)
        boundaryVertices.add(first)
        boundaryVertices.add(second)
    }

    return [...boundaryVertices].map((vertexIndex) => roundPoint(sample.positions[vertexIndex]).join(',')).sort()
}

/**
 * Collects one face-local triangle set with orientation removed for stable graph parity checks.
 *
 * @param {{indices?: number[]}} sample Sampled face geometry.
 * @returns {number[][]} Sorted triangle vertex-index sets.
 */
function summarizeSampleTriangleSets(sample) {
    const triangles = []

    for (let index = 0; index < (sample.indices?.length ?? 0); index += 3) {
        triangles.push([sample.indices[index], sample.indices[index + 1], sample.indices[index + 2]].sort((left, right) => left - right))
    }

    return triangles.sort((left, right) => left[0] - right[0] || left[1] - right[1] || left[2] - right[2])
}

function mergeReferenceLikeBsplineEdgePoints(face, surface, settings) {
    const positions = []

    for (const edge of face.bounds[0]?.edges ?? []) {
        const points = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgePoints(edge, surface, settings)
        for (const point of points) {
            if (positions.length > 0 && PlanarGeometry.pointsEqual(positions[positions.length - 1], point)) {
                continue
            }

            positions.push(point.slice())
        }
    }

    if (positions.length > 1 && PlanarGeometry.pointsEqual(positions[0], positions[positions.length - 1])) {
        positions.pop()
    }

    return roundPoints(positions)
}

/**
 * Reports whether two rounded closed loops are equal up to rotation and reversal.
 *
 * The reference boundary builders preserve the same loop geometry, but the chosen anchor vertex can
 * shift after orientation normalization. Closed-loop parity should therefore compare the exact
 * rounded coordinates modulo cyclic traversal instead of enforcing one arbitrary starting index.
 *
 * @param {number[][]} actual Actual rounded loop positions.
 * @param {number[][]} expected Expected rounded loop positions.
 * @returns {boolean} `true` when the loops match up to rotation and reversal.
 */
function areClosedLoopsEquivalent(actual, expected) {
    if (actual.length !== expected.length) {
        return false
    }

    const samePoint = (left, right) => left.length === right.length && left.every((value, index) => Object.is(value, right[index]))

    for (const direction of [1, -1]) {
        for (let offset = 0; offset < actual.length; offset += 1) {
            let matches = true

            for (let index = 0; index < actual.length; index += 1) {
                const candidateIndex = direction === 1 ? (offset + index) % actual.length : (offset - index + actual.length) % actual.length
                if (!samePoint(actual[candidateIndex], expected[index])) {
                    matches = false
                    break
                }
            }

            if (matches) {
                return true
            }
        }
    }

    return false
}

export { test, assert, sampleReferenceMixedBsplineBoundary, findClosestBsplineParameter, sampleCylinderFaceFrontier, countUniquePositions, getBoltBandRowSigns, getPartFaces, getRootFaces, loadSemanticFixture, summarizeBoundaryPositionsFromSample, summarizeSampleTriangleSets, mergeReferenceLikeBsplineEdgePoints, areClosedLoopsEquivalent, roundCoordinate, roundPoint, roundPoints }
export { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
export { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
export { PcurveProjectionWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/interpolation-band-matrix.mjs'
export { PlanarGeometry } from '../../../src/mesh/sampler/planar/geometry-utils.mjs'
export { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
export { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
export { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
export { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
export { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
export { RuledWireLoops } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
