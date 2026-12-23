import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { RailCurveDerivatives } from '../../../src/mesh/sampler/bspline/rails/curve-derivative-state.mjs'
import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

/** Parametric tolerance of the walk when the caller names none. */
const PARAMETER_TOLERANCE = 1e-9

/** Trial steps allowed for one walk. The cases below need fewer than 4,000, and a walk without end fails here instead of hanging. */
const STEP_LIMIT = 20_000

/** Curve evaluations allowed for one import, for the same reason. The imports below need fewer than 400. */
const EVALUATION_LIMIT = 20_000

/**
 * Describes a cubic spline along a circular arc around the origin.
 * @param {number} radius Distance of the control points from the origin.
 * @param {number} sweep Swept angle in radians. A full turn closes the curve.
 * @returns {object} B-spline descriptor with twelve pieces over the unit parameter interval.
 */
function describeArc(radius, sweep) {
    const pieces = 12
    const controlPoints = Array.from({ length: pieces + 3 }, (unused, index) => {
        const angle = (sweep * index) / (pieces + 2)
        return [radius * Math.cos(angle), radius * Math.sin(angle), 0]
    })
    if (sweep === 2 * Math.PI) {
        controlPoints[pieces + 2] = controlPoints[0].slice()
    }
    const innerKnots = Array.from({ length: pieces - 1 }, (unused, index) => (index + 1) / pieces)
    return { type: 'bspline_curve', degree: 3, controlPoints, knotVector: [0, 0, 0, 0, ...innerKnots, 1, 1, 1, 1], domain: [0, 1] }
}

/**
 * Lists the control points of a short cubic curve with one point far above the others, as in a damaged file.
 * @param {number} height Z coordinate of the third control point.
 * @returns {number[][]} Four control points.
 */
function damagedControlPoints(height) {
    return [
        [0, 0, 0],
        [2, 0, 0],
        [4, 0, height],
        [6, 0, 0]
    ]
}

/**
 * Describes a zigzag line as a spline of degree one, which has a kink at every inner knot.
 * @param {number} size Width and height of one segment.
 * @param {number[]} knots Ascending parameters of the corners.
 * @returns {object} B-spline descriptor over the range of the knots.
 */
function describeZigzag(size, knots) {
    const [first, last] = [knots[0], knots[knots.length - 1]]
    return {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: knots.map((unused, index) => [index * size, (index % 2) * size, 0]),
        knotVector: [first, ...knots, last],
        domain: [first, last]
    }
}

/**
 * Walks one whole curve in working units with a limited number of trial steps.
 * @param {object} curve B-spline descriptor.
 * @param {object} settings Deflections of the walk.
 * @returns {{parameters: number[], steps: object[]}} Resulting parameters and the reported trial steps.
 */
function walk(curve, settings) {
    const steps = []
    const [first, last] = curve.domain
    const parameters = TangentialDeflection.resolveBsplineParameters(
        curve,
        first,
        last,
        { lengthUnitScale: 1, angularDeflection: 0.3, ...settings },
        {
            onWalkStep: (step) => {
                steps.push(step)
                assert.ok(steps.length <= STEP_LIMIT, 'the walk does not end')
            }
        }
    )
    return { parameters, steps }
}

/**
 * Checks that parameters are finite, strictly ascending and cover the whole curve.
 * @param {number[]} parameters Parameters returned by a walk.
 * @param {string} message Description of the walked curve.
 * @returns {void}
 */
function assertCoversUnitInterval(parameters, message) {
    assert.ok(parameters.every(Number.isFinite), message)
    assert.deepEqual([parameters[0], parameters[parameters.length - 1]], [0, 1], message)
    for (let index = 1; index < parameters.length; index += 1) {
        assert.ok(parameters[index] > parameters[index - 1], message)
    }
}

/**
 * Imports STEP bytes and checks that a limited number of curve evaluations is enough.
 * @param {Uint8Array} bytes STEP file.
 * @param {object|null} params Import parameters.
 * @returns {Promise<object>} Import result.
 */
async function readWithLimit(bytes, params) {
    const original = BsplineCurve.evaluateAdaptorPoint
    let evaluations = 0
    BsplineCurve.evaluateAdaptorPoint = (...args) => {
        evaluations += 1
        if (evaluations > EVALUATION_LIMIT) {
            throw new Error('evaluation limit')
        }
        return original.apply(BsplineCurve, args)
    }
    try {
        const result = await ReadFile('step', bytes, params)
        // The importer turns the exception into a failed result, so the count decides.
        assert.ok(evaluations <= EVALUATION_LIMIT, 'the import does not end')
        return result
    } finally {
        BsplineCurve.evaluateAdaptorPoint = original
    }
}

