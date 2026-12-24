import { ConeRange } from '../bands/conical/cone-range.mjs'
import { WorkingUv, adjustSurfaceRange, WorkingPoint } from '../geometry/working-point.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { createUvNodeRegistry } from '../triangulation/mutable-triangle-edge-index.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { AffineTransform } from '../../../brep/placement/transforms.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/owner-pcurves.mjs'
import { createMeshClassifier } from '../triangulation/frontier.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { PcurveWireHealing } from '../pcurves/wire-healing.mjs'
import { transferConicalFaceWires } from '../../../brep/topology/wires/singular-wire-transfer.mjs'
import { resolvePlanarBsplineBounds } from '../../../brep/planar/geometry/bspline-bounds.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../wires/degenerated-surface-wire-edges.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/**
 * Creates the cone frontier registry used by mesh generation for every edge pcurve.
 *
 * A translated composite wire has no source vertex IDs. The UV registry still merges
 * its coincident endpoints through vertex proximity test in the scaled UV basis, using
 * Parameter tolerance calculation and surface evaluator resolutions.
 * @param {object} surface Cone descriptor in document coordinates.
 * @param {number[][]} classifierUvs Healed pcurves in axial document UVs.
 * @param {object} settings Working-unit and occurrence settings.
 * @returns {{register:function(number[]):number}|null} Face-wide node registry, or null for an invalid range.
 */
export function createConicalNodeRegistry(surface, classifierUvs, settings) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const cosine = Trigonometry.cos(surface.semiAngle)
    /**
     * Restores transferred slant-distance pcurve coordinates.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {number[]} Value produced by the current operation.
     */
    const workingUv = (uv) => WorkingUv.read(uv, [1, scale / cosine]) ?? [uv[0], (uv[1] * scale) / cosine]
    const workingUvs = classifierUvs.map(workingUv)
    const rangeU = [LongLists.minimum(workingUvs.map(([u]) => u)), LongLists.maximum(workingUvs.map(([u]) => u))]
    const rangeV = [LongLists.minimum(workingUvs.map(([, v]) => v)), LongLists.maximum(workingUvs.map(([, v]) => v))]
    adjustSurfaceRange(rangeU, surface.uDomain ?? [0, Math.PI * 2], !surface.rectangularTrimmed)
    if (surface.rectangularTrimmed) {
        adjustSurfaceRange(rangeV, surface.vDomain.map((value) => value * scale / cosine), false)
    }
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const geometry = ConeRange.geometryScale(workingSurface, rangeU, rangeV, {
        supportTransform:
            settings.workingSurfaceTransform ??
            settings.supportTransform?.map((row, axis) =>
                axis < 3 ? row.map((value, column) => (column === 3 ? value * scale : value)) : row.slice()
            )
    })
    // Parameter range adjustment rejects a support direction whose
    // measured length does not exceed parameter tolerance, before allocating
    // any frontier nodes. One such face must not abort the entire STEP import.
    if (!(geometry.lengthU > 1e-9 && geometry.lengthV > 1e-9)) {
        return null
    }
    const tolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const supportRangeV = surface.rectangularTrimmed ? surface.vDomain?.map((value) => (value * scale) / cosine) : null
    const radius = Math.max(...(supportRangeV ?? rangeV).map((v) => Math.abs(workingSurface.radius + v * Trigonometry.sin(surface.semiAngle))))
    // Compute the angular resolution from
    // the natural bounds of the surface, before classifier trimming.
    // An unbounded cone has no finite reference radius for this conversion,
    // so use the default angular conversion factor of 0.01.
    const resolutionU = !supportRangeV || supportRangeV[1] - supportRangeV[0] > 1e10
        ? tolerance * 0.01
        : radius > 1e-7 ? tolerance / radius : 0
    const toleranceU = Math.max(Math.min(1e-5, resolutionU * 1.1), 1e-7 * (rangeU[1] - rangeU[0]))
    const toleranceV = Math.max(Math.min(1e-5, tolerance * 1.1), 1e-7 * (rangeV[1] - rangeV[0]))
    const registry = createUvNodeRegistry(toleranceU / geometry.deltaU, toleranceV / geometry.deltaV, {
        cellSizeU: (14 * toleranceU) / geometry.deltaU,
        cellSizeV: (14 * toleranceV) / geometry.deltaV
    })
    return {
        /**
         * Registers one physical edge sample in the predicate basis.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {number} Value.
         */
        register(uv) {
            const [u, v] = workingUv(uv)
            return registry.register([(u - rangeU[0]) / geometry.deltaU, (v - rangeV[0]) / geometry.deltaV])
        }
    }
}

