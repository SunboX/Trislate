import assert from 'node:assert/strict'
import test from 'node:test'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { createPrivateProjectionDerivatives } from '../../../src/brep/surfaces/bspline/curves/private-projection-derivatives.mjs'
import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'

/**
 * Builds a synthetic curve with one interior knot of the requested multiplicity.
 * @param {number} degree B-spline degree.
 * @param {number} multiplicity Multiplicity of the interior knot.
 * @param {boolean} rational Whether to assign nonuniform weights.
 * @returns {object} Polynomial or rational curve in working coordinates.
 */
function makeCurve(degree, multiplicity, rational) {
    const knots = [0, 0.43, 1]
    const multiplicities = [degree + 1, multiplicity, degree + 1]
    const knotVector = knots.flatMap((value, index) => Array(multiplicities[index]).fill(value))
    const count = knotVector.length - degree - 1
    return {
        type: 'bspline_curve',
        degree,
        domain: [0, 1],
        knots,
        multiplicities,
        knotVector,
        controlPoints: Array.from({ length: count }, (_, i) => [0.13 * i, 0.21 * ((i * i) % 7), 0.09 * i - 0.02 * i * i]),
        weights: rational ? Array.from({ length: count }, (_, i) => 1 + (i % 3) * 0.15) : null
    }
}

/**
 * Runs a check while a synthetic STEP descriptor owns the private input lifetime.
 * @param {(input: object) => void} check Receives the active private input and returns before the scope ends.
 * @returns {void}
 */
function withPrivateInput(check) {
    StepGeometryScope.withScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            const entity = { linkedArgs: retainLinkedStepArguments([]) }
            const owner = StepGeometryScope.resolveDescriptor('curve', entity, () => makeCurve(1, 1, false))
            const input = StepMeshingScope.capturePrivateStepGeometryInput(owner)
            assert.equal(StepMeshingScope.isPrivateStepGeometryInputActive(input, true), true)
            check(input)
        })
    )
}

/**
 * Hides the packed reader of an adaptor so every read takes the owning array path.
 * @param {import('../../../src/brep/surfaces/bspline/curves/types.mjs').ProjectionDerivativeAdaptor} adaptor Private adaptor.
 * @returns {import('../../../src/brep/surfaces/bspline/curves/types.mjs').ProjectionDerivativeAdaptor} Adaptor without packed reads.
 */
function withoutPackedReads(adaptor) {
    return {
        sharesPolynomialDerivatives: (parameter) => adaptor.sharesPolynomialDerivatives(parameter),
        readInto: () => false,
        read: (parameter, order) => adaptor.read(parameter, order)
    }
}

const PARAMETERS = [0.02, 0.2, 0.43 - 1e-12, 0.43, 0.43 + 1e-12, 0.61, 0.97, 0.2, 0.43, 0.999999]

test('packed first and second derivatives match the array-based results and advance the same span history', () => {
    withPrivateInput((input) => {
        const out = new Float64Array(9)
        for (const degree of [1, 2, 3, 5]) {
            for (const multiplicity of new Set([1, degree])) {
                for (const rational of [false, true]) {
                    const curve = makeCurve(degree, multiplicity, rational)
                    for (const bounds of [
                        [-0.00001, 1.00001],
                        [0.1, 0.9]
                    ]) {
                        for (const shared of [true, false]) {
                            const packedHistory = shared ? { span: null } : null
                            const owningHistory = shared ? { span: null } : null
                            const packed = createPrivateProjectionDerivatives(curve, bounds, packedHistory, input)
                            const owning = createPrivateProjectionDerivatives(curve, bounds, owningHistory, input)
                            for (const order of [1, 2]) {
                                for (const parameter of [...PARAMETERS, bounds[0], bounds[1]]) {
                                    const written = packed.readInto(parameter, order, out)
                                    const expected = owning.read(parameter, order)
                                    if (!(parameter > bounds[0] && parameter < bounds[1])) {
                                        assert.equal(written, false, 'trim limits stay on LocalD*')
                                        packed.read(parameter, order)
                                        continue
                                    }
                                    assert.equal(written, true)
                                    for (let row = 0; row <= order; row += 1) {
                                        for (let axis = 0; axis < 3; axis += 1) {
                                            assert.ok(
                                                Object.is(out[3 * row + axis], expected[row][axis]),
                                                `degree ${degree} m ${multiplicity} rational ${rational} order ${order} t ${parameter}`
                                            )
                                        }
                                    }
                                    assert.equal(packedHistory?.span, owningHistory?.span)
                                }
                            }
                        }
                    }
                }
            }
        }
    })
})

test('packed reads decline once the private input lifetime has ended', () => {
    let adaptor = null
    withPrivateInput((input) => {
        adaptor = createPrivateProjectionDerivatives(makeCurve(3, 1, true), [0, 1], { span: null }, input)
        assert.equal(adaptor.readInto(0.3, 2, new Float64Array(9)), true)
    })
    assert.equal(adaptor.readInto(0.3, 2, new Float64Array(9)), false)
})

test('local curve projection roots are identical with packed and owning derivative reads', () => {
    let solved = 0
    withPrivateInput((input) => {
        for (const degree of [2, 3, 5]) {
            for (const rational of [false, true]) {
                const curve = makeCurve(degree, 1, rational)
                const bounds = [-0.00001, 1.00001]
                for (const [seed, point] of [
                    [0.25, [0.3, 0.4, 0.05]],
                    [0.5, [0.55, 1.1, -0.2]],
                    [0.8, [0.9, 0.3, 0.12]],
                    [0.43, [0.6, 0.6, 0.0]]
                ]) {
                    const packedHistory = { span: null }
                    const owningHistory = { span: null }
                    const packed = createPrivateProjectionDerivatives(curve, bounds, packedHistory, input)
                    const owning = withoutPackedReads(createPrivateProjectionDerivatives(curve, bounds, owningHistory, input))
                    const expected = BsplineCurveProjection.solveGeometricCurveLocalRoot(
                        curve,
                        point,
                        seed,
                        bounds,
                        1e-7,
                        bounds,
                        owningHistory,
                        owning
                    )
                    const actual = BsplineCurveProjection.solveGeometricCurveLocalRoot(
                        curve,
                        point,
                        seed,
                        bounds,
                        1e-7,
                        bounds,
                        packedHistory,
                        packed
                    )
                    assert.deepStrictEqual(actual, expected)
                    assert.equal(packedHistory.span, owningHistory.span)
                    if (expected !== null) {
                        assert.ok(Number.isFinite(expected.parameter))
                        solved += 1
                    }
                }
            }
        }
    })
    assert.ok(solved >= 12, 'most seeds converge using the packed residual and derivative evaluation')
})
