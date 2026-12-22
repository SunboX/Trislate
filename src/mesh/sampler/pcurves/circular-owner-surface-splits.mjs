import { CoaxialCircleStations } from './coaxial-circle-stations.mjs'
import { MeshingPcurveOwner } from './meshing-owner-pcurves.mjs'
import { SphericalWirePcurves } from '../sphere/patches/wire-pcurves.mjs'
import { SphericalCircleOwnerCuts } from '../sphere/patches/boundaries/circle-owner-cuts.mjs'
import { StoredPcurveOwner } from '../bspline/rails/stored-pcurve-owner.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'
import { CircularCurveParameters } from '../../../brep/curves/circular-point-parameter.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { SphericalCircleProjection } from '../sphere/patches/boundaries/projected-circle-pcurves.mjs'
import { AnalyticPcurveProjection } from './projected-analytic-curve-on-bspline-surface.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { buildRetainedPcurveEvaluation } from './retained-pcurve-evaluation.mjs'
import { resolveFaceRepairSettings } from '../wires/face-topology-repair-precision.mjs'
import { orderMeshingPcurveOwners } from '../wires/meshing-owner-order.mjs'

/** Refines circular edge samples at the seams of their owner surfaces. */
export class CircularOwnerSplits {
    /**
     * Retains circular edge splits introduced by owning projected pcurves.
     *
     * Pcurve deflection refinement visits every nonplanar owner after the initial
     * Curve sampling circular walk. Spherical and B-spline generated pcurves can require additional splits
     * even when another owner's pcurve passes, so the refined 3D chain is shared by all faces.
     *
     * @param {object} edge Oriented circular edge.
     * @param {object} settings Meshing settings with owner surfaces.
     * @param {number[][]} points Initial circular edge samples in edge order.
     * @returns {number[][]} Samples including the owner-induced parameter midpoints.
     */
    static refineCircularEdgeSamplesByOwnerSurfaces(edge, settings, points) {
        // Replacement children and mesh repair polygons reached this caller after
        // Edge discretization; their independent owner passes have already run. Edges whose
        // ranges or parameters differ bypass pcurve deflection refinement.
        if (points.computedSplitSampleChains || edge?.sharedParameter === false || edge?.matchingDomain === false) {
            return points
        }
        const splitOwners = CircularOwnerSplits.#circularPcurveOwners(edge, settings)
        const circle = AnalyticGeometry.describeCurve(edge?.curve)
        if (circle?.type !== 'circle' || points.length < 2 || splitOwners.length === 0) {
            return points
        }

        const firstParameter = CircleSampleParameters.getRetainedParameter(points[0], circle)
            ?? CircularCurveParameters.projectPointParameter(circle, points[0])
        const nextParameter = CircleSampleParameters.getRetainedParameter(points[1], circle)
            ?? CircularCurveParameters.projectPointParameter(circle, points[1])
        const firstStep = nextParameter - firstParameter
        const localStep = firstStep - Math.round(firstStep / (Math.PI * 2)) * Math.PI * 2
        const reversed = localStep < 0
        let previousParameter = null
        const parameters = points.map((point) => {
            let parameter = CircleSampleParameters.getRetainedParameter(point, circle) ?? CircularCurveParameters.projectPointParameter(circle, point)
            if (!Number.isFinite(parameter)) {
                return NaN
            }
            if (previousParameter !== null) {
                while (reversed && parameter > previousParameter) {
                    parameter -= Math.PI * 2
                }
                while (!reversed && parameter < previousParameter) {
                    parameter += Math.PI * 2
                }
            }
            previousParameter = parameter
            return parameter
        })
        if (parameters.some((parameter) => !Number.isFinite(parameter))) {
            return points
        }
        const omitsClosingPoint = PlanarGeometry.pointsEqual(edge.start, edge.end) && !PlanarGeometry.pointsEqual(points[0], points.at(-1))
        if (omitsClosingPoint) {
            parameters.push(parameters[0] + (reversed ? -1 : 1) * Math.PI * 2)
        }
        const refined = CircularOwnerSplits.#splitCircularOwnerParameters(edge, circle, settings, parameters, splitOwners)
        if (refined.length === parameters.length) {
            return points
        }

        const retainedPoints = new Map(points.map((point, index) => [parameters[index], point]))
        return (omitsClosingPoint ? refined.slice(0, -1) : refined).map(
            (parameter) => retainedPoints.get(parameter)
                ?? CircleSampleParameters.retainParameter(AnalyticGeometry.evaluateCirclePoint(circle, parameter), circle, parameter)
        )
    }

