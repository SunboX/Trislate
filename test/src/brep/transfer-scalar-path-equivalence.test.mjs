import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveStepLineEdgeEndpoints } from '../../../src/brep/transfer/line-edge-endpoints.mjs'
import { TransferredEdgeRange } from '../../../src/brep/transfer/transferred-edge-parameter-range.mjs'
import { transferParametricEdge } from '../../../src/brep/transfer/parametric-edge-transfer.mjs'
import { StepEdgeParameters } from '../../../src/brep/transfer/edge-parameter.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { PlacementTransform } from '../../../src/brep/placement/placement-transform.mjs'
import { transformDirection } from '../../../src/brep/placement/direction-transform.mjs'
import { resolveTransferredLineDirection } from '../../../src/brep/transfer/line-direction.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'

/**
 * Creates a deterministic pseudo-random generator so every run exercises the same varied inputs.
 * @param {number} seed Unsigned 32-bit seed.
 * @returns {function(): number} Generator of values in [0, 1).
 */
function random(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

/**
 * Computes the original edge interval for comparison with the scalar transfer.
 * @param {object|null|undefined} edge Transferred oriented edge.
 * @param {'edge'|'curve'} [parameterOrder='edge'] Requested traversal order.
 * @returns {number[]|null} Interval copy or null.
 */
function referenceEdgeRange(edge, parameterOrder = 'edge') {
    const range = edge?.transferredParameterRange
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || range[0] > range[1]) {
        return null
    }
    return parameterOrder !== 'curve' && edge.curveMatchesEdgeOrientation === false ? [range[1], range[0]] : range.slice()
}

/**
 * Computes the edge interval in working coordinates using a copy of the full options record.
 * @param {object|null|undefined} edge Transferred oriented edge.
 * @param {number} scale Requested working length scale.
 * @param {'edge'|'curve'} [parameterOrder='edge'] Requested traversal order.
 * @returns {number[]|null} Working interval copy or null.
 */
function referenceWorkingRange(edge, scale, parameterOrder = 'edge') {
    if (edge?.workingParameterScale !== scale) {
        return null
    }
    return referenceEdgeRange({ ...edge, transferredParameterRange: edge.workingParameterRange }, parameterOrder)
}

/**
 * Reference copy of the former resolveStepLineEdgeEndpoints, using the reference range helpers.
 * @param {object} edge Source topological edge.
 * @param {object|null} curve Described source line, or null to resolve it.
 * @param {object} options Transfer factor and output-unit options.
 * @param {number[][]|null} matrix Optional placement.
 * @returns {number[][]|null} Evaluated endpoints or null.
 */
function referenceLineEndpoints(edge, curve = null, options = {}, matrix = null) {
    curve ??= AnalyticGeometry.describeCurve(edge?.curve)
    const polyline = !curve && edge?.sourceCurveType === 'POLY_LOOP' && edge.curveType === 'LINE'
    if (!polyline && (curve?.type !== 'line' || !Array.isArray(curve.origin))) {
        return null
    }
    const scale = Number(options.workingLengthScale) || 1
    const polygonOrigin = polyline ? (edge.polylineCurveOrigin ?? edge.start)?.map((value) => value * scale) : null
    const polygonEnd = polyline ? (edge.polylineCurveEnd ?? edge.end)?.map((value) => value * scale) : null
    const polygonDelta = polygonOrigin && polygonEnd ? polygonEnd.map((value, axis) => value - polygonOrigin[axis]) : null
    const polygonLength = polygonDelta ? Math.sqrt(polygonDelta.reduce((sum, value) => sum + value * value, 0)) : 0
    let direction = polyline
        ? polygonLength > 0
            ? polygonDelta.map((value) => value / polygonLength)
            : null
        : resolveTransferredLineDirection(curve, scale)
    if (!direction || [edge?.start, edge?.end].some((point) => !Array.isArray(point) || !point.every(Number.isFinite))) {
        return null
    }
    let origin =
        polygonOrigin ??
        (curve.displacedLineTransfer?.scale === scale
            ? curve.displacedLineTransfer.workingOrigin.slice()
            : curve.origin.map((value) => value * scale))
    const retained = referenceEdgeRange(edge, 'curve')
    const workingRange = referenceWorkingRange(edge, scale, 'curve')
    const parameters = polyline
        ? [0, polygonLength]
        : (workingRange ??
          (retained
              ? retained.map((value) => value * scale)
              : [edge.start, edge.end].map((point) =>
                    point.reduce((sum, value, axis) => sum + (value * scale - origin[axis]) * direction[axis], 0)
                )))
    if (matrix) {
        const workingMatrix = options.workingGeometryOutput
            ? matrix
            : matrix.map((row, axis) => (axis < 3 ? [...row.slice(0, 3), row[3] * scale] : row))
        origin = PlacementTransform.transformPlacedPoint(origin, workingMatrix)
        direction = transformDirection(direction, matrix)
    }
    const outputScale = options.workingGeometryOutput ? 1 : scale
    return parameters.map((parameter) => origin.map((value, axis) => (parameter * direction[axis] + value) / outputScale))
}

