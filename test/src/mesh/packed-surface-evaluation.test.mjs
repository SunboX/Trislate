import assert from 'node:assert/strict'
import test from 'node:test'

import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import {
    copyDerivativeState,
    evaluateBsplineSurfaceAdaptorDerivativeState,
    evaluateBsplineSurfaceAdaptorDerivativeStateInto
} from '../../../src/brep/surfaces/bspline/adaptors/surface-adaptor-state.mjs'
import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { resolveExtremaIsoSampleCounts } from '../../../src/brep/surfaces/bspline/extrema/extrema-iso-degeneration.mjs'
import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { BsplineProjectionResolution } from '../../../src/brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { GeometryMath } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'

const UNCLAMPED = Object.freeze({ clampUv: false })
const VECTORS = ['point', 'tangentU', 'tangentV', 'secondU', 'crossDerivative', 'secondV']

/**
 * Builds a clamped tensor surface with unequal spans, a repeated interior U knot and optional weights.
 * @param {number} uDegree U degree.
 * @param {number} vDegree V degree.
 * @param {boolean} rational Whether to attach non-uniform weights.
 * @param {boolean} [collapsedFirstRow=false] Whether every pole of the first U row coincides (a singular iso).
 * @returns {object} B-spline surface descriptor.
 */
function createSurface(uDegree, vDegree, rational, collapsedFirstRow = false) {
    const uCount = uDegree + 4
    const vCount = vDegree + 3
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uKnotVector: [...new Array(uDegree + 1).fill(-0.7), -0.13, 0.42, 0.42, ...new Array(uDegree + 1).fill(1.3)],
        vKnotVector: [...new Array(vDegree + 1).fill(-0.3), 0.27, 0.81, ...new Array(vDegree + 1).fill(1.7)],
        uDomain: [-0.7, 1.3],
        vDomain: [-0.3, 1.7],
        uPeriodic: false,
        vPeriodic: false,
        controlPoints: Array.from({ length: uCount }, (_, u) =>
            Array.from({ length: vCount }, (_, v) =>
                collapsedFirstRow && u === 0 ? [0.25, -0.5, 0.75] : [u * 0.73, v * 1.13, Math.sin(u * 0.9 + v * 0.7)]
            )
        ),
        weights: rational
            ? Array.from({ length: uCount }, (_, u) => Array.from({ length: vCount }, (_, v) => 0.7 + ((u + 2 * v) % 5) * 0.13))
            : null
    }
}

/**
 * Lists sample parameters covering knots, bounds, outside points, signed zero and NaN.
 * @returns {number[][]} UV pairs.
 */
function sampleUvs() {
    const uValues = [-0.71, -0.7, -0.13, -0, 0, 0.35, 0.42, 1.3, 1.31, Number.NaN]
    const vValues = [-0.31, -0.3, 0, 0.27, 0.71, 0.81, 1.7, 1.71]
    return uValues.flatMap((u) => vValues.map((v) => [u, v]))
}

/**
 * Serializes a value with signed zeros kept distinct, for bitwise result comparisons.
 * @param {unknown} value Result or trace.
 * @returns {string} Stable JSON text.
 */
function exact(value) {
    return JSON.stringify(value, (key, item) => {
        if (typeof item === 'number' && Object.is(item, -0)) {
            return '-0'
        }
        if (typeof item === 'number' && !Number.isFinite(item)) {
            return String(item)
        }
        if (ArrayBuffer.isView(item)) {
            return Array.from(item)
        }
        return item
    })
}

/**
 * Asserts that packed storage holds an owned derivative state; absent vectors must be zeros.
 * @param {Float64Array} packed Packed state.
 * @param {object} owned Owned state.
 * @param {string} label Assertion context.
 * @returns {void}
 */
function assertPackedState(packed, owned, label) {
    VECTORS.forEach((name, vector) => {
        const expected = owned[name] ?? [0, 0, 0]
        for (let axis = 0; axis < 3; axis += 1) {
            assert.ok(Object.is(packed[vector * 3 + axis], expected[axis]), `${label} ${name}[${axis}]`)
        }
    })
}

