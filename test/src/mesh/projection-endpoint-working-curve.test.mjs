import test from 'node:test'
import assert from 'node:assert/strict'

import { evaluateProjectionCurveEndpoints } from '../../../src/mesh/sampler/bspline/rails/projection-curve-endpoints.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

/**
 * Builds a deterministic pseudo-random generator.
 * @param {number} seed Initial 32-bit state.
 * @returns {() => number} Generator of values in [0, 1).
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

/**
 * Builds a clamped B-spline curve descriptor with uneven interior knots and signed zeros.
 * @param {number} seed Generator seed.
 * @param {number} degree Curve degree.
 * @param {boolean} rational Whether to attach weights.
 * @returns {object} New B-spline descriptor.
 */
function buildBspline(seed, degree, rational) {
    const random = createRandom(seed)
    const poleCount = degree + 4
    const controlPoints = Array.from({ length: poleCount }, (_, index) =>
        index === 0 ? [-0, 0, -0] : [random() * 20 - 10, random() * 20 - 10, random() * 20 - 10]
    )
    const knotVector = Array.from({ length: degree + 1 }, () => 0)
    let knot = 0
    for (let index = 0; index < poleCount - degree - 1; index += 1) {
        knot += 0.1 + random()
        knotVector.push(knot)
    }
    knot += 0.1 + random()
    knotVector.push(...Array.from({ length: degree + 1 }, () => knot))
    return {
        type: 'bspline_curve',
        degree,
        controlPoints,
        knotVector,
        weights: rational ? controlPoints.map(() => 0.5 + random()) : null,
        domain: [0, knot]
    }
}

/**
 * Converts a descriptor through the trusted STEP descriptor boundary, so the active scope owns it.
 * @param {() => object} build Descriptor factory.
 * @returns {object} Operation-owned descriptor.
 */
function ownedCurve(build) {
    return StepGeometryScope.resolveDescriptor('curve', { linkedArgs: retainLinkedStepArguments([]) }, build)
}

/**
 * Asserts identical binary64 components, distinguishing signed zeros and NaN.
 * @param {number[]|undefined} actual Evaluated endpoint.
 * @param {number[]|undefined} expected Reference endpoint.
 * @param {string} label Case description.
 * @returns {void}
 */
function assertSamePoint(actual, expected, label) {
    if (expected === undefined) {
        assert.equal(actual, undefined, label)
        return
    }
    assert.equal(actual.length, expected.length, label)
    for (let index = 0; index < expected.length; index += 1) {
        assert.ok(Object.is(actual[index], expected[index]), `${label}[${index}]: ${actual[index]} !== ${expected[index]}`)
    }
}

const CURVES = [
    () => buildBspline(1, 3, false),
    () => buildBspline(2, 2, true),
    () => buildBspline(3, 1, false),
    () => ({ type: 'line', origin: [0.1, -0, 3.3], direction: [0.6, 0, 0.8] }),
    () => ({ type: 'circle', origin: [1.5, -2.25, 0.125], xAxis: [1, 0, 0], yAxis: [0, 0.6, 0.8], radius: 2.7 })
]
const SCALES = [25.4, 0.001, 1 / 3, 1, 1000]
const DOMAINS = [[0.25, 1.75], [1.75, 0.25], [-0, 0.5], [0.5], []]

test('owned curves share one working copy per scale with points identical to fresh copies', () => {
    for (const [curveIndex, build] of CURVES.entries()) {
        // Outside any scope every call rebuilds its working copy: this is the reference.
        const reference = new Map()
        const foreign = build()
        for (const scale of SCALES) {
            for (const [domainIndex, domain] of DOMAINS.entries()) {
                reference.set(`${scale}|${domainIndex}`, evaluateProjectionCurveEndpoints(foreign, domain, scale))
                reference.set(`${scale}|${domainIndex}|w`, evaluateProjectionCurveEndpoints(foreign, domain, scale, true))
            }
        }
        StepGeometryScope.withScope(() => {
            const owned = ownedCurve(build)
            assert.notEqual(StepGeometryScope.descriptorOwner(owned), null)
            const snapshot = JSON.stringify(owned)
            // Repeat in two passes and interleave the scales so a shared copy must serve later calls.
            for (let pass = 0; pass < 2; pass += 1) {
                for (const scale of SCALES) {
                    for (const [domainIndex, domain] of DOMAINS.entries()) {
                        for (const working of [false, true]) {
                            const label = `curve ${curveIndex}, scale ${scale}, domain ${domainIndex}, working ${working}, pass ${pass}`
                            const actual = evaluateProjectionCurveEndpoints(owned, domain, scale, working)
                            const expected = reference.get(`${scale}|${domainIndex}${working ? '|w' : ''}`)
                            assertSamePoint(actual.first, expected.first, `${label} first`)
                            assertSamePoint(actual.last, expected.last, `${label} last`)
                            const again = evaluateProjectionCurveEndpoints(owned, domain, scale, working)
                            if (actual.first !== undefined) {
                                // Each call still returns newly owned points.
                                assert.notEqual(again.first, actual.first, label)
                            }
                        }
                    }
                }
            }
            assert.equal(JSON.stringify(owned), snapshot)
            assert.equal(Object.isFrozen(owned), false)
        })
    }
})

test('foreign curves inside a scope are still rebuilt from their current values', () => {
    StepGeometryScope.withScope(() => {
        const foreign = buildBspline(4, 3, false)
        const before = evaluateProjectionCurveEndpoints(foreign, [0.3, 0.9], 25.4)
        foreign.controlPoints = foreign.controlPoints.map((point) => point.map((value) => value + 1))
        const after = evaluateProjectionCurveEndpoints(foreign, [0.3, 0.9], 25.4)
        assert.notDeepEqual(after.first, before.first)
        const expected = evaluateProjectionCurveEndpoints(
            { ...foreign, controlPoints: foreign.controlPoints.map((point) => point.slice()) },
            [0.3, 0.9],
            25.4
        )
        assertSamePoint(after.first, expected.first, 'first')
        assertSamePoint(after.last, expected.last, 'last')
    })
})
