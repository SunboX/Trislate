import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { MeshingProgress, StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../../../brep/transfer/edge-parameter.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { transferCurveGeometry } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import {
    resolveToleranceCurveDescriptor,
    resolveTrimmedCurveParameterRange,
    MeshingBoundingGap
} from '../geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { TorusMeridianPcurveContext } from '../torus/trimmed-faces/pcurves/meridian-pcurve-context.mjs'
import { RevolutionWireTolerance } from '../ruled-surfaces/revolution-wires.mjs'
import { SphericalCircleOwnerCuts, updateSphericalSeamTolerances } from '../sphere/patches/boundaries/periodic-seams.mjs'
import { TorusFacePcurveContext } from '../torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { PeriodicSeam } from '../periodic/missing-seam.mjs'
import { CircleSampleParameters } from '../sampling/edge-sample-parameters.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/wire-domain.mjs'
import { resolvePhysicalSphericalCircleTolerances } from '../sphere/patches/triangles.mjs'

// Corrected precision by the identity from `getPrecisionOwner`: a chain of {scale, saved, value, next} records,
// one per distinct (scale, saved) pair. Faces normally see a single pair, so a lookup is one comparison.
const precisionByFace = new WeakMap()

// Last input and result of roundToSixDigits(). Equal inputs give equal results, so a hit is exact.
let lastRoundedInput = NaN
let lastRoundedOutput = NaN

/**
 * Adjusts the wire projection tolerance to the shortest retained edge on a face.
 *
 * Minimum edge size measures the bounding-box diagonal of each retained 3D
 * curve's first, middle and last points. The face temporarily uses half the
 * smallest size, multiplied by the 1.00001 guard, when it is above linear tolerance
 * and below the saved topology-repair precision. Transfer precision remains independent.
 * @param {object|null} face Topological face before wire healing.
 * @param {object} settings Working-unit and projection settings.
 * @returns {object} Original settings or settings with corrected topology-repair precision.
 */
export function resolveFaceRepairSettings(face, settings) {
    if (!face || (!Array.isArray(face.bounds) && !Array.isArray(face.faceBoundEdges))) {
        return settings
    }
    const scale = Math.max(Number(settings?.workingLengthScale ?? settings?.lengthUnitScale) || 1, 1e-12)
    const current = resolveCurrentRepairPrecision(settings, scale)
    // Representation unit selection resets precision for every representation.
    // Retain that scope even when an assembly combines several representations in one meshing job.
    const hasTransferPrecision = Object.hasOwn(face, 'representationPrecision')
    const transferPrecision = hasTransferPrecision ? Number(face.representationPrecision) || 1e-3 / scale : settings?.modelPrecision
    const saved = hasTransferPrecision
        ? roundToSixDigits(transferPrecision * scale)
        : Number(settings?.workingBaseRepairPrecision) || current
    let corrected = saved
    // Accept a correction only if it lies strictly between
    // the linear tolerance and the saved precision.
    if (saved > 1e-7) {
        // The pair is compared with SameValueZero, the relation of the former `${scale}|${saved}`
        // Map key: String() spells both zeros alike and is otherwise injective on numbers.
        const owner = getPrecisionOwner(face)
        const first = precisionByFace.get(owner)
        let entry = first
        while (entry !== undefined && !(sameValueZero(entry.scale, scale) && sameValueZero(entry.saved, saved))) {
            entry = entry.next
        }
        if (entry === undefined) {
            const size = resolveFaceLeastEdgeSize(face, settings, scale)
            const candidate = Math.min(saved, size / 2) * 1.00001
            entry = { scale, saved, value: saved > candidate && candidate > 1e-7 ? candidate : saved, next: first }
            precisionByFace.set(owner, entry)
        }
        corrected = entry.value
    }
    if (
        corrected === current &&
        settings?.workingRepairPrecision === corrected &&
        settings?.repairPrecision === corrected / scale &&
        (!hasTransferPrecision || settings?.modelPrecision === transferPrecision)
    ) {
        return settings
    }
    return {
        ...settings,
        ...(hasTransferPrecision ? { modelPrecision: transferPrecision } : {}),
        repairPrecision: corrected / scale,
        workingRepairPrecision: corrected,
        workingBaseRepairPrecision: saved
    }
}

/**
 * Reads the topology-repair precision from which `resolveFaceRepairSettings` starts, without measuring any edge.
 * The correction only reduces it, so the projections of the face never use a larger tolerance.
 * @param {object} face Face or owner record.
 * @param {object} settings Working-unit and projection settings.
 * @returns {number} Saved precision in working units.
 */
export function resolveSavedRepairPrecision(face, settings) {
    const scale = Math.max(Number(settings?.workingLengthScale ?? settings?.lengthUnitScale) || 1, 1e-12)
    return Object.hasOwn(face, 'representationPrecision')
        ? roundToSixDigits((Number(face.representationPrecision) || 1e-3 / scale) * scale)
        : Number(settings?.workingBaseRepairPrecision) || resolveCurrentRepairPrecision(settings, scale)
}

/**
 * Reads the precision of the current settings in working units.
 * @param {object} settings Working-unit and projection settings.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {number} Retained working precision, or the source precision rounded to six significant digits.
 */
function resolveCurrentRepairPrecision(settings, scale) {
    return (
        Number(settings?.workingRepairPrecision) ||
        roundToSixDigits((Number(settings?.repairPrecision ?? settings?.modelPrecision) || 1e-7 / scale) * scale)
    )
}

/**
 * Reads the corrected precisions already retained for a face.
 * @param {object} face Face or owner record.
 * @returns {object|undefined} Immutable record chain for `agreesWithRetainedRepairPrecision`, or undefined when none was resolved.
 */
export function getRetainedRepairPrecision(face) {
    return precisionByFace.get(getPrecisionOwner(face))
}

/**
 * Tests whether a face would reuse the precisions that another record of the same face resolved.
 * A precision that the face has not resolved yet follows from its current edges and cannot disagree here.
 * @param {object} face Face or owner record.
 * @param {object|undefined} retained Chain read by `getRetainedRepairPrecision` from the other record.
 * @returns {boolean} Whether no shared working scale and saved precision has two different corrections.
 */
export function agreesWithRetainedRepairPrecision(face, retained) {
    for (let own = precisionByFace.get(getPrecisionOwner(face)); own !== undefined; own = own.next) {
        for (let other = retained; other !== undefined; other = other.next) {
            if (sameValueZero(own.scale, other.scale) && sameValueZero(own.saved, other.saved) && !Object.is(own.value, other.value)) {
                return false
            }
        }
    }
    return true
}

/**
 * Selects the object whose identity stands for the measured edges of a face.
 * The mesher creates one owner record per edge of a face. All of them refer to the same read-only
 * wire table, so the first record to measure these edges answers for the others.
 * @param {object} face Face with `bounds`, or owner record with `faceBoundEdges`.
 * @returns {object} The face itself, or the wire table shared by its owner records.
 */
function getPrecisionOwner(face) {
    return face.bounds ? face : (face.faceBoundEdges ?? face)
}

/**
 * Measures minimum edge size after source-to-working coordinate conversion.
 * @param {object} face Topological face.
 * @param {object} settings Transfer settings.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {number} Minimum edge-box diagonal, or infinity without usable curves.
 */
function resolveFaceLeastEdgeSize(face, settings, scale) {
    let minimumSquared = Infinity
    let faceSettings = null
    /**
     * Supplies the curve and parameter resolvers with settings in this face's working scale.
     * For a private edge they read the four fields below and cannot add a parameter cache to the frozen record,
     * which is therefore shared by the whole face. A foreign edge gets its own complete and extensible copy for every call.
     * @param {boolean} shared Whether the current edge belongs to the private STEP transfer.
     * @returns {object} Settings with `lengthUnitScale` set to the face's working scale.
     */
    const resolveLocal = (shared) => {
        if (!shared) {
            return { ...settings, lengthUnitScale: scale }
        }
        faceSettings ??= Object.freeze({
            lengthUnitScale: scale,
            modelPrecision: settings?.modelPrecision,
            stepEdgeParameterCache: settings?.stepEdgeParameterCache,
            surfaceProjectionResult: settings?.surfaceProjectionResult
        })
        return faceSettings
    }
    const bounds = face.bounds ?? face.faceBoundEdges.map((edges) => ({ edges }))
    for (const bound of bounds) {
        for (const edge of bound.edges ?? []) {
            // 3D line stores a normalized unit direction even when STEP's VECTOR has
            // another magnitude. Its retained boundary representation range is a physical distance.
            const source = AnalyticGeometry.describeCurve(edge.curve)
            const retained = getPrivateRepairBound(source, scale)
            const shared = retained !== null
            const curve = retained?.curve ?? resolveToleranceCurveDescriptor(source, resolveLocal(shared))
            if (retained) {
                retained.curve = curve
            }
            if (!curve) {
                continue
            }
            let range = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
            if (!range && curve.type === 'bspline_curve') {
                const startParameter = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, edge.start, resolveLocal(shared))
                const endParameter = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, edge.end, resolveLocal(shared))
                if (!Number.isFinite(startParameter) || !Number.isFinite(endParameter)) {
                    continue
                }
                // Array.prototype.sort with a numeric comparator moves the second finite
                // parameter first only when it is strictly smaller. Equal values, including
                // signed zeros, keep their projection order.
                range = endParameter < startParameter ? [endParameter, startParameter] : [startParameter, endParameter]
            }
            range ??= resolveTrimmedCurveParameterRange(edge, curve, resolveLocal(shared))
            if (!everyFinite(range)) {
                continue
            }
            // Topology repair measures the transferred 3D curve. Evaluating an
            // analytic curve in source units and scaling its points afterwards
            // rounds differently and changes the subsequent projection precision.
            const workingCurve = retained?.workingCurve ?? transferCurveGeometry(curve, scale)
            if (retained) {
                retained.workingCurve = workingCurve
            }
            const parameterScale = curve.type === 'line' || curve.type === 'parabola' ? scale : 1
            // Only the two retained bounds are measured below; read or scale them without a copy.
            const workingRange = TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, scale, 'curve')
            const firstParameter = workingRange ? workingRange[0] : range[0] * parameterScale
            const lastParameter = workingRange ? workingRange[1] : range[1] * parameterScale
            if (retained && Object.is(firstParameter, retained.first) && Object.is(lastParameter, retained.last)) {
                minimumSquared = Math.min(minimumSquared, retained.squaredSize)
                continue
            }
            const value = curve.type === 'bspline_curve' ? BsplineCurve.evaluateParametricPosition : CurveGeometry.evaluatePoint
            const first = value(workingCurve, firstParameter)
            const last = value(workingCurve, lastParameter)
            const middle = value(workingCurve, (lastParameter + firstParameter) / 2)
            const x = Math.max(first[0], last[0], middle[0]) - Math.min(first[0], last[0], middle[0])
            const y = Math.max(first[1], last[1], middle[1]) - Math.min(first[1], last[1], middle[1])
            const z = Math.max(first[2], last[2], middle[2]) - Math.min(first[2], last[2], middle[2])
            const squaredSize = x * x + y * y + z * z
            if (retained) {
                retained.first = firstParameter
                retained.last = lastParameter
                retained.squaredSize = squaredSize
            }
            minimumSquared = Math.min(minimumSquared, squaredSize)
        }
    }
    return Math.sqrt(minimumSquared)
}