/**
 * Applies seam edge refinement before cone frontier allocation.
 * Its splitter measures all pcurve endpoints, without parameter range adjustment; the subsequent
 * face mesher measures oriented polygons with their final endpoints omitted.
 * @param {object[]} components Healed periodic wire components.
 * @param {object} surface Document-unit conical support.
 * @param {object} settings Transfer and meshing settings.
 * @returns {void}
 */
export function amplifyComposedConeSeams(components, surface, settings) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const sourceScaleV = scale / Trigonometry.cos(surface.semiAngle)
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const edges = components[0]?.healed ?? []
    const uvs = edges.flatMap((edge) =>
        edge.samples.map((sample) => WorkingUv.read(sample.uv, [1, sourceScaleV]) ?? [sample.uv[0], sample.uv[1] * sourceScaleV])
    )
    if (!uvs.length) {
        return
    }
    const rangeU = [LongLists.minimum(uvs.map(([u]) => u)), LongLists.maximum(uvs.map(([u]) => u))]
    const rangeV = [LongLists.minimum(uvs.map(([, v]) => v)), LongLists.maximum(uvs.map(([, v]) => v))]
    const steps = ConeRange.splitSteps(
        workingSurface,
        {
            ...settings,
            linearDeflection:
                settings.workingFaceLinearDeflection ?? (settings.faceChordTolerance ?? settings.linearDeflection) * scale,
            lengthUnitScale: 1,
            minimumCurveLength: settings.minimumCurveLength * scale
        },
        rangeU,
        rangeV
    )
    if (!steps) {
        return
    }
    // The mesher refines only the first physical seam, and only a two-point polygon.
    const seam = edges.find((edge) => edge.physicalSeam)
    if (!seam || seam.samples.length !== 2) {
        return
    }
    const first = seam.samples[0].parameter
    const last = seam.samples[1].parameter
    const firstV = (WorkingUv.read(seam.samples[0].uv, [1, sourceScaleV]) ?? [0, seam.samples[0].uv[1] * sourceScaleV])[1]
    const lastV = (WorkingUv.read(seam.samples[1].uv, [1, sourceScaleV]) ?? [0, seam.samples[1].uv[1] * sourceScaleV])[1]
    const span = Math.abs(firstV - lastV)
    // smallest positive normal double is smallest normal double, the smallest normalized IEEE double.
    if (span < 2.2250738585072014e-308) {
        return
    }
    const step = (Math.abs(last - first) / span) * Math.abs(steps.dv)
    if (!(step > 0)) {
        return
    }
    const seamOccurrences = edges.filter((edge) => edge.physicalSeam === seam.physicalSeam)
    if (seamOccurrences.length !== 2) {
        return
    }
    // Seam edge refinement compares pcurve interface 0's last point
    // against the forward 2D curve's own lower parameter bound, then swaps the
    // two curves if their U values differ by more than linear tolerance.
    // A 2D line starts at -infinity cutoff, not at the edge range;
    // even a tiny nonzero U direction can therefore change that selection.
    const firstOccurrenceReversed = seamOccurrences[0].orientationReversed === true
    const forward = seamOccurrences[firstOccurrenceReversed ? 1 : 0].samples[0].pcurve
    const backward = seamOccurrences[firstOccurrenceReversed ? 0 : 1].samples[0].pcurve
    const forwardEvaluation = buildRetainedPcurveEvaluation(forward)
    if (!forwardEvaluation) {
        return
    }
    const curveFirst = forward.type === 'line' ? -2e100 : forward.domain?.[0]
    if (!Number.isFinite(curveFirst)) {
        return
    }
    const firstForwardUv = forwardEvaluation.evaluateParameters(curveFirst)
    const firstForwardWorking = WorkingUv.read(firstForwardUv, [1, sourceScaleV]) ?? [firstForwardUv[0], firstForwardUv[1] * sourceScaleV]
    const lastDiscreteUv = seamOccurrences[0].samples.at(-1).uv
    const lastDiscreteWorking = WorkingUv.read(lastDiscreteUv, [1, sourceScaleV]) ?? [lastDiscreteUv[0], lastDiscreteUv[1] * sourceScaleV]
    const swap = Math.abs(lastDiscreteWorking[0] - firstForwardWorking[0]) > 1e-7
    const selectedPcurves = swap ? [backward, forward] : [forward, backward]
    const location = settings.triangulationWorkingLocation ?? settings.workingSurfaceTransform
    const curve = seam.physicalSeam.workingUnitCurve
    const registeredCurve = curve?.type === 'bspline_curve' && location
        ? { ...curve, controlPoints: curve.controlPoints.map((point) => AffineTransform.point(point, location)) }
        : null
    for (const edge of edges.filter((candidate) => candidate.physicalSeam === seam.physicalSeam)) {
        const pcurve = edge.samples[0].pcurve
        // Seam refinement evaluates the stored pcurve for every representation,
        // including the B-spline produced by edge range alignment on a straight projection.
        const evaluation = buildRetainedPcurveEvaluation(selectedPcurves[seamOccurrences.indexOf(edge)])
        if (!evaluation) {
            return
        }
        const samples = [edge.samples[0]]
        const direction = first > last ? -1 : 1
        for (let index = 1; ; index += 1) {
            const parameter = first + index * step * direction
            if (direction < 0 ? parameter - last < 1e-9 : !(parameter - last < -1e-9)) {
                break
            }
            const uv = evaluation.evaluateParameters(parameter)
            const workingUv = WorkingUv.read(uv, [1, sourceScaleV]) ?? [uv[0], uv[1] * sourceScaleV]
            const workingPoint = seam.physicalSeam.workingUnitCurve
                ? seam.physicalSeam.workingUnitCurve.type === 'bspline_curve'
                    ? // Evaluate the spline directly at each split parameter.
                      // The tessellator's cached polynomial can round differently.
                      BsplineCurve.evaluateParametricPosition(seam.physicalSeam.workingUnitCurve, parameter)
                    : CurveGeometry.evaluatePoint(seam.physicalSeam.workingUnitCurve, parameter)
                : ConeRange.evaluatePoint(workingSurface, workingUv)
            const position = WorkingPoint.retain(
                workingPoint.map((value) => value / scale),
                workingPoint,
                scale,
                registeredCurve ? BsplineCurve.evaluateParametricPosition(registeredCurve, parameter) : null,
                registeredCurve ? location : null
            )
            samples.push({ parameter, pcurve, uv, position })
        }
        samples.push(edge.samples.at(-1))
        edge.samples = samples
    }
    for (const component of components) {
        component.classifier = component.healed.flatMap((edge) =>
            (edge.orientationReversed ? edge.samples.toReversed() : edge.samples).slice(0, -1)
        )
    }
}

