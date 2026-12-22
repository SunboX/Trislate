import { CircularRevolutionParameters } from '../../../brep/surfaces/analytic/adaptors/circular-revolution-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { LineRevolutionGeometry } from '../../../brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { resolveCylinderPcurveDomain } from '../cylinder/pcurve-domain.mjs'

/**
 * Bounds an analytic trim on a revolution with surface bounds's
 * generic 33 by 33 grid. The mesher retains the revolution adaptor even when its
 * support can be recognized geometrically as a cone. Conservative 3D edge boxes
 * cannot replace the bounded surface grid used for relative meshing deflection.
 * @param {object} face Source face with analytic rails and meridians.
 * @param {object} surface Recognized support retaining its revolution provenance.
 * @param {object} [options={}] Working units and projection precision.
 * @returns {object|null} Document-space support box, or unsupported trim.
 */
export function resolveRevolutionSupportBounds(face, surface, options = {}) {
    const source = surface.sourceSurfaceOfRevolution ?? (surface.type === 'surface_of_revolution' ? surface : null)
    if (!['line', 'circle'].includes(source?.basisCurve?.type)) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = { ...options, lengthUnitScale: scale }
    const working = {
        ...source,
        origin: source.origin.map((value) => value * scale),
        basisCurve: {
            ...source.basisCurve,
            origin: source.basisCurve.origin.map((value) => value * scale),
            ...(source.basisCurve.type === 'line'
                ? { direction: resolveTransferredLineDirection(source.basisCurve, scale) }
                : { radius: source.basisCurve.radius * scale })
        }
    }
    const chains = []
    let reference = null
    for (const edge of face.bounds.flatMap((bound) => bound.edges ?? [])) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (!['circle', 'line'].includes(curve?.type)) {
            return null
        }
        let points
        if (curve.type === 'circle') {
            const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings)
            const first = Math.min(range.startParameter, range.endParameter)
            const last = Math.max(range.startParameter, range.endParameter)
            // Closed rails need the healed missing-seam support interval.
            if (last - first >= Math.PI * 2 - 1e-9) {
                return null
            }
            const circle = { ...curve, origin: curve.origin.map((value) => value * scale), radius: curve.radius * scale }
            const step = (last - first) / 22
            points = Array.from({ length: 23 }, (_, index) => AnalyticGeometry.evaluateCirclePoint(circle, index === 22 ? last : first + index * step))
        } else {
            const { workingCurveDomain: domain } = resolveCylinderPcurveDomain(edge, curve, settings)
            const direction = resolveTransferredLineDirection(curve, scale)
            points = domain.map((parameter) => curve.origin.map((value, axis) => value * scale + parameter * direction[axis]))
        }
        const uvs = points.map((point) =>
            source.basisCurve.type === 'line'
                ? LineRevolutionGeometry.projectLineRevolutionParameters(working, point)
                : CircularRevolutionParameters.projectOntoGeometry(working, point)
        )
        if (uvs.some((uv) => !uv)) {
            return null
        }
        for (let index = 1; index < uvs.length; index += 1) {
            const previous = uvs[index - 1][0]
            uvs[index][0] += Math.PI * 2 * Math.round((previous - uvs[index][0]) / (Math.PI * 2))
        }
        if (curve.type === 'circle' && reference === null) {
            reference = 0.5 * (uvs[0][0] + uvs.at(-1)[0])
        }
        chains.push(uvs)
    }
    if (reference === null) {
        return null
    }
    const all = chains.flatMap((chain) => {
        const middle = 0.5 * (chain[0][0] + chain.at(-1)[0])
        const shift = Math.PI * 2 * Math.round((reference - middle) / (Math.PI * 2))
        return chain.map(([u, v]) => [u + shift, v])
    })
    const ranges = [0, 1].map((axis) => [Math.min(...all.map((uv) => uv[axis])), Math.max(...all.map((uv) => uv[axis]))])
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    // Surface sample count along U / sample count along V default to 33. Add's grid
    // multiplies each interval by the integer station before division by 32.
    for (let i = 0; i < 33; i += 1) {
        const u = ranges[0][0] + ((ranges[0][1] - ranges[0][0]) * i) / 32
        for (let j = 0; j < 33; j += 1) {
            const v = ranges[1][0] + ((ranges[1][1] - ranges[1][0]) * j) / 32
            const basis =
                working.basisCurve.type === 'line'
                    ? working.basisCurve.origin.map((value, axis) => value + v * working.basisCurve.direction[axis])
                    : AnalyticGeometry.evaluateCirclePoint(working.basisCurve, v)
            const point = LineRevolutionGeometry.rotateRevolutionPoint(working, basis, u)
            for (let axis = 0; axis < 3; axis += 1) {
                box.min[axis] = Math.min(box.min[axis], point[axis] / scale)
                box.max[axis] = Math.max(box.max[axis], point[axis] / scale)
            }
        }
    }
    return box
}