/**
 * Computes `Number(value.toPrecision(6))`, the six-significant-digit precision that
 * Topology repair settings store, reusing the result of the previous call for an equal input.
 * Both zeros format as "0.00000" and NaN never equals itself, so a reused result is exact.
 * @param {number} value precision in working units.
 * @returns {number} Value rounded to six significant decimal digits.
 */
function roundToSixDigits(value) {
    if (value !== lastRoundedInput) {
        lastRoundedOutput = Number(value.toPrecision(6))
        lastRoundedInput = value
    }
    return lastRoundedOutput
}

/**
 * Tests two numbers with SameValueZero, the key relation of `Map`.
 * @param {number} first First number.
 * @param {number} second Second number.
 * @returns {boolean} Whether they are equal, treating both zeros alike and NaN as equal to NaN.
 */
function sameValueZero(first, second) {
    return first === second || (first !== first && second !== second)
}

/**
 * Applies `values.every(Number.isFinite)` without passing elements to a builtin callback:
 * it reads the length once and tests only present indices, so holes are skipped as `every` does.
 * @param {ArrayLike<unknown>} values Parameter range or other array.
 * @returns {boolean} Whether every present element is a finite number.
 */
function everyFinite(values) {
    const length = values.length
    for (let index = 0; index < length; index += 1) {
        if (index in values && !Number.isFinite(values[index])) {
            return false
        }
    }
    return true
}

