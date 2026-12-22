import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { TorusRangeSplitter } from './range-splitter-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { DomainLoopClassifier } from '../../bspline/refinement/domain-loop-classifier.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'

/** Applies trimmed torus domain ranges and triangulation constraints. */
export class TorusRangeReplay {
    /**
     * Resolves the ordered retained interior UV nodes for one toroidal corner patch.
     *
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Oriented torus boundary loop.
     * @param {number[][]} boundaryUvs Oriented torus boundary UVs.
     * @param {object} surface Toroidal surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {number[][][]} [innerBoundaryUvs=[]] Hole classifier wires after natural-bound repair.
     * @param {object|null} [computedSurfaceBounds=null] Retained rectangular support bounds.
     * @returns {number[][]} Retained torus interior UV nodes, each strictly inside `boundaryUvs` and strictly outside every hole.
     */
    static resolveInteriorUvs(
        boundaryLoop,
        boundaryUvs,
        surface,
        settings,
        innerBoundaryUvs = [],
        computedSurfaceBounds = null
    ) {
        const parameterSamples = Array.isArray(boundaryLoop?.parameterSamples) ? boundaryLoop.parameterSamples : boundaryLoop
        const uValues = parameterSamples.map((sample) => sample.uv[0])
        const vValues = parameterSamples.map((sample) => sample.uv[1])
        const {
            rangeU: [uMin, uMax],
            rangeV: [vMin, vMax]
        } = TorusRangeReplay.#resolveToroidalDiscreteRange(parameterSamples, computedSurfaceBounds)
        const uSpan = uMax - uMin
        const vSpan = vMax - vMin
        if (
            !Number.isFinite(uMin) ||
            !Number.isFinite(uMax) ||
            !Number.isFinite(vMin) ||
            !Number.isFinite(vMax) ||
            uSpan < 1e-9 ||
            vSpan < 1e-9
        ) {
            return []
        }

        // Toroidal surface node generation uses the face deflection after
        // Mesh deflection raises it to twice the healed topology tolerance.
        // Edge polygons keep their independently requested tessellation budget.
        const surfaceSettings = { ...settings, linearDeflection: settings.faceChordTolerance ?? settings.linearDeflection }
        const oldDv = Math.max(CircularRailSampling.resolveArcAngularStep(surface.minorRadius, surfaceSettings), 1e-6)
        const nbV = Math.max(Math.trunc(vSpan / oldDv), 2)
        const dv = vSpan / (nbV + 1)
        let du = dv
        if (surface.majorRadius + surface.minorRadius > 1e-16) {
            du = Math.max(CircularRailSampling.resolveArcAngularStep(surface.majorRadius + surface.minorRadius, surfaceSettings), 1e-6)
            const diagonalStep = Math.sqrt(du * du + oldDv * oldDv)
            if (diagonalStep < 1e-9) {
                return []
            }
            du *= Math.min(oldDv, du) / diagonalStep
        }
        let nbU = Math.max(Math.trunc(uSpan / Math.max(du, 1e-9)), 2)
        nbU = Math.max(nbU, Math.trunc((nbV * uSpan * surface.majorRadius) / (vSpan * Math.max(surface.minorRadius, 1e-9)) / 5))
        du = uSpan / (nbU + 1)

        // A spindle torus cannot derive a representative U map from edge points. The algorithm uses its
        // computed angular step for this axis instead; V continues to use the retained edge map.
        const retainedU =
            surface.majorRadius < surface.minorRadius
                ? Array.from({ length: nbU + 1 }, (unused, index) => uMin + index * du)
                : TorusRangeSplitter.fillRangeParams(uValues, [uMin, uMax], nbU, 0.5)
        const retainedV = TorusRangeSplitter.fillRangeParams(vValues, [vMin, vMax], nbV, 2 / 3)
        if (retainedU.length === 0 || retainedV.length === 0) {
            return []
        }

        const interiorU = retainedU.filter((value) => value >= uMin + du * 0.1 && value < uMax - du * 0.1)
        const interiorV = retainedV.filter((value) => value >= vMin + dv * 0.1 && value < vMax - dv * 0.1)
        if (interiorU.length === 0 || interiorV.length === 0) {
            return []
        }

        const interiorUvs = []
        // Trim classifier keeps its wires for the whole face. The lattice asks for every grid node,
        // so the loops are indexed once instead of being scanned twice per node.
        const domain = new DomainLoopClassifier(boundaryUvs, innerBoundaryUvs)
        // Surface node generation visits U first, then V. Preserve this order through
        // heap insertion because ties in diagonal projection depend on the original batch.
        for (const u of interiorU) {
            for (const v of interiorV) {
                const uv = [u, v]
                if (domain.strictlyContainsUv(uv)) {
                    interiorUvs.push(uv)
                }
            }
        }
        return interiorUvs
    }

