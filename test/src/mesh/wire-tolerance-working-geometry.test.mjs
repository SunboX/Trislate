import assert from 'node:assert/strict'
import test from 'node:test'

import { BsplineWireTolerances } from '../../../src/mesh/sampler/bspline/wires/tolerances.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { measureSharedParameterPcurveTolerance } from '../../../src/mesh/sampler/pcurves/shared-parameter-validation.mjs'
import { createValidationSurfaceContext } from '../../../src/mesh/validation-adaptor-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

const CUBIC_KNOTS = [0, 0, 0, 0, 1, 1, 1, 1]

/**
 * Builds a gently curved bicubic support over the unit parameter square.
 * @returns {object} New B-spline surface descriptor.
 */
function buildSurface() {
    return {
        type: 'bspline_surface',
        uDegree: 3,
        vDegree: 3,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: CUBIC_KNOTS.slice(),
        vKnotVector: CUBIC_KNOTS.slice(),
        controlPoints: Array.from({ length: 4 }, (_, u) =>
            Array.from({ length: 4 }, (_, v) => [u / 3 + 0.01 * v, v / 3, 0.07 * ((u * v) % 3) - 0.013 * u])
        ),
        weights: null
    }
}

/**
 * Builds a cubic 3D curve that runs close to, but not exactly on, the support.
 * @param {number} offset Normal offset of the interior poles in source units.
 * @returns {object} New B-spline curve descriptor.
 */
function buildCurve(offset) {
    return {
        type: 'bspline_curve',
        degree: 3,
        knotVector: CUBIC_KNOTS.slice(),
        domain: [0, 1],
        controlPoints: [
            [0.04, 0.07, 0.001],
            [0.31, 0.24, 0.02 + offset],
            [0.55, 0.41, 0.05 - offset],
            [0.83, 0.62, 0.012]
        ],
        weights: null
    }
}

/**
 * Builds the retained cubic pcurve of a curve on the support.
 * @returns {object} New 2D B-spline descriptor.
 */
function buildPcurve() {
    return {
        type: 'bspline_curve',
        degree: 3,
        knotVector: CUBIC_KNOTS.slice(),
        domain: [0, 1],
        controlPoints: [
            [0.1, 0.2],
            [0.35, 0.33],
            [0.6, 0.5],
            [0.9, 0.7]
        ],
        weights: null
    }
}

/**
 * Builds edge occurrences and retained chains for one wire: two B-spline edges with B-spline
 * pcurves (one traversed against its parameter direction) and one with a straight pcurve.
 * @param {(kind: 'curve', index: number, descriptor: object) => object} wrapCurve Supplies `edge.curve` for a descriptor.
 * @returns {{edges: object[], chains: object[][]}} Wire input in traversal order.
 */
function buildWire(wrapCurve) {
    const pcurve = buildPcurve()
    const line = { type: 'line', origin: [0.1, 0.2], direction: [0.5, 0.3] }
    const descriptors = [buildCurve(0.003), buildCurve(-0.0004), buildCurve(0.0011)]
    const edges = descriptors.map((descriptor, index) => ({
        id: 101 + index,
        startVertexId: 201 + index,
        endVertexId: 202 + index,
        curve: wrapCurve('curve', index, descriptor)
    }))
    const chains = [
        [
            { parameter: 0.1, pcurve, uv: [0, 0] },
            { parameter: 0.85, pcurve, uv: [0, 0] }
        ],
        [
            { parameter: 0.9, pcurve, uv: [0, 0] },
            { parameter: -0, pcurve, uv: [0, 0] }
        ],
        [
            { parameter: 0.2, pcurve: line, uv: [0, 0] },
            { parameter: 0.7, pcurve: line, uv: [0, 0] }
        ]
    ]
    return { edges, chains }
}

/**
 * Former behavior: the working geometry of BsplinePcurveWalk, one validation per edge and the
 * monotone edge and vertex maxima.
 * @param {object[]} edges Edge occurrences.
 * @param {object[]} curves 3D curve descriptor of each edge.
 * @param {object[][]} chains Retained chains.
 * @param {object} surface Source-unit support.
 * @param {object} settings Transfer settings.
 * @param {{edgeToleranceById: Map<number, number>, vertexToleranceById: Map<number, number>, scale: number}} state Mutable tolerances.
 * @returns {void}
 */
