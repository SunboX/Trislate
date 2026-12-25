import assert from 'node:assert/strict'
import test from 'node:test'
import { LineRevolutionGeometry, RevolutionTips } from '../../../src/brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineRevolution } from '../../../src/brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { RevolutionPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/revolution-interpolation.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

const TAU = 2 * Math.PI
/** An axis that is parallel to none of the coordinate axes: two directions across it, and its own direction. */
const FRAME = [
    [2 / 3, 1 / 3, -2 / 3],
    [-2 / 3, 2 / 3, -1 / 3],
    [1 / 3, 2 / 3, 2 / 3]
]
const FOOT = [3, -2, 5]

/** @type {(vector: number[]) => number[]} Turns a direction from the coordinates of the axis into those of the model. */
const orient = (vector) => [0, 1, 2].map((axis) => vector.reduce((sum, value, index) => sum + value * FRAME[index][axis], 0))
/** @type {(point: number[]) => number[]} Moves a point from the coordinates of the axis into those of the model. */
const place = (point) => orient(point).map((value, axis) => value + FOOT[axis])
/** @type {(first: number[], second: number[]) => number} Measures the distance between two points. */
const distance = (first, second) => Math.hypot(...first.map((value, axis) => value - second[axis]))

/**
 * Turns a curve around the axis.
 * @param {object} basisCurve Curve in the coordinates of the model.
 * @returns {object} Surface descriptor.
 */
function revolve(basisCurve) {
    return { type: 'surface_of_revolution', origin: FOOT, xAxis: FRAME[0], yAxis: FRAME[1], zAxis: FRAME[2], basisCurve }
}

/**
 * Turns a straight line around the axis.
 * @param {number[]} origin Point of the line in the coordinates of the axis.
 * @param {number[]} direction Direction of any length in the same coordinates.
 * @returns {object} Surface descriptor.
 */
function revolveLine(origin, direction) {
    const length = Math.hypot(...direction)
    return revolve({ type: 'line', origin: place(origin), direction: orient(direction.map((value) => value / length)) })
}

/**
 * Turns a circle around the axis.
 * @param {number[]} center Center in the coordinates of the axis.
 * @param {number} radius Radius.
 * @param {number} [lean=0] Angle between the axis and the plane of the circle.
 * @param {number[]} [domain] Limits of a trim.
 * @returns {object} Surface descriptor. The circle starts on the outside and first runs along the axis.
 */
function revolveCircle(center, radius, lean = 0, domain = undefined) {
    const directions = [
        [1, 0, 0],
        [0, Math.sin(lean), Math.cos(lean)],
        [0, -Math.cos(lean), Math.sin(lean)]
    ].map(orient)
    const [xAxis, yAxis, zAxis] = directions
    return revolve({ type: 'circle', origin: place(center), xAxis, yAxis, zAxis, radius, ...(domain ? { domain } : {}) })
}

/** @type {Record<string, object>} Turned lines in every position to the axis. */
const lines = {
    'cone from its rim to its tip': revolveLine([2, 0, 0], [-2, 0, 3]),
    'cone from its tip': revolveLine([0, 0, 1], [1, 0, 0.4]),
    'cone from behind its tip': revolveLine([-1, 0, 0], [1, 0, 0.8]),
    plane: revolveLine([0.5, 0, 1], [1, 0, 0]),
    'plane of a line beside the axis': revolveLine([1.5, 1, 1], [1, 0, 0]),
    cylinder: revolveLine([1.5, 0, 1], [0, 0, -1]),
    'waisted surface': revolveLine([1.5, 0, 0], [0, 0.5, 1]),
    'waisted surface of a line that starts beside the waist': revolveLine([1.5, -1, 2], [0.4, 0.5, -1])
}

test('a turned line or circle has a tip where it meets the axis', () => {
    /** @type {[string, object, number[]][]} Surfaces with the heights of the places closest to the axis, and the width of the rings there. */
    const cases = [
        ['line to the axis', revolveLine([2, 0, 0], [-2, 0, 3]), [[3, 0]]],
        ['line from the axis', revolveLine([0, 0, 1], [1, 0, 0.4]), [[1, 0]]],
        ['line that passes the axis at a distance of 1', revolveLine([2, 1, 0], [-1, 0, 0.5]), [[1, 2]]],
        ['line along the axis', revolveLine([1, 0, 0], [0, 0, 1]), []],
        [
            'circle across the axis',
            revolveCircle([0.6, 0, 1], 1),
            [
                [0.2, 0],
                [1.8, 0]
            ]
        ],
        ['circle beside the axis', revolveCircle([3, 0, 1], 2), [[1, 2]]],
        ['circle that touches the axis', revolveCircle([2, 0, 1], 2), [[1, 0]]],
        ['circle around the axis', revolveCircle([0, 0, 1], 2, Math.PI / 2), []]
    ]
    for (const [name, surface, expected] of cases) {
        const tips = RevolutionTips.collect(surface)
        const places = expected.map(([height, gap]) => ({ height, gap }))
        for (const { parameter, position, gap } of tips) {
            const height = position.reduce((sum, value, axis) => sum + (value - FOOT[axis]) * FRAME[2][axis], 0)
            const match = places.find((known) => Math.abs(known.height - height) < 1e-7 && Math.abs(known.gap - gap) < 1e-7)
            assert.ok(match, `${name}: ${JSON.stringify(tips)}`)
            match.isFound = true
            assert.ok(distance(AnalyticGeometry.evaluateSurface(surface, [0, parameter]).position, position) < 1e-12, name)
        }
        assert.ok(
            places.every(({ isFound }) => isFound),
            `${name}: ${JSON.stringify(tips)}`
        )
    }
    assert.deepEqual(RevolutionTips.collect(revolve({ type: 'bspline_curve', origin: FOOT })), [])
})

test('the narrowest ring comes first, and the angles of a circle count from its start', () => {
    // A circle in an inclined plane meets the axis at most once.
    const [tip, other] = RevolutionTips.collect(revolveCircle([1, 0, 0], 1.25, 0.4))
    assert.ok(tip.gap <= other.gap)
    for (const start of [-7, -1, 0, 2, 9]) {
        const tips = RevolutionTips.collect(revolveCircle([0.6, 0, 1], 1, 0, [start, start + TAU]))
        assert.equal(tips.length, 2)
        for (const { parameter, gap } of tips) {
            assert.ok(gap < 1e-12)
            assert.ok(parameter >= start - 1e-9 && parameter < start + TAU, `${parameter} does not follow ${start}`)
        }
    }
})

for (const [name, surface] of Object.entries(lines)) {
    test(`a point next to a turned line gets the closest place on it: ${name}`, () => {
        const random = createRandom(name.length)
        for (let index = 0; index < 200; index += 1) {
            const uv = [TAU * random(), 8 * random() - 4]
            const point = AnalyticGeometry.evaluateSurface(surface, uv).position
            const projected = LineRevolutionGeometry.projectOntoLine(surface, point)
            assert.ok(projected[0] >= 0 && projected[0] <= TAU)
            assert.ok(distance(AnalyticGeometry.evaluateSurface(surface, projected).position, point) < 1e-12, `${uv} became ${projected}`)
        }
    })
}

test('no place on a waisted surface is closer than the projection', () => {
    const random = createRandom(5)
    for (const surface of [lines['waisted surface'], lines['waisted surface of a line that starts beside the waist']]) {
        for (let index = 0; index < 40; index += 1) {
            const local = [0, 1, 2].map(() => 6 * random() - 3)
            const found = distance(
                AnalyticGeometry.evaluateSurface(surface, LineRevolutionGeometry.projectOntoLine(surface, place(local))).position,
                place(local)
            )
            // Around the axis, the distance between two rings only depends on their radii and heights.
            for (let step = -2000; step <= 2000; step += 1) {
                const offset = AnalyticGeometry.evaluateSurface(surface, [0, step / 200]).position.map((value, axis) => value - FOOT[axis])
                const height = offset.reduce((sum, value, axis) => sum + value * FRAME[2][axis], 0)
                const radius = Math.sqrt(Math.max(0, offset.reduce((sum, value) => sum + value * value, 0) - height ** 2))
                assert.ok(found <= Math.hypot(radius - Math.hypot(local[0], local[1]), height - local[2]) + 1e-9)
            }
        }
    }
})

test('a point on the axis belongs to the angle that its edge has', () => {
    const cone = lines['cone from its rim to its tip']
    const [{ parameter, position }] = RevolutionTips.collect(cone)
    const [angle, height] = LineRevolutionGeometry.projectOntoLine(cone, position, 1.3)
    assert.equal(angle, 1.3)
    assert.ok(Math.abs(height - parameter) < 1e-12)

    // The vertex of a file can lie slightly beside the axis. Only a tolerance makes it a point of the axis.
    const beside = place([-1e-9, 0, 3])
    assert.equal(LineRevolutionGeometry.projectOntoLine(cone, beside, 1.3, 1e-7)[0], 1.3)
    assert.ok(Math.abs(LineRevolutionGeometry.projectOntoLine(lines['waisted surface'], beside, 1.3)[0] - 1.3) > 0.1)
})

test('next to a tip, a point keeps its angle, however narrow the ring is', () => {
    for (const surface of [lines['cone from its rim to its tip'], lines['cone from its tip'], lines['cone from behind its tip']]) {
        const [{ parameter }] = RevolutionTips.collect(surface)
        for (const width of [3e-7, 1e-6, 1e-4]) {
            for (let step = 0; step < 48; step += 1) {
                // The surface beyond the tip has the same rings.
                for (const side of [-1, 1]) {
                    const point = AnalyticGeometry.evaluateSurface(surface, [(step * TAU) / 48 + 0.01, parameter + side * width]).position
                    const projected = LineRevolutionGeometry.projectOntoLine(surface, point)
                    const gap = distance(AnalyticGeometry.evaluateSurface(surface, projected).position, point)
                    assert.ok(gap < 1e-3 * width, `${gap} beside a ring of ${width} at ${step}`)
                }
            }
        }
    }
})

test('an edge from a tip keeps its angle up to there, whatever the preceding edge had', () => {
    for (const [surface, last] of [
        [lines['cone from its rim to its tip'], 0.5],
        [lines['cone from its tip'], 2],
        [revolveCircle([0.6, 0, 1], 1), 0.3],
        [revolveCircle([0, 0, 1], 1, 0, [-Math.PI / 2, Math.PI / 2]), 0.3]
    ]) {
        for (const { parameter } of RevolutionTips.collect(surface)) {
            for (const angle of [0.2, 1.9, 4.4]) {
                const way = last - parameter
                const parameters = [0, 0.05, 0.95, 1].map((part) => parameter + part * way)
                const points = parameters.map((value) => AnalyticGeometry.evaluateSurface(surface, [angle, value]).position)
                for (const isReversed of [false, true]) {
                    const walk = isReversed ? points.toReversed() : points
                    const seeds = [
                        [2.5, parameter],
                        [5, parameter]
                    ]
                    const { uvs } = RevolutionPcurveInterpolation.projectEnds(
                        surface,
                        walk,
                        isReversed ? [null, seeds[1]] : [seeds[0], null],
                        1e-7
                    )
                    const tip = uvs[isReversed ? 3 : 0]
                    const neighbor = uvs[isReversed ? 2 : 1]
                    assert.equal(tip[0], neighbor[0])
                    // Behind the axis, the same place has the opposite angle.
                    assert.ok(Math.abs(Math.sin(tip[0] - angle)) < 1e-9, `${tip} instead of ${angle}`)
                    assert.ok(distance(AnalyticGeometry.evaluateSurface(surface, tip).position, points[0]) < 1e-9)
                }
            }
        }
    }
})

test('a node in a tip has no normal to compare, and every other one has', () => {
    for (const surface of [lines['cone from its rim to its tip'], lines['cone from behind its tip'], revolveCircle([0.6, 0, 1], 1)]) {
        for (const { parameter } of RevolutionTips.collect(surface)) {
            for (const angle of [0, 1, 4]) {
                assert.equal(BsplineRevolution.evaluateRegularNormal(surface, [angle, parameter]), null)
                for (const side of [-1, 1]) {
                    const normal = BsplineRevolution.evaluateRegularNormal(surface, [angle, parameter + side * 0.1])
                    assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-12)
                }
            }
        }
    }
})
