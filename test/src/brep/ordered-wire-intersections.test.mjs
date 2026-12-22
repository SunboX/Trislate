import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { PlanarCurveIntersections } from '../../../src/brep/intersections/curve-intersections.mjs'
import { AdjacentPlanarWireHealing } from '../../../src/brep/planar/healing/adjacent-wire-healing.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)

/**
 * Builds a quadratic UV arc on a shifted unit parameter interval.
 * @param {number[][]} poles Three planar B-spline control points.
 * @param {number} start First parameter on the clamped curve.
 * @returns {object} 2D B-spline curve descriptor for both intersection engines.
 */
function quadratic(poles, start) {
    return {
        type: 'bspline_curve',
        degree: 2,
        controlPoints: poles,
        knots: [start, start + 1],
        multiplicities: [3, 3],
        knotVector: [start, start, start, start + 1, start + 1, start + 1],
        domain: [start, start + 1]
    }
}

/**
 * Constructs the planar 2D curve adaptor and its corresponding 3D curve occurrence.
 * @param {object} uv Quadratic spline descriptor in UV space.
 * @param {number} id Edge occurrence number.
 * @param {boolean} reversed Whether the wire traverses decreasing parameters.
 * @param {{id:number, point:number[], tolerance:number}[]} vertices Shared physical vertices in forward order.
 * @param {number[]} reads Records 3D curve parameters in evaluation order.
 * @returns {object} Edge occurrence with a fixed trim and mutable vertex tolerances.
 */
function occurrence(uv, id, reversed, vertices, reads) {
    const xyz = { ...uv, controlPoints: uv.controlPoints.map((pole) => [...pole, 0]) }
    const curve = {
        ...xyz,
        /**
         * Evaluates the planar intersection curve.
         * @param {number} parameter Reference curve parameter.
         * @returns {number[]} UV point.
         */
        value(parameter) {
            return BsplineCurve.evaluateAdaptorPoint(xyz, parameter, xyz.domain).slice(0, 2)
        },
        /**
         * Supplies the second derivative for the transition classifier.
         * @param {number} parameter Reference curve parameter.
         * @returns {{point:number[], d1:number[], d2:number[]}} Position, tangent and second derivative.
         */
        derivatives(parameter) {
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(xyz, parameter, 2, { adaptorBounds: xyz.domain, clampParameter: false })
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
    return {
        id,
        curve,
        pcurve: curve,
        range: uv.domain,
        reversed,
        vertices: reversed ? vertices.toReversed() : vertices,
        value2d: curve.value,
        /**
         * Records the physical parameter used at a joint or for local deviation.
         * @param {number} parameter Reference curve parameter.
         * @returns {number[]} Point on the XY plane.
         */
        value3d(parameter) {
            reads.push(parameter)
            return [...curve.value(parameter), 0]
        }
    }
}

test('repeated ordered intersection preserves the two physical joints and their opposite parameter orders', async (t) => {
    const reference = await referenceFactory({ print: () => {}, printErr: () => {} })
    const first = quadratic([[0, 0], [0.5, 0], [1, 0]], 0)
    const second = quadratic([[0, -0.05], [0.5, 0.4], [1, -0.05]], 2)
    const result = reference.TracePlanarCurveIntersection({
        firstCurve: first,
        secondCurve: second,
        firstRange: first.domain,
        secondRange: second.domain
    })
    assert.equal(result.success, true)
    assert.equal(result.points.length, 2)
    const vertices = [
        { id: 1, point: [0, 0, 0], tolerance: 1e-3 },
        { id: 2, point: [1, 0, 0], tolerance: 1e-3 }
    ]
    const reads = []
    const wire = [occurrence(first, 1, false, vertices, reads), occurrence(second, 2, true, vertices, reads)]
    const state = { scale: 1, edgeToleranceById: new Map(), vertexToleranceById: new Map() }
    const intersect = t.mock.method(PlanarCurveIntersections, 'intersect')
    const joints = []
    const repaired = AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances([wire], {}, state, (tolerance) => {
        joints.push(reads.slice(-2))
        return 2 * tolerance
    })
    assert.equal(intersect.mock.callCount(), 1)
    assert.deepEqual(intersect.mock.calls[0].result.points, result.points)
    const [u, v] = result.points[0]
    assert.deepEqual(joints, [[v, u], [u, v]])
    assert.deepEqual(repaired, new Set([0]))
    assert.ok(vertices.every((vertex) => vertex.tolerance > 1e-3))
    // A separate pass owns fresh intersection work even if given the same edge objects.
    AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances([wire], {}, state)
    assert.equal(intersect.mock.callCount(), 2)
})
