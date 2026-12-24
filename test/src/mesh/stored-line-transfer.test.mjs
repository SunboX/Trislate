import assert from 'node:assert/strict'
import test from 'node:test'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { buildStoredPcurveEvaluation } from '../../../src/mesh/sampler/pcurves/stored/boundary.mjs'
import { StoredPcurveParameters } from '../../../src/mesh/sampler/pcurves/stored/geometry.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linker.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

/**
 * Writes a STEP entity whose arguments belong to a private import.
 * @param {string} name Entity name.
 * @param {...unknown} values Arguments after the label.
 * @returns {object} Linked entity.
 */
function entity(name, ...values) {
    return { name, linkedArgs: retainLinkedStepArguments(['', ...values]) }
}

/**
 * Writes a straight line.
 * @param {number[]} origin Point at parameter 0.
 * @param {number[]} direction Direction of the line.
 * @param {number} [magnitude=1] Length of the vector.
 * @returns {object} Linked LINE.
 */
function line(origin, direction, magnitude = 1) {
    return entity('LINE', entity('CARTESIAN_POINT', origin), entity('VECTOR', entity('DIRECTION', direction), magnitude))
}

/**
 * Writes a spline of degree one between two points.
 * @param {number[][]} points Both ends.
 * @param {number} [last=1] Parameter at the second end.
 * @returns {object} Linked B-spline.
 */
function segment(points, last = 1) {
    const poles = points.map((point) => entity('CARTESIAN_POINT', point))
    return entity('B_SPLINE_CURVE_WITH_KNOTS', 1, poles, '.UNSPECIFIED.', '.F.', '.F.', [2, 2], [0, last], '.UNSPECIFIED.')
}

/**
 * Builds a flat support of the size 1 in both directions.
 * @returns {object} Transfer-owned B-spline surface whose parameters are the X and Y coordinates.
 */
function makeSupport() {
    return StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [0, 1].map((x) => [0, 1].map((y) => [x, y, 0]))
    }))
}

/**
 * Builds an edge along X.
 * @param {object} pcurve Linked 2D curve.
 * @param {number} [y=0.5] Position on the support.
 * @returns {object} Oriented occurrence between X = 0 and X = 1.
 */
function makeEdge(pcurve, y = 0.5) {
    return {
        start: [0, y, 0],
        end: [1, y, 0],
        curve: line([0, y, 0], [1, 0, 0]),
        pcurve: { curve: pcurve },
        curveMatchesEdgeOrientation: true,
        transferredParameterRange: [0, 1]
    }
}

/**
 * Evaluates supplied curves as during one private import.
 * @param {() => void} operation Synchronous checks.
 * @returns {void}
 */
function duringImport(operation) {
    StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(operation))
}

/**
 * Reads all values that a caller can use.
 * @param {object|null} evaluation Evaluation of a supplied curve.
 * @returns {object|null} Its numbers.
 */
function describe(evaluation) {
    const parameters = [0, 0.125, 0.3, 0.75, 1]
    return (
        evaluation && {
            pcurve: structuredClone(evaluation.pcurve),
            domain: evaluation.domain.slice(),
            points: parameters.map((parameter) => evaluation.evaluatePoint(parameter)),
            uvs: parameters.map((parameter) => evaluation.evaluateUv(parameter))
        }
    )
}

const suppliedCurves = {
    line: () => line([0, 0.5], [1, 0]),
    'reversed line': () => line([1, 0.5], [-1, 0]),
    spline: () =>
        segment([
            [0, 0.5],
            [1, 0.5]
        ]),
    'spline with other parameters': () =>
        segment(
            [
                [0, 0.5],
                [1, 0.5]
            ],
            3
        )
}

for (const [name, makeCurve] of Object.entries(suppliedCurves)) {
    test(`a straight edge aligns its supplied ${name} once and gives every caller a copy`, (t) => {
        const alignment = t.mock.method(StoredPcurveParameters, 'resolvePcurveDomainInEdgeOrder')
        const separate = describe(buildStoredPcurveEvaluation(makeEdge(makeCurve()), makeSupport()))
        duringImport(() => {
            const [edge, surface] = [makeEdge(makeCurve()), makeSupport()]
            alignment.mock.resetCalls()
            const first = buildStoredPcurveEvaluation(edge, surface)
            const expected = describe(first)
            assert.deepEqual(expected, separate)
            for (const values of [
                first.pcurve.origin,
                first.pcurve.direction,
                first.pcurve.controlPoints?.[0],
                first.pcurve.domain,
                first.domain
            ]) {
                values?.fill(-7)
            }
            assert.deepEqual(describe(buildStoredPcurveEvaluation(edge, StepGeometryScope.copyForIndependentEvaluation(surface))), expected)
            assert.equal(alignment.mock.callCount(), 1)
        })
    })
}

test('a supplied line beside its edge is refused without another alignment', (t) => {
    const alignment = t.mock.method(StoredPcurveParameters, 'resolvePcurveDomainInEdgeOrder')
    duringImport(() => {
        const [edge, surface] = [makeEdge(line([0, 0.25], [1, 0])), makeSupport()]
        assert.equal(buildStoredPcurveEvaluation(edge, surface), null)
        assert.equal(buildStoredPcurveEvaluation(edge, surface), null)
        assert.equal(alignment.mock.callCount(), 1)
        edge.start[1] = 0.25
        edge.end[1] = 0.25
        edge.curve = line([0, 0.25, 0], [1, 0, 0])
        assert.ok(buildStoredPcurveEvaluation(edge, surface))
    })
})

test('a supplied line is aligned again after a change of the edge, its support or the precision', (t) => {
    const alignment = t.mock.method(StoredPcurveParameters, 'resolvePcurveDomainInEdgeOrder')
    const random = createRandom(7)
    const cases = Object.values(suppliedCurves).map((makeCurve) => [makeCurve, line([0, 0.5, 0], [1, 0, 0])])
    // The parameters of a spline do not depend on the unit of length.
    const spline = segment([
        [0, 0.5, 0],
        [1, 0.5, 0]
    ])
    cases.push([suppliedCurves.line, spline])
    for (const [makeCurve, curve] of cases) {
        duringImport(() => {
            const edge = { ...makeEdge(makeCurve()), curve }
            const settings = { modelPrecision: 1e-3, lengthUnitScale: 1 }
            let surface = makeSupport()
            const changes = [
                () => (edge.start[0] = 0.25 * random()),
                () => (edge.end = [1 - 0.25 * random(), 0.5, 0]),
                () => (edge.transferredParameterRange = [edge.start[0], edge.end[0]]),
                () => (settings.modelPrecision = 0.5),
                () => (settings.lengthUnitScale = 25.4),
                () => (surface = makeSupport())
            ]
            buildStoredPcurveEvaluation(edge, surface, settings)
            for (const [index, change] of changes.entries()) {
                change()
                alignment.mock.resetCalls()
                const result = describe(buildStoredPcurveEvaluation(edge, surface, settings))
                assert.equal(alignment.mock.callCount(), 1, `Change ${index}`)
                const copy = { ...edge, start: edge.start.slice(), pcurve: { curve: makeCurve() } }
                assert.deepEqual(result, describe(buildStoredPcurveEvaluation(copy, makeSupport(), { ...settings })), `Change ${index}`)
            }
        })
    }
})
