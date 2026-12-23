import assert from 'node:assert/strict'
import test from 'node:test'
import { ConeEndpointPcurve } from '../../../src/mesh/sampler/cone/wire-pcurves.mjs'
import { EdgeSamplingSettings } from '../../../src/mesh/sampler/sampling/edge-settings.mjs'
import { sortedNumericRange } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { checkProjectedEndpointLineSamples } from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/line-check.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../src/brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import { LengthUnitUtils } from '../../../src/mesh/settings/length-unit-utils.mjs'
import { CircularTorusPcurve } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/periodic-pcurve-wire.mjs'
import { createStorageCheck } from '../helpers/storage-check.mjs'

/**
 * Independent reference for cone parameter recovery in the allocation-heavy form it replaced.
 * @param {object} surface Working-unit cone with frame, radius and semi-angle.
 * @param {number[]} point Working-unit point to project.
 * @returns {number[]} Reference cone parameters.
 */
function referenceConeParameters(surface, point) {
    const [x, y, z] = [surface.xAxis, surface.yAxis, surface.zAxis].map(
        (axis) => Vector3.dot(axis, point) - Vector3.dot(axis, surface.origin)
    )
    const beyondApex = -surface.radius > z * Trigonometry.tan(surface.semiAngle)
    const resolution = 2.2250738585072014e-308
    let u = Math.abs(x) < resolution && Math.abs(y) < resolution ? 0 : Trigonometry.atan2(beyondApex ? -y : y, beyondApex ? -x : x)
    while (u < -Number.EPSILON) {
        u += Math.PI * 2
    }
    while (u > Math.PI * 2) {
        u -= Math.PI * 2
    }
    if (u < 0) {
        u = 0
    }
    return [
        u,
        Trigonometry.sin(surface.semiAngle) * (x * Trigonometry.cos(u) + y * Trigonometry.sin(u) - surface.radius) +
            Trigonometry.cos(surface.semiAngle) * z
    ]
}

/**
 * Independent reference for pcurve construction's cone endpoint chord, with the knot-set filter and Array.from walk it replaced.
 * @param {object} curve Source curve in document units.
 * @param {object} surface Source cone in document units.
 * @param {object} settings Projection precision, working scale and endpoint seeds.
 * @param {number[]} domain Retained source interval.
 * @returns {{pcurve: object|null, endpoints: number[][], recompute: boolean}|null} Chord and retained probes.
 */
function referencePreparedConePcurve(curve, surface, settings, domain) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const workingCurve = ConeEndpointPcurve.scaleConeSourceCurve(curve, scale)
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const [first, last] =
        settings.workingCurveDomain ?? domain.map((value) => (['line', 'parabola'].includes(curve.type) ? value * scale : value))
    if (!(last - first >= 1e-9)) {
        return null
    }
    const knots = [...new Set(curve.knotVector ?? [])]
    const spans = knots.slice(1).filter((knot, index) => knot > first && knots[index] < last).length
    let count = 23
    while (count < spans * (curve.degree + 1)) {
        count += 22
    }
    const step = (last - first) / (count - 1)
    const samples = Array.from({ length: count }, (_, index) => {
        const parameter = index === count - 1 ? last : first + index * step
        const point =
            workingCurve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter)
                : CurveGeometry.evaluatePoint(workingCurve, parameter)
        return { parameter, point }
    })
    const probes = [samples[0], samples[1], samples.at(-2), samples.at(-1)].map((sample) =>
        referenceConeParameters(workingSurface, sample.point)
    )
    let savedProbeIndex = -1
    let savedU = 0
    for (const [endpointIndex, probeIndex] of [
        [0, 0],
        [1, 3]
    ]) {
        const seed = settings.endpointProjectionSeeds?.[endpointIndex]
        if (Array.isArray(seed)) {
            savedProbeIndex = probeIndex
            savedU = seed[0]
        }
    }
    const recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, 0, Math.PI * 2, savedProbeIndex, savedU)
    const cosine = Trigonometry.cos(surface.semiAngle)
    const check = checkProjectedEndpointLineSamples(workingSurface, probes[0], probes[3], samples, {
        modelPrecision: (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale,
        lengthUnitScale: 1,
        slantParameters: true
    })
    const endpoints = [probes[0].slice(), probes[3].slice()]
    if (!check.accepted) {
        return { pcurve: null, endpoints, recompute }
    }
    const workingPcurve = StraightPcurve.buildOrderedPcurve(probes[0], probes[3], first, last)
    const uvScale = scale / cosine
    const pcurve =
        workingPcurve.type === 'line'
            ? {
                  ...workingPcurve,
                  origin: [workingPcurve.origin[0], workingPcurve.origin[1] / uvScale, 0],
                  direction: [workingPcurve.direction[0], workingPcurve.direction[1] / uvScale, 0],
                  workingUnitPcurve: workingPcurve,
                  parameterScaleFactor: [1, uvScale]
              }
            : {
                  ...workingPcurve,
                  controlPoints: workingPcurve.controlPoints.map(([u, v]) => [u, v / uvScale, 0]),
                  workingUnitPcurve: workingPcurve,
                  parameterScaleFactor: [1, uvScale]
              }
    return { pcurve, endpoints, recompute }
}