/**
 * Builds an orthonormal rotation from three angles, with an optional translation row.
 * @param {function(): number} next Random generator.
 * @param {boolean} translationOnly Whether the rotation part stays identity.
 * @returns {number[][]} Four-row affine matrix.
 */
function placementMatrix(next, translationOnly) {
    const translation = [next() * 20 - 10, next() * 20 - 10, next() < 0.2 ? 0 : next() * 20 - 10]
    if (translationOnly) {
        return [
            [1, 0, 0, translation[0]],
            [0, 1, 0, translation[1]],
            [0, 0, 1, translation[2]],
            [0, 0, 0, 1]
        ]
    }
    const [a, b, c] = [next() * 6.28, next() * 6.28, next() * 6.28]
    const [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)]
    return [
        [cb * cc, -cb * sc, sb, translation[0]],
        [sa * sb * cc + ca * sc, -sa * sb * sc + ca * cc, -sa * cb, translation[1]],
        [-ca * sb * cc + sa * sc, ca * sb * sc + sa * cc, ca * cb, translation[2]],
        [0, 0, 0, 1]
    ]
}

/**
 * Picks a coordinate that sometimes is an exact or negative zero.
 * @param {function(): number} next Random generator.
 * @returns {number} Coordinate in document units.
 */
function coordinate(next) {
    const roll = next()
    if (roll < 0.1) {
        return 0
    }
    if (roll < 0.2) {
        return -0
    }
    return next() * 40 - 20
}

/**
 * Builds one varied line edge case for the endpoint equivalence test.
 * @param {function(): number} next Random generator.
 * @returns {{edge: object, curve: object|null, options: object, matrix: number[][]|null}} Case input.
 */
function lineCase(next) {
    const scale = [undefined, 1, 1000, 25.4][Math.floor(next() * 4)]
    const workingScale = Number(scale) || 1
    const start = [coordinate(next), coordinate(next), coordinate(next)]
    const end = [coordinate(next), coordinate(next), coordinate(next)]
    const edge = { start, end, curveMatchesEdgeOrientation: next() < 0.5 }
    const kind = next()
    let curve = null
    if (kind < 0.15) {
        edge.sourceCurveType = 'POLY_LOOP'
        edge.curveType = 'LINE'
        if (next() < 0.3) {
            edge.polylineCurveOrigin = start.map((value) => value + 1e-9)
        }
        if (next() < 0.1) {
            edge.end = start.slice()
        }
    } else {
        curve = { type: 'line', origin: [coordinate(next), coordinate(next), coordinate(next)] }
        curve.stepDirection = [next() - 0.5, next() - 0.5, next() < 0.2 ? 0 : next() - 0.5]
        curve.vectorMagnitude = next() < 0.5 ? 1 : next() * 5
        if (next() < 0.15) {
            curve.displacedLineTransfer = {
                scale: workingScale,
                workingOrigin: curve.origin.map((value) => value * workingScale + 1e-7),
                workingDirection: [0, 0.6, 0.8]
            }
        }
    }
    const range = next()
    if (range < 0.3) {
        edge.transferredParameterRange = [next() * 5 - 2, next() * 5 + 3]
    } else if (range < 0.45) {
        edge.transferredParameterRange = [4, 1]
    }
    if (next() < 0.3) {
        edge.workingParameterScale = next() < 0.8 ? workingScale : workingScale * 2
        edge.workingParameterRange = next() < 0.9 ? [next() * 100, next() * 100 + 100] : [Number.NaN, 1]
    }
    if (next() < 0.05) {
        edge.start = [1, Number.NaN, 2]
    } else if (next() < 0.05) {
        edge.end = [1, 2]
    }
    const options = { workingLengthScale: scale, workingGeometryOutput: next() < 0.3 }
    const placement = next()
    let matrix = null
    if (placement < 0.25) {
        matrix = placementMatrix(next, true)
    } else if (placement < 0.5) {
        matrix = placementMatrix(next, false)
    } else if (placement < 0.6) {
        // A scaled occurrence retains its orthogonal axes and multiplier for coordinate transformation.
        const rotation = placementMatrix(next, false)
        const uniformScale = next() < 0.5 ? 2.5 : -0.5
        matrix = rotation.map((row, axis) => (axis < 3 ? [...row.slice(0, 3).map((value) => value * uniformScale), row[3]] : row))
        matrix.homogeneousRotation = rotation.slice(0, 3).map((row) => row.slice(0, 3))
        matrix.uniformScale = uniformScale
    }
    return { edge, curve, options, matrix }
}

