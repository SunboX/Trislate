import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { buildRetainedPcurveEvaluation } from '../../../src/mesh/sampler/pcurves/retained-pcurve-evaluation.mjs'
import { RetainedEdgeDiscretization } from '../../../src/mesh/sampler/bspline/rails/retained-edge-discretization.mjs'
import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'

/**
 * Parses one curved cubic and an analytic wire in document units.
 * @returns {Map<number, object>} Linked STEP entities by id.
 */
function linkEntities() {
    return StepEntityLinker.link(
        parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#10=CARTESIAN_POINT('',(0.,0.,0.));#11=CARTESIAN_POINT('',(1.,3.,0.5));
        #12=CARTESIAN_POINT('',(2.,-3.,1.));#13=CARTESIAN_POINT('',(4.,0.,0.));
        #14=B_SPLINE_CURVE_WITH_KNOTS('',3,(#10,#11,#12,#13),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
        ENDSEC;END-ISO-10303-21;`)
    ).entities
}

/**
 * Runs a test body inside one private STEP import, where retained results are permitted.
 * @param {() => void} operation Test body.
 * @returns {void}
 */
function withPrivateImport(operation) {
    StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(operation))
}

/**
 * Walks without any retained result, because the private import is suspended.
 * @param {...unknown} args Arguments of the tangential walk.
 * @returns {number[]} Independently computed parameters.
 */
function walkAlone(...args) {
    return StepMeshingScope.withoutPrivateStepMeshingInputs(() => TangentialDeflection.resolveBsplineParameters(...args))
}

/**
 * Counts curve evaluations while one operation runs.
 * @param {() => unknown} operation Operation to observe.
 * @returns {number} Number of adaptor point queries.
 */
function countCurveEvaluations(operation) {
    const original = BsplineCurve.evaluateAdaptorPoint
    let count = 0
    BsplineCurve.evaluateAdaptorPoint = (...args) => {
        count += 1
        return original.apply(BsplineCurve, args)
    }
    try {
        operation()
    } finally {
        BsplineCurve.evaluateAdaptorPoint = original
    }
    return count
}

const SETTINGS = { lengthUnitScale: 1, linearDeflection: 0.02, angularDeflection: 0.3, minimumCurveLength: 1e-3 }

/**
 * Builds a rigid placement about Z with one translation.
 * @param {number} angle Rotation in radians.
 * @param {number[]} offset Translation components.
 * @returns {number[][]} Homogeneous 4x4 matrix.
 */
function placement(angle, offset) {
    const [cosine, sine] = [Math.cos(angle), Math.sin(angle)]
    return [
        [cosine, -sine, 0, offset[0]],
        [sine, cosine, 0, offset[1]],
        [0, 0, 1, offset[2]],
        [0, 0, 0, 1]
    ]
}

test('a retained edge walk equals an independent walk for every orientation, budget and placement', () => {
    withPrivateImport(() => {
        const curve = AnalyticGeometry.describeCurve(linkEntities().get(14))
        const requests = [
            [0, 1, SETTINGS, {}],
            [1, 0, SETTINGS, {}],
            [0.1, 0.8, SETTINGS, {}],
            [-0, 1, SETTINGS, {}],
            [0, 1, { ...SETTINGS, linearDeflection: 0.001 }, {}],
            [0, 1, { ...SETTINGS, angularDeflection: 0.05 }, {}],
            [0, 1, { ...SETTINGS, minimumCurveLength: 0.5 }, {}],
            [0, 1, { ...SETTINGS, lengthUnitScale: 25.4 }, {}],
            [0, 1, SETTINGS, { minimumPointCount: 200 }],
            [0, 1, SETTINGS, { refineIntervals: false }],
            [0, 1, SETTINGS, { parameterTolerance: 1e-3 }],
            [0, 1, { ...SETTINGS, supportTransform: placement(0.4, [1, 2, 3]) }, {}],
            [1, 0, { ...SETTINGS, supportTransform: placement(1.1, [100, -20, 7]) }, {}],
            [0, 1, { ...SETTINGS, workingSurfaceTransform: placement(0.7, [-5, 0, 0]) }, {}]
        ]
        // The second and third pass revisit earlier requests after other placements and budgets.
        for (const pass of [requests, requests.slice().reverse(), requests]) {
            for (const [first, last, settings, options] of pass) {
                const actual = TangentialDeflection.resolveBsplineParameters(curve, first, last, settings, options)
                assert.deepStrictEqual(actual, walkAlone(curve, first, last, settings, options))
            }
        }
    })
})

test('a repeated walk evaluates nothing and returns parameters owned by the caller', () => {
    withPrivateImport(() => {
        const curve = AnalyticGeometry.describeCurve(linkEntities().get(14))
        const expected = walkAlone(curve, 0, 1, SETTINGS)
        assert.ok(expected.length > 4)
        const first = TangentialDeflection.resolveBsplineParameters(curve, 0, 1, SETTINGS)
        first.fill(99)
        let second = null
        assert.equal(
            countCurveEvaluations(() => (second = TangentialDeflection.resolveBsplineParameters(curve, 0, 1, SETTINGS))),
            0
        )
        assert.deepStrictEqual(second, expected)
        second.length = 0
        let reversed = null
        assert.equal(
            countCurveEvaluations(() => (reversed = TangentialDeflection.resolveBsplineParameters(curve, 1, 0, SETTINGS))),
            0
        )
        assert.deepStrictEqual(reversed, expected.slice().reverse())
    })
})

test('foreign curves, suspended imports and observed walks always run again', () => {
    const local = {
        type: 'bspline_curve',
        degree: 2,
        controlPoints: [
            [0, 0, 0],
            [1, 2, 0],
            [2, 0, 0]
        ],
        knotVector: [0, 0, 0, 1, 1, 1],
        domain: [0, 1]
    }
    withPrivateImport(() => {
        const curve = AnalyticGeometry.describeCurve(linkEntities().get(14))
        TangentialDeflection.resolveBsplineParameters(curve, 0, 1, SETTINGS)
        let steps = 0
        TangentialDeflection.resolveBsplineParameters(curve, 0, 1, SETTINGS, { onWalkStep: () => (steps += 1) })
        assert.ok(steps > 0)
        assert.ok(countCurveEvaluations(() => walkAlone(curve, 0, 1, SETTINGS)) > 0)
        // A caller may edit its own descriptor between two walks.
        const before = TangentialDeflection.resolveBsplineParameters(local, 0, 1, SETTINGS)
        local.controlPoints[1][1] = 40
        assert.notDeepEqual(TangentialDeflection.resolveBsplineParameters(local, 0, 1, SETTINGS), before)
    })
})

test('retained walks separate signed zeros and never match NaN inputs', () => {
    withPrivateImport(() => {
        const curve = AnalyticGeometry.describeCurve(linkEntities().get(14))
        let walks = 0
        /**
         * Requests one entry whose first number varies.
         * @param {number} first First input number.
         * @returns {number[]} Parameters of the matching or new walk.
         */
        const request = (first) =>
            RetainedEdgeDiscretization.resolve(curve, [first, 1, 1, 1, 1, 1, 1, 0, 1], SETTINGS, () => [(walks += 1)])
        assert.deepEqual([request(0), request(-0), request(0), request(-0)], [[1], [2], [1], [2]])
        assert.deepEqual([request(NaN), request(NaN)], [[3], [4]])
    })
})

/**
 * Independent copy of pcurve deflection refinement with fresh endpoint evaluations per segment.
 * @param {number[]} parameters Increasing polygon.
 * @param {object} surface Support surface.
 * @param {(parameter: number) => number[]} evaluateUv Raw pcurve evaluator.
 * @param {number} linearDeflection Edge deflection.
 * @returns {number[]} Refined polygon.
 */
function referenceSplit(parameters, surface, evaluateUv, linearDeflection) {
    const deflection = Math.max(linearDeflection * 0.5, 1e-7)
    const square = deflection * deflection
    const result = parameters.slice()
    /**
     * Splits one interval.
     * @param {number} first Interval start.
     * @param {number} last Interval end.
     * @param {number} depth Recursion depth.
     * @returns {void}
     */
    const split = (first, last, depth) => {
        if (depth > 10 || Math.abs(last - first) < 2e-9) {
            return
        }
        const uvs = [evaluateUv(first), evaluateUv(last)]
        const middleUv = [(uvs[0][0] + uvs[1][0]) * 0.5, (uvs[0][1] + uvs[1][1]) * 0.5]
        const [start, end, middle] = [...uvs, middleUv].map((uv) =>
            AnalyticGeometry.evaluateSurfacePosition(surface, uv, { clampToDomain: false })
        )
        const chord = end.map((value, axis) => value - start[axis])
        const offset = middle.map((value, axis) => value - start[axis])
        if (Math.hypot(...chord) ** 2 < square || Math.hypot(...offset) ** 2 < square) {
            return
        }
        const length = Math.hypot(...chord)
        const along = offset.reduce((sum, value, axis) => sum + (value * chord[axis]) / length, 0)
        if (offset.reduce((sum, value, axis) => sum + (value - (chord[axis] / length) * along) ** 2, 0) < square) {
            return
        }
        const parameter = (first + last) * 0.5
        result.push(parameter)
        split(first, parameter, depth + 1)
        split(parameter, last, depth + 1)
    }
    for (let index = 1; index < parameters.length; index += 1) {
        split(parameters[index - 1], parameters[index], 1)
    }
    return result.sort((first, second) => first - second)
}

const CYLINDER = { type: 'cylinder', radius: 2, origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }

test('owner splits evaluate each pcurve station once and equal separate segment evaluations', () => {
    const pcurve = StraightPcurve.buildOrderedPcurve([0, 0], [4, 0.5], 0, 1, [1, 2])
    const evaluation = buildRetainedPcurveEvaluation(pcurve)
    for (const polygon of [
        [0, 1],
        [0, 0.3, 1],
        [0, 0.1, 0.1, 0.6, 1]
    ]) {
        for (const linearDeflection of [1, 0.1, 0.003]) {
            const visited = []
            const counting = {
                pcurve,
                /**
                 * Counts raw pcurve queries.
                 * @param {number} parameter Pcurve parameter.
                 * @returns {number[]} UV pair.
                 */
                evaluateParameters(parameter) {
                    visited.push(parameter)
                    return evaluation.evaluateParameters(parameter)
                }
            }
            const actual = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(
                polygon,
                null,
                CYLINDER,
                { linearDeflection },
                { evaluation: counting }
            )
            assert.deepStrictEqual(actual, referenceSplit(polygon, CYLINDER, evaluation.evaluateParameters, linearDeflection))
            assert.equal(visited.length, new Set(visited).size + (polygon.length === 5 ? 1 : 0))
        }
    }
})
