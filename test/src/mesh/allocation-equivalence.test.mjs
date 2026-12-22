import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { CylinderBoundaryPcurves } from '../../../src/mesh/sampler/cylinder/boundary-pcurve-endpoints.mjs'
import { writeWorkingSplineUv } from '../../../src/mesh/sampler/cylinder/multiwire-frontier.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { PlanarGeometry } from '../../../src/mesh/sampler/planar/geometry-utils.mjs'
import { hasCallbackSetting } from '../../../src/mesh/sampler/sampling/callback-settings.mjs'
import { CircleSampleParameters } from '../../../src/mesh/sampler/sampling/circular-sample-parameters.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Builds a quadratic stored pcurve with a working-unit twin, its UV scale and a deferred same-range curve.
 * @param {number} scale Working units per document V unit.
 * @returns {object} Fresh pcurve whose pole arrays are not shared with any other pcurve.
 */
function workingSpline(scale) {
    const knotVector = [0, 0, 0, 0.5, 1, 1, 1]
    const poles = [
        [0.25, 0.1, 0],
        [1.75, 0.45, 0],
        [3.5, 0.2, 0],
        [5.75, 0.9, 0]
    ]
    return {
        type: 'bspline_curve',
        degree: 2,
        knotVector,
        domain: [0, 1],
        controlPoints: poles.map((pole) => pole.slice()),
        parameterScaleFactor: [1, scale],
        workingUnitPcurve: {
            type: 'bspline_curve',
            degree: 2,
            knotVector,
            domain: [0, 1],
            controlPoints: poles.map(([u, v, w]) => [u, v * scale, w])
        },
        deferredMatchingDomain: {
            first: 0,
            last: 1,
            curve: { type: 'bspline_curve', degree: 2, knotVector, domain: [0, 1], controlPoints: poles.map((pole) => pole.slice()) }
        }
    }
}

/**
 * Builds one chain of samples that all hold the same pcurve.
 * @param {object} pcurve Shared stored pcurve.
 * @param {number[]} parameters Retained curve parameters in traversal order.
 * @returns {object[]} Samples with document UVs evaluated from the pcurve.
 */
function chain(pcurve, parameters) {
    return parameters.map((parameter) => ({ parameter, pcurve, uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter) }))
}

/**
 * Collects every numeric output of a translated chain, including the retained working UVs.
 * @param {object[]} samples Translated samples.
 * @param {number} scale Working units per document V unit.
 * @returns {object} Comparable snapshot of coefficients and samples.
 */
function describeChain(samples, scale) {
    const pcurve = samples[0].pcurve
    return {
        uvs: samples.map((sample) => sample.uv.slice()),
        working: samples.map((sample) => WorkingUv.read(sample.uv, [1, scale])),
        poles: pcurve.controlPoints,
        workingPoles: pcurve.workingUnitPcurve?.controlPoints,
        deferredPoles: pcurve.deferredMatchingDomain?.curve.controlPoints
    }
}

test('the allocation-free callback check matches Object.values for every own enumerable value', () => {
    /**
     * Reference implementation replaced by hasCallbackSetting.
     * @param {object} settings Settings record.
     * @returns {boolean} Whether any own enumerable value is a function.
     */
    const reference = (settings) => Object.values(settings).some((value) => typeof value === 'function')
    const inherited = Object.create({
        /**
         * Inherited enumerable callback that neither check may report.
         * @returns {void}
         */
        inheritedCallback() {}
    })
    inherited.value = 1
    const hidden = { value: 1 }
    Object.defineProperty(hidden, 'callback', { value: () => 0, enumerable: false })
    const symbolic = { value: 1, [Symbol('callback')]: () => 0 }
    const records = [
        {},
        { linearDeflection: 0.1, angularDeflection: 0.5 },
        { linearDeflection: 0.1, onProgress: () => 0 },
        { 2: () => 0, 1: 'one', name: 'x' },
        inherited,
        hidden,
        symbolic,
        Object.assign(Object.create(null), { callback: class {} }),
        [1, () => 0],
        [1, 2]
    ]
    for (const record of records) {
        assert.equal(hasCallbackSetting(record), reference(record))
    }
    const reads = []
    const counted = {}
    for (const key of ['first', 'second', 'third']) {
        Object.defineProperty(counted, key, {
            enumerable: true,
            /**
             * Records each accessor read in order.
             * @returns {string|(() => number)} A callback for the first key, otherwise the key name.
             */
            get() {
                reads.push(key)
                return key === 'first' ? () => 0 : key
            }
        })
    }
    assert.equal(hasCallbackSetting(counted), true)
    const helperReads = reads.splice(0)
    reference(counted)
    // Every accessor is read once, in key order, even after the first callback was found.
    assert.deepEqual(helperReads, reads)
    assert.throws(() => hasCallbackSetting(null), TypeError)
    assert.throws(() => hasCallbackSetting(undefined), TypeError)
})