/**
 * Generates a conical parameter lattice and classifies it with polygon containment tolerances.
 * @param {object[]} components Oriented classifier wires.
 * @param {object} surface Document-unit cone.
 * @param {object} settings Transfer and meshing settings.
 * @param {object} geometry Working ranges, steps and metric.
 * @returns {number[][]} Accepted nodes retaining exact slant-distance UVs.
 */
export function buildComposedConeInteriorUvs(components, surface, settings, geometry) {
    const { domainBoundsU: rangeU, domainBoundsV: rangeV, sourceScaleV, splitSteps: steps } = geometry
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const tolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const radius = Math.max(...rangeV.map((v) => Math.abs(surface.radius * scale + v * Trigonometry.sin(surface.semiAngle))))
    const toleranceU = Math.max(Math.min(1e-5, (radius > 1e-7 ? tolerance / radius : 0) * 1.1), 1e-7 * (rangeU[1] - rangeU[0]))
    const toleranceV = Math.max(Math.min(1e-5, tolerance * 1.1), 1e-7 * (rangeV[1] - rangeV[0]))
    const wires = components.map((component) =>
        component.classifier.map(
            (sample) => WorkingUv.read(sample.uv, [1, sourceScaleV]) ?? [sample.uv[0], sample.uv[1] * sourceScaleV]
        )
    )
    const classify = createMeshClassifier(wires, [toleranceU, toleranceV], rangeU, rangeV)
    const nodes = []
    for (let v = rangeV[0] + steps.dv; v < rangeV[1] - steps.dv * 0.5; v += steps.dv) {
        for (let u = rangeU[0] + steps.du; u < rangeU[1] - steps.du * 0.5; u += steps.du) {
            if (classify([u, v]) === 0) {
                nodes.push(WorkingUv.retain([u, v / sourceScaleV], [u, v], [1, sourceScaleV]))
            }
        }
    }
    return nodes
}

/**
 * Applies seam edge refinement to existing two-pcurve cone edges.
 * A repeated topological edge has separate forward/reversed pcurves on this
 * face. The same amplification used for generated seams must run before
 * frontier registration on these explicitly supplied seams too.
 * @param {object[]} edges Physical wire occurrences.
 * @param {number[]} order shape traversal's forward-face traversal.
 * @param {Map<number,object[]>} samplesBySource mesh repair's endpoint arrays.
 * @param {object} surface Source-coordinate cone.
 * @param {object} settings Meshing settings.
 * @param {boolean} [reversePublishedWire=false] Whether shape traversal reverses the published wire occurrences.
 * @returns {void}
 */