function referenceUpdate(edges, curves, chains, surface, settings, state) {
    const raise = (map, id, value) => {
        if (Number.isFinite(id) && Number.isFinite(value) && value > (map.get(id) ?? 0)) {
            map.set(id, value)
        }
    }
    for (let i = 0; i < edges.length; i += 1) {
        const working = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curves[i], surface, settings)
        const first = chains[i][0].parameter
        const last = chains[i].at(-1).parameter
        const tolerance = measureSharedParameterPcurveTolerance(
            working.curve,
            working.surface,
            chains[i][0].pcurve,
            { domain: first <= last ? [first, last] : [last, first] },
            createValidationSurfaceContext(working.surface)
        )
        if (tolerance === null) {
            continue
        }
        raise(state.edgeToleranceById, edges[i].id, Math.max(1e-7, tolerance) / state.scale)
        const retained = state.edgeToleranceById.get(edges[i].id)
        raise(state.vertexToleranceById, edges[i].startVertexId, retained)
        raise(state.vertexToleranceById, edges[i].endVertexId, retained)
    }
}

/**
 * Creates tolerance state with one pre-existing larger edge tolerance.
 * @param {number} scale State scale.
 * @returns {{edgeToleranceById: Map<number, number>, vertexToleranceById: Map<number, number>, scale: number}} New state.
 */
function initialState(scale) {
    return { edgeToleranceById: new Map([[102, 0.5]]), vertexToleranceById: new Map([[203, 1e-7]]), scale }
}

/**
 * Asserts two numeric maps hold the same entries in the same insertion order, comparing values with Object.is.
 * @param {Map<number, number>} actual Map produced by the production code.
 * @param {Map<number, number>} expected Map produced by the reference.
 * @returns {void}
 */
function assertSameMap(actual, expected) {
    assert.deepEqual([...actual.keys()], [...expected.keys()])
    for (const [id, value] of expected) {
        assert.ok(Object.is(actual.get(id), value), `entry ${id}: ${actual.get(id)} !== ${value}`)
    }
}

// Unit scales, including the coercions of `Math.max(Number(scale) || 1, 1e-12)`.
const SCALES = [undefined, 1, 25.4, 0.001, 0, Number.NaN, '25.4', -2, 1 + Number.EPSILON]

for (const lengthUnitScale of SCALES) {
    test(`foreign descriptors measure the former working geometry, lengthUnitScale ${String(lengthUnitScale)}`, () => {
        const surface = buildSurface()
        const { edges, chains } = buildWire((kind, index, descriptor) => ({ repairedBsplineCurve: descriptor }))
        const curves = edges.map((edge) => edge.curve.repairedBsplineCurve)
        const settings = { lengthUnitScale, modelPrecision: 1e-7, workingModelPrecision: 2e-7 }
        const scale = Math.max(Number(lengthUnitScale) || 1, 1e-12)
        const expected = initialState(scale)
        referenceUpdate(edges, curves, chains, surface, settings, expected)
        const actual = initialState(scale)
        const before = JSON.stringify([surface, curves, chains])
        BsplineWireTolerances.updateWireTolerances(edges, chains, surface, settings, actual)
        assertSameMap(actual.edgeToleranceById, expected.edgeToleranceById)
        assertSameMap(actual.vertexToleranceById, expected.vertexToleranceById)
        // The inputs, including the source poles that the working copies scale, stay unchanged.
        assert.equal(JSON.stringify([surface, curves, chains]), before)
        assert.ok(expected.edgeToleranceById.size >= 3)
    })

    test(`owned descriptors of a private import keep the former tolerances on every replay, lengthUnitScale ${String(lengthUnitScale)}`, () => {
        StepMeshingScope.withPrivateStepMeshingInputs(() =>
            StepGeometryScope.withScope(() => {
                const surface = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, buildSurface)
                const { edges, chains } = buildWire((kind, index, descriptor) => {
                    const entity = { linkedArgs: retainLinkedStepArguments([index]) }
                    StepGeometryScope.resolveDescriptor(kind, entity, () => descriptor)
                    return entity
                })
                const curves = edges.map((edge) => StepGeometryScope.resolveDescriptor('curve', edge.curve, () => null))
                assert.ok(curves.every((curve) => StepGeometryScope.descriptorOwner(curve) !== null))
                assert.ok(createValidationSurfaceContext(surface) !== null)
                const settings = { lengthUnitScale }
                const scale = Math.max(Number(lengthUnitScale) || 1, 1e-12)
                // All three passes reuse the working copies. Each must give the same measurements as a fresh copy.
                for (let replay = 0; replay < 3; replay += 1) {
                    const expected = initialState(scale)
                    referenceUpdate(edges, curves, chains, surface, settings, expected)
                    const actual = initialState(scale)
                    BsplineWireTolerances.updateWireTolerances(edges, chains, surface, settings, actual)
                    assertSameMap(actual.edgeToleranceById, expected.edgeToleranceById)
                    assertSameMap(actual.vertexToleranceById, expected.vertexToleranceById)
                }
                assert.deepEqual(curves[0].controlPoints, buildCurve(0.003).controlPoints)
            })
        )
    })
}