test('a walk ends when the squared lengths of its chords overflow', () => {
    for (const sweep of [1.5 * Math.PI, 2 * Math.PI]) {
        for (const radius of [1e155, 1e160, 1e200, 1e300]) {
            for (const linearDeflection of [0.5, radius * 1e-3]) {
                const { parameters } = walk(describeArc(radius, sweep), { linearDeflection })
                assertCoversUnitInterval(parameters, `radius ${radius}, sweep ${sweep}, deflection ${linearDeflection}`)
                assert.ok(parameters.length > 12)
            }
        }
    }
})

test('a walk ends when the deflection is smaller than the rounding error of the points', () => {
    for (const radius of [1e20, 1e40, 1e70]) {
        const { parameters } = walk(describeArc(radius, 1.5 * Math.PI), { linearDeflection: 0.5 })
        assertCoversUnitInterval(parameters, `radius ${radius}`)
        // The walk stops in the first piece. The ends of all other pieces are kept.
        for (let piece = 1; piece < 12; piece += 1) {
            assert.ok(parameters.some((parameter) => Math.abs(parameter - piece / 12) < PARAMETER_TOLERANCE))
        }
    }
})

test('an undefined curvature step keeps the previous step of the walk', () => {
    const curve = {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: damagedControlPoints(1e200),
        knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        domain: [0, 1]
    }
    // The curvature at the start overflows. Its quotient with an infinite deflection has no value.
    const estimate = RailCurveDerivatives.estimateLinearExtrusionCurveStep(curve, 0, Infinity, Infinity)
    assert.deepEqual([estimate.notDone, estimate.step], [true, 0])
    assertCoversUnitInterval(walk(curve, { linearDeflection: Infinity }).parameters, 'infinite deflection')
    // A finite deflection still gives the shortest step.
    assert.equal(RailCurveDerivatives.estimateLinearExtrusionCurveStep(curve, 0, 0.5, 0.1).notDone, false)
})

test('a walk still approaches a kink with steps below the parameter tolerance', () => {
    for (const knots of [
        [0, 0.2, 0.4, 0.6, 0.8, 1],
        [-1, -0.5, 0, 0.5, 1]
    ]) {
        const { parameters, steps } = walk(describeZigzag(1e12, knots), { linearDeflection: 1e-3, minimumCurveLength: 1e-7 })
        const reached = steps.filter((step) => step.reason.startsWith('accept')).map((step) => step.candidateParameter)
        const shortSteps = reached.filter((parameter, index) => index > 0 && parameter - reached[index - 1] < PARAMETER_TOLERANCE)
        // Without several short steps in front of each kink the curve would not exercise the limit.
        assert.ok(shortSteps.length > 5 * (knots.length - 2))
        // Only a walk that was not cut short reports its arrival at the last parameter.
        assert.equal(steps[steps.length - 1].reason, 'finish')
        for (const kink of knots.slice(1, -1)) {
            assert.ok(parameters.some((parameter) => Math.abs(parameter - kink) < PARAMETER_TOLERANCE))
        }
    }
})

test('an edge with an enormous control point ends in a finite mesh or an explicit error', async () => {
    const points = [
        [-2, -2, 0],
        [8, -2, 0],
        [8, 3, 0],
        [-2, 3, 0],
        [0, 0, 0],
        [6, 0, 0]
    ]
    const outerWire = [0, 1, 2, 3]
    const openInnerWire = [4, 5]
    for (const height of [1e160, 1e200, 1e300, 1e308]) {
        const { bytes } = createPlanarWireFixture(points, [outerWire, openInnerWire], {
            openLoops: [1],
            edgeCurves: {
                4: { type: 'bspline', poles: damagedControlPoints(height) }
            }
        })
        for (const params of [
            null,
            // Steps far below the parameter tolerance in the walk of the shared edge.
            { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.5, angularDeflection: 0.3 },
            // An infinite deflection from the overflowed bounding box and an infinite curvature.
            { linearUnit: 'inch', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 }
        ]) {
            const result = await readWithLimit(bytes, params)
            const message = `height ${height}, ${JSON.stringify(params)}: ${result.error}`
            if (result.success) {
                assert.ok(result.meshes.length > 0, message)
                for (const { attributes, index } of result.meshes) {
                    assert.ok(index.array.length > 0, message)
                    assert.ok([...attributes.position.array, ...attributes.normal.array].every(Number.isFinite), message)
                }
            } else {
                assert.match(result.error, /non-finite position or normal/, message)
            }
        }
    }
})