test('packed cached derivative state matches the owning state bit for bit, with zeros for absent orders', () => {
    for (const [uDegree, vDegree] of [
        [1, 1],
        [2, 3],
        [3, 3]
    ]) {
        for (const rational of [false, true]) {
            const surface = createSurface(uDegree, vDegree, rational)
            for (const order of [0, 1, 2]) {
                const packed = new Float64Array(18).fill(7)
                withBsplineSurfaceEvaluationContext(surface, () => {
                    for (const uv of sampleUvs()) {
                        const owned = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, order, UNCLAMPED)
                        const written = CachedSurfaceEvaluation.evaluateCachedDerivativeStateInto(surface, uv, order, UNCLAMPED, packed)
                        assert.equal(written, owned !== null, `availability at ${uv}`)
                        if (owned) {
                            assertPackedState(packed, owned, `degree ${uDegree}/${vDegree} rational ${rational} order ${order} UV ${uv}`)
                        }
                    }
                })
            }
        }
    }
    const empty = { ...createSurface(2, 2, false), controlPoints: [] }
    assert.equal(CachedSurfaceEvaluation.evaluateCachedDerivativeState(empty, [0, 0], 1, UNCLAMPED), null)
    assert.equal(CachedSurfaceEvaluation.evaluateCachedDerivativeStateInto(empty, [0, 0], 1, UNCLAMPED, new Float64Array(18)), false)
})

test('packed cached point reads UV at an offset and may write behind it in the same array', () => {
    for (const rational of [false, true]) {
        const surface = createSurface(3, 2, rational)
        withBsplineSurfaceEvaluationContext(surface, () => {
            for (const uv of sampleUvs()) {
                const expected = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, UNCLAMPED)
                // One grid slot: U, V, then the XYZ written over the following three entries.
                const slot = new Float64Array(9).fill(5)
                slot[4] = uv[0]
                slot[5] = uv[1]
                const written = CachedSurfaceEvaluation.evaluateCachedPointInto(surface, slot, 4, UNCLAMPED, slot, 6)
                assert.equal(written, expected !== null, `availability at ${uv}`)
                if (expected) {
                    assert.equal(exact(Array.from(slot.subarray(6, 9))), exact(expected), `rational ${rational} UV ${uv}`)
                    assert.ok(Object.is(slot[4], uv[0]) && Object.is(slot[5], uv[1]), 'the UV is left unchanged')
                }
            }
        })
    }
})