/**
 * Keeps the transferred 3D curve and its last measured topology access interval private to
 * this STEP import. Topology repair reads shared edges through several incident faces. A new
 * Topology replacement range must be measured even when the underlying curve is unchanged.
 * @param {object|null} source Read-only source geometry.
 * @param {number} scale Working length units per document unit.
 * @returns {object|null} Private measurement storage, or null for a foreign curve.
 */
function getPrivateRepairBound(source, scale) {
    const state = StepMeshingScope.getUnobservedGeometryState(source)
    if (!state) {
        return null
    }
    if (state.repairBound?.scale !== scale) {
        state.repairBound = { scale }
    }
    return state.repairBound
}

/**
 * Orders pcurve owners as appended by shape selection during meshing.
 *
 * Reverse surface-type ordering groups other surfaces, tori, spheres, cones, cylinders,
 * then planes, preserving traversal order within each bucket. Transfer-time wire
 * healing precedes that sort and must retain its independent owner order.
 * @param {object[]} owners Transferred owner occurrences in topology traversal order.
 * @returns {object[]} Independent stable meshing-order list.
 */
export function orderMeshingPcurveOwners(owners) {
    return owners.toSorted((first, last) => meshingSurfaceOrder(first.surface) - meshingSurfaceOrder(last.surface))
}

/**
 * Returns the surface bucket for traversing the mesh in reverse order of surface type.
 * @param {object} surface Transferred surface descriptor.
 * @returns {number} Stable bucket index.
 * @private
 */
