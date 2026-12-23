import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { collectTriangulationNodes } from '../../triangulation/frontier.mjs'
import { TorusFacePcurveContext } from './pcurves/face-pcurve-context.mjs'
import { RetainedOwnerPcurve } from '../../../../brep/pcurves/retained-owner-pcurve.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { resolveFaceRepairSettings } from '../../wires/shape-tolerances.mjs'
import { buildRetainedPcurveEvaluation } from '../../pcurves/owner-pcurves.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { DomainLoopClassifier } from '../../bspline/refinement/candidate-walk.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { EdgeSampleChainUtils, CircleSampleParameters } from '../../sampling/edge-sample-parameters.mjs'
import { TorusSeamCurve, TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { PeriodicCircleSeam, PeriodicReplacementRange } from '../../periodic/seam-edge-sampling.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { PeriodicSeam } from '../../periodic/missing-seam.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'

/**
 * Evaluates interior toroidal nodes on transferred geometry before mesh storage.
 * Toroidal U/V remain angular after STEP unit conversion. Scaling the radii and
 * origin before torus point evaluation preserves cancellation residues in placed frames.
 * The frontier keeps the physical edge polygons allocated by the caller.
 * @param {object} surface Toroidal support in source units.
 * @param {boolean} sameSense Face orientation.
 * @param {object[]} boundary Registered frontier.
 * @param {object} triangulation Retained UV nodes and triangle connectivity.
 * @param {object} settings Transfer settings.
 * @param {object|null} [options=null] Existing surface sample options.
 * @returns {object} Surface sample carrying transferred interior XYZ.
 */
export function buildToroidalPolygonSample(surface, sameSense, boundary, triangulation, settings, options = null) {
    // Mesh generation binds frontier nodes first and interior nodes on their first triangle reference.
    const committed = collectTriangulationNodes(
        triangulation.indices,
        boundary.map((_, index) => index)
    )
    triangulation = {
        ...triangulation,
        positions: committed.sourceIndices.map((index) => triangulation.positions[index]),
        indices: committed.indices
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = buildWorkingToroidalSurface(surface, scale)
    const interior = triangulation.positions.slice(boundary.length).map((uv) => {
        const point = AnalyticGeometry.evaluateSurface(workingSurface, uv).position
        return WorkingPoint.retain(
            point.map((value) => value / scale),
            point,
            scale
        )
    })
    return DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, sameSense, boundary, triangulation, interior, {
        ...options,
        indexedOutput: settings.indexedOutput
    })
}

/**
 * Transfers the toroidal placement and lengths before any surface or iso-curve evaluation.
 * @param {object} surface Source toroidal support.
 * @param {number} scale Working units per source unit.
 * @returns {object} Working support.
 */
export function buildWorkingToroidalSurface(surface, scale) {
    return {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        majorRadius: surface.majorRadius * scale,
        minorRadius: surface.minorRadius * scale
    }
}

/**
 * Resolves physical circle replacements introduced by a torus latitude seam.
 * Shared owners consume those children before selecting their own periodic cut.
 * @param {object} owner Shared toroidal face-owner record.
 * @param {number} edgeId Original shared circle identity.
 * @param {number[]} domain Increasing original circular interval.
 * @param {object} settings Transfer units and projection precision.
 * @returns {number[]} Strictly interior replacement parameters.
 */
export function resolveToroidalCircleOwnerCuts(owner, edgeId, domain, settings) {
    return TorusFacePcurveContext.circleCutParameters(owner, edgeId, domain, settings)
}

/**
 * Retains shell assembly's cut vertices evaluated through the support surface.
 * Evaluate the stored pcurve at the cut parameter and lift its UV to the support surface.
 * @param {object} owner Shared toroidal face-owner record.
 * @param {number} edgeId Original circle identity.
 * @param {number[]} domain Original circular interval.
 * @param {object} settings Transfer units.
 * @returns {{parameter: number, position: number[]}[]} Physical split vertices.
 */
export function resolveToroidalCircleOwnerCutSamples(owner, edgeId, domain, settings) {
    return TorusFacePcurveContext.circleCutSamples(owner, edgeId, domain, settings)
}

/** Retains owner pcurves and split parameters for toroidal B-spline edges. */
export class TorusBsplineOwners {
    /**
     * Carries shared B-spline pcurves from their actual topology repair face visit through topology replacement and mesh-job cloning.
     * The wire projector uses its preceding endpoints, and periodic wire shift correction translates the resulting coefficients.
     * @param {object} face Original face at this transfer visit.
     * @param {object} surface Toroidal support in document coordinates.
     * @param {object} settings Transfer tolerances and incident faces.
     * @returns {Map|null} Stored working representations keyed by oriented occurrence.
     */
    static retainBsplineOwnerPcurves(face, surface, settings) {
        const shared = new Set()
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                if (!edge.pcurve && settings.edgeOwnerSamplingInputs?.get(edge.id)?.length > 1 && AnalyticGeometry.describeCurve(edge.curve)?.type === 'bspline_curve') {
                    shared.add(edge)
                }
            }
        }
        if (!shared.size) {
            return null
        }
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, resolveFaceRepairSettings(face, settings))
        if (!context) {
            return null
        }
        const wires = context.wires.map(({ bound, chains }) => ({
            edges: bound.edges,
            chains: chains.map((chain) => (shared.has(chain.edge) ? [{ pcurve: chain.pcurve }] : []))
        }))
        return RetainedOwnerPcurve.retainTransferredOwnerPcurves(wires, context.workingUnitScale, surface)
    }

    /**
     * Reads the stored pcurve occurrence for curve tessellator. A standalone caller or a wire
     * invalidated by a preceding topology replacement must first project the current face with its complete endpoint history.
     * @param {object} owner Physical edge incidence on its torus.
     * @param {object} settings Transfer units, face history and mesh budget.
     * @returns {object|null} Independent raw and adaptor evaluations of the healed coefficients.
     */
    static resolveBsplineOwnerEvaluation(owner, settings) {
        if (!owner.edge || owner.edge.pcurve) {
            return null
        }
        const retained = RetainedOwnerPcurve.resolveOwnerPcurve(owner.edge, settings, owner.surface)
        if (retained) {
            return buildRetainedPcurveEvaluation(retained)
        }
        if (!owner.faceBoundEdges?.length) {
            return null
        }
        const face = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            bounds: owner.faceBoundEdges.map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses?.[index] }))
        }
        const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale ?? 1)
        const local = resolveFaceRepairSettings(owner, settings)
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, owner.surface, { ...local, workingUnitScale: scale })
        const entry = context?.entries.find((candidate) => candidate.edge === owner.edge)
        return buildRetainedPcurveEvaluation(entry?.pcurve)
    }

    /**
     * Evaluates segment subdivision with the raw 2D curve and toroidal surface in working units.
     * Both torus parameters are angular, including when the requested output uses a different length unit.
     * @param {number[]} parameters Increasing or decreasing stations of the physical edge.
     * @param {object} curve Supporting 3D B-spline.
     * @param {object} surface Owner geometry in document units.
     * @param {object} settings Physical edge budget and working length factor.
     * @param {object} evaluation Stored pcurve evaluation, including 2D curve point evaluation.
     * @param {number} initialNodeCount Frozen curve sampling station count before any incident face's subdivision.
     * @param {Function} [onSegmentEvaluation] Reports the original working predicates at each recursion.
     * @returns {number[]} Refined parameters in the input order.
     */
    static splitBsplineOwnerParameters(parameters, curve, surface, settings, evaluation, initialNodeCount, onSegmentEvaluation) {
        const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
        const working = scale === 1 ? surface : {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            majorRadius: surface.majorRadius * scale,
            minorRadius: surface.minorRadius * scale
        }
        const hasWorkingBudget =
            Number.isFinite(settings.workingLinearDeflection) && settings.workingDeflectionSource === settings.linearDeflection
        const budget = hasWorkingBudget ? settings.workingLinearDeflection : settings.linearDeflection * scale
        return TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, working, TangentialDeflection.workingSplitSettings(settings, scale, budget), {
            evaluation,
            initialNodeCount,
            onSegmentEvaluation
        })
    }
}

