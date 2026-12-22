import { TorusMeridianPcurveContext } from './pcurves/meridian-pcurve-context.mjs'
import { TorusIsoCircle } from './pcurves/iso-circle.mjs'
import { TorusStoredWire } from './pcurves/stored-pcurve-wire.mjs'
import { TorusSeamCurve } from './pcurves/seam-curve.mjs'
import { CircularArcApproximation } from './circular-curve-on-surface-approximation.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircleSampleParameters } from '../../sampling/circular-sample-parameters.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { TorusRangeReplay } from './range-replay.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { buildToroidalPolygonSample } from './polygon-sample.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-chain-utils.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'

const TAU = Math.PI * 2

/**
 * Applies face repair's missing latitude seam between two closed meridian wires.
 * The original edges and inserted shared seam are allocated in curve order, then the
 * torus range splitter and constrained Delaunay build the mesh from the retained pcurves.
 * @param {object} face Original topological face.
 * @param {object} surface Toroidal support.
 * @param {object} settings Meshing settings.
 * @returns {object} Sampled geometry, or an empty sample for another wire structure.
 */
export function sampleSeparateToroidalMeridianBoundsPatch(face, surface, settings) {
    const wire = buildToroidalMeridianWire(face, surface, settings)
    if (!wire) {
        return PlanarGeometry.createEmptySample()
    }
    const geometryScale = TorusRangeReplay.buildRangeScale(wire.classifierLoop, surface, settings, wire.computedSurfaceBounds)
    const seedUvs = TorusRangeReplay.resolveInteriorUvs(
        wire.classifierLoop,
        wire.classifierBoundaryUvs,
        surface,
        settings,
        [],
        wire.computedSurfaceBounds
    )
    const traceReplay = String(globalThis.process?.env?.DEBUG_TORUS_MERIDIAN_FACE_ID ?? '') === String(face.id)
    const triangulation = TorusStoredWire.triangulateWire(wire, geometryScale, seedUvs, {
        collectReplayOutcomes: traceReplay,
        retainReplayState: traceReplay
    })
    const sample = {
        ...buildToroidalPolygonSample(surface, face.sameSense, wire.frontierLoop, triangulation, settings),
        retainedBoundaryVertexCount: wire.frontierLoop.length
    }
    if (traceReplay) {
        globalThis.__torusMeridianReplayDebugResult = {
            face,
            surface,
            settings,
            wire,
            geometryScale,
            seedUvs,
            triangulation,
            sample,
            frontier: TorusStoredWire.triangulateWire(wire, geometryScale)
        }
    }
    return sample
}

/**
 * Composes the two periodic wires and registers both pcurves of the inserted seam.
 * @param {object} face Original face.
 * @param {object} surface Toroidal support.
 * @param {object} settings Meshing settings.
 * @returns {object|null} Classifier and allocated frontier.
 */
