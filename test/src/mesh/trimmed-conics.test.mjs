import assert from 'node:assert/strict'
import test from 'node:test'
import { closesAtAxis, describeHalfProfile } from '../../../src/brep/surfaces/analytic/descriptors/trims-and-offsets.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { isSeamWire } from '../../../src/brep/topology/wires/edge-curves.mjs'
import { ProjectionGeometry } from '../../../src/mesh/sampler/bspline/projected-pcurves/derivative-state.mjs'

const TAU = 2 * Math.PI
const circle = { type: 'circle', origin: [1, 2, 3], xAxis: [0, 1, 0], yAxis: [0, 0, 1], zAxis: [1, 0, 0], radius: 2 }
const { radius, ...frame } = circle
const ellipse = { ...frame, type: 'ellipse', majorRadius: 3, minorRadius: radius }
/** Trims of both kinds: within one turn, past its end, before its start, and almost a whole turn. */
const domains = [
    [0.5, 2],
    [5, 8],
    [-2, 1.5],
    [4, 4 + TAU - 0.2]
]

/** @type {(first: number[], second: number[]) => number} Measures the distance between two points. */
const distance = (first, second) => Math.hypot(...first.map((value, axis) => value - second[axis]))

test('an angle moves into the part of a circle or ellipse that a trim keeps', () => {
    for (const conic of [circle, ellipse]) {
        for (const domain of domains) {
            const curve = { ...conic, domain }
            for (const part of [0.01, 0.3, 0.7, 0.99]) {
                const angle = domain[0] + part * (domain[1] - domain[0])
                const point = CurveGeometry.evaluatePoint(curve, angle)
                for (const turns of [-3, -1, 0, 1, 2]) {
                    const moved = CurveGeometry.limitAngle(curve, angle + turns * TAU, point)
                    assert.ok(Math.abs(moved - angle) < 1e-12, `${moved} instead of ${angle}`)
                }
            }
            // Beyond the trim, the end that is closer to the point counts, not the one with the closer number.
            const gap = TAU - domain[1] + domain[0]
            for (const [end, beyond] of [
                [0, domain[0] - 0.1 * gap],
                [1, domain[1] + 0.1 * gap]
            ]) {
                const point = CurveGeometry.evaluatePoint(conic, beyond)
                for (const turns of [-1, 0, 1]) {
                    assert.equal(CurveGeometry.limitAngle(curve, beyond + turns * TAU, point), domain[end])
                }
            }
        }
        assert.equal(CurveGeometry.limitAngle(conic, 9, conic.origin), 9)
    }
    const line = { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0], domain: [0, 1] }
    assert.equal(CurveGeometry.limitAngle(line, 9, [9, 0, 0]), 9)
})

test('the closest place on a trimmed circle or ellipse lies within the trim, wherever the search was before', () => {
    for (const conic of [circle, ellipse]) {
        for (const domain of domains) {
            const curve = { ...conic, domain }
            for (const part of [0, 0.2, 0.5, 0.9, 1]) {
                const angle = domain[0] + part * (domain[1] - domain[0])
                const point = CurveGeometry.evaluatePoint(curve, angle)
                for (const previous of [null, domain[0], domain[1], angle]) {
                    const found = CurveGeometry.findClosestParameter(curve, point, null, previous)
                    assert.ok(found >= domain[0] - 1e-9 && found <= domain[1] + 1e-9, `${found} is not in ${domain}`)
                    assert.ok(distance(CurveGeometry.evaluatePoint(curve, found), point) < 1e-7)
                }
            }
        }
        // A whole turn leads back to its start, so that the search goes on in the turn of the previous place.
        for (const curve of [conic, { ...conic, domain: [0, TAU] }, { ...conic, domain: [2, 2 + TAU] }]) {
            for (const previous of [-7, 0, 6, 13]) {
                const found = CurveGeometry.findClosestParameter(curve, CurveGeometry.evaluatePoint(conic, 1), null, previous)
                assert.ok(Math.abs(found - previous) <= Math.PI && Math.abs(Math.sin((found - 1) / 2)) < 1e-9)
            }
        }
    }
})