test('packed adaptor state copies the boundary-local state and evaluates interiors through the cache', () => {
    for (const rational of [false, true]) {
        const surface = createSurface(3, 3, rational)
        const packed = new Float64Array(18)
        withBsplineSurfaceEvaluationContext(surface, () => {
            for (const uv of sampleUvs()) {
                for (const order of [1, 2]) {
                    const owned = evaluateBsplineSurfaceAdaptorDerivativeState(surface, uv, order)
                    const written = evaluateBsplineSurfaceAdaptorDerivativeStateInto(surface, uv, order, packed)
                    assert.equal(written, owned !== null, `availability at ${uv}`)
                    if (owned) {
                        assertPackedState(packed, owned, `rational ${rational} order ${order} UV ${uv}`)
                    }
                }
            }
        })
    }
    const packed = new Float64Array(18).fill(9)
    copyDerivativeState({ point: [1, -0, 3], tangentU: [4, 5, 6] }, packed)
    assert.equal(exact(packed), exact([1, -0, 3, 4, 5, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))
})

/**
 * Newton projection baseline that uses separate arrays for each evaluation.
 * It evaluates the same adaptor calls in the same order, so a fresh adaptor scope must
 * reproduce every result and trace bit of the packed solver.
 * @param {object} surface B-spline surface descriptor.
 * @param {number[]} curvePoint Fixed source-curve point.
 * @param {number[]} seedUv Initial UV seed.
 * @param {object} options Ordered projection options.
 * @returns {object|null} Ordered solve result or null.
 */
function referenceNewton(surface, curvePoint, seedUv, options) {
    const onBoundary = (uv) =>
        surface?.type === 'bspline_surface' &&
        (uv?.[0] === surface.uDomain?.[0] ||
            uv?.[0] === surface.uDomain?.[1] ||
            uv?.[1] === surface.vDomain?.[0] ||
            uv?.[1] === surface.vDomain?.[1])
    const derivatives = (uv, order) =>
        (onBoundary(uv)
            ? CachedSurfaceEvaluation.evaluateLocalDerivativeState(surface, uv, UNCLAMPED)
            : CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, order, UNCLAMPED)) ??
        BsplineSurface.evaluateDerivativeState(surface, uv, order, UNCLAMPED)
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const precision = BsplineProjectionResolution.resolveProjectionPrecision(options)
    const tolerance = BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(surface, seedUv, precision)
    const bounds = [
        [surface.uDomain[0] - tolerance[0], surface.uDomain[1] + tolerance[0]],
        [surface.vDomain[0] - tolerance[1], surface.vDomain[1] + tolerance[1]]
    ]
    let currentU = seedUv[0]
    let currentV = seedUv[1]
    const seed = [currentU, currentV]
    const seedPoint = CachedSurfaceEvaluation.evaluateCachedPoint(surface, seed, UNCLAMPED)
    let firstPoint = seedPoint
    if (!firstPoint) {
        const state = derivatives(seed, 0)
        firstPoint = CachedSurfaceEvaluation.evaluateCachedPoint(surface, seed, UNCLAMPED) ?? state.point
    }
    const firstDistance = GeometryMath.pointDistanceSquared(curvePoint, firstPoint)
    const trace = options.onNewtonTrace
        ? {
              seedUv: seed.slice(),
              curvePoint: curvePoint.slice(),
              precision,
              extendedBounds: bounds.map((range) => range.slice()),
              firstResidual: [curvePoint[0] - firstPoint[0], curvePoint[1] - firstPoint[1], curvePoint[2] - firstPoint[2]],
              steps: [],
              result: 0,
              solutionUv: null
          }
        : null
    for (let iteration = 0; iteration < 25; iteration += 1) {
        const uv = [currentU, currentV]
        const prepared = iteration === 0 && seedPoint ? seedPoint : undefined
        const state = derivatives(uv, 2)
        const statePoint = prepared ?? CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, UNCLAMPED) ?? state.point
        const { tangentU, tangentV, secondU, secondV, crossDerivative } = state
        const nx = tangentU[1] * tangentV[2] - tangentU[2] * tangentV[1]
        const ny = tangentU[2] * tangentV[0] - tangentU[0] * tangentV[2]
        const nz = tangentU[0] * tangentV[1] - tangentU[1] * tangentV[0]
        const uu = dot(tangentU, tangentU)
        const vv = dot(tangentV, tangentV)
        const nn = nx * nx + ny * ny + nz * nz
        if (!Number.isFinite(nn) || nn < 1e-10) {
            break
        }
        const value =
            prepared === undefined ? statePoint : (CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, UNCLAMPED) ?? statePoint)
        const rx = curvePoint[0] - value[0]
        const ry = curvePoint[1] - value[1]
        const rz = curvePoint[2] - value[2]
        const uvDot = dot(tangentU, tangentV)
        const rSu = rx * secondU[0] + ry * secondU[1] + rz * secondU[2]
        const rSv = rx * secondV[0] + ry * secondV[1] + rz * secondV[2]
        const rSuv = rx * crossDerivative[0] + ry * crossDerivative[1] + rz * crossDerivative[2]
        const det = -nn + vv * rSu + uu * rSv - 2 * rSuv * uvDot + rSuv * rSuv - rSu * rSv
        if (!Number.isFinite(det) || Math.abs(det) < 1e-10) {
            break
        }
        const dux = ny * tangentV[2] - nz * tangentV[1] + tangentU[0] * rSv - tangentV[0] * rSuv
        const duy = nz * tangentV[0] - nx * tangentV[2] + tangentU[1] * rSv - tangentV[1] * rSuv
        const duz = nx * tangentV[1] - ny * tangentV[0] + tangentU[2] * rSv - tangentV[2] * rSuv
        const dvx = tangentU[1] * nz - tangentU[2] * ny + tangentV[0] * rSu - tangentU[0] * rSuv
        const dvy = tangentU[2] * nx - tangentU[0] * nz + tangentV[1] * rSu - tangentU[1] * rSuv
        const dvz = tangentU[0] * ny - tangentU[1] * nx + tangentV[2] * rSu - tangentU[2] * rSuv
        const inverse = 1 / det
        const stepU = (rx * dux + ry * duy + rz * duz) * inverse
        const stepV = (rx * dvx + ry * dvy + rz * dvz) * inverse
        trace?.steps.push({
            iteration,
            uv: [currentU, currentV],
            point: statePoint.slice(),
            residual: [rx, ry, rz],
            tangentU: tangentU.slice(),
            tangentV: tangentV.slice(),
            secondU: secondU.slice(),
            secondV: secondV.slice(),
            crossDerivative: crossDerivative.slice(),
            discriminant: det,
            delta: [stepU, stepV]
        })
        currentU += stepU
        currentV += stepV
        if (currentU < bounds[0][0] || currentU > bounds[0][1] || currentV < bounds[1][0] || currentV > bounds[1][1]) {
            break
        }
        if (Math.abs(stepU) + Math.abs(stepV) > Math.max(1e-12, (currentU + currentV) * 1e-15)) {
            continue
        }
        const distance = rx * rx + ry * ry + rz * rz
        if (distance > firstDistance) {
            break
        }
        const normal = rx * nx + ry * ny + rz * nz
        if (distance - (normal * normal) / nn > 1e-7 * 1e-7) {
            break
        }
        const resultType = nn < 0.01 * uu * vv ? 2 : 1
        const solutionUv =
            options.snapToBounds === false
                ? [currentU, currentV]
                : BsplineProjectionResolution.snapSurfaceCurveProjectionUvToBounds(surface, [currentU, currentV], tolerance)
        const solutionPoint =
            CachedSurfaceEvaluation.evaluateCachedPoint(surface, solutionUv, UNCLAMPED) ??
            BsplineSurface.evaluatePoint(surface, solutionUv, UNCLAMPED)
        const solutionDistance = GeometryMath.pointDistanceSquared(curvePoint, solutionPoint)
        const solutionGap = Math.sqrt(Math.max(solutionDistance, 0))
        const maxPrecision = Number(options.maxPrecision) || 0
        if (resultType === 2 || (maxPrecision > 0 && solutionGap - maxPrecision > 1e-7)) {
            const iso = BsplineIsoProjection.refineBsplineSurfaceProjectionByIsoCurves(
                surface,
                curvePoint,
                solutionUv,
                solutionDistance,
                {
                    precision,
                    onTrace: undefined
                }
            )
            const isoGap = Math.sqrt(Math.max(iso.distance, 0))
            if (solutionGap >= isoGap) {
                if (trace) {
                    trace.result = resultType
                    trace.solutionUv = iso.uv.slice()
                    options.onNewtonTrace(trace)
                }
                return {
                    uv:
                        options.snapToBounds === false
                            ? iso.uv
                            : BsplineProjectionResolution.snapSurfaceCurveProjectionUvToBounds(surface, iso.uv, tolerance),
                    residualMagnitude: iso.distance,
                    distance: iso.distance,
                    gap: isoGap
                }
            }
        }
        if (trace) {
            trace.result = resultType
            trace.solutionUv = solutionUv.slice()
            options.onNewtonTrace(trace)
        }
        return { uv: solutionUv, residualMagnitude: solutionDistance, distance: solutionDistance, gap: solutionGap }
    }
    if (trace) {
        options.onNewtonTrace(trace)
    }
    return null
}