test('an edge already above its measured tolerance keeps that value and still raises its vertices', () => {
    const surface = buildSurface()
    const { edges, chains } = buildWire((kind, index, descriptor) => ({ repairedBsplineCurve: descriptor }))
    const state = initialState(1)
    BsplineWireTolerances.updateWireTolerances(edges, chains, surface, { lengthUnitScale: 1 }, state)
    assert.equal(state.edgeToleranceById.get(102), 0.5)
    assert.equal(state.vertexToleranceById.get(202), Math.max(state.edgeToleranceById.get(101), 0.5))
    assert.equal(state.vertexToleranceById.get(203), 0.5)
})

test('private validation shares only the 3D stations across faces and resets for changed trims or units', () => {
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        StepGeometryScope.withScope(() => {
            const { edges, chains } = buildWire((kind, index, descriptor) => {
                const entity = { linkedArgs: retainLinkedStepArguments([index]) }
                StepGeometryScope.resolveDescriptor(kind, entity, () => descriptor)
                return entity
            })
            const curves = edges.map((edge) => StepGeometryScope.resolveDescriptor('curve', edge.curve, () => null))
            for (const [offset, scale, upper] of [[0, 1, 0.85], [0.07, 1, 0.85], [0.09, 1, 0.51], [0.04, 25.4, 0.51], [0.01, 25.4, 0.51]]) {
                const surface = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => {
                    const descriptor = buildSurface()
                    descriptor.controlPoints[1][1][2] += offset
                    return descriptor
                })
                chains[0][1].parameter = upper
                const settings = { lengthUnitScale: scale }
                const expected = initialState(scale)
                const actual = initialState(scale)
                referenceUpdate(edges, curves, chains, surface, settings, expected)
                BsplineWireTolerances.updateWireTolerances(edges, chains, surface, settings, actual)
                assertSameMap(actual.edgeToleranceById, expected.edgeToleranceById)
                assertSameMap(actual.vertexToleranceById, expected.vertexToleranceById)
            }
        })
    )
})

test('incomplete parameter validation cannot publish a partially initialized reference curve', () => {
    const curve = buildCurve(0.003)
    const pcurve = buildPcurve()
    const reference = { points: null }
    const surface = buildSurface()
    let calls = 0
    const invalid = measureSharedParameterPcurveTolerance(curve, surface, pcurve, {
        evaluateUv: (parameter) => [parameter, ++calls === 5 ? NaN : 0]
    }, null, reference)
    assert.equal(invalid, null)
    assert.equal(calls, 5)
    assert.equal(reference.points, null)
    const expected = measureSharedParameterPcurveTolerance(curve, surface, pcurve)
    assert.ok(Number.isFinite(expected))
    assert.equal(measureSharedParameterPcurveTolerance(curve, surface, pcurve, {}, null, reference), expected)
    assert.equal(reference.points.length, 23 * 3)
    const snapshot = reference.points.slice()
    assert.equal(measureSharedParameterPcurveTolerance(curve, surface, pcurve, {}, null, reference), expected)
    assert.deepEqual(reference.points, snapshot)
})