function meshingSurfaceOrder(surface) {
    switch (surface?.type) {
        case 'torus': {
            return 1
        }
        case 'sphere': {
            return 2
        }
        case 'cone': {
            return 3
        }
        case 'cylinder': {
            return 4
        }
        case 'plane': {
            return 5
        }
        default: {
            return 0
        }
    }
}

/** Identifies degenerate meshing edges and handles circular samples and seam tolerances. */
export class DegenerateMeshingEdge {
    /**
     * Propagates the constructed missing seam's curve tolerance to existing endpoint vertices.
     * 3D edge curve reconstruction calls boundary construction with max(edge tolerance, 1e-5), and
     * Vertex tolerance correction carries that tolerance onto the seam's incident vertices.
     * @param {object[]} faces Shape faces before meshing.
     * @param {object} settings Working units and owner context.
     * @param {Map<number, number>} tolerances Mutable vertex tolerances in source units.
     * @param {Map<number, number>} [faceTolerances] Mutable owner face shape tolerances in source units.
     * @param {Map|null} [sphereTransfers=null] Complete retained physical sphere curves from this tolerance pass.
     * @param {Map|null} [shapeEdges=null] Edge tolerances contributing to face deflection.
     * @returns {Map<object[], object>|null} Original tolerances by physical wire occurrence for subsequent tessellation.
     */
    static updateMissingSeamVertexTolerances(faces, settings, tolerances, faceTolerances, sphereTransfers = null, shapeEdges = null) {
        // Each bound owns its wire traversal. A structured mesh job retains that alias together with its faces.
        let originalWireTolerances = null
        const scale = Number(settings.lengthUnitScale) || 1
        for (const face of faces) {
            const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
            const revolution = surface?.sourceSurfaceOfRevolution ?? surface
            if (shapeEdges && revolution?.type === 'surface_of_revolution') {
                const original = RevolutionWireTolerance.publishWireTolerances(face, revolution, settings, shapeEdges)
                if (original) {
                    (originalWireTolerances ??= new Map()).set(face.bounds[0].edges, original)
                }
            }
            if (surface?.type === 'sphere') {
                updateSphericalSeamTolerances(face, surface, settings, tolerances, faceTolerances)
                DegenerateMeshingEdge.#updateSphericalSplitOwnerTolerances(face, settings, faceTolerances, scale, sphereTransfers)
                continue
            }
            if (surface?.type === 'torus') {
                const placement = TorusMeridianPcurveContext.buildToroidalMeridianPcurveContext(face, surface, settings)
                const latitude = placement ? null : TorusFacePcurveContext.buildFacePcurveContext(face, surface, settings)?.missingSeam
                if (placement || latitude) {
                    // The isoline inserted by shell assembly has no imported edge record.
                    // 3D edge curve reconstruction still assigns its 1e-5 working-unit
                    // tolerance, which maximum face tolerance must see before the range splitter.
                    const seamTolerance = 1e-5 / scale
                    faceTolerances?.set(face.id, Math.max(faceTolerances.get(face.id) || 0, seamTolerance))
                    for (const bound of face.bounds) {
                        for (const edge of bound.edges) {
                            for (const [id, point] of [[edge.startVertexId, edge.start], [edge.endVertexId, edge.end]]) {
                                if (id === null || id === undefined || !point) {
                                    continue
                                }
                                const uv = AnalyticGeometry.projectToSurface(surface, point)
                                const seamPoint = AnalyticGeometry.evaluateSurface(surface, placement
                                    ? [uv[0], placement.seamV]
                                    : [latitude.selection.seamU, uv[1]]).position
                                const gap = Math.hypot(...point.map((value, axis) => value - seamPoint[axis]))
                                if (gap <= Math.max(tolerances.get(id) || 0, 1e-7 / scale)) {
                                    tolerances.set(id, Math.max(tolerances.get(id) || 0, seamTolerance))
                                }
                            }
                        }
                    }
                }
                continue
            }
            if (!['cone', 'cylinder', 'linear_extrusion'].includes(surface?.type) || face.bounds.length < 2) {
                continue
            }
            const period =
                surface.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve'
                    ? surface.basisCurve.domain[1] - surface.basisCurve.domain[0]
                    : 2 * Math.PI
            const seam = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, { ...settings, includeSingleClosedRail: true })
            if (!Number.isFinite(seam)) {
                continue
            }
            for (const bound of face.bounds) {
                for (const edge of bound.edges) {
                    for (const [id, point] of [
                        [edge.startVertexId, edge.start],
                        [edge.endVertexId, edge.end]
                    ]) {
                        if (id === null || id === undefined || !point) {
                            continue
                        }
                        const uv = AnalyticGeometry.projectToSurface(surface, point)
                        const seamPoint = AnalyticGeometry.evaluateSurface(surface, [seam, uv[1]]).position
                        const gap = Math.sqrt(seamPoint.reduce((sum, value, axis) => sum + (value - point[axis]) ** 2, 0))
                        if (gap <= Math.max(Number(tolerances.get(id)) || 0, 1e-7 / scale)) {
                            tolerances.set(id, Math.max(Number(tolerances.get(id)) || 0, 1e-5 / scale))
                        }
                    }
                }
            }
        }
        return originalWireTolerances
    }

    /**
     * Retains the two physical endpoint parameters of a circle flagged as degenerate by the mesher.
     * @param {object} edge Closed circular occurrence.
     * @param {object} circle Source circle descriptor.
     * @param {object} settings Shared-vertex tolerance context.
     * @returns {number[][]|null} Endpoint-only polygon, or null for an ordinary edge.
     */
    static sampleDegeneratedCircle(edge, circle, settings) {
        if (circle?.type !== 'circle' || !DegenerateMeshingEdge.isDegeneratedEdge(edge, settings)) {
            return null
        }
        const domain = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? resolvePeriodicAnalyticEdgeDomain(edge, circle, settings)
        if (!domain) {
            return null
        }
        const parameters = edge.curveMatchesEdgeOrientation === false ? domain.slice().reverse() : domain
        return [edge.start, edge.end].map((point, index) => CircleSampleParameters.retainParameter(point.slice(), circle, parameters[index]))
    }

    /**
     * Validates the edge flag by testing the chord length of a closed edge.
     * This meshing flag is separate from edge degeneracy flag on the imported edge.
     * @param {object} edge Source edge occurrence.
     * @param {object} settings Shared vertex tolerance and working unit context.
     * @returns {boolean} Whether the mesher discards the edge's interior tessellation points.
     */
    static isDegeneratedEdge(edge, settings) {
        if (edge.degenerated) {
            return true
        }
        if (edge.startVertexId === null || edge.startVertexId === undefined || edge.startVertexId !== edge.endVertexId) {
            return false
        }
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (!curve) {
            return false
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const tolerance = Math.max(Number(settings.vertexToleranceById?.get(edge.startVertexId)) || 0, 1e-7 / scale)
        const domain =
            TransferredEdgeRange.resolveEdgeParameterRange(edge) ??
            (['circle', 'ellipse'].includes(curve.type) ? resolvePeriodicAnalyticEdgeDomain(edge, curve, settings) : curve.domain)
        if (!domain) {
            return false
        }
        const workingCurve = {
            ...curve,
            ...(curve.origin ? { origin: curve.origin.map((value) => value * scale) } : {}),
            ...(curve.radius !== undefined ? { radius: curve.radius * scale } : {}),
            ...(curve.majorRadius !== undefined ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale } : {}),
            ...(curve.controlPoints ? { controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) } : {})
        }
        /**
         * Computes evaluate for meshing edge degeneration.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Value.
         */
        const evaluate = (parameter) =>
            workingCurve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter)
                : CurveGeometry.evaluatePoint(workingCurve, parameter)
        let previous = evaluate(domain[0])
        let length = 0
        const step = (domain[1] - domain[0]) / 20
        for (let index = 1; index <= 20; index += 1) {
            const point = evaluate(domain[0] + index * step)
            length += Math.sqrt(point.reduce((sum, value, axis) => sum + (value - previous[axis]) ** 2, 0))
            if (length > tolerance * scale) {
                return false
            }
            previous = point
        }
        return length < tolerance * scale
    }

    /**
     * Propagates a generated spherical seam vertex to every face owning its split edge.
     *
     * 3D edge curve reconstruction assigns at least 1e-5 working units to the new
     * meridian. Vertex tolerance check raises its endpoint to that
     * edge tolerance, and maximum face tolerance sees the shared vertex on each incident face.
     * @param {object} face Spherical source face.
     * @param {object} settings Transfer and edge-owner context.
     * @param {Map<number, number>|undefined} faceTolerances Mutable face tolerances in source units.
     * @param {number} scale Working units per source unit.
     * @param {Map|null} sphereTransfers Transferred child records scoped to this owner-incidence pass.
     * @returns {void}
     */
    static #updateSphericalSplitOwnerTolerances(face, settings, faceTolerances, scale, sphereTransfers) {
        if (!faceTolerances) {
            return
        }
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                if (curve?.type !== 'circle') {
                    continue
                }
                const owners = settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []
                const owner = owners.find((entry) => entry.faceId === face.id)
                if (!owner) {
                    continue
                }
                if (sphereTransfers?.has(owner.faceBoundEdges)) {
                    if (!sphereTransfers.get(owner.faceBoundEdges)?.edges.get(edge.id)?.cuts.length) {
                        continue
                    }
                } else {
                    const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
                    if (!domain || !SphericalCircleOwnerCuts.resolveOwnerCuts(owner, edge.id, domain, settings).length) {
                        continue
                    }
                }
                for (const incident of owners) {
                    faceTolerances.set(incident.faceId, Math.max(Number(faceTolerances.get(incident.faceId)) || 0, 1e-5 / scale))
                }
            }
        }
    }
}

