import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import path from 'node:path'
import { transferPlanarFaceWires } from '../../../src/brep/planar/wires/wire-transfer.mjs'
import { buildPlanarBsplinePcurve } from '../../../src/brep/planar/geometry/bspline-pcurve.mjs'
import { fixBsplineWireIntersections } from '../../../src/mesh/sampler/bspline/wires/intersections.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })
const plane = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
const ownerText = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));#2=CARTESIAN_POINT('',(1.,1.,1.));
#3=B_SPLINE_CURVE_WITH_KNOTS('',1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);
ENDSEC;END-ISO-10303-21;`

/** Creates code-owned nonperiodic curves with varied multiplicity and scales. */
function nonperiodic(degree, rational, shift, multiplicity, scale) {
    const knots = [shift, shift + 0.37, shift + 1]
    const multiplicities = [degree + 1, multiplicity, degree + 1]
    const knotVector = knots.flatMap((value, index) => Array(multiplicities[index]).fill(value))
    const count = knotVector.length - degree - 1
    return {
        type: 'bspline_curve',
        degree,
        knots,
        multiplicities,
        knotVector,
        domain: [shift, shift + 1],
        controlPoints: Array.from({ length: count }, (_, index) =>
            [0.2 + index * 0.37, Math.sin(index * 0.23), index * 0.11].map((v) => v * scale)
        ),
        ...(rational ? { weights: Array.from({ length: count }, (_, index) => 0.7 + index * 0.013) } : {})
    }
}

/** Creates actual periodic principal-pole representations, including degree equal to pole count. */
function periodic(degree, weighting) {
    const multiplicities = [1, ...Array(degree - 1).fill(1), 1]
    const knots = [0]
    for (let i = 1; i < multiplicities.length; i++) knots.push(knots.at(-1) + 0.45 + (i % 3) * 0.2)
    return {
        type: 'bspline_curve',
        degree,
        periodic: true,
        knots,
        multiplicities,
        knotVector: PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree),
        domain: [knots[0], knots.at(-1)],
        controlPoints: Array.from({ length: degree }, (_, index) => [Math.cos(index * 0.73), Math.sin(index * 0.62), index * 0.13 - 0.2]),
        ...(weighting === 'none'
            ? {}
            : { weights: Array.from({ length: degree }, (_, index) => (weighting === 'equal' ? 2.25 : 1 + (index % 5) * 0.071)) })
    }
}

/** Checks sampled grids, exact endpoints, neighboring knot values and extrapolated coordinates. */
function parameters(curve, bounds) {
    const result = []
    for (const count of [3, 20, 37, 300]) {
        const step = (bounds[1] - bounds[0]) / (count - 1)
        let value = bounds[0]
        for (let i = 0; i < count; i++) {
            result.push(value)
            value += step
        }
    }
    for (const value of [...new Set(curve.knotVector), ...curve.domain, ...bounds]) {
        const epsilon = Number.EPSILON * Math.max(1, Math.abs(value))
        result.push(value - epsilon, value, value + epsilon)
    }
    const span = bounds[1] - bounds[0]
    result.push(bounds[0] - span * 0.1, bounds[1] + span * 0.1)
    return [...result, ...result.toReversed()]
}

/** Obtains the actual stored B-spline wire adaptor without creating any nonadjacent intersections. */
function stored(curve, input) {
    const edge = {
        id: 1,
        curve,
        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
        startVertexId: 2,
        endVertexId: 3,
        start: curve.controlPoints[0],
        end: curve.controlPoints.at(-1),
        curveMatchesEdgeOrientation: true
    }
    const chains = [
        [
            { parameter: curve.domain[0], pcurve: curve },
            { parameter: curve.domain[1], pcurve: curve }
        ]
    ]
    return fixBsplineWireIntersections([edge], chains, { lengthUnitScale: 1 }, false, input).transferred.edges[0].curve
}

test('reference pcurve values and stored derivatives match across rounded, trimmed and periodic queries', async () => {
    const referenceBuild = await referencePromise
    let curves = 0,
        comparisons = 0,
        references = 0
    const counters = { planarDefault: 0, planarPrivate: 0, storedDefault: 0, storedPrivate: 0 }
    let context = null
    StepGeometryScope.withScope(() => {
        const source = AnalyticGeometry.describeCurve(StepEntityLinker.link(parseStep(ownerText)).entities.get(3))
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            const input = StepMeshingScope.capturePrivateStepGeometryInput(source)
            assert(input)
            const cases = []
            for (const degree of [1, 2, 3, 5, 7])
                for (const rational of [false, true])
                    for (const shift of [-2, 0, 1000])
                        for (const multiplicity of new Set([1, degree]))
                            for (const scale of [1, 1 / 25.4])
                                cases.push({
                                    label: { degree, rational, shift, multiplicity, scale },
                                    curve: nonperiodic(degree, rational, shift, multiplicity, scale)
                                })
            for (const degree of [2, 3, 5, 7])
                for (const weighting of ['none', 'varying', 'equal'])
                    cases.push({ label: { degree, periodic: true, weighting }, curve: periodic(degree, weighting) })
            for (const entry of cases) {
                const curve = entry.curve,
                    span = curve.domain[1] - curve.domain[0]
                const boundsList = [
                    curve.domain,
                    [curve.domain[0] + span * 0.07, curve.domain[1] - span * 0.13],
                    [curve.domain[0] - span * 0.2, curve.domain[1] + span * 0.3]
                ]
                for (const bounds of boundsList) {
                    const plain = buildPlanarBsplinePcurve(curve, plane, { adaptorBounds: bounds })
                    const owned = buildPlanarBsplinePcurve(curve, plane, { adaptorBounds: bounds }, input)
                    const values = parameters(curve, bounds)
                    const descriptor = {
                        ...plain.pcurve,
                        domain: bounds,
                        controlPoints: plain.pcurve.controlPoints.map((p) => p.slice(0, 2))
                    }
                    const reference = referenceBuild.TracePlanarCurveProjection({
                        curve: descriptor,
                        point: [0.19, 0.29],
                        lower: bounds[0],
                        upper: bounds[1],
                        sampleParameters: values
                    })
                    assert.equal(reference.success, true)
                    assert.equal(reference.evaluations?.length, values.length)
                    references++
                    reference.evaluations.forEach((sample, index) => {
                        context = { ...entry.label, kind: 'planar', bounds, parameter: values[index] }
                        assert.deepEqual(plain.evaluateUv(values[index]), sample.d0Point, JSON.stringify(context))
                        counters.planarDefault++
                        comparisons++
                        assert.deepEqual(owned.evaluateUv(values[index]), sample.d0Point, JSON.stringify(context))
                        counters.planarPrivate++
                        comparisons++
                    })
                }
                const descriptor = { ...curve, controlPoints: curve.controlPoints.map((p) => p.slice(0, 2)) }
                const values = parameters(curve, curve.domain)
                const reference = referenceBuild.TracePlanarCurveProjection({
                    curve: descriptor,
                    point: [0.19, 0.29],
                    lower: curve.domain[0],
                    upper: curve.domain[1],
                    sampleParameters: values
                })
                assert.equal(reference.success, true)
                assert.equal(reference.evaluations?.length, values.length)
                references++
                const plain = stored(curve, null),
                    owned = stored(curve, input)
                reference.evaluations.forEach((sample, index) => {
                    context = { ...entry.label, kind: 'stored', bounds: curve.domain, parameter: values[index] }
                    assert.deepEqual(plain.value(values[index]), sample.d0Point, JSON.stringify(context))
                    counters.storedDefault++
                    comparisons++
                    assert.deepEqual(owned.value(values[index]), sample.d0Point, JSON.stringify(context))
                    counters.storedPrivate++
                    comparisons++
                    const expected = { point: sample.point, d1: sample.d1, d2: sample.d2 }
                    assert.deepEqual(plain.derivatives(values[index]), expected, JSON.stringify(context))
                    assert.deepEqual(owned.derivatives(values[index]), expected, JSON.stringify(context))
                })
                curves++
            }
        })
    })
    assert.equal(curves, 120)
    assert.equal(references, 480)
    assert.equal(comparisons, 741552)
})

/** Builds actual transferred planar adaptors from minimal code-owned STEP geometry. */
function transferredPlanar(curve, plane, options, input = null) {
    const poles = curve.controlPoints.map((point, index) => `#${index + 10}=CARTESIAN_POINT('',(${point.join(',')}));`).join('\n')
    const refs = curve.controlPoints.map((_, index) => `#${index + 10}`).join(',')
    const closed = curve.periodic ? '.T.' : '.F.'
    const basis = `${curve.degree},(${refs}),.UNSPECIFIED.,${closed},.F.`
    const support = curve.weights
        ? `#10000=(BOUNDED_CURVE()B_SPLINE_CURVE(${basis})B_SPLINE_CURVE_WITH_KNOTS((${curve.multiplicities.join(',')}),(${curve.knots.join(',')}),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${curve.weights.join(',')}))REPRESENTATION_ITEM(''));`
        : `#10000=B_SPLINE_CURVE_WITH_KNOTS('',${basis},(${curve.multiplicities.join(',')}),(${curve.knots.join(',')}),.UNSPECIFIED.);`
    const text = `ISO-10303-21;HEADER;ENDSEC;DATA;${poles}${support}
        #20000=CARTESIAN_POINT('',(0.,0.,0.));#20001=DIRECTION('',(0.,0.,1.));#20002=DIRECTION('',(1.,0.,0.));
        #20003=AXIS2_PLACEMENT_3D('',#20000,#20001,#20002);#20004=PLANE('',#20003);ENDSEC;END-ISO-10303-21;`
    const document = StepEntityLinker.link(parseStep(text))
    const edge = {
        id: 1,
        curve: document.entities.get(10000),
        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
        startVertexId: 2,
        endVertexId: 3,
        start: curve.controlPoints[0],
        end: curve.controlPoints.at(-1),
        curveMatchesEdgeOrientation: true,
        transferredParameterRange: options.adaptorBounds
    }
    const face = { surface: { entity: document.entities.get(20004) }, bounds: [{ sameSense: true, edges: [edge] }] }
    const create = () => transferPlanarFaceWires(face, { lengthUnitScale: 1, modelPrecision: 1e-7 })[0][0]
    const transferred = input ? create() : StepMeshingScope.withoutPrivateStepMeshingInputs(create)
    assert(transferred.curve)
    assert.equal(transferred.curve.degree, curve.degree)
    assert.deepEqual(transferred.curve.knotVector, curve.knotVector)
    assert.equal(transferred.curve.controlPoints.length, curve.controlPoints.length)
    if (curve.periodic) assert.equal(transferred.curve.periodic, true)
    return {
        referenceKnots: curve.knots,
        referenceMultiplicities: curve.multiplicities,
        pcurve: transferred.curve,
        bounds: transferred.range,
        evaluateUv: transferred.curve.value,
        evaluateDerivatives: transferred.curve.derivatives
    }
}

