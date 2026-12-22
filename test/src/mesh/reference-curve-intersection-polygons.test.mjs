import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { prepareCurveIntersectionPolygons } from '../../../src/brep/intersections/curve-intersection-polygons.mjs'
import { PolygonInterference } from '../../../src/brep/topology/faces/polygon-interference.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'
import { startsWithEvent } from '../helpers/diagnostic-output.mjs'

/**
 * Creates 2D and 3D representations of one Bézier arc on the unit interval.
 * @param {number[][]} points Ordered UV control points.
 * @returns {{descriptor: object, adaptor: object}} Diagnostic input and local curve evaluator.
 */
function buildArc(points) {
    const degree = points.length - 1
    const descriptor = { degree, knots: [0, 1], multiplicities: [degree + 1, degree + 1], controlPoints: points }
    const curve = {
        ...descriptor,
        type: 'bspline_curve',
        domain: [0, 1],
        knotVector: descriptor.knots.flatMap((knot) => Array(degree + 1).fill(knot)),
        controlPoints: points.map(([u, v]) => [u, v, 0])
    }
    return {
        descriptor,
        adaptor: {
            ...curve,
            /**
             * Evaluates the planar curve in the same UV frame as the reference.
             * @param {number} parameter Position along the arc.
             * @returns {number[]} Two-dimensional point.
             */
            value(parameter) {
                return BsplineCurve.evaluatePoint(curve, parameter).slice(0, 2)
            }
        }
    }
}

/**
 * Converts each section point's two edge locations to the tuple format in the intersection trace.
 * @param {{first: {dimension:number, segmentIndex:number, parameter:number}, second: {dimension:number, segmentIndex:number, parameter:number}}} point Section point.
 * @returns {object} Section point with a pair of diagnostic tuples.
 */
function referencePointRecord(point) {
    return {
        ...point,
        first: [point.first.dimension, point.first.segmentIndex, point.first.parameter],
        second: [point.second.dimension, point.second.segmentIndex, point.second.parameter]
    }
}

test('recursive spline intersections preserve polygon samples, section points and merged tangent zones', async (context) => {
    const records = []
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print: (line) => {
            if (startsWithEvent(line, 'CURVE_POLYGON_INTERFERENCE|')) {
                records.push(JSON.parse(line.slice(line.indexOf('|') + 1)))
            }
        }
    })
    const arch = [
        [0, 0],
        [1, 1],
        [2, 1],
        [3, 0]
    ]
    // The arch reaches its horizontal tangent at (1.5, 0.75). Moving the second curve
    // just below it produces two close crossings after recursive tangent-zone refinement.
    for (const [label, poles, firstRange, secondRange] of [
        ['coincident reverse traversal', arch.toReversed(), [0, 1], [0, 1]],
        ['partial overlap', arch, [0.15, 0.7], [0.3, 0.87]],
        [
            'tangent',
            [
                [0, 0.75],
                [1, 0.75],
                [2, 0.75],
                [3, 0.75]
            ],
            [0, 1],
            [0, 1]
        ],
        [
            'near tangent',
            [
                [0, 0.74999],
                [1, 0.74999],
                [2, 0.74999],
                [3, 0.74999]
            ],
            [0, 1],
            [0, 1]
        ],
        [
            'transverse',
            [
                [0, 1],
                [1, 0.2],
                [2, 0.95],
                [3, 0.1]
            ],
            [0, 1],
            [0, 1]
        ]
    ]) {
        await context.test(label, () => {
            const first = buildArc(arch)
            const second = buildArc(poles)
            records.length = 0
            const result = reference.TracePlanarCurveIntersection({
                firstCurve: first.descriptor,
                secondCurve: second.descriptor,
                firstRange,
                secondRange,
                traceHealing: true
            })
            assert.equal(result.success, true)
            assert.ok(records.length > 0)
            if (label !== 'transverse') {
                assert.ok(records.some((record) => record.iteration > 0))
                assert.ok(records.some((record) => record.zones.length > 0))
            }
            if (result.points.length > 0) {
                assert.ok(records.some((record) => record.points.length > 0))
            }
            for (const record of records) {
                const polygons = prepareCurveIntersectionPolygons(
                    first.adaptor,
                    record.firstRange,
                    second.adaptor,
                    record.secondRange,
                    record.iteration
                )
                for (const side of ['first', 'second']) {
                    assert.deepEqual(polygons[side].parameters, record[side].parameters)
                    assert.equal(polygons[side].points.length, record[side].points.length)
                    for (let index = 0; index < polygons[side].points.length; index += 1) {
                        const delta = polygons[side].points[index].map((value, axis) => value - record[side].points[index][axis])
                        assert.ok(Math.hypot(...delta) < 1e-9, `${side} polygon node ${index} differs in recursion ${record.iteration}`)
                    }
                    assert.ok(Math.abs(polygons[side].deflection - record[side].deflection) < 1e-9)
                }
                const actual = PolygonInterference.compute(record.first, record.second)
                assert.deepEqual(actual.sectionPoints.map(referencePointRecord), record.points)
                assert.deepEqual(
                    actual.tangentZones.map((zone) => zone.map(referencePointRecord)),
                    record.zones
                )
            }
        })
    }
})