/** Resolves toroidal range splitting and periodic segment coordinates. */
class TorusRangeSplitter {
    /**
     * Filters one torus parameter series the same way the torus range splitter keeps boundary params.
     *
     * @param {number[]} values Boundary parameter values.
     * @param {number[]} range Trimmed parameter range.
     * @param {number} stepsNb Torus step count.
     * @param {number} scale Filter scale for this parameter axis.
     * @returns {number[]} Filtered parameter values.
     * @internal
     */
    static fillRangeParams(values, range, stepsNb, scale) {
        const sorted = TorusRangeSplitter.#collectUniqueRangeParameters(values, range)
        if (sorted.length === 0) {
            return []
        }

        const averageStep = TorusRangeSplitter.#calculateAverageParameterStep(sorted)
        const diff = Math.abs(range[1] - range[0])
        let step = averageStep > 0 ? averageStep : diff / Math.max(stepsNb, 1)
        step = Math.max(step, diff / Math.max(stepsNb, 1) / 2)

        let standardStep = diff / Math.max(sorted.length, 1)
        if (step > standardStep) {
            standardStep = step
        }
        standardStep *= scale

        const retained = []
        for (const value of sorted) {
            const shouldInsert = retained.every((candidate) => Math.abs(candidate - value) > standardStep)
            if (shouldInsert) {
                retained.push(value)
            }
        }

        return retained
    }