test('the range of a circle is its trim, and only a whole turn is a period', () => {
    assert.deepEqual(CurveGeometry.domain(circle), [-Math.PI, Math.PI])
    for (const domain of domains) {
        assert.deepEqual(CurveGeometry.domain({ ...circle, domain }), domain)
        for (const conic of [circle, ellipse]) {
            assert.equal(ProjectionGeometry.resolveProfilePeriod({ ...conic, domain }), null)
            assert.equal(ProjectionGeometry.resolveProfilePeriod({ ...conic, domain: [domain[0], domain[0] + TAU] }), TAU)
        }
    }
})

test('the places inside a curve lie between its ends', () => {
    const middle = CurveGeometry.evaluateInside({ ...circle, domain: [0, Math.PI] })
    assert.equal(middle.length, 3)
    assert.ok(distance(middle[1], [1, 2, 5]) < 1e-12)
    const line = { type: 'line', origin: [1, 0, 0], direction: [0, 1, 0] }
    for (const curve of [line, { ...line, domain: [0, 4] }, { ...frame, type: 'parabola', focalLength: 1 }]) {
        assert.ok(CurveGeometry.evaluateInside(curve).every((point) => point.every(Number.isFinite)))
    }
})

const [axis, center, xAxis] = [
    [0, 0, 1],
    [0, 0, 1],
    [1, 0, 0]
]
/** @type {(profile: object) => object} Turns a curve around the Z axis. */
const revolve = (profile) => ({
    type: 'surface_of_revolution',
    origin: [0, 0, 0],
    xAxis,
    yAxis: [0, 1, 0],
    zAxis: axis,
    basisCurve: profile
})
/** @type {(start: number[], kind: object) => object} Writes a curve in the plane Y = 0. */
const draw = (start, kind) => ({ ...kind, origin: center, xAxis: start, yAxis: [-start[2], 0, start[0]], zAxis: [0, -1, 0] })
const round = { type: 'circle', radius: 2 }
const long = { type: 'ellipse', majorRadius: 3, minorRadius: 2 }
const slanted = [Math.SQRT1_2, 0, Math.SQRT1_2]
/** Whole curves that turn around one of their diameters. */
const diametric = [draw(xAxis, round), draw(axis, round), draw(slanted, round), draw([0, 0, -1], long), draw(xAxis, long)]

test('a circle or ellipse around its own diameter is limited to the half with the outer normal', () => {
    for (const profile of diametric) {
        const half = describeHalfProfile(revolve(profile), 1e-7)
        const { basisCurve } = half
        assert.equal(basisCurve.domain[1] - basisCurve.domain[0], Math.PI)
        // A rectangular trim still counts from the stated start.
        assert.equal(basisCurve.statedProfile, profile)
        assert.ok(closesAtAxis(half, 1e-7))
        for (const part of [0.2, 0.5, 0.8]) {
            const v = basisCurve.domain[0] + part * Math.PI
            const { position, normal } = AnalyticGeometry.evaluateSurface(half, [0.7, v])
            const outward = position.reduce((sum, value, index) => sum + (value - center[index]) * normal[index], 0)
            assert.ok(outward > 0, JSON.stringify({ profile, position, normal }))
        }
    }
    const whole = [
        revolve({ ...draw(xAxis, round), origin: [1, 0, 1] }),
        revolve({ ...draw(xAxis, round), domain: [0, 2] }),
        // Its halves are no mirror images of each other, so that both of them sweep a surface of their own.
        revolve(draw(slanted, long)),
        revolve({ type: 'line', origin: center, direction: xAxis })
    ]
    for (const surface of whole) {
        assert.equal(describeHalfProfile(surface, 1e-7), surface)
    }
})