test('line edge endpoints match the former map/reduce implementation bit for bit', () => {
    const next = random(0x5e77)
    let evaluated = 0
    for (let index = 0; index < 4000; index += 1) {
        const { edge, curve, options, matrix } = lineCase(next)
        const expected = referenceLineEndpoints(edge, curve, options, matrix)
        const actual = resolveStepLineEdgeEndpoints(edge, curve, options, matrix)
        // deepStrictEqual compares numbers with Object.is, so signed zeros must also match.
        assert.deepStrictEqual(actual, expected, `case ${index}`)
        if (expected) {
            evaluated += 1
        }
    }
    assert.ok(evaluated > 2500, `only ${evaluated} cases produced endpoints`)
})

test('line edge endpoints keep the generic path for holes, subclasses and odd matrix shapes', () => {
    /** Array subclass whose map() keeps the subclass species. */
    class TaggedArray extends Array {}
    const curve = { type: 'line', origin: [1, -0, 2], stepDirection: [0, 0, 1], vectorMagnitude: 1 }
    const holed = [1, 2, 3]
    delete holed[1]
    const cases = [
        { edge: { start: [0, 0, 1], end: [0, 0, 4] }, curve: { ...curve, origin: TaggedArray.from([1, -0, 2]) } },
        { edge: { start: TaggedArray.from([0, 0, 1]), end: [0, 0, 4] }, curve },
        {
            edge: { start: [0, 0, 1], end: [0, 0, 4], transferredParameterRange: [1, 2] },
            curve,
            matrix: [
                [1, 0, 0, 1],
                [0, 1, 0, 2],
                [0, 0, 1, 3]
            ]
        },
        {
            edge: { start: [0, 0, 1], end: [0, 0, 4] },
            curve,
            matrix: [
                [1, 0, 0],
                [0, 1, 0, 2],
                [0, 0, 1, 3],
                [0, 0, 0, 1]
            ]
        },
        { edge: { start: holed, end: [0, 0, 4] }, curve }
    ]
    for (const [index, { edge, curve: source, matrix = null }] of cases.entries()) {
        const options = { workingLengthScale: 10 }
        assert.deepStrictEqual(
            resolveStepLineEdgeEndpoints(edge, source, options, matrix),
            referenceLineEndpoints(edge, source, options, matrix),
            `case ${index}`
        )
    }
})