test('transferred planar adaptors match reference points and second derivatives on full and trimmed STEP supports', async () => {
    const referenceBuild = await referencePromise
    let curves = 0,
        comparisons = 0,
        references = 0
    const counters = { planarDefault: 0, planarPrivate: 0 }
    let context = null
    StepGeometryScope.withScope(() => {
        const source = AnalyticGeometry.describeCurve(StepEntityLinker.link(parseStep(ownerText)).entities.get(3))
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            const input = StepMeshingScope.capturePrivateStepGeometryInput(source)
            assert(input)
            const cases = []
            for (const degree of [1, 2, 3, 5, 7])
                for (const rational of [false, true])
                    for (const shift of [-2, 0, 1000])
                        for (const multiplicity of new Set([1, degree]))
                            for (const scale of [1, 1 / 25.4])
                                cases.push({
                                    label: { degree, rational, shift, multiplicity, scale },
                                    curve: nonperiodic(degree, rational, shift, multiplicity, scale)
                                })
            for (const degree of [2, 3, 5, 7])
                for (const weighting of ['none', 'varying', 'equal'])
                    cases.push({ label: { degree, periodic: true, weighting }, curve: periodic(degree, weighting) })
            for (const entry of cases) {
                const curve = entry.curve,
                    span = curve.domain[1] - curve.domain[0]
                const boundsList = [
                    curve.domain,
                    [curve.domain[0] + span * 0.07, curve.domain[1] - span * 0.13],
                    [curve.domain[0] - span * 0.2, curve.domain[1] + span * 0.3]
                ]
                for (const bounds of boundsList) {
                    const plain = transferredPlanar(curve, plane, { adaptorBounds: bounds })
                    const owned = transferredPlanar(curve, plane, { adaptorBounds: bounds }, input)
                    const actualBounds = plain.bounds
                    const values = parameters(plain.pcurve, actualBounds)
                    const descriptor = {
                        ...plain.pcurve,
                        knots: plain.referenceKnots,
                        multiplicities: plain.referenceMultiplicities,
                        domain: actualBounds,
                        controlPoints: plain.pcurve.controlPoints.map((p) => p.slice(0, 2))
                    }
                    const reference = referenceBuild.TracePlanarCurveProjection({
                        curve: descriptor,
                        point: [0.19, 0.29],
                        lower: actualBounds[0],
                        upper: actualBounds[1],
                        sampleParameters: values
                    })
                    assert.equal(reference.success, true)
                    assert.equal(reference.evaluations?.length, values.length)
                    references++
                    reference.evaluations.forEach((sample, index) => {
                        context = { ...entry.label, kind: 'planar', bounds, parameter: values[index] }
                        assert.deepEqual(plain.evaluateUv(values[index]), sample.d0Point, JSON.stringify(context))
                        counters.planarDefault++
                        comparisons++
                        assert.deepEqual(owned.evaluateUv(values[index]), sample.d0Point, JSON.stringify(context))
                        counters.planarPrivate++
                        comparisons++
                        const expected = { point: sample.point, d1: sample.d1, d2: sample.d2 }
                        assert.deepEqual(plain.evaluateDerivatives(values[index]), expected, JSON.stringify(context))
                        assert.deepEqual(owned.evaluateDerivatives(values[index]), expected, JSON.stringify(context))
                    })
                }
                curves++
            }
        })
    })

    assert.equal(curves, 120)
    assert.equal(references, 360)
    assert.equal(comparisons, 556164)
})
