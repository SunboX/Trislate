import { ConeRange } from '../bands/conical/cone-range.mjs'
import { AffineTransform } from '../../../brep/placement/transforms.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/retained-pcurve-evaluation.mjs'
import { createMeshClassifier } from '../triangulation/mesh-classifier.mjs'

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
    const rangeU = [Math.min(...uvs.map(([u]) => u)), Math.max(...uvs.map(([u]) => u))]
    const rangeV = [Math.min(...uvs.map(([, v]) => v)), Math.max(...uvs.map(([, v]) => v))]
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
