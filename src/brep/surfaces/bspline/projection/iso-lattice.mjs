import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { BsplineProjectionResolution } from './surface-projection-resolution.mjs'

// Synchronous de Boor work buffer. Every slot used by one extraction is written before it is
// read, and the buffer is consumed before the function returns.
let latticeScratch = new Float64Array(256)

/**
 * Returns the shared lattice buffer with at least the requested number of doubles.
 * @param {number} length Required number of components.
 * @returns {Float64Array} Scratch storage whose first `length` entries the caller overwrites.
 */
function resolveLatticeScratch(length) {
    if (latticeScratch.length < length) {
        latticeScratch = new Float64Array(Math.max(length, latticeScratch.length * 2))
    }
    return latticeScratch
}

/**
 * Extracts every pole of a surface isocurve in one de Boor evaluation along the fixed axis.
 * Each variable-axis pole occupies independent components of the same de Boor work buffer.
 * Locating the span and forming the blend scales once preserves scalar arithmetic while avoiding
 * rebuilding a complete fixed-axis curve for every output pole.
 * @param {object} surface B-spline support.
 * @param {0|1} fixedAxis Fixed surface axis.
 * @param {number} fixedValue Exact fixed parameter, including extrapolation.
 * @returns {{degree: number, knotVector: number[], poles: number[][], weights: number[]|null, periodic: boolean}|null} Extracted iso curve.
 */
export function evaluateBsplineIsoLattice(surface, fixedAxis, fixedValue) {
    const controlPoints = surface?.controlPoints ?? []
    const uCount = controlPoints.length
    const vCount = controlPoints[0]?.length ?? 0
    const fixedDegree = fixedAxis === 0 ? Number(surface?.uDegree) || 0 : Number(surface?.vDegree) || 0
    const variableDegree = fixedAxis === 0 ? Number(surface?.vDegree) || 0 : Number(surface?.uDegree) || 0
    const fixedKnotVector = fixedAxis === 0 ? (surface?.uKnotVector ?? []) : (surface?.vKnotVector ?? [])
    const variableKnotVector = fixedAxis === 0 ? (surface?.vKnotVector ?? []) : (surface?.uKnotVector ?? [])
    const fixedCount = fixedAxis === 0 ? uCount : vCount
    const variableCount = fixedAxis === 0 ? vCount : uCount
    const fixedPeriodic = fixedAxis === 0 ? surface.uPeriodic === true : surface.vPeriodic === true
    const variablePeriodic = fixedAxis === 0 ? surface.vPeriodic === true : surface.uPeriodic === true
    if (
        fixedDegree <= 0 ||
        variableDegree <= 0 ||
        // When the knot multiplicities close a period, wrapped pole indices can fill all
        // degree + 1 evaluation slots from fewer distinct poles.
        fixedCount < (fixedPeriodic ? 2 : fixedDegree + 1) ||
        variableCount < (variablePeriodic ? 2 : variableDegree + 1) ||
        fixedKnotVector.length < fixedCount + fixedDegree + 1 ||
        variableKnotVector.length < variableCount + variableDegree + 1
    ) {
        return null
    }
    for (let fixedIndex = 0; fixedIndex < fixedCount; fixedIndex += 1) {
        for (let variableIndex = 0; variableIndex < variableCount; variableIndex += 1) {
            const pole = fixedAxis === 0 ? controlPoints[fixedIndex]?.[variableIndex] : controlPoints[variableIndex]?.[fixedIndex]
            if (!Array.isArray(pole)) {
                return null
            }
        }
    }
    const fixedCurve = {
        degree: fixedDegree,
        // Span lookup only needs the length of the control net along the fixed axis.
        controlPoints: fixedAxis === 0 ? controlPoints : controlPoints[0],
        knotVector: fixedKnotVector,
        periodic: fixedPeriodic,
        domain: fixedAxis === 0 ? surface.uDomain : surface.vDomain
    }
    const { evaluatedParameter, controlPointStart, localKnots } = BsplineCurve.prepareEvaluation(fixedCurve, fixedValue, {
        clampParameter: false,
        locateParameter: true
    })
    const rational = Array.isArray(surface.weights)
    const dimension = rational ? 4 : 3
    const stride = variableCount * dimension
    const localPoles = resolveLatticeScratch((fixedDegree + 1) * stride)
    for (let localIndex = 0; localIndex <= fixedDegree; localIndex += 1) {
        const unwrappedIndex = controlPointStart + localIndex
        const fixedIndex = fixedPeriodic ? ((unwrappedIndex % fixedCount) + fixedCount) % fixedCount : unwrappedIndex
        for (let variableIndex = 0; variableIndex < variableCount; variableIndex += 1) {
            const u = fixedAxis === 0 ? fixedIndex : variableIndex
            const v = fixedAxis === 0 ? variableIndex : fixedIndex
            const pole = controlPoints[u][v]
            const weight = rational ? BsplineProjectionResolution.resolveSurfaceWeight(surface, u, v) : 1
            const offset = localIndex * stride + variableIndex * dimension
            localPoles[offset] = pole[0] * weight
            localPoles[offset + 1] = pole[1] * weight
            // Check for a numeric Z first to avoid boxing doubles when the pole array contains holes.
            const depth = pole[2]
            localPoles[offset + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) * weight
            if (rational) {
                localPoles[offset + 3] = weight
            }
        }
    }
    let remainingPoleCount = fixedDegree + 1
    for (let step = -1; step < fixedDegree - 1; step += 1) {
        remainingPoleCount -= 1
        let upperKnotIndex = fixedDegree - 1
        let lowerKnotIndex = step
        for (let poleIndex = 0; poleIndex < remainingPoleCount; poleIndex += 1) {
            upperKnotIndex += 1
            lowerKnotIndex += 1
            const denominator = localKnots[upperKnotIndex] - localKnots[lowerKnotIndex]
            const firstScale = denominator === 0 ? 0 : (localKnots[upperKnotIndex] - evaluatedParameter) / denominator
            const secondScale = 1 - firstScale
            const offset = poleIndex * stride
            for (let component = 0; component < stride; component += 1) {
                localPoles[offset + component] *= firstScale
                localPoles[offset + component] += secondScale * localPoles[offset + stride + component]
            }
        }
    }
    const poles = []
    const weights = rational ? [] : null
    for (let variableIndex = 0; variableIndex < variableCount; variableIndex += 1) {
        const offset = variableIndex * dimension
        const weight = rational ? localPoles[offset + 3] : 1
        if (rational && Math.abs(weight) <= 1e-18) {
            return null
        }
        poles.push([localPoles[offset] / weight, localPoles[offset + 1] / weight, localPoles[offset + 2] / weight])
        if (rational) {
            weights.push(weight)
        }
    }
    return {
        degree: variableDegree,
        knotVector: variableKnotVector,
        poles,
        // A common weight cancels after converting the poles to Cartesian coordinates.
        // Keep weights only if an adjacent pair differs by more than the smallest positive
        // normal double. Retaining constant weights would change rounding in the derivative bound.
        weights: weights?.some((weight, index) => index > 0 && Math.abs(weight - weights[index - 1]) > 2.2250738585072014e-308)
            ? weights
            : null,
        periodic: variablePeriodic
    }
}