    /**
     * Computes the average positive spacing of one sorted parameter list.
     *
     * @param {number[]} values Sorted parameter values.
     * @returns {number} Average parameter spacing or `-1`.
     * @private
     */
    static #calculateAverageParameterStep(values) {
        let total = 0
        let count = 0
        for (let index = 1; index < values.length; index += 1) {
            const diff = Math.abs(values[index] - values[index - 1])
            if (diff > 1e-7) {
                total += diff
                count += 1
            }
        }

        return count > 0 ? total / count : -1
    }

    /**
     * Rebuilds the exact indexed-map parameter source before sorting.
     *
     * toroidal parameter subdivision receives an `indexed map<double>` for each parameter
     * axis. The map removes exact duplicates before the average-step and standard-step calculations.
     * This prevents repeated wire corner values from biasing retained
     * torus surface rows.
     *
     * @param {number[]} values Boundary parameter values.
     * @param {number[]} range Trimmed parameter range.
     * @returns {number[]} Unique sorted parameters inside the range.
     * @private
     */
    static #collectUniqueRangeParameters(values, range) {
        const unique = new Map()
        for (const value of values ?? []) {
            if (!Number.isFinite(value) || value < range[0] - 1e-9 || value > range[1] + 1e-9) {
                continue
            }

            unique.set(value, value)
        }

        return [...unique.values()].sort((left, right) => left - right)
    }
}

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

/**
 * Heals and allocates the physical edges of a composed latitude band.
 * Shell assembly retains split rail children in wire order. Mesh repair visits
 * each child separately, and mesh generation allocates both pcurves of a shared
 * seam together when its first occurrence is encountered.
 * @param {object[]} lower Increasing-U samples, with optional physical children.
 * @param {object[]} upper Increasing-U samples, with optional physical children.
 * @param {object[]} left Increasing-V seam occurrence.
 * @param {object[]} right Increasing-V seam occurrence.
 * @param {boolean} firstIsUpper Whether the original first wire is the upper rail.
 * @returns {{frontier: object[], classifier: object[], constraintEdges: number[][]}} Retained nodes and material-directed links.
 */