function buildToroidalMeridianWire(face, surface, settings) {
    const placement = TorusMeridianPcurveContext.buildToroidalMeridianPcurveContext(face, surface, settings)
    if (!placement) {
        return null
    }
    const { context, uRange, seamV, composed, rawRange, seamOriginalOrigin } = placement
    const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    const curve = buildLatitudeSeamCurve(surface, seamOriginalOrigin, ...rawRange, settings)
    if (!curve) {
        return null
    }
    let parameters = TangentialDeflection.resolveBsplineParameters(curve, ...rawRange, edgeSettings)
    // Pcurve deflection refinement visits both pcurves of the shared
    // missing seam, retaining the node count recorded before either owner refines it.
    const initialNodeCount = parameters.length
    for (const chain of composed.filter((entry) => entry.seam)) {
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, surface, edgeSettings, {
            initialNodeCount,
            evaluation: {
                /**
                 * Evaluates the raw retained line used by the midpoint test.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv(parameter) {
                    return TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter)
                }
            }
        })
    }
    const ordered = composed.map((chain) => {
        if (!chain.seam) {
            return { ...sampleMeridian(chain.source, surface, settings), reversed: chain.reversed }
        }
        return {
            seam: true,
            reversed: chain.reversed,
            samples: parameters.map((parameter) => ({
                parameter,
                // Curve tessellation evaluates the adaptor in transferred units.
                // Keep its working-coordinate cache point evaluation before source conversion.
                position: WorkingPoint.retain(
                    BsplineCurve.evaluatePoint(curve, parameter),
                    BsplineCurve.evaluatePoint(curve.workingUnitCurve ?? curve, parameter),
                    curve.workingCurveScale ?? 1
                ),
                uv: TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter)
            }))
        }
    })
    // Shell assembly's new seam shares the neighboring meridian vertices.
    // 3D edge sampling retains vertex position at both ends, even
    // when 3D edge curve reconstruction's approximation has a slightly different endpoint.
    for (const [index, chain] of ordered.entries()) {
        if (!chain.seam) {
            continue
        }
        const previous = ordered[(index + ordered.length - 1) % ordered.length]
        const next = ordered[(index + 1) % ordered.length]
        const previousEnd = previous.samples[previous.reversed ? 0 : previous.samples.length - 1]
        const nextStart = next.samples[next.reversed ? next.samples.length - 1 : 0]
        const first = chain.reversed ? nextStart.position : previousEnd.position
        const last = chain.reversed ? previousEnd.position : nextStart.position
        chain.samples[0].position = WorkingPoint.copy(first, first.slice())
        chain.samples.at(-1).position = WorkingPoint.copy(last, last.slice())
    }
    const healed = EdgeSampleChainUtils.healOrderedWire(
        ordered.map((chain) => ({ ...chain, samples: chain.reversed ? chain.samples.toReversed() : chain.samples }))
    )
    const classifierLoop = healed.flatMap((chain) => chain.samples.slice(0, -1))
    const frontierLoop = []
    const constraintEdges = []
    const boundaryConstraintEdges = []
    const edgePolygons = []
    const edgeParameters = []
    const allocated = new Set()
    /**
     * Registers one pcurve polygon in increasing 3D-curve parameter order.
     * @param {{ samples: { position: number[], uv: number[], parameter?: number, pcurve?: object|null }[], reversed?: boolean, sourceIndex?: number }} chain Ordered samples and parameter range for one edge occurrence with reversed, `samples`.
     * @returns {void}
     */
    const register = (chain) => {
        if (allocated.has(chain)) {
            return
        }
        allocated.add(chain)
        const samples = chain.reversed ? chain.samples.toReversed() : chain.samples
        const nodes = samples.map((sample) => {
            // Mesh generation registers every frontier point before the range splitter
            // resets the vertex inspector's tolerance. Its initial isotropic bound is
            // Linear tolerance^2 (vertex proximity test/mesh vertex index), and the
            // nearest registered UV wins; exact coordinate hashing loses healed joins.
            let node
            let minimumSquaredDistance = 1e-7 * 1e-7
            for (let index = 0; index < frontierLoop.length; index++) {
                const du = sample.uv[0] - frontierLoop[index].uv[0]
                const dv = sample.uv[1] - frontierLoop[index].uv[1]
                const squaredDistance = du * du + dv * dv
                if (squaredDistance < minimumSquaredDistance) {
                    node = index
                    minimumSquaredDistance = squaredDistance
                }
            }
            if (node === undefined) {
                node = frontierLoop.length
                frontierLoop.push(sample)
            }
            return node
        })
        edgePolygons.push(nodes)
        edgeParameters.push(samples.map((sample) => sample.parameter))
        for (let index = 0; index + 1 < nodes.length; index++) {
            constraintEdges.push([nodes[index], nodes[index + 1]])
            boundaryConstraintEdges.push(chain.reversed ? [nodes[index + 1], nodes[index]] : [nodes[index], nodes[index + 1]])
        }
    }
    for (const chain of healed) {
        if (chain.seam && !allocated.has(chain)) {
            // Shape traversal appends both representations in wire traversal order
            // (pcurve registration). Mesh generation consumes that stored list
            // on the first encounter of the physical seam, before the next edge.
            for (const occurrence of healed.filter((entry) => entry.seam)) {
                register(occurrence)
            }
        } else {
            register(chain)
        }
    }
    return {
        classifierLoop,
        classifierBoundaryUvs: classifierLoop.map((sample) => sample.uv),
        frontierLoop,
        constraintEdges,
        boundaryConstraintEdges,
        edgePolygons,
        edgeParameters,
        context,
        uRange,
        seamV,
        computedSurfaceBounds: placement.computedSurfaceBounds,
        curve
    }
}

/**
 * Samples one original meridian with its retained circle parameters and pcurve.
 * @param {object} chain Ordered samples and parameter range for one edge occurrence with `edge`, `domain`, `curve`.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence.
 * @returns {{ source: unknown, samples: { parameter: number|null, position: number[], uv: unknown[] }[], reversed: boolean }} Meridian, or null when unavailable.
 */
function sampleMeridian(chain, surface, settings) {
    const [first, last] = chain.domain
    // The shared edge polygon includes both parameters even for a closed circle.
    // A second terminal sample changes mesh repair's endpoint ownership.
    const positions = RuledEdgeSampling.sampleEdgePoints(chain.edge, surface, settings)
    const samples = positions
        .map((position, index) => {
            let parameter = CircleSampleParameters.getRetainedParameter(position, chain.curve)
            while (parameter < first - 1e-9) {
                parameter += TAU
            }
            while (parameter > last + 1e-9) {
                parameter -= TAU
            }
            if (index === 0) {
                parameter = chain.edge.curveMatchesEdgeOrientation === false ? last : first
            }
            if (index === positions.length - 1) {
                parameter = chain.edge.curveMatchesEdgeOrientation === false ? first : last
            }
            return { parameter, position, uv: TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter) }
        })
        .sort((a, b) => a.parameter - b.parameter)
    return { source: chain, samples, reversed: chain.edge.curveMatchesEdgeOrientation === false }
}

/**
 * Applies geometric operations's exact isoline conversion and its correspondence acceptance test.
 * @param {object} surface Support surface descriptor for this operation with `origin`, `majorRadius`, `minorRadius`.
 * @param {number[]} origin Origin used by the operation.
 * @param {number} first First scalar in the calculation.
 * @param {number} last Last scalar in the calculation.
 * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
 * @returns {object} Latitude seam curve.
 */
function buildLatitudeSeamCurve(surface, origin, first, last, settings) {
    // Geometric operations converts the transferred isoline. Building source-unit poles and
    // scaling them afterwards changes the seam parameters retained during curve sampling.
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const workingSurface = {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        majorRadius: surface.majorRadius * scale,
        minorRadius: surface.minorRadius * scale
    }
    const circle = TorusIsoCircle.buildVIsoCircle(workingSurface, [0, origin[1]])
    const firstAngle = Math.max(0, first + origin[0])
    const lastAngle = Math.min(TAU, last + origin[0])
    // Geometric operations rejects an isoline outside the original support before its C1 fallback.
    if (lastAngle - firstAngle < 1e-9) {
        return TorusSeamCurve.approximateIsoCurve(surface, origin, 0, first, last, settings)
    }
    const conversion = CircularArcApproximation.buildQuasiAngularCircularArcBspline(firstAngle, lastAngle)
    const curve = {
        type: 'bspline_curve',
        degree: conversion.degree,
        domain: [first, last],
        knotVector: Array(conversion.degree + 1)
            .fill(first)
            .concat(Array(conversion.degree + 1).fill(last)),
        weights: conversion.weights,
        controlPoints: conversion.controlPoints.map(([x, y]) =>
            circle.origin.map((value, axis) => circle.radius * x * circle.xAxis[axis] + circle.radius * y * circle.yAxis[axis] + value)
        )
    }
    for (let index = 0; index <= 23; index++) {
        const parameter = first + ((last - first) * index) / 23
        const point = BsplineCurve.evaluatePoint(curve, parameter)
        const expected = AnalyticGeometry.evaluateSurface(workingSurface, [origin[0] + parameter, origin[1]]).position
        const delta = point.map((value, axis) => value - expected[axis])
        if (Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > 1e-5) {
            return TorusSeamCurve.approximateIsoCurve(surface, origin, 0, first, last, settings)
        }
    }
    return {
        ...curve,
        workingUnitCurve: curve,
        workingCurveScale: scale,
        controlPoints: curve.controlPoints.map((point) => point.map((value) => value / scale))
    }
}