test('a circle or ellipse around its own diameter is limited to the half on the side that a face means', () => {
    for (const profile of diametric) {
        for (const side of [1, -1]) {
            const half = describeHalfProfile(revolve(profile), 1e-7, side)
            const { basisCurve } = half
            // Like a trimmed curve, this half has nothing left of the stated one.
            assert.equal(basisCurve.statedProfile, undefined)
            assert.equal(basisCurve.domain[1] - basisCurve.domain[0], Math.PI)
            assert.ok(closesAtAxis(half, 1e-7))
            for (const part of [0.2, 0.5, 0.8]) {
                const point = CurveGeometry.evaluatePoint(basisCurve, basisCurve.domain[0] + part * Math.PI)
                // The normal of the curve looks against Y, so that its cross product with the axis looks against X.
                assert.ok(point[0] * side < 0, JSON.stringify({ profile, side, point }))
                const offset = point.map((value, index) => value - center[index])
                const [start, end] = [profile.xAxis, profile.yAxis].map((direction) =>
                    direction.reduce((sum, value, index) => sum + value * offset[index], 0)
                )
                const [first, second] = [profile.radius ?? profile.majorRadius, profile.radius ?? profile.minorRadius]
                assert.ok(Math.abs(Math.hypot(start / first, end / second) - 1) < 1e-12)
            }
        }
    }
})

test('a circle or ellipse turns around its own diameter when no point of it is far from its place', () => {
    /** @type {(profile: object, angle: number) => object} Tilts a curve in the plane that contains the axis. */
    const tilt = (profile, angle) => {
        const [xAxisTilted, yAxis] = [profile.xAxis, profile.yAxis].map(([x, , z]) => [
            x * Math.cos(angle) - z * Math.sin(angle),
            0,
            x * Math.sin(angle) + z * Math.cos(angle)
        ])
        return { ...profile, xAxis: xAxisTilted, yAxis }
    }
    for (const profile of [draw([0, 0, -1], long), draw(xAxis, long)]) {
        for (const [angle, distanceToCenter, isHalf] of [
            [3e-8, 0, true],
            [0, 9e-8, true],
            [1e-6, 0, false],
            [0, 1e-6, false]
        ]) {
            const moved = { ...tilt(profile, angle), origin: [distanceToCenter, 0, 1] }
            const { basisCurve } = describeHalfProfile(revolve(moved), 1e-7)
            assert.equal(basisCurve.statedProfile === moved, isHalf, JSON.stringify({ angle, distanceToCenter }))
        }
    }
})

test('only a profile from one point of the axis to another one closes a surface without edges', () => {
    const arc = { ...circle, origin: [0.6, 0, 1], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0], radius: 1 }
    const end = Math.acos(-0.6)
    /** @type {(basisCurve: object, tolerance?: number) => boolean} Tests a curve that turns around the Z axis. */
    const closes = (basisCurve, tolerance = 1e-7) => closesAtAxis({ basisCurve, origin: [0, 0, 0], zAxis: [0, 0, 1] }, tolerance)
    assert.equal(closes({ ...arc, domain: [-end, end] }), true)
    assert.equal(closes({ ...arc, domain: [end, TAU - end] }), true)
    assert.equal(closes({ ...arc, domain: [-end, end - 1e-3] }), false)
    assert.equal(closes({ ...arc, domain: [-end, end - 1e-3] }, 1e-2), true)
    // A whole turn starts and ends at the same place.
    assert.equal(closes({ ...arc, domain: [end, end + TAU] }), false)
    assert.equal(closes(arc), false)
    assert.equal(closes({ type: 'line', origin: [0, 0, 0], direction: [1, 0, 0] }), false)
})

test('a wire that only runs there and back does not limit its face', () => {
    /** @type {(...names: number[]) => boolean} Tests a wire of edges, whose negative numbers run backwards. */
    const isSeam = (...names) => isSeamWire(names.map((name) => ({ id: Math.abs(name), sameSense: name > 0 })))
    assert.equal(isSeam(1, -1), true)
    assert.equal(isSeam(1, 2, -2, -1), true)
    assert.equal(isSeam(1, 2, -2, 3, -3, -1), true)
    assert.equal(isSeam(1, -1, 2), false)
    assert.equal(isSeam(1, 2, -1, -2), false)
    assert.equal(isSeam(1, 1), false)
    assert.equal(isSeam(1), false)
    assert.equal(isSeam(), false)
    // Edges without an identity can be different ones.
    assert.equal(
        isSeamWire([
            { id: null, sameSense: true },
            { id: null, sameSense: false }
        ]),
        false
    )
})
