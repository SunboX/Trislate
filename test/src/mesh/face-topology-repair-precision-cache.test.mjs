import assert from 'node:assert/strict'
import test from 'node:test'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import {
    agreesWithRetainedRepairPrecision,
    getRetainedRepairPrecision,
    resolveFaceRepairSettings,
    resolveSavedRepairPrecision
} from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

/**
 * Builds one face with a single retained quadratic B-spline edge.
 * @param {number[][]} poles Three document-unit poles.
 * @returns {object} Topological face record with one bound.
 */
function faceWithCurve(poles) {
    return {
        bounds: [
            {
                edges: [
                    {
                        curve: {
                            name: 'B_SPLINE_CURVE_WITH_KNOTS',
                            linkedArgs: [
                                '',
                                2,
                                poles.map((point) => ({ name: 'CARTESIAN_POINT', linkedArgs: ['', point] })),
                                '.UNSPECIFIED.',
                                '.F.',
                                '.F.',
                                [3, 3],
                                [0, 1]
                            ]
                        },
                        transferredParameterRange: [0, 1],
                        start: poles[0],
                        end: poles.at(-1)
                    }
                ]
            }
        ]
    }
}

const POLES = [
    [0, 0, 0],
    [0.02, 0.04, 0],
    [0.04, 0, 0]
]

/**
 * Lists settings that differ in working scale and saved precision, including a scale given as a string.
 * @returns {object[]} Settings for one face, in query order.
 */
function settingsVariants() {
    return [
        { lengthUnitScale: 1, modelPrecision: 0.02, repairPrecision: 0.02 },
        { lengthUnitScale: 1, modelPrecision: 0.05, repairPrecision: 0.05 },
        { lengthUnitScale: 10, modelPrecision: 0.002, repairPrecision: 0.002 },
        { lengthUnitScale: '10', modelPrecision: 0.002, repairPrecision: 0.002 },
        { lengthUnitScale: 1, modelPrecision: 0.02, repairPrecision: 0.02, workingBaseRepairPrecision: 0.03 },
        { lengthUnitScale: 1, modelPrecision: 1e-9, repairPrecision: 1e-9 }
    ]
}

test('face precision corrections of one face match fresh faces for every scale and saved precision pair', () => {
    const shared = faceWithCurve(POLES)
    const variants = settingsVariants()
    // Visit the pairs in a mixed order twice, so later lookups walk the per-face chain past other pairs.
    for (const index of [0, 1, 2, 3, 4, 5, 3, 0, 5, 2, 1, 4]) {
        const settings = variants[index]
        const expected = resolveFaceRepairSettings(faceWithCurve(POLES), settings)
        const actual = resolveFaceRepairSettings(shared, settings)
        assert.deepEqual(actual, expected, `variant ${index}`)
        assert.equal(actual === settings, expected === settings, `variant ${index} identity`)
    }
})

test('face precision rounding repeats the six-digit result for equal and signed-zero inputs', () => {
    const face = faceWithCurve(POLES)
    const settings = { lengthUnitScale: 1, modelPrecision: 0.0123456789, repairPrecision: 0.0123456789 }
    const first = resolveFaceRepairSettings(face, settings)
    const second = resolveFaceRepairSettings(faceWithCurve(POLES), settings)
    assert.equal(first.workingBaseRepairPrecision, Number((0.0123456789).toPrecision(6)))
    assert.deepEqual(second, first)
    // A face without usable curves keeps the saved precision as rounded by toPrecision(6).
    const empty = { bounds: [{ edges: [] }] }
    assert.equal(resolveFaceRepairSettings(empty, settings).repairPrecision, Number((0.0123456789).toPrecision(6)))
})

const CURVES = `ISO-10303-21; HEADER; ENDSEC; DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=VECTOR('',#3,2.5);
#6=CARTESIAN_POINT('',(0.02,0.04,0.));
#7=CARTESIAN_POINT('',(0.04,0.,0.));
#10=LINE('',#1,#5);
#11=CIRCLE('',#4,0.03);
#12=ELLIPSE('',#4,0.04,0.025);
#13=B_SPLINE_CURVE_WITH_KNOTS('',2,(#1,#6,#7),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);
ENDSEC; END-ISO-10303-21;`

/**
 * Builds one face whose edges carry no transferred parameter range, so every curve resolves its own trim.
 * @param {number} id STEP id of the supporting curve.
 * @returns {object} Topological face record with one edge.
 */
