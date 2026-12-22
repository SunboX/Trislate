import { TorusMeridianPcurveContext } from '../torus/trimmed-faces/pcurves/meridian-pcurve-context.mjs'
import { CircularOwnerSplits } from '../pcurves/circular-owner-surface-splits.mjs'
import { SphericalCircleOwnerCuts } from '../sphere/patches/boundaries/circle-owner-cuts.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { ConeRange } from '../bands/conical/cone-range.mjs'
import { WireHealingTolerances } from '../wires/mesh-repair-tolerance-map.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { AnalyticCurveTessellation } from '../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { PeriodicOwnerWalk } from './owner-walk.mjs'
import { RepeatedWire } from './repeated-wire.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'
import { PeriodicReplacementRange } from './replacement-range.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { resolvePeriodicLineCutParameters } from './line-cuts.mjs'
import { resolveToroidalCircleOwnerCutSamples } from '../torus/trimmed-faces/circle-owner-cuts.mjs'

/** Resolves and samples a circular wire edge around a missing seam. */
export class PeriodicCircleSeam {
    /**
     * Reuses the physical owner wires from face repair during one read-only shell assembly walk.
     * Endpoint continuation histories and traced visits perform their ordinary reads.
     * @param {object} surface Transferred support of the current wire walk.
     * @param {object} settings Fixed working units, edge topology and projection state.
     * @returns {{preparedOwners: WeakMap}|undefined} Optional working-wire preparations.
     */
    static createCircleWireWalkOptions(surface, settings) {
        if (settings.activeHealingFaceIds || !WireHealingTolerances.hasShapeToleranceReader(settings.edgeOwnerSamplingInputs, settings.edgeToleranceById)) {
            return undefined
        }
        const preparedOwners = PeriodicOwnerWalk.begin(surface, settings)
        return preparedOwners ? { preparedOwners } : undefined
    }

