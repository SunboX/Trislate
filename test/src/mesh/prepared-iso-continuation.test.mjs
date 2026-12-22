import assert from 'node:assert/strict'
import test from 'node:test'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'
import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { GeometryMath } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/**
 * Builds a cubic-by-quadratic patch with one interior U knot and a curved height field.
 * @param {boolean} rational Whether to assign nonuniform weights.
 * @returns {object} B-spline surface descriptor in working coordinates.
 */
function makeSurface(rational) {
    const controlPoints = []
    for (let u = 0; u < 5; u += 1) {
        const row = []
        for (let v = 0; v < 4; v += 1) {
            row.push([u * 1.1 + 0.05 * v, v * 0.9 - 0.03 * u, 0.2 * Math.sin(u + 0.7 * v) + 0.05 * u * v])
        }
        controlPoints.push(row)
    }
    return {
        type: 'bspline_surface',
        uDegree: 3,
        vDegree: 2,
        uKnots: [0, 0.4, 1],
        vKnots: [0, 0.55, 1],
        uMultiplicities: [4, 1, 4],
        vMultiplicities: [3, 1, 3],
        uKnotVector: [0, 0, 0, 0, 0.4, 1, 1, 1, 1],
        vKnotVector: [0, 0, 0, 0.55, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints,
        weights: rational ? controlPoints.map((row, u) => row.map((_, v) => 1 + 0.1 * ((u + 2 * v) % 3))) : null
    }
}

/**
 * Repeats the seeded projection onto an isocurve before preparing its coefficients.
 * The extended local root search uses ordinary derivative evaluation and a fresh span state.
 * @param {object} surface Support surface.
 * @param {number[]} point Projection target.
 * @param {0|1} fixedAxis Fixed iso axis.
 * @param {number} fixedValue Fixed iso parameter.
 * @param {number} seed Variable-axis seed.
 * @returns {{uv: number[], distance: number}|null} Reference continuation result, or null when the local root fails.
 */
function referenceContinuation(surface, point, fixedAxis, fixedValue, seed) {
    const iso = BsplineIsoProjection.resolveIsoCurvePoles(surface, fixedAxis, fixedValue)
    const domain = fixedAxis === 0 ? surface.vDomain : surface.uDomain
    const curve = {
        type: 'bspline_curve',
        degree: iso.degree,
        controlPoints: iso.poles,
        knotVector: iso.knotVector,
        weights: iso.weights,
        periodic: iso.periodic,
        domain
    }
    const extension = Math.min(
        BsplineCurveProjection.resolveCurveParameterResolution(curve, 1e-7),
        Math.abs(domain[1] - domain[0]) * 0.1
    )
    const bounds = [domain[0] - extension, domain[1] + extension]
    const projection = BsplineCurveProjection.solveGeometricCurveLocalRoot(curve, point, seed, bounds, 1e-7, bounds)
    if (!projection) {
        return null
    }
    return {
        uv: fixedAxis === 0 ? [fixedValue, projection.parameter] : [projection.parameter, fixedValue],
        distance: GeometryMath.pointDistanceSquared(point, projection.point)
    }
}

/**
 * Lists off-surface targets near one iso, with the continuation seed that a walk would carry.
 * @param {object} surface Support surface.
 * @param {0|1} fixedAxis Fixed iso axis.
 * @param {number} fixedValue Fixed iso parameter.
 * @returns {{point: number[], seed: number}[]} Ordered continuation probes.
 */
function probes(surface, fixedAxis, fixedValue) {
    const result = []
    for (const variable of [0.13, 0.31, 0.55, 0.72, 0.9]) {
        const uv = fixedAxis === 0 ? [fixedValue, variable] : [variable, fixedValue]
        const point = BsplineSurface.evaluatePoint(surface, uv, { clampUv: false })
        result.push({ point: [point[0] + 0.004, point[1] - 0.003, point[2] + 0.01], seed: variable - 0.02 })
    }
    return result
}

/**
 * Projects every probe onto every tested iso, optionally with the caller-prepared iso record.
 * @param {object} surface Support surface.
 * @param {boolean} prepared Whether to pass `preparedIso`.
 * @returns {{uv: number[], distance: number}[]} Ordered continuation results.
 */
function projectAll(surface, prepared) {
    const results = []
    for (const fixedAxis of [0, 1]) {
        for (const fixedValue of [0, 0.4, 0.55, 1]) {
            const preparedIso = prepared ? BsplineIsoProjection.resolveIsoCurvePoles(surface, fixedAxis, fixedValue) : null
            for (const { point, seed } of probes(surface, fixedAxis, fixedValue)) {
                results.push(
                    BsplineIsoProjection.projectPointToIsoLine(surface, point, fixedAxis, fixedValue, {
                        precision: 1e-7,
                        extendBounds: false,
                        seedVariable: seed,
                        ...(preparedIso ? { preparedIso } : {})
                    })
                )
            }
        }
    }
    return results
}

/**
 * Computes the reference result of every probe in the order of {@link projectAll}.
 * @param {object} surface Support surface.
 * @returns {({uv: number[], distance: number}|null)[]} Reference continuation results.
 */
function referenceAll(surface) {
    const results = []
    for (const fixedAxis of [0, 1]) {
        for (const fixedValue of [0, 0.4, 0.55, 1]) {
            for (const { point, seed } of probes(surface, fixedAxis, fixedValue)) {
                results.push(referenceContinuation(surface, point, fixedAxis, fixedValue, seed))
            }
        }
    }
    return results
}

for (const rational of [false, true]) {
    test(`prepared iso continuations replay seeded curve projection exactly, rational=${rational}`, () => {
        const plain = makeSurface(rational)
        const expected = referenceAll(plain)
        assert.ok(expected.every(Boolean), 'every probe converges in the local root')
        assert.deepStrictEqual(projectAll(plain, false), expected)
        assert.deepStrictEqual(projectAll(plain, true), expected)
        assert.deepStrictEqual(
            withBsplineSurfaceEvaluationContext(plain, () => projectAll(plain, true)),
            expected
        )

        StepGeometryScope.withScope(() =>
            StepMeshingScope.withPrivateStepMeshingInputs(() => {
                const entity = { linkedArgs: retainLinkedStepArguments([]) }
                const owned = StepGeometryScope.resolveDescriptor('surface', entity, () => makeSurface(rational))
                assert.equal(
                    StepMeshingScope.isPrivateStepGeometryInputActive(StepMeshingScope.capturePrivateStepGeometryInput(owned), true),
                    true
                )
                // The private adaptor reads packed derivatives and retains the iso's seeded curve projection interval.
                assert.deepStrictEqual(projectAll(owned, false), expected)
                assert.deepStrictEqual(projectAll(owned, true), expected)
                assert.deepStrictEqual(projectAll(owned, true), expected)
                assert.deepStrictEqual(
                    withBsplineSurfaceEvaluationContext(owned, () => projectAll(owned, true)),
                    expected
                )
            })
        )
    })
}

test('a prepared iso record is never edited and yields independent results', () => {
    const surface = makeSurface(true)
    const iso = BsplineIsoProjection.resolveIsoCurvePoles(surface, 1, 0.55)
    const snapshot = structuredClone(iso)
    const [{ point, seed }] = probes(surface, 1, 0.55)
    const options = { precision: 1e-7, extendBounds: false, seedVariable: seed, preparedIso: iso }
    const first = BsplineIsoProjection.projectPointToIsoLine(surface, point, 1, 0.55, options)
    first.uv[0] = 42
    const second = BsplineIsoProjection.projectPointToIsoLine(surface, point, 1, 0.55, options)
    assert.notEqual(second.uv[0], 42)
    assert.deepStrictEqual(iso, snapshot)
})
