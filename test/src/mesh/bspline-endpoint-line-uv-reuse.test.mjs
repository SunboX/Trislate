import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineProjectionResolution } from '../../../src/brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { isBsplineSurfaceC0 } from '../../../src/brep/surfaces/bspline/domain/surface-continuity.mjs'
import { checkBsplineEndpointLineSamples } from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/bspline-endpoint-line-check.mjs'

/**
 * Restores signed zeros captured from compiled reference differential operations.
 * @param {string} key JSON key.
 * @param {unknown} value Parsed JSON value.
 * @returns {unknown} Value with the negative-zero marker replaced.
 */
function restoreReferenceNumber(key, value) {
    return value === '__negative_zero__' ? -0 : value
}

const reference = JSON.parse(
    readFileSync(new URL('../helpers/reference-bspline-line-fit-samples.json', import.meta.url), 'utf8'),
    restoreReferenceNumber
)

/**
 * Reference form of the line fitting check in unscaled units: a fresh UV pair and a fresh options
 * record for every lattice point.
 * @param {object} surface B-spline support.
 * @param {number[]} startUv First endpoint parameters.
 * @param {number[]} endUv Last endpoint parameters.
 * @param {{parameter:number, point:number[]}[]} lattice Evaluated 3D curve lattice.
 * @param {{modelPrecision?:number}} [settings={}] Projection precision.
 * @returns {{accepted:boolean, isRegular:boolean, maximumNormalLineDistance:number, maximumPointDeviation:number}} Decision.
 */
function referenceCheck(surface, startUv, endUv, lattice, settings = {}) {
    const rejected = { accepted: false, isRegular: false, maximumNormalLineDistance: Infinity, maximumPointDeviation: Infinity }
    const scale = 1
    let working = surface
    if (
        working.weights &&
        !BsplineProjectionResolution.isSurfaceAxisRational(working, 0) &&
        !BsplineProjectionResolution.isSurfaceAxisRational(working, 1)
    ) {
        working = { ...working, weights: null }
    }
    const first = lattice[0].parameter
    const span = lattice.at(-1).parameter - first
    const du = (endUv[0] - startUv[0]) / span
    const dv = (endUv[1] - startUv[1]) / span
    let tolerance = (Number(settings?.modelPrecision) || 1e-7) * scale
    if (tolerance * tolerance > 1) {
        tolerance = 1e-7
    }
    let toleranceSquared = Math.max(tolerance * tolerance, 1e-14)
    let isRegular = !isBsplineSurfaceC0(working)
    let maximumNormalLineDistance = 0
    let maximumPointDeviation = 0
    if (isRegular) {
        for (const sample of lattice) {
            const t = sample.parameter - first
            const uv = [startUv[0] + du * t, startUv[1] + dv * t]
            const state = CachedSurfaceEvaluation.evaluateLocalDerivativeState(working, uv, { clampUv: false, derivativeOrder: 1 })
            if (!state) {
                return rejected
            }
            const point = state.point
            const a = state.tangentU
            const b = state.tangentV
            const ox = sample.point[0] - point[0]
            const oy = sample.point[1] - point[1]
            const oz = sample.point[2] - point[2]
            maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(ox * ox + oy * oy + oz * oz) / scale)
            const nx = a[1] * b[2] - a[2] * b[1]
            const ny = a[2] * b[0] - a[0] * b[2]
            const nz = a[0] * b[1] - a[1] * b[0]
            const squared = nx * nx + ny * ny + nz * nz
            if (squared < 1e-14) {
                isRegular = false
                break
            }
            const length = Math.sqrt(squared)
            const dx = nx / length
            const dy = ny / length
            const dz = nz / length
            const cx = oy * dz - oz * dy
            const cy = oz * dx - ox * dz
            const cz = ox * dy - oy * dx
            const distance = Math.sqrt(cx * cx + cy * cy + cz * cz)
            maximumNormalLineDistance = Math.max(maximumNormalLineDistance, distance / scale)
            if (distance > tolerance) {
                return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
            }
        }
    }
    if (!isRegular) {
        let firstDistance = 0
        for (let index = 0; index < lattice.length - 1; index++) {
            const sample = lattice[index]
            const t = sample.parameter - first
            const uv = index === 0 ? startUv : [startUv[0] + du * t, startUv[1] + dv * t]
            const state = CachedSurfaceEvaluation.evaluateLocalDerivativeState(working, uv, { clampUv: false, derivativeOrder: 0 })
            if (!state) {
                return rejected
            }
            const point = state.point
            const ox = sample.point[0] - point[0]
            const oy = sample.point[1] - point[1]
            const oz = sample.point[2] - point[2]
            const squared = ox * ox + oy * oy + oz * oz
            maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(squared) / scale)
            if (index === 0) {
                firstDistance = squared
                toleranceSquared = Math.max(toleranceSquared, toleranceSquared * 2 * firstDistance)
            } else if (Math.abs(firstDistance - squared) > toleranceSquared) {
                return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
            }
        }
    }
    return { accepted: true, isRegular, maximumNormalLineDistance, maximumPointDeviation }
}

/**
 * Builds a 3D curve lattice lying on the straight UV chord of a surface, optionally displaced at one station.
 * @param {object} surface B-spline support.
 * @param {number[]} startUv First chord endpoint.
 * @param {number[]} endUv Last chord endpoint.
 * @param {number} count Number of stations.
 * @param {number} displacedIndex Station moved off the surface, or `-1`.
 * @param {number} displacement Offset added to every coordinate of the displaced station.
 * @returns {{parameter:number, point:number[]}[]} Increasing lattice.
 */
