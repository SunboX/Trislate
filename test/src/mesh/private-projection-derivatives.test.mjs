import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { createPrivateProjectionDerivatives } from '../../../src/brep/surfaces/bspline/curves/private-projection-derivatives.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceBuild = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {},
    printErr: () => {}
})

/**
 * Supplies the private input lifetime of a newly linked STEP document to a synchronous check.
 * @param {(token:object) => void} check Runs with the importer-owned input active and returns before disposal.
 * @returns {void}
 */
function withPrivateCurve(check) {
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));
        #2=CARTESIAN_POINT('',(1.,2.,3.));
        #3=B_SPLINE_CURVE_WITH_KNOTS('',1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);
        ENDSEC;END-ISO-10303-21;`
    StepGeometryScope.withScope(() => {
        const curve = AnalyticGeometry.describeCurve(StepEntityLinker.link(parseStep(source)).entities.get(3))
        StepMeshingScope.withPrivateStepMeshingInputs(() => check(StepMeshingScope.capturePrivateStepGeometryInput(curve)))
    })
}

/**
 * Builds poles and a flat knot vector for independent WebAssembly and JavaScript adaptors.
 * @param {number} degree B-spline degree.
 * @param {number} multiplicity Multiplicity of the interior knot.
 * @param {boolean} rational Whether to assign nonuniform weights.
 * @returns {object} Synthetic polynomial or rational curve in working coordinates.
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
        controlPoints: Array.from({ length: count }, (_, i) => [0.13 * i, 0.21 * ((i * i) % 7), 0.09 * i]),
        weights: rational ? Array.from({ length: count }, (_, i) => 1 + (i % 3) * 0.15) : null
    }
}

test('private projection derivatives retain trim arithmetic and span history in both root searches', async () => {
    const geometryApi = await referenceBuild
    withPrivateCurve((token) => {
        for (const degree of [1, 2, 3, 5]) {
            for (const multiplicity of new Set([1, degree])) {
                for (const rational of [false, true]) {
                    const curve = makeCurve(degree, multiplicity, rational)
                    for (const bounds of [[-0.00001, 1.00001], [-0, 0.43], [0.43, 0.9]]) {
                        const parameters = [bounds[0], (bounds[0] + bounds[1]) * 0.5, bounds[1], bounds[0], bounds[1]]
                        const reference = geometryApi.TraceBSplineCurveProjection({
                            curve: { ...curve, domain: bounds },
                            point: curve.controlPoints[0],
                            precision: 0,
                            parameters
                        })
                        assert.equal(reference.success, true)
                        for (const history of [null, { span: null }]) {
                            const evaluate = createPrivateProjectionDerivatives(curve, bounds, history, token)
                            for (const sample of reference.evaluations) {
                                const shared = evaluate.sharesPolynomialDerivatives(sample.parameter)
                                assert.equal(shared, !rational && sample.parameter > bounds[0] && sample.parameter < bounds[1])
                                if (shared) {
                                    assert.deepStrictEqual([sample.adaptorD1Point, sample.adaptorD1Only], [sample.adaptorPoint, sample.adaptorD1])
                                }
                                assert.deepStrictEqual(evaluate.read(sample.parameter, 1), [sample.adaptorD1Point, sample.adaptorD1Only])
                                assert.deepStrictEqual(evaluate.read(sample.parameter, 2), [sample.adaptorPoint, sample.adaptorD1, sample.adaptorD2])
                            }
                        }
                    }
                }
            }
        }
    })
})

test('external, periodic and traced curves use ordinary first and second derivative evaluation', () => {
    const curve = makeCurve(3, 2, true)
    const unexpected = {
        /** @returns {never} Fails if the ordinary path is inspected while checking private ownership. */
        get controlPoints() {
            throw Error('Unowned curve inspected')
        }
    }
    assert.equal(createPrivateProjectionDerivatives(unexpected, [0, 1], null, null), null)
    withPrivateCurve((token) => {
        assert.equal(createPrivateProjectionDerivatives({ ...curve, periodic: true }, curve.domain, null, token), null)
        const evaluator = createPrivateProjectionDerivatives(curve, curve.domain, null, token)
        const reference = evaluator.read(0, 2)
        reference[0][0] = 999
        assert.notEqual(evaluator.read(0, 2)[0][0], 999)
        StepMeshingScope.exposeGeometry()
        assert.equal(createPrivateProjectionDerivatives(unexpected, [0, 1], null, token), null)
        curve.controlPoints = curve.controlPoints.map((point) => point.map((v) => v + 19))
        assert.deepStrictEqual(evaluator.read(0, 2), BsplineCurve.evaluateDerivatives(curve, 0, 2, { adaptorBounds: curve.domain, clampParameter: false }))
    })
})