export function amplifyExplicitConeSeams(edges, order, samplesBySource, surface, settings, reversePublishedWire = false) {
    if (surface.type !== 'cone' || surface.sourceSurfaceOfRevolution) {
        return
    }
    const identities = new Map()
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const physical = order.map((index) => {
        const edge = edges[index]
        const identity = edge.physicalEdgeIdentity ?? edge.id ?? edge
        const occurrences = order.filter((other) => (edges[other].physicalEdgeIdentity ?? edges[other].id ?? edges[other]) === identity)
        if (occurrences.length > 1 && !identities.has(identity)) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            identities.set(identity, {
                workingUnitCurve: curve?.type === 'line' ? {
                    ...curve,
                    origin: curve.origin.map((value) => value * scale),
                    direction: resolveTransferredLineDirection(curve, scale)
                } : null
            })
        }
        const samples = samplesBySource.get(index)
        return {
            sourceIndex: index,
            physicalSeam: identities.get(identity),
            orientationReversed: (edge.sameSense === false) !== reversePublishedWire,
            samples: samples[0].parameter > samples.at(-1).parameter ? samples.toReversed() : samples.slice()
        }
    })
    amplifyComposedConeSeams([{ healed: physical }], surface, settings)
    for (const entry of physical) {
        const previous = samplesBySource.get(entry.sourceIndex)
        samplesBySource.set(entry.sourceIndex, previous[0].parameter > previous.at(-1).parameter ? entry.samples.toReversed() : entry.samples)
    }
}

/**
 * Converts a trimmed cone generatrix to geometric operations's degree-one stored 3D spline.
 * Constant-U generator of the cone builds a normalized 3D line; geometry conversion retains its values
 * at the two trim parameters as poles. Seam amplification evaluates that curve
 * independently of the two translated pcurve representations.
 * @param {object} surface Conical support in transferred working coordinates.
 * @param {number} u Original surface isoline parameter.
 * @param {number[]} domain Slant-distance trim parameters.
 * @returns {object} Stored polynomial B-spline descriptor.
 */
export function buildConicalMeridianCurve(surface, u, domain) {
    const sine = Trigonometry.sin(surface.semiAngle)
    const cosine = Trigonometry.cos(surface.semiAngle)
    const radialX = sine * Trigonometry.cos(u)
    const radialY = sine * Trigonometry.sin(u)
    const vector = surface.origin.map((unused, axis) =>
        radialX * surface.xAxis[axis] + radialY * surface.yAxis[axis] + cosine * surface.zAxis[axis])
    const modulus = Math.sqrt(vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2])
    const direction = vector.map((value) => value / modulus)
    const origin = ConeRange.evaluatePoint(surface, [u, 0])
    return {
        type: 'bspline_curve', degree: 1, domain,
        knotVector: [domain[0], domain[0], domain[1], domain[1]],
        controlPoints: domain.map((parameter) => origin.map((value, axis) => direction[axis] * parameter + value))
    }
}

/**
 * Bounds cone pcurves after the same transfer and period placement used by topology repair.
 * UV bounds includes the retained curve's complete trimmed pole hull,
 * including the interpolated fallback when the endpoint chord is rejected.
 * @param {object} bound Source wire.
 * @param {object} surface Cone in document coordinates.
 * @param {object} [options={}] Transfer precision, face orientation and working scale.
 * @returns {number[][]|null} UV support in document axial coordinates.
 */
export function resolveConicalWirePcurveBoundingUvs(bound, surface, options = {}) {
    if (surface?.type !== 'cone' || !bound.edges?.length || surface.sourceSurfaceOfRevolution) {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(options.workingLengthScale ?? options.lengthUnitScale) || 1)
    const settings = { ...options, lengthUnitScale: scale }
    const face = { bounds: [bound], sameSense: options.computedFaceSameSense !== false }
    const wire = transferConicalFaceWires(face, surface, settings)?.[0]
    if (!wire) {
        return null
    }
    const points = []
    let stored = wire.chains
    if (bound.conicalLackingBounds?.scale === scale && bound.lackingTolerances) {
        const degenerated = insertDegeneratedSurfaceWireEdges(wire.edges, stored, surface, settings)
        const fixed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(degenerated.chains, degenerated.edges, surface, {
            ...settings,
            edgeToleranceById: new Map(bound.lackingTolerances.edgeToleranceById),
            vertexToleranceById: new Map(bound.lackingTolerances.vertexToleranceById),
            periodOpenWire: bound.conicalLackingBounds.periodOpen
        })
        stored = fixed.chains
    }
    for (const samples of stored) {
        points.push(...samples.map((sample) => sample.uv))
        const pcurve = samples[0]?.pcurve
        if (pcurve?.type !== 'bspline_curve') {
            continue
        }
        const parameters = samples.map((sample) => sample.parameter)
        const bounds = resolvePlanarBsplineBounds(pcurve, Math.min(...parameters), Math.max(...parameters), 0)
        if (!bounds) {
            return null
        }
        points.push(bounds.min, bounds.max)
    }
    const cosine = Trigonometry.cos(surface.semiAngle)
    return points.map(([u, v]) => [u, (v / scale) * cosine])
}