function buildLattice(surface, startUv, endUv, count, displacedIndex, displacement) {
    const input =
        surface.weights &&
        !BsplineProjectionResolution.isSurfaceAxisRational(surface, 0) &&
        !BsplineProjectionResolution.isSurfaceAxisRational(surface, 1)
            ? { ...surface, weights: null }
            : surface
    const lattice = []
    for (let index = 0; index < count; index += 1) {
        const ratio = count === 1 ? 0 : index / (count - 1)
        const uv = [startUv[0] + (endUv[0] - startUv[0]) * ratio, startUv[1] + (endUv[1] - startUv[1]) * ratio]
        const state = CachedSurfaceEvaluation.evaluateLocalDerivativeState(input, uv, { clampUv: false, derivativeOrder: 0 })
        const point = state ? state.point.slice(0, 3) : [NaN, NaN, NaN]
        if (index === displacedIndex) {
            point[0] += displacement
            point[1] += displacement
            point[2] += displacement
        }
        lattice.push(Object.freeze({ parameter: 2 + 3 * ratio, point: Object.freeze(point) }))
    }
    return Object.freeze(lattice)
}

test('B-spline endpoint line check with one reused UV pair matches the per-station reference', () => {
    const chords = [
        [
            [0, 0],
            [1, 1]
        ],
        [
            [1, 0],
            [0, 1]
        ],
        [
            [0.25, 0.1],
            [0.25, 0.9]
        ],
        [
            [0.1, 0.5],
            [0.9, 0.5]
        ],
        [
            [-0, 0],
            [1, 0]
        ],
        [
            [0.3, 0.3],
            [0.3, 0.3]
        ],
        [
            [0.2, 0.8],
            [0.7, 0.15]
        ],
        [
            [-0.25, 0.5],
            [1.25, 0.5]
        ]
    ]
    const outcomes = new Map()
    for (const { surface } of reference.surfaces) {
        const snapshot = structuredClone(surface)
        for (const [start, end] of chords) {
            for (const [count, displacedIndex, displacement] of [
                [23, -1, 0],
                [23, 0, 1e-3],
                [23, 11, 1e-3],
                [23, 22, 1e-3],
                [23, 11, 3e-8],
                [23, 5, NaN],
                [2, -1, 0],
                [1, -1, 0],
                [45, 30, 2e-7]
            ]) {
                // Frozen endpoints prove that the reused pair never aliases a caller array.
                const startUv = Object.freeze(start.slice())
                const endUv = Object.freeze(end.slice())
                const lattice = buildLattice(surface, startUv, endUv, count, displacedIndex, displacement)
                for (const settings of [{}, { modelPrecision: 1e-5 }, { modelPrecision: 5 }]) {
                    const expected = referenceCheck(surface, startUv, endUv, lattice, settings)
                    const actual = checkBsplineEndpointLineSamples(surface, startUv, endUv, lattice, settings)
                    assert.deepStrictEqual(actual, expected)
                    // A second call must not observe anything left behind by the first.
                    assert.deepStrictEqual(checkBsplineEndpointLineSamples(surface, startUv, endUv, lattice, settings), expected)
                    const key = `${expected.accepted}:${expected.isRegular}`
                    outcomes.set(key, (outcomes.get(key) ?? 0) + 1)
                }
            }
        }
        assert.deepStrictEqual(surface, snapshot)
    }
    // Regular and singular supports must each produce accepted and rejected chords.
    for (const key of ['true:true', 'false:true', 'true:false', 'false:false']) {
        assert.ok((outcomes.get(key) ?? 0) > 0, `missing outcome ${key}: ${JSON.stringify([...outcomes])}`)
    }
})

test('local B-spline derivative states do not retain the UV pair or the shared options', () => {
    const d1 = Object.freeze({ clampUv: false, derivativeOrder: 1 })
    const d0 = Object.freeze({ clampUv: false, derivativeOrder: 0 })
    for (const { surface, referenceRational, states } of reference.surfaces) {
        const input = referenceRational.some(Boolean) ? surface : { ...surface, weights: null }
        const reused = [0, 0]
        const retained = []
        for (const { uv } of states) {
            reused[0] = uv[0]
            reused[1] = uv[1]
            const first = CachedSurfaceEvaluation.evaluateLocalDerivativeState(input, reused, d1)
            const point = CachedSurfaceEvaluation.evaluateLocalDerivativeState(input, reused, d0)
            assert.deepStrictEqual(reused, [uv[0], uv[1]])
            assert.deepStrictEqual(
                first,
                CachedSurfaceEvaluation.evaluateLocalDerivativeState(input, [uv[0], uv[1]], { clampUv: false, derivativeOrder: 1 })
            )
            assert.deepStrictEqual(
                point,
                CachedSurfaceEvaluation.evaluateLocalDerivativeState(input, [uv[0], uv[1]], { clampUv: false, derivativeOrder: 0 })
            )
            retained.push([structuredClone(first), first, structuredClone(point), point])
        }
        // Overwriting the pair afterwards leaves every earlier state untouched.
        reused[0] = NaN
        reused[1] = NaN
        for (const [firstCopy, first, pointCopy, point] of retained) {
            assert.deepStrictEqual(first, firstCopy)
            assert.deepStrictEqual(point, pointCopy)
        }
    }
})