test('working edge ranges match the former spread-copy semantics', () => {
    const prototypeFlag = Object.create({ curveMatchesEdgeOrientation: false })
    const hiddenFlag = {}
    Object.defineProperty(hiddenFlag, 'curveMatchesEdgeOrientation', { value: false, enumerable: false })
    const ranges = [[1, 2], [2, 1], [-0, 0], [0, -0], [1, Number.NaN], [1, 2, 3], 'ab', null, undefined, [3, 3]]
    const flags = [true, false, undefined]
    for (const range of ranges) {
        for (const flag of flags) {
            for (const base of [{}, prototypeFlag, hiddenFlag]) {
                for (const scale of [1, 1000]) {
                    // Inherited and non-enumerable flags are absent from a spread copy; own flags are copied.
                    const edge = Object.create(Object.getPrototypeOf(base), Object.getOwnPropertyDescriptors(base))
                    if (flag !== undefined && base !== hiddenFlag) {
                        edge.curveMatchesEdgeOrientation = flag
                    }
                    edge.workingParameterScale = 1000
                    edge.workingParameterRange = range
                    edge.transferredParameterRange = range
                    for (const order of ['edge', 'curve']) {
                        const actual = TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, scale, order)
                        assert.deepStrictEqual(actual, referenceWorkingRange(edge, scale, order))
                        assert.deepStrictEqual(TransferredEdgeRange.resolveEdgeParameterRange(edge, order), referenceEdgeRange(edge, order))
                        if (actual) {
                            assert.notEqual(actual, range, 'a resolved interval is a fresh copy')
                        }
                    }
                }
            }
        }
    }
    assert.equal(TransferredEdgeRange.resolveWorkingEdgeParameterRange(null, 1), null)
    assert.equal(TransferredEdgeRange.resolveEdgeParameterRange(undefined), null)
})

/**
 * Supplies linked transfer ownership independently of the synthetic descriptor's numerical values.
 * @returns {object} Linked STEP B-spline entity.
 */
function ownerEntity() {
    return StepEntityLinker.link(
        parseStep(`ISO-10303-21; HEADER; ENDSEC; DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));
        #2=CARTESIAN_POINT('',(2.,0.,0.));
        #3=B_SPLINE_CURVE_WITH_KNOTS('',1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);
        ENDSEC; END-ISO-10303-21;`)
    ).entities.get(3)
}

/**
 * Creates a clamped cubic curve whose endpoint projections need the iterative solver.
 * @returns {object} B-spline descriptor in document units.
 */
function cubicCurve() {
    return {
        type: 'bspline_curve',
        degree: 3,
        domain: [0, 2],
        knots: [0, 1, 2],
        multiplicities: [4, 1, 4],
        knotVector: [0, 0, 0, 0, 1, 2, 2, 2, 2],
        controlPoints: [
            [0, 0, 0],
            [0.5, 0.4, 0],
            [1.2, 0.5, 0.1],
            [1.6, -0.2, 0.2],
            [2, 0, 0]
        ]
    }
}

/**
 * Runs an operation with the curve owned by a private serial STEP transfer.
 * @template T
 * @param {object} curve Read-only descriptor to own.
 * @param {function(): T} operation Transfer operation.
 * @returns {T} Operation result.
 */
function withPrivateCurve(curve, operation) {
    const entity = ownerEntity()
    return StepMeshingScope.withPrivateStepMeshingInputs(() =>
        StepGeometryScope.withScope(() => {
            StepGeometryScope.resolveDescriptor('curve', entity, () => curve)
            return operation()
        })
    )
}

/**
 * Runs transferParametricEdge while recording the projection options and the keys read from them.
 * In reference mode each projection instead receives the former spread copy of the caller options.
 * @param {object} edge Source edge.
 * @param {object} curve Source curve descriptor.
 * @param {object} options Caller transfer options.
 * @param {boolean} reference Whether to substitute the former spread copy.
 * @returns {{range: number[], reads: Set<string|symbol>, received: object[]}} Transfer range and observations.
 */
function transferWithSpy(edge, curve, options, reference) {
    const original = StepEdgeParameters.projectStepBsplineEdgeParameter
    const reads = new Set()
    const received = []
    StepEdgeParameters.projectStepBsplineEdgeParameter = function (source, point, projectionOptions) {
        received.push(projectionOptions)
        let passed = projectionOptions
        if (reference) {
            const scale = options.lengthUnitScale ?? 1
            const copy = { ...options, modelPrecision: options.modelPrecision ?? 1e-3 / scale }
            passed = Object.isFrozen(projectionOptions) ? Object.freeze(copy) : copy
        }
        const observed = new Proxy(passed, {
            get(target, key, receiver) {
                reads.add(key)
                return Reflect.get(target, key, receiver)
            },
            has(target, key) {
                reads.add(key)
                return Reflect.has(target, key)
            }
        })
        return original.call(this, source, point, observed)
    }
    try {
        return { range: transferParametricEdge(edge, options, curve).range, reads, received }
    } finally {
        StepEdgeParameters.projectStepBsplineEdgeParameter = original
    }
}