/**
 * Runs one Newton solve in a fresh adaptor scope and records its result and trace.
 * @param {(surface: object, point: number[], seed: number[], options: object) => object|null} solve Solver under test.
 * @param {object} surface B-spline surface descriptor.
 * @param {number[]} point Fixed source-curve point.
 * @param {number[]} seed Initial UV seed.
 * @param {object} options Projection options without a trace callback.
 * @returns {string} Exact serialization of the result and every reported trace.
 */
function runNewton(solve, surface, point, seed, options) {
    const traces = []
    const result = withBsplineSurfaceEvaluationContext(surface, () =>
        solve(surface, point, seed, { ...options, onNewtonTrace: (trace) => traces.push(trace) })
    )
    return exact({ result, traces })
}

test('packed Newton projection matches the array-based solver and its trace', () => {
    let converged = 0
    for (const [uDegree, vDegree] of [
        [2, 2],
        [3, 3],
        [3, 2]
    ]) {
        for (const rational of [false, true]) {
            const surface = createSurface(uDegree, vDegree, rational)
            for (const target of [
                [0.35, 0.71],
                [-0.13, 0.27],
                [1.29, 1.69],
                [0.42, -0.29]
            ]) {
                const onSurface = CachedSurfaceEvaluation.evaluateCachedPoint(surface, target, UNCLAMPED)
                for (const offset of [0, 1e-9, 0.02, 3]) {
                    const point = [onSurface[0] + offset, onSurface[1] - offset, onSurface[2] + 0.5 * offset]
                    for (const seed of [
                        [target[0] + 0.01, target[1] - 0.01],
                        [-0.7, target[1]],
                        [target[0], 1.7],
                        [1.4, 1.8]
                    ]) {
                        for (const options of [{}, { maxPrecision: 1e-12 }, { snapToBounds: false, precision: 1e-5 }]) {
                            const expected = runNewton(referenceNewton, surface, point, seed, options)
                            const actual = runNewton(
                                (...args) => BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(...args),
                                surface,
                                point,
                                seed,
                                options
                            )
                            assert.equal(
                                actual,
                                expected,
                                `degree ${uDegree}/${vDegree} rational ${rational} target ${target} offset ${offset} seed ${seed}`
                            )
                            converged += expected.includes('"result":{') ? 1 : 0
                        }
                    }
                }
            }
        }
    }
    assert.ok(converged > 100, `the samples exercise converged solves (${converged})`)
})