/** Indexes transferred owner tolerances and derives face deflection. */
export class MeshShapeTolerances {
    /**
     * Builds ordered edge, vertex, and face tolerance maps for one meshing scope.
     *
     * Topology repair stores a tolerance on each topological edge, propagates the maximum incident edge
     * tolerance to vertices, then uses `maximum face tolerance(face)` when resolving the face deflection.
     * Replaying that topology-wide propagation gives the JS control pass the same threshold source
     * without encoding any fixture-local mesh counts.
     *
     * @param {object[]} faces Topology faces in the active shape scope.
     * @param {Map<number, object[]>} edgeOwnerSamplingInputs Face-local edge owner records by edge id.
     * @param {{linearDeflection?: number, toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}} settings
     * Shape-level meshing settings.
     * @param {object} [storage={}] Model-owned output maps for a private serial mesh phase.
     * @returns {{edgeToleranceById: Map<number, number>, vertexToleranceById: Map<number, number>, faceShapeToleranceById: Map<number, number>}} Tolerance maps.
     */
    static buildShapeToleranceMaps(faces, edgeOwnerSamplingInputs, settings = {}, storage = {}) {
        const { edgeToleranceById = new Map(), vertexToleranceById = new Map(), faceShapeToleranceById = new Map() } = storage
        const sphereTransfers = new Map()
        const { shapeEdgeToleranceById, faceOwnerShapeToleranceById, endpointTolerances } = MeshShapeTolerances.#buildOwnerToleranceMaps(
            edgeOwnerSamplingInputs,
            settings,
            faces,
            sphereTransfers,
            edgeToleranceById
        )
        MeshShapeTolerances.#buildVertexToleranceMap(faces, edgeToleranceById, endpointTolerances, vertexToleranceById)
        const revolutionWireTolerances = DegenerateMeshingEdge.updateMissingSeamVertexTolerances(
            faces,
            { ...settings, edgeOwnerSamplingInputs, edgeToleranceById, vertexToleranceById },
            vertexToleranceById,
            faceOwnerShapeToleranceById,
            sphereTransfers,
            shapeEdgeToleranceById
        )
        MeshShapeTolerances.#buildFaceShapeToleranceMap(
            faces,
            shapeEdgeToleranceById,
            vertexToleranceById,
            faceOwnerShapeToleranceById,
            faceShapeToleranceById
        )

        return {
            edgeToleranceById,
            vertexToleranceById,
            faceShapeToleranceById,
            ...(revolutionWireTolerances ? { revolutionWireTolerances } : {})
        }
    }

    /**
     * Resolves the face-deflection threshold for a face.
     *
     * @param {object} face Face descriptor.
     * @param {{linearDeflection?: number, faceShapeToleranceById?: Map<number, number>}} settings Meshing settings with tolerance maps.
     * @returns {number} Ordered face deflection.
     */
    static resolveFaceDeflection(face, settings) {
        const linearDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-9)
        const workingScale = Number(settings?.workingLengthScale ?? settings?.lengthUnitScale) || 1
        // STEP creates analytic faces with linear tolerance in the transferred working unit.
        // Derived geometric gaps are stored here in source units instead.
        const shapeTolerance = Math.max(
            Number(settings?.faceShapeToleranceById?.get?.(face?.id)) || 0,
            BASE_SHAPE_TOLERANCE / workingScale
        )
        return Math.max(linearDeflection, 2 * shapeTolerance)
    }

    /**
     * Builds the owner-derived tolerance maps in one ordered replay pass.
     *
     * Edge tolerance, shared edge shape tolerance, and face-local owner shape tolerance all come from
     * the same owner pcurve measurements. Reusing one measurement per owner keeps the same propagation
     * rules without replaying the expensive B-spline deviation scan for every map.
     *
     * @param {Map<number, object[]>} edgeOwnerSamplingInputs Face-local edge owner records by edge id.
     * @param {{linearDeflection?: number, toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}} settings
     * Shape-level meshing settings.
     * @param {object[]} faces Topological owner faces.
     * @param {Map} sphereTransfers Locally retained sphere pcurves also used to propagate constructed seam tolerance.
     * @param {Map<number, number>} edgeToleranceById Physical edge tolerances to populate.
     * @returns {{shapeEdgeToleranceById: Map<number, number>, faceOwnerShapeToleranceById: Map<number, number>}}
     * Owner-derived tolerance maps.
     * @private
     */
    static #buildOwnerToleranceMaps(edgeOwnerSamplingInputs, settings, faces, sphereTransfers, edgeToleranceById) {
        const shapeEdgeToleranceById = new Map()
        const faceOwnerShapeToleranceById = new Map()
        const endpointTolerances = new Map()
        if (!(edgeOwnerSamplingInputs instanceof Map)) {
            return { shapeEdgeToleranceById, faceOwnerShapeToleranceById, endpointTolerances }
        }

        const facesById = new Map((faces ?? []).map((face) => [face.id, face]))
        // Face repair sets the projection precision once for all edges of a face.
        const settingsByFace = new Map()
        for (const [edgeId, owners] of edgeOwnerSamplingInputs.entries()) {
            MeshingProgress.advance((0.5 * facesById.size) / edgeOwnerSamplingInputs.size)
            for (const owner of owners ?? []) {
                const surface = owner?.surface ?? AnalyticGeometry.describeSurface(owner?.face?.surface?.entity ?? null)
                if (!surface) {
                    continue
                }

                const face = facesById.get(owner.faceId)
                let faceSettings = settingsByFace.get(face)
                if (!faceSettings) {
                    faceSettings = resolveFaceRepairSettings(face, { ...settings, owningFace: face })
                    settingsByFace.set(face, faceSettings)
                }
                const physical = owner.surface?.type === 'sphere' && owner.edge.curveType === 'CIRCLE'
                    ? resolvePhysicalSphericalCircleTolerances(owner, edgeOwnerSamplingInputs, faceSettings, sphereTransfers)
                    : null
                const measured = physical ?? MeshingBoundingGap.resolveCurveOnSurfaceTolerances(
                    owner.edge, surface, faceSettings, owner.surfaceEntityKey ?? null
                )
                // Shape construction can raise the actual edge tolerance when creating a 3D curve.
                // Maximum face tolerance visits that topological edge even when
                // a new evaluation of the edge against an owner surface has zero error.
                const retainedTolerance = Number(owner.edge.healedEdgeTolerance) || 0
                const edgeTolerance = Math.max(measured.edgeTolerance, retainedTolerance)
                const shapeTolerance = Math.max(measured.shapeTolerance, retainedTolerance)
                let endpoints = endpointTolerances.get(edgeId)
                if (physical && !endpoints) {
                    const previous = edgeToleranceById.get(edgeId) ?? 0
                    // Earlier owners may already have raised both endpoints. A split's interior child
                    // contributes to the face maximum, but only incident children raise a source vertex.
                    endpoints = new Map([[owner.edge.startVertexId, previous], [owner.edge.endVertexId, previous]])
                    endpointTolerances.set(edgeId, endpoints)
                }
                if (endpoints) {
                    for (const vertex of [owner.edge.startVertexId, owner.edge.endVertexId]) {
                        updateMaximumMapValue(endpoints, vertex, Math.max(physical?.vertices.get(vertex) ?? edgeTolerance, retainedTolerance))
                    }
                }
                updateMaximumMapValue(edgeToleranceById, edgeId, edgeTolerance)
                updateMaximumMapValue(shapeEdgeToleranceById, edgeId, shapeTolerance)
                updateMaximumMapValue(faceOwnerShapeToleranceById, owner?.faceId, shapeTolerance)
            }
        }

        return { shapeEdgeToleranceById, faceOwnerShapeToleranceById, endpointTolerances }
    }

    /**
     * Propagates edge tolerances to their incident vertices.
     *
     * @param {object[]} faces Topology faces in the active shape scope.
     * @param {Map<number, number>} edgeToleranceById Edge tolerances.
     * @param {Map<number, Map<number, number>>} endpointTolerances Original vertices incident to split physical edges.
     * @param {Map<number, number>} vertexToleranceById Physical vertex tolerances to populate.
     * @returns {void}
     * @private
     */
    static #buildVertexToleranceMap(faces, edgeToleranceById, endpointTolerances, vertexToleranceById) {

        for (const face of faces ?? []) {
            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    const edgeTolerance = Number(edgeToleranceById.get(edge?.id)) || 0
                    // 3D edge parameter adjustment retains the original vertices even when a closed supporting
                    // curve interval is swapped. Their transfer tolerances remain on the shape
                    // and participate in maximum face tolerance independently of
                    // the curve-on-surface edge tolerance and the shape bounding-box gap.
                    updateMaximumMapValue(vertexToleranceById, edge?.startVertexId, edge?.transferredVertexTolerances?.[0])
                    updateMaximumMapValue(vertexToleranceById, edge?.startVertexId, edge?.vertexTolerances?.[0])
                    updateMaximumMapValue(vertexToleranceById, edge?.endVertexId, edge?.vertexTolerances?.[1])
                    updateMaximumMapValue(vertexToleranceById, edge?.endVertexId, edge?.transferredVertexTolerances?.[1])
                    if (edgeTolerance > 0) {
                        const endpoints = endpointTolerances.get(edge.id)
                        updateMaximumMapValue(vertexToleranceById, edge.startVertexId, endpoints?.get(edge.startVertexId) ?? edgeTolerance)
                        updateMaximumMapValue(vertexToleranceById, edge.endVertexId, endpoints?.get(edge.endVertexId) ?? edgeTolerance)
                    }
                }
            }
        }
    }

    /**
     * Resolves the maximum shape tolerance visible from each face.
     *
     * @param {object[]} faces Topology faces in the active shape scope.
     * @param {Map<number, number>} edgeToleranceById Edge tolerances.
     * @param {Map<number, Map<number, number>>} endpointTolerances Original vertices incident to split physical edges.
     * @param {Map<number, number>} vertexToleranceById Vertex tolerances.
     * @param {Map<number, number>} faceOwnerShapeToleranceById Face-local owner shape tolerances.
     * @param {Map<number, number>} faceShapeToleranceById Physical face tolerances to populate.
     * @returns {void}
     * @private
     */
    static #buildFaceShapeToleranceMap(faces, edgeToleranceById, vertexToleranceById, faceOwnerShapeToleranceById, faceShapeToleranceById) {

        for (const face of faces ?? []) {
            let faceTolerance = Math.max(BASE_SHAPE_TOLERANCE, Number(faceOwnerShapeToleranceById?.get?.(face?.id)) || 0)
            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    faceTolerance = Math.max(
                        faceTolerance,
                        Number(edgeToleranceById.get(edge?.id)) || 0,
                        Number(vertexToleranceById.get(edge?.startVertexId)) || 0,
                        Number(vertexToleranceById.get(edge?.endVertexId)) || 0
                    )
                }
            }

            if (Number.isFinite(face?.id)) {
                faceShapeToleranceById.set(face.id, faceTolerance)
            }
        }
    }
}