    /**
     * Applies edge discretization to each physical replacement before publishing its shared polygon.
     * Child parameters increase along the 3D curve even when its occurrence reverses the combined polygon.
     * @param {object} edge Source edge occurrence.
     * @param {object} circle Supporting 3D curve.
     * @param {object} settings Meshing parameters and ordered incidence.
     * @param {object[][]} children Initial curve sampling chains in their copied 3D curve domains.
     * @returns {object[][]} Physical polygons after every owning pcurve has refined its original node prefix.
     */
    static refinePhysicalCirclePolygons(edge, circle, settings, children) {
        if (edge.sharedParameter === false || edge.matchingDomain === false) {
            return children
        }
        const owners = CircularOwnerSplits.#circularPcurveOwners(edge, settings)
        if (!owners.length) {
            return children
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const workingCircle = { ...circle, origin: circle.origin.map((value) => value * scale), radius: circle.radius * scale }
        const piecesByOwner = new Map()
        for (const owner of owners) {
            if (owner.surface.type === 'sphere') {
                const pieces = SphericalCircleOwnerCuts.resolveOwnerPieces(owner, edge.id, settings)
                if (pieces.length) {
                    piecesByOwner.set(owner, pieces)
                }
            }
        }
        return children.map((chain) => {
            const parameters = chain.map((sample) => sample.parameter)
            const updated = CircularOwnerSplits.#splitCircularOwnerParameters(edge, circle, settings, parameters, owners, parameters.length, null, piecesByOwner)
            if (updated.length === parameters.length) {
                return chain
            }
            const kept = new Map(parameters.map((parameter, index) => [parameter, chain[index]]))
            return updated.map((parameter) => {
                const existing = kept.get(parameter)
                if (existing) {
                    return existing
                }
                const position = WorkingPoint.retain(
                    AnalyticGeometry.evaluateCirclePoint(circle, parameter),
                    AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter),
                    scale
                )
                return { parameter, position: CircleSampleParameters.retainParameter(position, circle, parameter) }
            })
        })
    }

    /**
     * Refines the curve sampling parameter sequence of a shared circular trim on a sphere.
     * The current face already projected its wire in transfer order, including pole endpoint repairs.
     * @param {object} edge Circular topological edge occurrence on the sphere.
     * @param {object} circle Transferred circular geometry.
     * @param {object} surface Current sphere.
     * @param {object} settings Meshing and projection settings.
     * @param {number[]} parameters Original curve sampling curve parameters in edge orientation.
     * @param {Function|null} evaluateUv Current face's stored pcurve evaluator.
     * @returns {number[]|null} Shared parameters, or null for a single owner.
     */
    static refineSharedSphericalCircleParameters(edge, circle, surface, settings, parameters, evaluateUv) {
        const owners = CircularOwnerSplits.#circularPcurveOwners(edge, settings)
        if (owners.length < 2) {
            return null
        }
        // Curve tessellator reads the pcurves attached to this located edge.
        // An incidence table from another placement can retain the same STEP identifiers.
        const owner = owners.find((entry) => entry.edge === edge && entry.surface === surface) ?? owners.find((entry) => {
            if (!StoredPcurveOwner.surfacesMatchExactly(entry.surface, surface)) {
                return false
            }
            /**
             * An independent topology copy preserves the oriented endpoints of this located edge.
             * @param {unknown} member Member used by the operation.
             * @returns {boolean} Whether the operation succeeds.
             */
            const matches = (member) => member === edge || StoredPcurveOwner.orientedEdgeOccurrencesMatch(member, edge)
            return matches(entry.edge) || entry.faceBoundEdges?.some((bound) => bound.some(matches))
        })
        if (!owner) {
            return null
        }
        return CircularOwnerSplits.#splitCircularOwnerParameters(edge, circle, settings, parameters, owners, parameters.length, { owner, evaluateUv })
    }

    /**
     * Applies segment subdivision on the stored 2D curve and transferred surface.
     * Spherical UVs are angles. The sphere origin, radius and edge budget already use working units.
     * @param {number[]} parameters Current physical edge stations.
     * @param {object} circle Supporting circle.
     * @param {object} surface Owning spherical support in document coordinates.
     * @param {object} settings Unhalved edge budget and transfer scale.
     * @param {Function} evaluator Stored pcurve with raw point evaluation and adaptor evaluation.
     * @param {number} initialNodeCount Original curve sampling node count before any owner's refinement.
     * @param {Function} [onSegmentEvaluation] Receives the exact split predicates in working units.
     * @returns {number[]} Stations after evaluating this owner.
     */
    static splitSphericalOwnerCircleParameters(
        parameters, circle, surface, settings, evaluator, initialNodeCount, onSegmentEvaluation
    ) {
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = scale === 1
            ? surface
            : { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const ownsWorkingDeflection =
            Number.isFinite(settings.workingLinearDeflection) && settings.workingDeflectionSource === settings.linearDeflection
        const deflection = ownsWorkingDeflection ? settings.workingLinearDeflection : settings.linearDeflection * scale
        const workingSettings = TangentialDeflection.workingSplitSettings(settings, scale, deflection)
        return TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, circle, workingSurface, workingSettings, {
            evaluation: { pcurve: evaluator.surfacePcurve, evaluateParameters: evaluator.evaluateRaw, evaluateUv: evaluator },
            initialNodeCount,
            onSegmentEvaluation
        })
    }