test('B-spline vertex projection receives the same fields as the former settings spread', () => {
    const hiddenCache = { lengthUnitScale: 10 }
    Object.defineProperty(hiddenCache, 'stepEdgeParameterCache', { value: new Map(), enumerable: false })
    const variants = [
        () => ({
            lengthUnitScale: 1000,
            modelPrecision: 1e-7,
            stepEdgeParameterCache: new Map(),
            linearDeflection: 0.1,
            edgePointOverrides: new Map()
        }),
        () => ({ lengthUnitScale: 25.4, stepEdgeParameterCache: new Map() }),
        () => ({ lengthUnitScale: 1 }),
        () => Object.assign(Object.create({ lengthUnitScale: 1000, stepEdgeParameterCache: new Map() }), { modelPrecision: 1e-6 }),
        () => hiddenCache
    ]
    const point = (x, y, z) => [x, y, z]
    for (const privateInput of [false, true]) {
        for (const [variantIndex, variant] of variants.entries()) {
            for (const matches of [true, false]) {
                const curve = cubicCurve()
                const edge = { start: point(0, 0, 0), end: point(2.0000001, 0, 0), curveMatchesEdgeOrientation: matches }
                const run = (reference) => {
                    const options = variant()
                    const cacheBefore = Object.getOwnPropertyDescriptor(options, 'stepEdgeParameterCache')?.value ?? null
                    const transfer = () => transferWithSpy(edge, curve, options, reference)
                    const result = privateInput ? withPrivateCurve(curve, transfer) : transfer()
                    const cache = options.stepEdgeParameterCache
                    return {
                        result,
                        options,
                        cacheEntries: cache instanceof Map ? [...cache] : null,
                        ownCacheAdded: !cacheBefore && Object.hasOwn(options, 'stepEdgeParameterCache')
                    }
                }
                const expected = run(true)
                const actual = run(false)
                const label = `variant ${variantIndex}, private ${privateInput}, matches ${matches}`
                assert.deepStrictEqual(actual.result.range, expected.result.range, label)
                assert.deepStrictEqual(actual.cacheEntries, expected.cacheEntries, label)
                assert.equal(actual.ownCacheAdded, false, `${label}: caller options gain no cache`)
                assert.equal(actual.result.received.length, 2, label)
                assert.equal(Object.isFrozen(actual.result.received[0]), privateInput, label)
                // The projection reads only the four copied fields, so a narrower copy cannot change a decision.
                for (const key of actual.result.reads) {
                    assert.ok(
                        ['surfaceProjectionResult', 'stepEdgeParameterCache', 'lengthUnitScale', 'modelPrecision'].includes(key),
                        `${label}: read ${String(key)}`
                    )
                }
                for (const key of expected.result.reads) {
                    assert.ok(
                        ['surfaceProjectionResult', 'stepEdgeParameterCache', 'lengthUnitScale', 'modelPrecision'].includes(key),
                        `${label}: reference read ${String(key)}`
                    )
                }
                const scale = actual.options.lengthUnitScale ?? 1
                const spread = { ...actual.options, modelPrecision: actual.options.modelPrecision ?? 1e-3 / scale }
                for (const received of actual.result.received) {
                    for (const key of ['lengthUnitScale', 'modelPrecision', 'surfaceProjectionResult']) {
                        assert.ok(Object.is(received[key], spread[key]), `${label}: ${key}`)
                    }
                    if (spread.stepEdgeParameterCache instanceof Map) {
                        assert.equal(received.stepEdgeParameterCache, spread.stepEdgeParameterCache, `${label}: shared cache`)
                    }
                }
            }
        }
    }
})