function faceOnStepCurve(id) {
    const ends = {
        10: [
            [0.01, 0, 0],
            [0.035, 0, 0]
        ],
        11: [
            [0.03, 0, 0],
            [0, 0.03, 0]
        ],
        12: [
            [0.04, 0, 0],
            [0, 0.025, 0]
        ],
        13: [
            [0, 0, 0],
            [0.02, 0.02, 0]
        ]
    }[id]
    const curve = StepEntityLinker.link(parseStep(CURVES)).entities.get(id)
    return { bounds: [{ edges: [{ id, curve, curveMatchesEdgeOrientation: true, start: ends[0], end: ends[1] }] }] }
}

test('a private edge measures the same face precision as a foreign edge for every curve type and settings variant', () => {
    const variants = settingsVariants().flatMap((settings) => [
        settings,
        { ...settings, stepEdgeParameterCache: new Map(), linearDeflection: 0.1, angularDeflection: 0.5 }
    ])
    let corrected = 0
    for (const id of [10, 11, 12, 13]) {
        for (const [index, settings] of variants.entries()) {
            const expected = resolveFaceRepairSettings(faceOnStepCurve(id), settings)
            const actual = withMeshEvaluationScope(() =>
                StepMeshingScope.withPrivateStepMeshingInputs(() => {
                    const face = faceOnStepCurve(id)
                    const source = AnalyticGeometry.describeCurve(face.bounds[0].edges[0].curve)
                    assert.ok(StepMeshingScope.getUnobservedGeometryState(source), 'the curve belongs to the private transfer')
                    return resolveFaceRepairSettings(face, settings)
                })
            )
            assert.deepEqual(actual, expected, `curve ${id}, variant ${index}`)
            corrected += expected === settings ? 0 : 1
        }
    }
    assert.ok(corrected > 0)
})

test('all owner records of a face share the measurement of their common wire table', () => {
    const { edges } = faceWithCurve(POLES).bounds[0]
    const { curve } = edges[0]
    let reads = 0
    Object.defineProperty(edges[0], 'curve', {
        enumerable: true,
        /**
         * Counts how often the edge is measured.
         * @returns {object} STEP curve of the edge.
         */
        get() {
            reads += 1
            return curve
        }
    })
    const faceBoundEdges = [edges]
    const [first, second] = [0, 1].map((edgeIndex) => ({ edge: edges[edgeIndex], faceBoundEdges }))
    for (const settings of settingsVariants()) {
        const expected = resolveFaceRepairSettings(faceWithCurve(POLES), settings)
        assert.deepEqual(resolveFaceRepairSettings(first, settings), expected)
        const measured = reads
        assert.deepEqual(resolveFaceRepairSettings(second, settings), expected)
        assert.equal(reads, measured, 'the second record does not measure the edges again')
    }
    assert.ok(reads > 0)
    const retained = getRetainedRepairPrecision(first)
    assert.ok(retained)
    assert.equal(getRetainedRepairPrecision(second), retained)
    assert.equal(agreesWithRetainedRepairPrecision(second, retained), true)
    // A copied wire table can hold repaired edges, and a face with bounds stands for itself.
    for (const other of [{ faceBoundEdges: [edges] }, { bounds: [{ edges }], faceBoundEdges }]) {
        assert.equal(getRetainedRepairPrecision(other), undefined)
        const measured = reads
        resolveFaceRepairSettings(other, settingsVariants()[0])
        assert.ok(reads > measured)
        assert.notEqual(getRetainedRepairPrecision(other), retained)
    }
})

test('the saved precision is the upper bound of the corrected precision', () => {
    let corrected = 0
    for (const base of settingsVariants()) {
        for (const extra of [{}, { workingRepairPrecision: 0.004 }, { workingLengthScale: 3 }, { repairPrecision: undefined }]) {
            for (const precision of [{}, { representationPrecision: 0.0123456789 }, { representationPrecision: 0 }]) {
                const settings = { ...base, ...extra }
                const face = { ...faceWithCurve(POLES), ...precision }
                const saved = resolveSavedRepairPrecision(face, settings)
                const result = resolveFaceRepairSettings(face, settings)
                assert.equal(saved, result.workingBaseRepairPrecision)
                assert.ok(result.workingRepairPrecision <= saved)
                corrected += result.workingRepairPrecision < saved ? 1 : 0
            }
        }
    }
    assert.ok(corrected > 0)
})