test('packed and array-based point probes find the same extrema grid roots', () => {
    for (const rational of [false, true]) {
        const surface = createSurface(3, 3, rational)
        const bounds = [surface.uDomain, surface.vDomain]
        const uParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters([], 0, bounds[0], 12)
        const vParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters([], 0, bounds[1], 12)
        for (const point of [
            [1.1, 2.3, 0.4],
            [-0.2, 0.1, -1.5],
            [3.3, 0.9, 2.1]
        ]) {
            const project = (probe) =>
                exact(
                    withBsplineSurfaceEvaluationContext(surface, () =>
                        BsplineSurfaceExtrema.projectPointToSurfaceExtrema(
                            surface,
                            point,
                            bounds,
                            uParameters,
                            vParameters,
                            null,
                            probe
                        )
                    )
                )
            // A caller-supplied probe disables the packed probe; the owning point evaluation must find the same roots.
            const owning = project((uv) => CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, UNCLAMPED))
            assert.equal(project(null), owning, `rational ${rational} point ${point}`)
            assert.notEqual(owning, 'null')
        }
    }
})

test('singular isocurves use the same sample counts as the full tangent evaluator', () => {
    const counts = (surface) => resolveExtremaIsoSampleCounts(surface, [surface.uDomain, surface.vDomain], 20)
    assert.deepEqual(counts(createSurface(3, 2, false)), [20, 20])
    // A collapsed first U row has a zero V tangent along the U-minimum iso.
    assert.deepEqual(counts(createSurface(3, 2, false, true)), [300, 20])
    assert.deepEqual(counts(createSurface(3, 2, true, true)), [300, 20])
})