    /**
     * Selects supported nonplanar pcurves in reverse order of surface type.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`.
     * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
     * @returns {unknown} Value produced by the current operation.
     */
    static #circularPcurveOwners(edge, settings) {
        const owners = settings?.edgeOwnerSamplingInputs?.get(edge?.id) ?? []
        return orderMeshingPcurveOwners(
            owners.filter((owner) => ['sphere', 'bspline_surface', 'cylinder', 'cone'].includes(owner.surface?.type))
        )
    }

    /**
     * Measures the widest interval of a monotonic station list.
     * @param {number[]} parameters Curve parameters in traversal order.
     * @returns {number} Largest distance between consecutive parameters, or NaN when one is not a number.
     */
    static #widestInterval(parameters) {
        let widest = 0
        for (let index = 1; index < parameters.length; index += 1) {
            widest = Math.max(widest, Math.abs(parameters[index] - parameters[index - 1]))
        }
        return widest
    }

    /**
     * Applies each owner's segment subdivision pass to the evolving edge discretization.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`.
     * @param {object} circle Input circle supplying `radius`, `origin`.
     * @param {object} settings Meshing settings for the current face or occurrence with `linearDeflection`, `lengthUnitScale`.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {unknown} splitOwners Split owners used by the operation.
     * @param {null} [originalNodeCount=null] Original node count used by the operation.
     * @param {null} [sphere=null] Input sphere supplying `owner`, `evaluateUv`.
     * @param {null} [piecesByOwner=null] Pieces by owner used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #splitCircularOwnerParameters(edge, circle, settings, parameters, splitOwners, originalNodeCount = null, sphere = null, piecesByOwner = null) {
        // Some callers already supply meshing's halved precise curve deflection. The shared
        // split helper expects the edge deflection and halves it once itself.
        const splitSettings = EdgeSamplingSettings.usesPreciseCurveMeshingSettings(settings)
            ? { ...settings, linearDeflection: settings.linearDeflection * 2 }
            : settings
        let refined = parameters.slice()
        const scale = Number(settings.lengthUnitScale) || 1
        const deflection = Number(splitSettings.workingDeflectionSource) === Number(splitSettings.linearDeflection)
            ? splitSettings.workingLinearDeflection : splitSettings.linearDeflection * scale
        // Added stations only divide an interval, so the widest original interval decides for every later owner.
        const step = CircularOwnerSplits.#widestInterval(parameters)
        const walkedOwners = splitOwners.filter((owner) => !CoaxialCircleStations.areSufficient(owner, circle, step, settings, deflection))
        if (walkedOwners.length === 0) {
            return refined
        }
        // The 3D curve is sampled before any owning pcurve. Later owners
        // retain its node-count prefix even when a preceding B-spline owner added nodes.
        const initialNodeCount = originalNodeCount ??
            (CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, Math.abs(parameters.at(-1) - parameters[0]), splitSettings) + 1)
        const lowParameter = Math.min(parameters[0], parameters.at(-1))
        const highParameter = Math.max(parameters[0], parameters.at(-1))
        for (const owner of walkedOwners) {
            const ownerSettings = resolveFaceRepairSettings(owner, settings)
            let evaluation
            if (owner.surface.type === 'bspline_surface') {
                const samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
                    owner.edge,
                    owner.surface,
                    ownerSettings,
                    [owner.edge.start, owner.edge.end],
                    {
                        endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(owner.edge, ownerSettings, owner.surface),
                        reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(owner.edge, ownerSettings, owner.surface)
                    }
                )
                evaluation = buildRetainedPcurveEvaluation(samples[0]?.pcurve)
            } else if (['cylinder', 'cone'].includes(owner.surface.type)) {
                const split = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, edge.id, ownerSettings)
                if (!split) {
                    continue
                }
                const workingSettings = TangentialDeflection.workingSplitSettings(splitSettings, scale, deflection)
                // Segment refinement evaluates only the stored 2D curve on the working surface.
                // Its angular parameters do not require a separate scaled 3D curve.
                refined = split(refined, circle, workingSettings, initialNodeCount)
                continue
            } else {
                let evaluator
                if (piecesByOwner?.has(owner)) {
                    const child = piecesByOwner.get(owner).find(({ domain }) => domain[0] <= lowParameter && highParameter <= domain[1])
                    evaluator = child?.evaluator
                } else if (owner === sphere?.owner) {
                    evaluator = sphere.evaluateUv
                } else {
                    evaluator = SphericalWirePcurves.resolveWireOwnerPcurve(owner, ownerSettings)
                    if (!evaluator) {
                        const projectionSettings = sphere && ownerSettings.sphericalProjectionContext
                            ? { ...ownerSettings, sphericalProjectionContext: null } : ownerSettings
                        evaluator = SphericalCircleProjection.buildProjectedCircleUvEvaluator(
                            circle, owner.surface, lowParameter, highParameter, projectionSettings
                        )
                    }
                }
                if (evaluator) {
                    refined = CircularOwnerSplits.splitSphericalOwnerCircleParameters(refined, circle, owner.surface, splitSettings, evaluator, initialNodeCount)
                }
                continue
            }
            if (evaluation) {
                refined = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(refined, circle, owner.surface, splitSettings, {
                    evaluation,
                    initialNodeCount
                })
            }
        }
        return refined
    }
}