function buildToroidalLatitudeFrontier(lower, upper, left, right, firstIsUpper) {
    /**
     * Retains source child identity independently of the oriented classifier traversal.
     * @param {object} rail Input rail supplying `physicalPieces`.
     * @param {boolean} upperRail Whether to upper rail.
     * @returns {unknown} Value produced by the current operation.
     */
    const railEntries = (rail, upperRail) => (rail.physicalPieces ?? [rail]).map((samples, sourceIndex) => ({
        samples,
        sourceIndex,
        compositionGroupIndex: samples.computedCompositionGroupIndex ?? sourceIndex,
        upperRail,
        seam: false
    })).sort((a, b) => midpointU(a.samples) - midpointU(b.samples))
    const lowerEntries = railEntries(lower, false)
    const upperEntries = railEntries(upper, true)
    const rightEntry = { samples: right, seam: true, reverse: false }
    const leftEntry = { samples: left, seam: true, reverse: true }
    let cycle = [...lowerEntries, rightEntry, ...upperEntries.toReversed(), leftEntry]
    const firstRail = firstIsUpper ? upperEntries : lowerEntries
    const sourceFirst = firstRail.find((entry) => entry.sourceIndex === 0)
    const parameterDecreasesU = sourceFirst.samples.at(-1).uv[0] < sourceFirst.samples[0].uv[0]
    // Reversing a wire reverses its sequence of physical children as well as
    // each occurrence. Curve storage itself remains in increasing parameters.
    const sourceRail = firstIsUpper ? upper : lower
    // Topology replacement composes each child's edge orientation independently. Child
    // order reverses only with the containing wire: compare the repaired
    // traversal with the original source occurrence, rather than 3D curve alone.
    const reverseChildren = (parameterDecreasesU !== firstIsUpper) !== (sourceRail.sourceCurveReversed === true)
    const groupCount = (firstIsUpper ? upper : lower).compositionGroupCount ?? firstRail.length
    const first = firstRail.find((entry) => entry.compositionGroupIndex === (reverseChildren ? groupCount - 1 : 0))
    const start = cycle.indexOf(first)
    cycle = [...cycle.slice(start), ...cycle.slice(0, start)]
    const healed = EdgeSampleChainUtils.healOrderedWire(cycle)
    const frontier = []
    const classifier = []
    const constraintEdges = []
    const registered = new Set()
    /**
     * Visits one physical pcurve in its material direction.
     * @param {{ samples: { position: number[], uv: number[], parameter?: number, pcurve?: object|null }[], reversed?: boolean, sourceIndex?: number }} entry Entry selected from the current index or cache with `samples`, `seam`, `reverse`.
     * @returns {{ position: number[], uv: number[], parameter?: number, pcurve?: object|null }[]} Value produced by the current operation.
     */
    const directed = (entry) => entry.samples.toSorted((a, b) => entry.seam
        ? (entry.reverse ? b.uv[1] - a.uv[1] : a.uv[1] - b.uv[1])
        : (entry.upperRail ? b.uv[0] - a.uv[0] : a.uv[0] - b.uv[0]))
    /**
     * Binds one retained UV identity without welding its XYZ coordinates.
     * @param {object} sample Input sample supplying `uv`.
     * @returns {number} Value.
     */
    const bind = (sample) => {
        let index = frontier.findIndex((entry) => Math.hypot(entry.uv[0] - sample.uv[0], entry.uv[1] - sample.uv[1]) <= 1e-9)
        if (index < 0) {
            index = frontier.length
            frontier.push(sample)
        }
        return index
    }
    /**
     * Registers in increasing 3D curve parameter order, then applies the occurrence direction to links.
     * @param {{ samples: { position: number[], uv: number[], parameter?: number, pcurve?: object|null }[], reversed?: boolean, sourceIndex?: number }} entry Entry selected from the current index or cache with `samples`.
     * @returns {void}
     */
    const register = (entry) => {
        if (registered.has(entry)) {
            return
        }
        registered.add(entry)
        const ordered = entry.samples.toSorted((a, b) => a.parameter - b.parameter)
        const direction = directed(entry)
        const reverse = direction[0] !== ordered[0]
        const nodes = ordered.map(bind)
        for (let index = 1; index < nodes.length; index += 1) {
            if (nodes[index] === nodes[index - 1]) {
                continue
            }
            constraintEdges.push(reverse ? [nodes[index], nodes[index - 1]] : [nodes[index - 1], nodes[index]])
        }
    }
    for (const entry of healed) {
        classifier.push(...directed(entry).slice(0, -1))
        register(entry)
        if (entry.seam) {
            for (const companion of healed) {
                if (companion.seam) {
                    register(companion)
                }
            }
        }
    }
    return { frontier, classifier, constraintEdges }
}

/**
 * Computes a rail child's U midpoint independently of its 3D curve parameter direction.
 * @param {object[]} samples Samples used by the operation.
 * @returns {number} Value.
 */
function midpointU(samples) {
    return 0.5 * (samples[0].uv[0] + samples.at(-1).uv[0])
}