test('translating owned intermediate curves in place matches copying every coefficient', () => {
    const scale = 1000
    const parameters = [0, 0.125, 0.5, 0.75, 1]
    const shifts = [Math.PI * 2, -Math.PI * 2, Math.PI * 4]
    for (const retainWorkingUvs of [true, false]) {
        const copied = chain(workingSpline(scale), parameters)
        const owned = chain(workingSpline(scale), parameters)
        const originals = [copied[0].pcurve, owned[0].pcurve]
        const records = new Map()
        for (const shift of shifts) {
            CylinderBoundaryPcurves.translateOrderedPcurveChain(copied, shift, 0, retainWorkingUvs)
            CylinderBoundaryPcurves.translateOrderedPcurveChain(owned, shift, 0, retainWorkingUvs, records)
            assert.deepEqual(describeChain(owned, scale), describeChain(copied, scale))
        }
        // The borrowed source curves never change.
        for (const original of originals) {
            assert.deepEqual(original.controlPoints, workingSpline(scale).controlPoints)
            assert.deepEqual(original.workingUnitPcurve.controlPoints, workingSpline(scale).workingUnitPcurve.controlPoints)
            assert.deepEqual(
                original.deferredMatchingDomain.curve.controlPoints,
                workingSpline(scale).deferredMatchingDomain.curve.controlPoints
            )
        }
        assert.deepEqual([...records.keys()], [owned[0].pcurve])
    }
})

test('an intermediate curve held outside the translated chain keeps its coefficients', () => {
    const scale = 25.4
    const samples = chain(workingSpline(scale), [0, 0.5, 1])
    const records = new Map()
    CylinderBoundaryPcurves.translateOrderedPcurveChain(samples, Math.PI * 2, 0, true, records)
    const intermediate = samples[0].pcurve
    const before = structuredClone(intermediate.controlPoints)
    // A sample outside this chain still holds the intermediate curve, so it is not private any more.
    const escaped = { parameter: 0.25, pcurve: intermediate, uv: [0, 0] }
    records.set(intermediate, [...samples, escaped])
    CylinderBoundaryPcurves.translateOrderedPcurveChain(samples, Math.PI * 2, 0, true, records)
    assert.deepEqual(intermediate.controlPoints, before)
    assert.notEqual(samples[0].pcurve, intermediate)
})

test('translated spline samples equal the adaptor evaluation of the translated coefficients', () => {
    const scale = 0.001
    const parameters = [0, 0.3, 0.5, 0.9, 1]
    for (const retainWorkingUvs of [true, false]) {
        const samples = chain(workingSpline(scale), parameters)
        CylinderBoundaryPcurves.translateOrderedPcurveChain(samples, -Math.PI * 2, 0, retainWorkingUvs)
        const pcurve = samples[0].pcurve
        for (const sample of samples) {
            const point = BsplineCurve.evaluateAdaptorPoint(pcurve.workingUnitPcurve, sample.parameter, pcurve.workingUnitPcurve.domain)
            const expected = WorkingUv.fromWorkingPoint(point, pcurve.parameterScaleFactor, retainWorkingUvs)
            assert.deepEqual(sample.uv, expected)
            assert.deepEqual(WorkingUv.read(sample.uv, [1, scale]), WorkingUv.read(expected, [1, scale]))
        }
    }
    const plain = workingSpline(1)
    delete plain.workingUnitPcurve
    delete plain.parameterScaleFactor
    const samples = chain(plain, parameters)
    CylinderBoundaryPcurves.translateOrderedPcurveChain(samples, Math.PI * 2, 1)
    for (const sample of samples) {
        assert.deepEqual(sample.uv, BsplineCurve.evaluateAdaptorPoint(samples[0].pcurve, sample.parameter, [0, 1]).slice(0, 2))
    }
})

test('the packed working spline writer equals evaluateUv followed by the working-unit read', () => {
    /**
     * Reference implementation of the cylinder wire adaptor's value2d before the packed writer.
     * @param {object} pcurve Stored pcurve.
     * @param {number} parameter Curve parameter.
     * @param {number} workingScale Working units per document V unit.
     * @returns {number[]} Working-unit UV.
     */
    const reference = (pcurve, parameter, workingScale) => {
        const uv = ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
        return WorkingUv.read(uv, [1, workingScale]) ?? [uv[0], uv[1] * workingScale]
    }
    const plain = workingSpline(1)
    delete plain.workingUnitPcurve
    delete plain.parameterScaleFactor
    const cases = [
        [workingSpline(1000), 1000],
        // A requested scale that differs from the retained one falls back to the document UV.
        [workingSpline(1000), 25.4],
        [workingSpline(0), 0],
        [workingSpline(-0), 0],
        [workingSpline(0), -0],
        [workingSpline(Number.NaN), Number.NaN],
        [{ ...workingSpline(2), parameterScaleFactor: [2, 2] }, 2],
        [plain, 1],
        [plain, 1000]
    ]
    for (const [pcurve, workingScale] of cases) {
        for (const parameter of [0, 0.2, 0.5, 0.7, 1]) {
            const out = new Float64Array(4)
            assert.equal(writeWorkingSplineUv(pcurve, parameter, workingScale, out, 1), true)
            assert.deepEqual([out[1], out[2]], reference(pcurve, parameter, workingScale))
            assert.equal(out[0], 0)
            assert.equal(out[3], 0)
        }
    }
    const declined = [
        { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0] },
        { ...workingSpline(2), parameterUnitScale: 0 },
        { ...plain, domain: undefined },
        { ...workingSpline(2), workingUnitPcurve: { ...workingSpline(2).workingUnitPcurve, domain: null } }
    ]
    for (const pcurve of declined) {
        const out = [7, 8]
        assert.equal(writeWorkingSplineUv(pcurve, 0.5, 2, out, 0), false)
        assert.deepEqual(out, [7, 8])
    }
})