    /**
     * Samples circular edges split by an analytic owner's missing periodic seam.
     *
     * Missing seam repair passes the selected wire endpoint to shell assembly.
     * Each resulting edge has a separate parameter range and its own
     * minimum number of arc samples and angular step. Multiplying a whole-edge count loses
     * both that per-interval floor and the seam vertex's exact curve parameter.
     *
     * @param {object} edge Circular topological edge.
     * @param {object} circle Analytic circle descriptor.
     * @param {object} settings Meshing budget and shared face-owner records.
     * @param {{preparedOwners: WeakMap}} [walk] Read-only owner preparations for the current shell assembly walk.
     * @returns {number[][]|null} Retained edge chain, or null when no seam splits it.
     */
    static sampleMissingSeamEdge(edge, circle, settings, walk) {
        if (circle?.type !== 'circle') {
            return null
        }
        const split = PeriodicCircleSeam.resolveMissingSeamCuts(edge, circle, settings, walk)
        if (!split) {
            return null
        }
        const { range, first, last, period, cuts, seamVertices } = split
        const parameters = [first, ...cuts.sort((left, right) => left - right), last]
        // Shell assembly publishes each cut as a vertex shared by its replacement edges.
        for (const point of seamVertices.values()) {
            WorkingPoint.markRetainedPhysicalVertex(point, Number(settings.lengthUnitScale) || 1)
        }
        const reverse = range.sweep < 0
        const firstPoint = reverse ? edge.end : edge.start
        const lastPoint = reverse ? edge.start : edge.end
        const initialChains = []
        for (let index = 0; index < parameters.length - 1; index += 1) {
            const from = parameters[index]
            const to = parameters[index + 1]
            const start = index === 0 ? firstPoint : seamVertices.get(from)
            const end = index === parameters.length - 2 ? lastPoint : seamVertices.get(to)
            const [computedFrom, computedTo] = PeriodicReplacementRange.copyRange(first, last, from, to, period)
            const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, computedTo - computedFrom, settings)
            const part = AnalyticCurveTessellation.sampleCircleWithCount(
                circle,
                WorkingPoint.copy(start, start.slice()),
                count,
                false,
                WorkingPoint.copy(end, end.slice()),
                computedTo - computedFrom,
                count,
                computedFrom,
                computedTo,
                Number(settings.lengthUnitScale) || 1
            )
            initialChains.push(
                part.map((position) => ({
                    position,
                    parameter: CircleSampleParameters.getRetainedParameter(position, circle)
                }))
            )
        }
        const splitSampleChains = CircularOwnerSplits.refinePhysicalCirclePolygons(edge, circle, settings, initialChains)
        const points = []
        const splitSampleRanges = []
        for (const chain of splitSampleChains) {
            const start = points.length ? points.length - 1 : 0
            const samples = points.length ? chain.slice(1) : chain
            points.push(...samples.map((sample) => sample.position))
            splitSampleRanges.push([start, points.length - 1])
        }
        // Shell assembly's replacements remain distinct boundary representation edges. Curve allocation
        // visits those pieces in wire order, while each individual piece is sampled
        // in increasing 3D-curve parameter order. Retain their actual sample spans.
        Object.defineProperty(points, 'computedSplitSampleRanges', { value: splitSampleRanges })
        Object.defineProperty(points, 'computedSplitSampleChains', { value: splitSampleChains })
        return reverse ? points.reverse() : points
    }

    /**
     * Resolves shell assembly's interior circular cuts before allocating tessellation nodes.
     * Splitting protects both original endpoint vertices with topology replacements;
     * incident edges must therefore copy their curve ranges even when they are uncut.
     * @param {object} edge Original circular edge.
     * @param {object} circle Supporting circular curve.
     * @param {object} settings Working scale and complete shared owner records.
     * @param {{beforeFaceId?: number, includeStages?: boolean, preparedOwners?: WeakMap}} [options={}] Owner prefix, diagnostic stages,
     * and optional face preparations private to a read-only topology replacement or shell assembly walk.
     * @returns {object|null} Cut parameters and physical vertices, or null for an uncut edge.
     */
    static resolveMissingSeamCuts(edge, circle, settings, options = {}) {
        const { beforeFaceId = null, includeStages = false, preparedOwners = null } = options
        if (circle?.type !== 'circle') {
            return null
        }
        const stages = includeStages ? [] : null
        const owners = settings?.edgeOwnerSamplingInputs?.get(edge.id) ?? []
        const index = beforeFaceId === null ? owners.length : owners.findIndex((owner) => owner.faceId === beforeFaceId)
        if (index <= 0) {
            return null
        }
        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
        const first = Math.min(range.startParameter, range.endParameter)
        const last = Math.max(range.startParameter, range.endParameter)
        const period = Math.PI * 2
        const cuts = []
        const seamVertices = new Map()
        for (let ownerIndex = 0; ownerIndex < index; ownerIndex++) {
            const owner = owners[ownerIndex]
            stages?.push({ faceId: owner.faceId, start: cuts.length })
            if (owner.surface?.type === 'sphere') {
                RepeatedWire.markOpenRead()
                for (const sample of SphericalCircleOwnerCuts.resolveOwnerCuts(owner, edge.id, [first, last], settings)) {
                    if (cuts.some((cut) => Math.abs(cut - sample.parameter) <= 1e-9)) {
                        continue
                    }
                    cuts.push(sample.parameter)
                    seamVertices.set(sample.parameter, WorkingPoint.copy(sample.position, sample.position.slice()))
                }
                continue
            }
            if (owner.surface?.type === 'torus') {
                PeriodicCircleSeam.#collectToroidalMeridianCuts(owner, edge, settings, first, last, cuts, seamVertices)
                for (const { parameter, position } of resolveToroidalCircleOwnerCutSamples(owner, edge.id, [first, last], settings)) {
                    if (cuts.some((cut) => Math.abs(cut - parameter) <= 1e-9)) {
                        continue
                    }
                    cuts.push(parameter)
                    seamVertices.set(parameter, position)
                }
                continue
            }
            if (!['cone', 'cylinder'].includes(owner.surface?.type) || owner.faceBoundCount < 2) {
                continue
            }
            const axisDot = circle.zAxis.reduce((sum, value, index) => sum + value * owner.surface.zAxis[index], 0)
            if (Math.abs(Math.abs(axisDot) - 1) > 1e-12) {
                continue
            }
            const prepared = PeriodicOwnerWalk.prepare(owner, period, settings, preparedOwners)
            const seam = prepared.anchor
            if (!Number.isFinite(seam)) {
                continue
            }
            const cosine = Trigonometry.cos(seam)
            const sine = Trigonometry.sin(seam)
            const ray = owner.surface.xAxis.map((value, index) => value * cosine + owner.surface.yAxis[index] * sine)
            const cosineComponent = ray.reduce((sum, value, index) => sum + value * circle.xAxis[index], 0)
            const sineComponent = ray.reduce((sum, value, index) => sum + value * circle.yAxis[index], 0)
            const occurrences = prepared.edgePcurves(edge.id)
            for (const occurrence of occurrences.length ? occurrences : [{ pcurve: null, domain: [first, last] }]) {
                const pcurve = occurrence.pcurve
                const workingPcurve = pcurve?.workingUnitPcurve ?? pcurve
                const anchor = Trigonometry.atan2(sineComponent, cosineComponent)
                const intersections =
                    workingPcurve?.type === 'line' ? resolvePeriodicLineCutParameters(workingPcurve, occurrence.domain, seam, period) : []
                if (workingPcurve?.type !== 'line') {
                    for (let turn = Math.ceil((first - anchor) / period); anchor + turn * period < last; turn += 1) {
                        intersections.push(anchor + turn * period)
                    }
                }
                for (const parameter of intersections) {
                    if (parameter > first + 1e-9 && parameter < last - 1e-9 && cuts.every((cut) => Math.abs(cut - parameter) > 1e-9)) {
                        cuts.push(parameter)
                        // Shell assembly constructs split vertices from the owner's continuous
                        // pcurve on its surface, before tessellating either replacement edge.
                        const point = AnalyticGeometry.evaluateCirclePoint(circle, parameter)
                        const uv =
                            pcurve?.type === 'line'
                                ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                                : AnalyticGeometry.projectToSurface(owner.surface, point)
                        if (pcurve?.type !== 'line') {
                            uv[0] = PeriodicCircleSeam.#resolveContinuousOwnerSeamParameter(owner, edge.id, seam)
                        }
                        const position = AnalyticGeometry.evaluateSurface(owner.surface, uv).position
                        const scale = Number(settings.lengthUnitScale) || 1
                        const workingSurface = {
                            ...owner.surface,
                            origin: owner.surface.origin.map((value) => value * scale),
                            radius: owner.surface.radius * scale
                        }
                        const workingUv =
                            workingPcurve?.type === 'line' ? StraightPcurve.evaluateSurfaceCurve(workingPcurve, parameter) : [uv[0], uv[1] * scale]
                        const workingPoint =
                            owner.surface.type === 'cone' && workingPcurve?.type === 'line'
                                ? ConeRange.evaluatePoint(workingSurface, workingUv)
                                : AnalyticGeometry.evaluateSurface(workingSurface, workingUv).position
                        seamVertices.set(parameter, WorkingPoint.retain(position, workingPoint, scale))
                    }
                }
            }
        }
        if (!cuts.length) {
            return null
        }
        const result = { range, first, last, period, cuts, seamVertices }
        if (stages) {
            result.stages = stages.map((stage, index) => ({ faceId: stage.faceId, cuts: cuts.slice(stage.start, stages[index + 1]?.start) }))
        }
        return result
    }

    /**
     * Retains shell assembly's physical meridian replacements on every shared circle owner.
     * Plane caps and neighboring surfaces tessellate the same replacement edges as the torus.
     * @param {object} owner Toroidal owner topology.
     * @param {object} edge Original shared edge.
     * @param {object} settings Transfer and owner settings.
     * @param {number} first Original circle lower parameter.
     * @param {number} last Original circle upper parameter.
     * @param {number[]} cuts Collected interior split parameters.
     * @param {Map<number, number[]>} seamVertices Physical split vertices.
     * @returns {void}
     * @private
     */
    static #collectToroidalMeridianCuts(owner, edge, settings, first, last, cuts, seamVertices) {
        const face = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            bounds: (owner.faceBoundEdges ?? []).map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses?.[index] !== false }))
        }
        const placement = TorusMeridianPcurveContext.buildToroidalMeridianPcurveContext(face, owner.surface, settings)
        for (const entry of placement?.context.entries ?? []) {
            if (entry.sourceEdge.id !== edge.id) {
                continue
            }
            for (const [index, parameter] of entry.domain.entries()) {
                if (parameter <= first + 1e-9 || parameter >= last - 1e-9 || cuts.some((cut) => Math.abs(cut - parameter) <= 1e-9)) {
                    continue
                }
                cuts.push(parameter)
                // Edge splitting already created this physical vertex before edge range copy
                // and wire coefficient shifts. Reuse its transferred XYZ rather
                // than evaluating the final pcurve again in source units.
                const reversed = entry.edge.curveMatchesEdgeOrientation === false
                const vertex = index === Number(reversed) ? entry.edge.start : entry.edge.end
                seamVertices.set(parameter, WorkingPoint.copy(vertex, vertex.slice()))
            }
        }
    }

    /**
     * Retains the seam representative on the owner's continuous pcurve wire.
     *
     * Periodic wire shift correction translates adjacent pcurves by complete periods.
     * Shell assembly evaluates the split vertex on that retained branch, so replacing
     * an upper boundary by zero loses the surface-evaluation rounding.
     *
     * @param {object} owner Periodic face-owner record for the edge occurrence.
     * @param {number} edgeId Shared source edge identity.
     * @param {number} seam Principal surface seam parameter.
     * @returns {number} Seam parameter on the continuously unwrapped source wire.
     * @private
     */
    static #resolveContinuousOwnerSeamParameter(owner, edgeId, seam) {
        const period = Math.PI * 2
        let previousEnd = null
        for (const edge of owner.boundEdges ?? []) {
            let start = AnalyticGeometry.projectToSurface(owner.surface, edge.start)[0]
            const end = AnalyticGeometry.projectToSurface(owner.surface, edge.end)[0]
            let delta = (end - start) % period
            if (delta > Math.PI) {
                delta -= period
            } else if (delta < -Math.PI) {
                delta += period
            }
            const circle = edge.curveType === 'CIRCLE' ? AnalyticGeometry.describeCurve(edge.curve) : null
            if (circle?.type === 'circle') {
                const axisDot = circle.zAxis.reduce((sum, value, index) => sum + value * owner.surface.zAxis[index], 0)
                delta = CircularRailSampling.resolveTransferredEdgeRange(edge, circle).sweep * (axisDot < 0 ? -1 : 1)
            }
            if (previousEnd !== null) {
                start += Math.round((previousEnd - start) / period) * period
            }
            previousEnd = start + delta
            if (edge.id === edgeId) {
                return seam + Math.round(((start + previousEnd) * 0.5 - seam) / period) * period
            }
        }
        return seam
    }
}

// Preserve callers while sharing the same shell assembly interval algorithm.