/**
 * Builds a deterministic pseudo-random sequence so failures replay exactly.
 * @param {number} seed Initial 32-bit state.
 * @returns {() => number} Generator of values in [0, 1).
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 2 ** 32
    }
}

/**
 * Creates a right-handed cone frame rotated about an arbitrary axis.
 * @param {number} angle Rotation of the frame about its tilted axis.
 * @param {number[]} origin Apex-side reference origin.
 * @param {number} radius Reference radius.
 * @param {number} semiAngle Cone half angle.
 * @returns {object} Cone surface descriptor.
 */
function createCone(angle, origin, radius, semiAngle) {
    const tilt = 0.37
    const zAxis = [Math.sin(tilt) * Math.cos(angle), Math.sin(tilt) * Math.sin(angle), Math.cos(tilt)]
    const helper = Math.abs(zAxis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    const yAxis = Vector3.normalize(Vector3.cross(zAxis, helper))
    const xAxis = Vector3.cross(yAxis, zAxis)
    return { type: 'cone', origin, xAxis, yAxis, zAxis, radius, semiAngle }
}

/**
 * Lists curve, domain and settings combinations that cover analytic and multi-span B-spline sources.
 * @param {object} cone Source cone.
 * @returns {{curve: object, domain: number[], settings: object}[]} Cases for the endpoint chord comparison.
 */
function coneCases(cone) {
    /**
     * Places a point on the cone axis.
     * @param {number} distance Signed distance from the cone origin along its axis.
     * @returns {number[]} Axis point.
     */
    const axisPoint = (distance) => cone.origin.map((value, axis) => value + distance * cone.zAxis[axis])
    /**
     * Builds the unit direction of one cone ruling.
     * @param {number} u Cone angle of the ruling.
     * @returns {number[]} Ruling direction.
     */
    const meridian = (u) => {
        const radial = cone.xAxis.map((value, axis) => Math.cos(u) * value + Math.sin(u) * cone.yAxis[axis])
        return radial.map((value, axis) => Math.sin(cone.semiAngle) * value + Math.cos(cone.semiAngle) * cone.zAxis[axis])
    }
    /**
     * Places a point on the reference circle of the cone.
     * @param {number} u Cone angle of the point.
     * @returns {number[]} Point at the reference radius.
     */
    const start = (u) =>
        cone.origin.map((value, axis) => value + cone.radius * (Math.cos(u) * cone.xAxis[axis] + Math.sin(u) * cone.yAxis[axis]))
    const line = { type: 'line', origin: start(0.7), direction: meridian(0.7) }
    const circleHeight = 1.6
    const circle = {
        type: 'circle',
        origin: axisPoint(circleHeight),
        xAxis: cone.xAxis,
        yAxis: cone.yAxis,
        zAxis: cone.zAxis,
        radius: cone.radius + circleHeight * Math.tan(cone.semiAngle)
    }
    const ellipse = { ...circle, type: 'ellipse', majorRadius: circle.radius * 1.2, minorRadius: circle.radius }
    const poles = Array.from({ length: 9 }, (_, index) => {
        const u = 0.2 + index * 0.55
        const height = 0.4 + 0.1 * index
        const radius = cone.radius + height * Math.tan(cone.semiAngle)
        return axisPoint(height).map((value, axis) => value + radius * (Math.cos(u) * cone.xAxis[axis] + Math.sin(u) * cone.yAxis[axis]))
    })
    const spline = {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: poles,
        knotVector: [0, 0, 0, 0, 0.2, 0.2, 0.4, 0.55, 0.7, 1, 1, 1, 1],
        weights: null,
        domain: [0, 1]
    }
    // Twenty distinct interior knots make the station count grow past the first 23.
    const dense = {
        ...spline,
        degree: 1,
        controlPoints: Array.from({ length: 22 }, (_, index) =>
            poles[index % poles.length].map((value, axis) => value + 1e-3 * index * axis)
        ),
        knotVector: [0, ...Array.from({ length: 22 }, (_, index) => index / 21), 1]
    }
    // Eleven unit spans need exactly 22 stations. Starting 0.1 rad before the seam, the second of 23
    // stations crosses it while the second of 45 stations does not, so the endpoint probes reveal the count.
    const seamPoles = Array.from({ length: 12 }, (_, index) => {
        const u = Math.PI * 2 - 0.1 + (index * 3) / 11
        return circle.origin.map((value, axis) => value + circle.radius * (Math.cos(u) * cone.xAxis[axis] + Math.sin(u) * cone.yAxis[axis]))
    })
    const seam = {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: seamPoles,
        knotVector: [0, ...Array.from({ length: 12 }, (_, index) => index / 11), 1],
        weights: null,
        domain: [0, 1]
    }
    // Eleven distinct spans of a polyline on one meridian, except for a pole raised off the cone inside
    // (1/44 - 1e-3, 1/44 + 1e-3). Of 23 stations none falls in that bump, so line fitting accepts the chord;
    // the second of 45 stations lies on its peak. The accepted chord therefore pins the station count.
    const bumpKnots = [0, 1 / 44 - 1e-3, 1 / 44, 1 / 44 + 1e-3, 0.2, 0.3, 0.45, 0.55, 0.7, 0.8, 0.9, 1]
    const radial = cone.xAxis.map((value, axis) => Math.cos(0.7) * value + Math.sin(0.7) * cone.yAxis[axis])
    const bump = {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: bumpKnots.map((knot, index) =>
            line.origin.map((value, axis) => value + 2.4 * knot * line.direction[axis] + (index === 2 ? 0.5 * radial[axis] : 0))
        ),
        knotVector: [0, ...bumpKnots, 1],
        weights: null,
        domain: [0, 1]
    }
    // One more span needs 24 stations, so the 45-station walk reaches the bump and rejects the chord.
    const bumpKnots12 = [...bumpKnots.slice(0, -1), 0.95, 1]
    const bump12 = {
        ...bump,
        controlPoints: bumpKnots12.map((knot, index) =>
            line.origin.map((value, axis) => value + 2.4 * knot * line.direction[axis] + (index === 2 ? 0.5 * radial[axis] : 0))
        ),
        knotVector: [0, ...bumpKnots12, 1]
    }
    const seeds = [[1.25, 0.5], null]
    return [
        { curve: bump, domain: [0, 1], settings: {} },
        { curve: bump12, domain: [0, 1], settings: {} },
        { curve: seam, domain: [0, 1], settings: {} },
        { curve: line, domain: [-0, 2.4], settings: {} },
        { curve: line, domain: [0.3, 1.9], settings: { lengthUnitScale: 1 / 25.4, repairPrecision: 1e-6 } },
        { curve: circle, domain: [0.1, 2.8], settings: { endpointProjectionSeeds: seeds } },
        { curve: circle, domain: [4.5, 7.9], settings: { modelPrecision: 1e-5 } },
        { curve: ellipse, domain: [0.4, 1.4], settings: { lengthUnitScale: 2 } },
        { curve: spline, domain: [0, 1], settings: {} },
        { curve: spline, domain: [0.15, 0.62], settings: { endpointProjectionSeeds: [null, [3, 1]] } },
        { curve: dense, domain: [0, 1], settings: {} },
        { curve: dense, domain: [0.05, 0.93], settings: { workingCurveDomain: [0.11, 0.87] } },
        { curve: line, domain: [1, 1], settings: {} }
    ]
}

test('cone parameter projection matches the destructuring reference bit for bit, including special points', () => {
    const random = createRandom(0x5eed)
    const cones = [
        createCone(0.3, [1, -2, 0.5], 2.5, 0.4),
        createCone(2.1, [-0, 0, -0], 0.75, 1.1),
        createCone(4, [3e5, -1e-7, 12], 9, 0.05)
    ]
    for (const cone of cones) {
        const points = [cone.origin.slice(), [...cone.origin.slice(0, 2), cone.origin[2] - 50], [-0, 0, -0], [Infinity, 0, 0], [NaN, 1, 2]]
        for (let index = 0; index < 400; index += 1) {
            points.push([random() * 20 - 10, random() * 20 - 10, random() * 20 - 10])
        }
        for (const point of points) {
            const actual = ConeEndpointPcurve.projectConeParameters(cone, point)
            const expected = referenceConeParameters(cone, point)
            assert.equal(actual.length, 2)
            assert.ok(Object.is(actual[0], expected[0]) && Object.is(actual[1], expected[1]), `${point} -> ${actual} vs ${expected}`)
        }
    }
})

test('cone endpoint chords keep the reference stations, knot spans and probes', () => {
    for (const cone of [createCone(0.9, [0.5, 1, -1], 3.2, 0.45), createCone(3.3, [0, 0, 0], 1.4, 0.8)]) {
        for (const { curve, domain, settings } of coneCases(cone)) {
            const actual = ConeEndpointPcurve.preparePcurve(curve, cone, settings, domain)
            const expected = referencePreparedConePcurve(curve, cone, settings, domain)
            assert.deepStrictEqual(actual, expected, `${curve.type} ${domain}`)
            assert.deepStrictEqual(ConeEndpointPcurve.buildOrderedPcurve(curve, cone, settings, domain), expected?.pcurve ?? null)
        }
    }
})

test('a cone chord rejects a non-iterable knot vector exactly as the knot set did', () => {
    const cone = createCone(0.2, [0, 0, 0], 1, 0.5)
    const line = { type: 'line', origin: [1, 0, 0], direction: [0, 0, 1], knotVector: 0 }
    assert.throws(() => ConeEndpointPcurve.preparePcurve(line, cone, {}, [0, 1]), TypeError)
    assert.throws(() => referencePreparedConePcurve(line, cone, {}, [0, 1]), TypeError)
    const unset = { ...line, knotVector: null }
    assert.deepStrictEqual(
        ConeEndpointPcurve.preparePcurve(unset, cone, {}, [0, 1]),
        referencePreparedConePcurve(unset, cone, {}, [0, 1])
    )
})

/** Fields of the reference edge gate read by a curve-on-surface split. */
const SPLIT_FIELDS = [
    'linearDeflection',
    'minimumCurveLength',
    'workingDeflectionSource',
    'workingLinearDeflection',
    'workingMinimumCurveLength',
    'workingMinimumCurveLengthSource'
]

test('the edge-gate split budget reads the same fields as the complete edge-gate settings', () => {
    const base = { linearDeflection: 0.1, minimumCurveLength: 0.01, lengthUnitScale: 1 / 25.4, averageBoundingBoxSize: 30 }
    const working = {
        workingDeflectionSource: 0.1,
        workingLinearDeflection: 2.54,
        workingMinimumCurveLength: 0.254,
        workingMinimumCurveLengthSource: 0.01
    }
    const inherited = Object.create(working)
    Object.assign(inherited, base, { occurrenceLinearDeflection: 0.2 })
    const hidden = { ...base, ...working, occurrenceLinearDeflection: 0.05 }
    Object.defineProperty(hidden, 'workingLinearDeflection', { value: 9, enumerable: false })
    const variants = [
        base,
        { ...base, ...working },
        { ...base, ...working, occurrenceLinearDeflection: 0.1 },
        { ...base, ...working, occurrenceLinearDeflection: 0.3, occurrenceMinimumCurveLength: -0 },
        { ...base, ...working, occurrenceLinearDeflection: 1e-12, occurrenceMinimumCurveLength: 0.004 },
        { ...base, ...working, occurrenceLinearDeflection: '0.25', shapeLinearDeflection: 0.5 },
        { ...base, ...working, occurrenceLinearDeflection: NaN, shapeLinearDeflection: 0.5, shapeMinimumCurveLength: 0.02 },
        { ...base, shapeLinearDeflection: 0.1, workingMinimumCurveLength: NaN, workingMinimumCurveLengthSource: 0.01 },
        { ...base, ...working, shapeLinearDeflection: Infinity },
        inherited,
        hidden
    ]
    for (const settings of variants) {
        const full = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const budget = EdgeSamplingSettings.resolveEdgeGateSplitBudget(settings)
        if (full === settings) {
            assert.equal(budget, settings)
        } else {
            assert.notEqual(budget, settings)
        }
        for (const key of SPLIT_FIELDS) {
            assert.ok(Object.is(budget[key], full[key]), `${key}: ${budget[key]} vs ${full[key]}`)
        }
        for (const scale of [1, 25.4, 1 / 25.4]) {
            assert.deepStrictEqual(
                TangentialDeflection.workingSplitSettings(budget, scale, 0.7),
                TangentialDeflection.workingSplitSettings(full, scale, 0.7)
            )
        }
    }
})

test('a two-value interval sorts in place exactly like the library comparator sort', () => {
    const pool = [0, -0, 1, -1, 2.5, NaN, Infinity, -Infinity, 5e-324, -5e-324, 1e308, undefined, '10', '9']
    for (const first of pool) {
        for (const last of pool) {
            const values = [first, last]
            const expected = [first, last].sort((a, b) => a - b)
            const result = sortedNumericRange(values)
            assert.equal(result, values)
            assert.equal(result.length, expected.length)
            for (let index = 0; index < expected.length; index += 1) {
                assert.ok(Object.is(result[index], expected[index]), `${first},${last}`)
            }
        }
    }
    // Other lengths and holes keep the library sort.
    for (const values of [[3, 1, 2], [4], [], [, 1], [2, , 1]]) {
        assert.deepStrictEqual(
            sortedNumericRange(values.slice()),
            values.slice().sort((a, b) => a - b)
        )
    }
    assert.throws(() => sortedNumericRange([2n, 1n]), TypeError)
    assert.throws(() => [2n, 1n].sort((a, b) => a - b), TypeError)
})

test('a two-value interval converts operands in the comparator order', () => {
    /**
     * Records each numeric conversion of a labelled operand.
     * @param {string[]} calls Shared conversion log.
     * @param {string} label Operand label.
     * @param {number} value Converted number.
     * @returns {{valueOf: () => number}} Operand with an observable conversion.
     */
    const operand = (calls, label, value) => ({
        valueOf() {
            calls.push(label)
            return value
        }
    })
    for (const [a, b] of [
        [2, 1],
        [1, 2],
        [1, 1]
    ]) {
        const actualCalls = []
        const expectedCalls = []
        const actual = [operand(actualCalls, 'first', a), operand(actualCalls, 'last', b)]
        const expected = [operand(expectedCalls, 'first', a), operand(expectedCalls, 'last', b)]
        sortedNumericRange(actual)
        expected.sort((x, y) => x - y)
        assert.deepStrictEqual(actualCalls, expectedCalls)
        assert.deepStrictEqual(
            actual.map((entry) => entry.valueOf()),
            expected.map((entry) => entry.valueOf())
        )
    }
})

test('a torus line pcurve evaluates both axes exactly as the per-axis map did', () => {
    const random = createRandom(0x7041)
    const values = [0, -0, 1, -1, 0.5, Math.PI, -Math.PI * 2, 1e-300, 5e-324, 1e300, Infinity, -Infinity, NaN]
    for (let index = 0; index < 300; index += 1) {
        values.push((random() - 0.5) * 10 ** Math.floor(random() * 12 - 6))
    }
    for (let index = 0; index < 2000; index += 1) {
        /**
         * Draws one value from the special and random pool.
         * @returns {number} Pool value.
         */
        const pick = () => values[Math.floor(random() * values.length)]
        // Projected straight curves may carry a third padding coordinate, including a NaN one.
        const pcurve = { type: 'line', origin: [pick(), pick(), random() < 0.5 ? 0 : NaN], direction: [pick(), pick(), 0] }
        const parameter = pick()
        const actual = CircularTorusPcurve.evaluate(pcurve, parameter)
        const expected = [0, 1].map((axis) => pcurve.origin[axis] + parameter * pcurve.direction[axis])
        assert.equal(actual.length, 2)
        assert.ok(Object.is(actual[0], expected[0]) && Object.is(actual[1], expected[1]), `${JSON.stringify(pcurve)} @ ${parameter}`)
    }
    // Missing coordinates read as undefined on both paths.
    const short = { type: 'line', origin: [1], direction: [2] }
    assert.deepStrictEqual(CircularTorusPcurve.evaluate(short, 3), [7, NaN])
})

test('a torus line pcurve reads its coefficients in the per-axis map order', () => {
    /**
     * Wraps coefficient arrays so every property read is logged.
     * @param {string[]} log Shared read log.
     * @returns {{type: string, origin: number[], direction: number[]}} Logged pcurve.
     */
    const loggedPcurve = (log) => {
        /**
         * Logs each property read of one coefficient array.
         * @param {string} name Coefficient label.
         * @param {number[]} values Coefficients.
         * @returns {number[]} Logging proxy of the coefficients.
         */
        const wrap = (name, values) => new Proxy(values, { get: (target, key) => (log.push(`${name}[${String(key)}]`), target[key]) })
        const origin = wrap('origin', [0.25, -1.5])
        const direction = wrap('direction', [2, 0.125])
        return {
            type: 'line',
            get origin() {
                log.push('origin')
                return origin
            },
            get direction() {
                log.push('direction')
                return direction
            }
        }
    }
    const actualLog = []
    const expectedLog = []
    const actual = CircularTorusPcurve.evaluate(loggedPcurve(actualLog), 0.75)
    const pcurve = loggedPcurve(expectedLog)
    expectedLog.length = 0
    const expected = [0, 1].map((axis) => pcurve.origin[axis] + 0.75 * pcurve.direction[axis])
    // evaluate() first tests controlPoints, which reads neither coefficient array.
    assert.deepStrictEqual(actualLog, expectedLog)
    assert.deepStrictEqual(actual, expected)
})

test('optimized torus line pcurve evaluations keep packed UV storage', (context) => {
    let isHoley = null
    try {
        isHoley = createStorageCheck('holey')
    } catch {
        context.skip('V8 storage inspection is unavailable')
        return
    }
    const pcurve = { type: 'line', origin: [0.5, 1.25, 0], direction: [0.75, -0.5, 0] }
    let holey = 0
    for (let index = 0; index < 100000; index += 1) {
        if (isHoley(CircularTorusPcurve.evaluate(pcurve, index * 1e-3))) {
            holey += 1
        }
    }
    // The polygon classifiers box every coordinate loaded from holey double storage.
    assert.equal(holey, 0)
})