    /**
     * Builds the ordered toroidal face-basis scale used by the torus range splitter.
     *
     * Torus replay decisions run against face-basis coordinates whose `U` and `V` axes are
     * scaled by sampled 3D lengths. Reusing that affine scale in JS keeps the replay containment and
     * cavity predicates aligned with the toroidal insertion path instead of comparing raw UV
     * distances directly.
     *
     * @param {{position: number[], uv: number[]}[]|{parameterSamples?: {position: number[], uv: number[]}[]}} boundaryLoop Toroidal boundary loop or replay wrapper.
     * @param {object} surface Toroidal surface descriptor.
     * @param {{lengthUnitScale?: number}} [settings] Meshing settings carrying the STEP-to-working scale.
     * @param {object|null} [computedSurfaceBounds=null] Retained rectangular support bounds.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}|null} Ordered toroidal face-basis scale.
     */
    static buildRangeScale(boundaryLoop, surface, settings = {}, computedSurfaceBounds = null) {
        if (surface?.type !== 'torus') {
            return null
        }

        const parameterSamples = Array.isArray(boundaryLoop?.parameterSamples) ? boundaryLoop.parameterSamples : boundaryLoop
        // Parameter range update caps an overfull periodic interval before
        // computing the three-isoline metric; retain its first+period arithmetic.
        const { rangeU, rangeV } = TorusRangeReplay.#resolveToroidalDiscreteRange(parameterSamples, computedSurfaceBounds)
        const diffU = rangeU[1] - rangeU[0]
        const diffV = rangeV[1] - rangeV[0]
        if (!Number.isFinite(diffU) || !Number.isFinite(diffV) || diffU <= 1e-12 || diffV <= 1e-12) {
            return null
        }

        const workingUnitScale = Math.max(Math.abs(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)), 1e-12)
        const effectiveSupportSurface =
            workingUnitScale === 1
                ? surface
                : {
                      ...surface,
                      origin: surface.origin.map((value) => value * workingUnitScale),
                      majorRadius: surface.majorRadius * workingUnitScale,
                      minorRadius: surface.minorRadius * workingUnitScale
                  }
        const placementTransform =
            settings?.workingSurfaceTransform ??
            settings?.supportTransform?.map((row, axis) =>
                row.map((value, column) => (column === 3 && axis < 3 ? value * workingUnitScale : value))
            )
        // Face surface adaptor evaluates transferred coordinates, then its occurrence transform,
        // before the splitter subtracts point pairs. Scaling an accumulated length loses ULPs.
        const computedOptions = { supportTransform: placementTransform }
        const lengthU = BsplineRangeScale.computeSurfaceAxisLength(effectiveSupportSurface, rangeU, rangeV, 0, computedOptions)
        const lengthV = BsplineRangeScale.computeSurfaceAxisLength(effectiveSupportSurface, rangeU, rangeV, 1, computedOptions)
        if (!Number.isFinite(lengthU) || !Number.isFinite(lengthV) || lengthU <= 1e-12 || lengthV <= 1e-12) {
            return null
        }

        return {
            rangeU,
            rangeV,
            deltaU: diffU / lengthU,
            deltaV: diffV / lengthV,
            // Grid cell count's torus branch uses the discrete
            // parameter span divided by surface parameter subdivision's retained delta.
            circleCellCounts: [diffU / (diffU / lengthU), diffV / (diffV / lengthV)].map((length) =>
                Math.max(Math.ceil(Math.pow(2, Math.log10(length))), 2)
            )
        }
    }

    /**
     * Applies parameter range update against the retained geometric interval.
     * Rectangular trims store first and last independently; subtracting those endpoints
     * can differ from the underlying torus period by an ULP after shell assembly placement.
     * @param {object[]} samples Classifier samples with UVs.
     * @param {object|null} bounds Retained rectangular support bounds.
     * @returns {{rangeU:number[],rangeV:number[]}} Adjusted discrete ranges.
     */
    static #resolveToroidalDiscreteRange(samples, bounds) {
        const ranges = [0, 1].map((axis) => {
            const values = samples.map((sample) => sample.uv[axis])
            const range = [Math.min(...values), Math.max(...values)]
            const geometric = (axis === 0 ? bounds?.rangeU : bounds?.rangeV) ?? [0, Math.PI * 2]
            const span = geometric[1] - geometric[0]
            if ((range[0] < geometric[0] || range[1] > geometric[1]) && range[1] - range[0] > span) {
                range[1] = range[0] + span
            }
            return range
        })
        return { rangeU: ranges[0], rangeV: ranges[1] }
    }
}