/** Samples a full-period toroidal band bounded by constant-V rails. */
export class TorusLatitudeBand {
    /**
     * Reconstructs the missing seam between two closed latitude wires before meshing.
     * The original circle polygons, retained pcurves and one inserted 3D curve determine
     * the frontier; toroidal subdivision and constrained Delaunay determine its interior.
     * @param {object} face Original face with two closed latitude wires.
     * @param {object} surface Toroidal support.
     * @param {object} settings Owner meshing settings.
     * @returns {object} Sampled mesh, or empty geometry for a different trim structure.
     */
    static sample(face, surface, settings) {
        if (surface?.type !== 'torus' || face?.bounds?.length !== 2 || face.bounds.some((bound) => bound.edges.length !== 1)) {
            return PlanarGeometry.createEmptySample()
        }
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, settings)
        const chains = context?.wires.flatMap((wire) => wire.chains)
        if (!context?.missingSeam || !chains?.every(TorusLatitudeBand.#isFullLatitude)) {
            return PlanarGeometry.createEmptySample()
        }
        const { selection, rawEntries, shiftV, placedSeamRangeU, computedSurfaceBounds } = context.missingSeam
        const workingScale = context.workingUnitScale
        const seamU = placedSeamRangeU?.[0] ?? selection.seamU
        const ordered = chains.slice().sort((a, b) => TorusLatitudeBand.#latitude(a) - TorusLatitudeBand.#latitude(b))
        const [lowerChain, upperChain] = ordered
        const rawLower = rawEntries.find((entry) => entry.edge.id === lowerChain.edge.id)
        const rawUpper = rawEntries.find((entry) => entry.edge.id === upperChain.edge.id)
        const compositionSeamU = computedSurfaceBounds?.rangeU[0] ?? selection.seamU
        const first = TorusPcurveWire.intersectLatitudeAtSeam(rawLower, compositionSeamU)
        const splitLast = TorusPcurveWire.intersectLatitudeAtSeam(rawUpper, compositionSeamU)
        const firstIsUpper = chains[0] === upperChain
        const retainedSeam = TorusLatitudeBand.#retainOriginalSurfaceSeam(rawLower, rawUpper, compositionSeamU, first, splitLast, firstIsUpper)
        // Wire assignment to surface patches copies the edge before pcurve reassignment. Edge range copy computes
        // its default beta=1 endpoint as first + (last-first), preserving that rounding.
        const last = first + (splitLast - first)
        const seamCurve = TorusSeamCurve.buildMissingSeamCurve(
            surface,
            retainedSeam.origin[0],
            first,
            last,
            false,
            settings,
            retainedSeam.origin[1]
        )
        if (!seamCurve) {
            return PlanarGeometry.createEmptySample()
        }
        const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        let parameters = TangentialDeflection.resolveBsplineParameters(seamCurve, first, last, edgeSettings)
        const initialNodeCount = parameters.length
        const seamUs = placedSeamRangeU ?? [seamU, seamU + TAU]
        // Curve tessellation checks both pcurves against the support after sampling
        // the approximated 3D curve. Its frozen prefix count precedes either owner pass.
        for (const u of firstIsUpper ? seamUs : seamUs.toReversed()) {
            parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, seamCurve, surface, edgeSettings, {
                initialNodeCount,
                evaluation: {
                    /**
                     * Evaluates the retained seam's translated line pcurve.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                     */
                    evaluateUv(parameter) {
                        return [u, shiftV + parameter]
                    }
                }
            })
        }
        const lower = TorusLatitudeBand.#sampleLatitude(lowerChain, surface, settings, seamU, face.id)
        const upper = TorusLatitudeBand.#sampleLatitude(upperChain, surface, settings, seamU, face.id)
        if (lower.length < 2 || upper.length < 2 || parameters.length < 2) {
            return PlanarGeometry.createEmptySample()
        }
        /**
         * Builds one occurrence of the shared seam curve with its own UV identity.
         * @param {number} u U coordinate in the surface parameter space.
         * @param {unknown} low Low used by the operation.
         * @param {unknown} high High used by the operation.
         * @returns {unknown} Value produced by the current operation.
         */
        const seam = (u, low, high) => [
            { ...low, parameter: first, uv: [u, shiftV + first] },
            ...parameters.slice(1, -1).map((parameter) => ({
                parameter,
                uv: [u, shiftV + parameter],
                position: WorkingPoint.retain(
                    BsplineCurve.evaluatePoint(seamCurve, parameter),
                    BsplineCurve.evaluatePoint(seamCurve.workingUnitCurve ?? seamCurve, parameter),
                    workingScale
                )
            })),
            { ...high, parameter: last, uv: [u, shiftV + last] }
        ]
        const left = seam(seamU, lower[0], upper[0])
        const right = seam(placedSeamRangeU?.[1] ?? seamU + TAU, lower.at(-1), upper.at(-1))
        const { frontier, classifier, constraintEdges } = buildToroidalLatitudeFrontier(lower, upper, left, right, firstIsUpper)
        const polygon = classifier.map((sample) => sample.uv)
        // The range replay returns only nodes strictly inside `polygon`.
        const interior = TorusRangeReplay.resolveInteriorUvs(
            { parameterSamples: classifier },
            polygon,
            surface,
            settings,
            [],
            computedSurfaceBounds
        ).map((uv) => ({
            uv,
            // Meshing algorithm evaluates the transferred support before storing a node.
            // Evaluating source lengths and scaling afterwards changes the
            // double triangle edges used by indexed triangulation's float normals.
            position: WorkingPoint.retain(
                AnalyticGeometry.evaluateSurface(surface, uv).position,
                AnalyticGeometry.evaluateSurface(context.workingSurface, uv).position,
                workingScale
            )
        }))
        const geometryScale = TorusRangeReplay.buildRangeScale({ parameterSamples: classifier }, surface, settings, computedSurfaceBounds)
        const traceFace = String(globalThis.process?.env?.DEBUG_TORUS_REPLAY_FACE_ID ?? '')
        const traceReplay = traceFace === '*' || traceFace === String(face.id)
        let replay = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
            frontier.map((sample) => sample.uv),
            interior.map((sample) => sample.uv),
            {
                boundaryInsertionOrder: 'sum',
                interiorInsertionOrder: 'sum',
                constraintMode: 'replay',
                retainReplayState: traceReplay,
                constraintEdges,
                constraintBoundaryEdges: constraintEdges,
                collectReplayOutcomes: traceReplay,
                geometryScale
            }
        )
        if (traceReplay) {
            globalThis.__torusReplayDebugResult = {
                seamCurve,
                context,
                faceId: face.id,
                face,
                surface,
                settings,
                wire: { frontierLoop: frontier, classifierLoop: classifier, constraintEdges, boundaryConstraintEdges: constraintEdges },
                geometryScale,
                seedUvs: interior.map((sample) => sample.uv),
                frontier: StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
                    frontier.map((sample) => sample.uv),
                    [],
                    {
                        boundaryInsertionOrder: 'sum',
                        constraintMode: 'replay',
                        constraintEdges,
                        constraintBoundaryEdges: constraintEdges,
                        geometryScale
                    }
                ),
                triangulation: replay
            }
        }
        let samples = [...frontier, ...interior]
        if (globalThis.process?.env?.TRACE_CAD_TORUS_CONSTANT_V === '1') {
            console.error(
                'TRACE_TORUS_CONSTANT_V',
                JSON.stringify({
                    faceId: face.id,
                    seamU,
                    rawRange: [first, last],
                    shiftV,
                    retainedSeam,
                    seamCurve,
                    parameters,
                    geometryScale,
                    frontierUvs: frontier.map((sample) => sample.uv),
                    interiorUvs: interior.map((sample) => sample.uv)
                })
            )
        }
        // Preserve the registered frontier and bind interior nodes as triangles first reference them.
        const committed = collectTriangulationNodes(
            replay.indices,
            frontier.map((_, index) => index)
        )
        samples = committed.sourceIndices.map((index) => samples[index])
        replay = { ...replay, indices: committed.indices }
        const positions = samples.map((sample) => sample.position)
        const normals = samples.map((sample) => {
            const normal = AnalyticGeometry.evaluateSurface(surface, sample.uv).normal
            return face.sameSense ? normal : normal.map((value) => -value)
        })
        const indices = []
        for (let index = 0; index < replay.indices.length; index += 3) {
            // Triangle collection preserves node order, including triangles
            // whose physical trim points depart from the analytic support. Reference importer
            // reverses the whole face only; a local normal check changes winding.
            const [first, second, third] = replay.indices.slice(index, index + 3)
            indices.push(first, face.sameSense === false ? third : second, face.sameSense === false ? second : third)
        }
        return { positions, normals, indices, preserveWinding: true, retainedBoundaryVertexCount: frontier.length }
    }

    /**
     * Reports whether a transferred circle is a complete latitude, including either wire sense.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, `domain`, `curve`.
     * @returns {boolean} Whether the input meets the full latitude condition.
     */
    static #isFullLatitude(chain) {
        return (
            chain.curve?.type === 'circle' &&
            !chain.pcurve.controlPoints &&
            Math.abs(chain.pcurve.direction[1]) < 1e-9 &&
            Math.abs(chain.domain[1] - chain.domain[0] - TAU) < 1e-9
        )
    }

    /**
     * Returns a latitude representative for ordering two already healed rails.
     * @param {unknown[]} chain Ordered samples and parameter range for one edge occurrence.
     * @returns {number} Value.
     */
    static #latitude(chain) {
        return 0.5 * (chain[0].uv[1] + chain.at(-1).uv[1])
    }

    /**
     * Retains the shared circle polygon in increasing parameter order, including its closing endpoint.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `edge`, `domain`, `curve`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
     * @param {unknown} seamU Seam u used by the operation.
     * @param {unknown} faceId Face ID used by the operation.
     * @returns {unknown} Value produced by the current latitude.
     */
    static #sampleLatitude(chain, surface, settings, seamU, faceId) {
        const [first, last] = chain.domain
        const split = PeriodicCircleSeam.sampleMissingSeamEdge(chain.edge, chain.curve, settings)
        if (split?.computedSplitSampleChains) {
            // Shell assembly orders only the children present while this face is
            // healed. A later owner's topology replacement expands that stored
            // edge in child order, without restarting shell wire collection on this face.
            const currentOwner = settings.edgeOwnerSamplingInputs?.get(chain.edge.id)?.find((owner) => owner.faceId === faceId)
            const earlierCuts = PeriodicSeam.resolveEarlierOwnerCircleCuts(chain.edge, chain.curve, faceId, TAU, settings)
            const compositionCuts = [
                ...new Set([
                    ...earlierCuts,
                    ...(currentOwner ? resolveToroidalCircleOwnerCuts(currentOwner, chain.edge.id, chain.domain, settings) : [])
                ])
            ].sort((a, b) => a - b)
            // Topology replacement's physical children keep their normalized 3D curve ranges.
            // Wrapping those parameters into the unsplit parent's interval loses
            // Edge range copy/edge range alignment and moves part of the pcurve outside the patch.
            const pieces = split.computedSplitSampleChains.map((piece) => {
                let from = piece[0].parameter
                let to = piece.at(-1).parameter
                while (from < first - 1e-9) {
                    from += TAU
                    to += TAU
                }
                while (from > last - 1e-9) {
                    from -= TAU
                    to -= TAU
                }
                let copied = PeriodicReplacementRange.copyPeriodicPcurveRange({ type: 'line', ...chain.pcurve }, chain.domain, [from, to], TAU)
                if (earlierCuts.length) {
                    // These children were projected before missing seam repair and have
                    // already followed wire assignment to surface patches onto the trimmed patch. Reuse
                    // their stored coefficients: reprojecting and aligning by 2*pi
                    // discards the rectangular support's actual subtracted period.
                    const center = 0.5 * (piece[0].parameter + piece.at(-1).parameter)
                    const child = chain.replacementChains?.find(
                        (entry) => center >= entry.domain[0] - 1e-9 && center <= entry.domain[1] + 1e-9
                    )
                    if (child) {
                        copied = PeriodicReplacementRange.copyPeriodicPcurveRange(
                            { type: 'line', ...child.pcurve },
                            child.domain,
                            [piece[0].parameter, piece.at(-1).parameter],
                            TAU
                        )
                    }
                }
                const midpoint = TorusPcurveWire.evaluatePcurve(copied.pcurve, 0.5 * (copied.domain[0] + copied.domain[1]))
                const shift = TAU * Math.round((seamU + Math.PI - midpoint[0]) / TAU)
                const pcurve = { ...copied.pcurve, origin: [copied.pcurve.origin[0] + shift, copied.pcurve.origin[1]] }
                const samples = piece.map((sample) => ({ ...sample, uv: TorusPcurveWire.evaluatePcurve(pcurve, sample.parameter) }))
                const center = 0.5 * (from + to)
                samples.computedCompositionGroupIndex = compositionCuts.filter((cut) => cut < center).length
                return samples
            })
            const samples = pieces.flat().sort((a, b) => a.uv[0] - b.uv[0])
            samples.physicalPieces = pieces
            samples.compositionGroupCount = compositionCuts.length + 1
            // Only an existing replacement wire inherits its source occurrence's
            // container orientation. Current-owner cuts are ordered by shell wire collection.
            samples.sourceCurveReversed = earlierCuts.length > 0 && chain.edge.curveMatchesEdgeOrientation === false
            return samples
        }
        const samples = RuledEdgeSampling.sampleEdgePoints(chain.edge, surface, settings).map((position) => {
            let parameter = CircleSampleParameters.getRetainedParameter(position, chain.curve)
            while (parameter < first - 1e-9) {
                parameter += TAU
            }
            while (parameter > last + 1e-9) {
                parameter -= TAU
            }
            return { parameter, position, uv: TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter) }
        })
        // 2D edge sampling writes each stored 3D curve station once per pcurve.
        // A closed polygon can already carry its terminal parameter at the same XYZ as its
        // first vertex. Mesh repair must adjust that physical endpoint before node registration.
        if (!samples.some((sample) => sample.parameter === last)) {
            samples.push({ parameter: last, position: chain.edge.end, uv: TorusPcurveWire.evaluatePcurve(chain.pcurve, last) })
        }
        return samples.sort((a, b) => a.uv[0] - b.uv[0])
    }

    /**
     * Applies shell assembly's original-surface wire repair before pcurve reassignment.
     * Wire splitting along a line creates two independent seam lines. Wire assignment to surface patches offsets the
     * opposite line by period along U, repairs the composed wire, then moves the first
     * occurrence onto the trimmed face. Pcurve reassignment leaves its opposite on the
     * original support; 3D curve reconstruction visits that indexed representation first.
     * @param {unknown} lower Lower used by the operation.
     * @param {unknown} upper Upper used by the operation.
     * @param {unknown} seamU Seam u used by the operation.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {boolean} firstIsUpper Whether to first is upper.
     * @returns {unknown} Value produced by the current operation.
     */
    static #retainOriginalSurfaceSeam(lower, upper, seamU, first, last, firstIsUpper) {
        /**
         * Retains the original rail endpoints in the classifier's wire direction.
         * @param {object} entry Entry selected from the current index or cache with pcurve, `domain`.
         * @param {boolean} decreasing Whether to decreasing.
         * @returns {unknown} Value produced by the current operation.
         */
        const rail = (entry, decreasing) => {
            const samples = entry.domain.map((parameter) => ({ parameter, uv: TorusPcurveWire.evaluatePcurve(entry.pcurve, parameter) }))
            samples.sort((a, b) => (decreasing ? b.uv[0] - a.uv[0] : a.uv[0] - b.uv[0]))
            samples.pcurve = entry.pcurve
            return samples
        }
        /**
         * Creates one independent line representation inserted by wire splitting along a line.
         * @param {number} u U coordinate in the surface parameter space.
         * @param {boolean} reverse Whether to reverse.
         * @returns {{ parameter: unknown, uv: unknown[] }[]} Value.
         */
        const seam = (u, reverse) => {
            const pcurve = { origin: [u, 0], direction: [0, 1] }
            const samples = (reverse ? [last, first] : [first, last]).map((parameter) => ({
                parameter,
                uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter)
            }))
            samples.pcurve = pcurve
            return samples
        }
        const left = seam(seamU, true)
        const right = seam(seamU + TAU, false)
        const upperRail = rail(upper, true)
        const lowerRail = rail(lower, false)
        TorusPcurveWire.alignPeriodicPcurveWire(firstIsUpper ? [upperRail, left, lowerRail, right] : [lowerRail, right, upperRail, left])
        return (firstIsUpper ? right : left).pcurve
    }
}

const TAU = Math.PI * 2