const BASE_SHAPE_TOLERANCE = 1e-7

/**
 * Updates a numeric map entry when the new value is larger.
 *
 * @param {Map<number, number>} map Numeric map.
 * @param {number|null} key Candidate key.
 * @param {number} value Candidate value.
 * @returns {void}
 * @private
 */
function updateMaximumMapValue(map, key, value) {
    if (!Number.isFinite(key) || !Number.isFinite(value) || value <= 0) {
        return
    }

    if (value > (map.get(key) ?? 0)) {
        map.set(key, value)
    }
}

const removedChildrenByOwners = new WeakMap()

/**
 * Records the face-local short edge repair removal after a shared physical edge was split.
 * Missing seam repair cleans the repaired face; another owner can still retain the
 * closed replacement child. That unmatched physical edge makes the body a shell.
 * @param {object} settings Operation-scoped edge owners.
 * @param {number} faceId Repaired face identity.
 * @param {number} edgeId Original shared physical edge identity.
 * @param {number[]} interval Original curve-parameter interval of the removed child.
 * @returns {void}
 */
export function recordComposedSmallEdgeRemoval(settings, faceId, edgeId, interval) {
    const owners = settings.edgeOwnerSamplingInputs
    if (!(owners instanceof Map) || !(faceId > 0) || !(edgeId > 0)) {
        return
    }
    let removed = removedChildrenByOwners.get(owners)
    if (!removed) {
        removedChildrenByOwners.set(owners, (removed = new Map()))
    }
    const key = `${edgeId}:${interval.join(':')}`
    let entry = removed.get(key)
    if (!entry) {
        removed.set(key, (entry = { edgeId, faces: new Set() }))
    }
    entry.faces.add(faceId)
}

/**
 * Tests incidence of repaired physical children within one emitted body.
 * Unchanged edges retain the topology builder's existing boundary result. Here
 * only children removed locally by short edge repair need new incidence counting.
 * @param {object[]} faces Body faces.
 * @param {object} settings Shared operation owner map.
 * @returns {boolean} Whether a repaired child has exactly one remaining owner.
 */
export function hasComposedFreeBoundary(faces, settings) {
    const owners = settings.edgeOwnerSamplingInputs
    const removed = removedChildrenByOwners.get(owners)
    if (!removed) {
        return false
    }
    const bodyFaces = new Set(faces.map((face) => face.id))
    for (const entry of removed.values()) {
        const byFace = new Map((owners.get(entry.edgeId) ?? []).map((owner) => [owner.faceId, owner]))
        let incidence = 0
        for (const [faceId, owner] of byFace) {
            if (!bodyFaces.has(faceId) || entry.faces.has(faceId)) {
                continue
            }
            incidence += (owner.faceBoundEdges ?? []).flat().filter((edge) => edge.id === entry.edgeId).length
        }
        if (incidence === 1) {
            return true
        }
    }
    return false
}