test('cloned UVs share their unchanged provenance and stay independent of the source', () => {
    const scale = [1, 25.4]
    const pair = WorkingUv.create(1.5, 0.25, 1.5, 6.35, 1, 25.4)
    const retained = WorkingUv.retain([2.5, 0.5], [2.5, 12.7], scale)
    const external = WorkingUv.fromWorkingPoint([3.5, 25.4, 0], scale, true)
    for (const source of [pair, retained, external]) {
        const copy = WorkingUv.clone(source)
        assert.notEqual(copy, source)
        assert.deepEqual(copy, source)
        assert.deepEqual(WorkingUv.read(copy, scale), WorkingUv.read(source, scale))
        assert.notEqual(WorkingUv.read(copy, scale), null)
        const second = WorkingUv.clone(copy)
        assert.deepEqual(WorkingUv.read(second, scale), WorkingUv.read(source, scale))
        copy[1] += 1
        assert.equal(WorkingUv.read(copy, scale), null)
        assert.deepEqual(WorkingUv.read(second, scale), WorkingUv.read(source, scale))
        assert.notEqual(WorkingUv.read(source, scale), null)
    }
    const changed = WorkingUv.retain([4.5, 1], [4.5, 25.4], scale)
    changed[0] = -0
    assert.equal(WorkingUv.read(WorkingUv.clone(changed), scale), null)
})

test('curve-level circle segment counts agree inside and outside a private meshing scope', () => {
    const base = { linearDeflection: 0.1, angularDeflection: 0.5, minimumCurveLength: 0.05 }
    const records = [
        base,
        { ...base, lengthUnitScale: 25.4 },
        { ...base, lengthUnitScale: 0.001, workingLinearDeflection: 0.0002, workingDeflectionSource: 0.1 },
        { ...base, lengthUnitScale: 25.4, triangulationWorkingLocation: { uniformScale: 2 } },
        {
            ...base,
            lengthUnitScale: 25.4,
            triangulationWorkingLocation: { uniformScale: -0.5 },
            workingMinimumCurveLength: 2,
            workingMinimumCurveLengthSource: 0.05
        },
        { ...base, occurrenceLinearDeflection: 0.2, usesPreciseCurveMeshingSettings: true },
        Object.assign(Object.create({ lengthUnitScale: 1000, minimumCurveLength: 3 }), base),
        Object.defineProperty({ ...base }, 'lengthUnitScale', { value: 1000, enumerable: false })
    ]
    for (const settings of records) {
        for (const [radius, arc] of [
            [5, Math.PI / 3],
            [0.01, Math.PI * 2],
            [250, -Math.PI / 2],
            [0, 1]
        ]) {
            const outside = CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, arc, settings)
            const inside = StepMeshingScope.withPrivateStepMeshingInputs(() => {
                assert.equal(StepMeshingScope.hasUnobservedMeshingInput(), true)
                return CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, arc, settings)
            })
            assert.equal(inside, outside)
        }
    }
})

test('retained circle parameters still require the same radius and frame components', () => {
    const circle = { type: 'circle', radius: 2, origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    const point = CircleSampleParameters.retainEvaluatedParameter([2, 0, 0], circle, 0.75)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, { ...circle }), 0.75)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, { ...circle, radius: 3 }), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, { ...circle, yAxis: [0, -1, 0] }), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, { ...circle, zAxis: undefined }), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, undefined), null)
    point[0] = 2.5
    assert.equal(CircleSampleParameters.getRetainedParameter(point, circle), null)
})

test('point-in-polygon membership equals the inside flag of the full classification', () => {
    const polygons = [
        [
            [0, 0],
            [4, 0],
            [4, 3],
            [0, 3]
        ],
        [
            [0, 0],
            [2, 1],
            [4, 0],
            [3, 2],
            [4, 4],
            [2, 3],
            [0, 4],
            [1, 2]
        ],
        []
    ]
    const points = [
        [1, 1],
        [4, 1.5],
        [-1, 1],
        [2, 0],
        [0, 0],
        [2, 3.5],
        [-0, 2],
        [Number.NaN, 1],
        [2, Infinity]
    ]
    for (const polygon of polygons) {
        for (const point of points) {
            assert.equal(
                PlanarGeometry.pointInsidePolygon(point, polygon),
                PlanarGeometry.classifyPointAgainstPolygon2DCode(point, polygon) !== 0
            )
        }
    }
})
