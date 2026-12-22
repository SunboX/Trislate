import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'
import { resolveTransferredLineDirection } from '../transfer/line-direction.mjs'

/**
 * Corrects displaced straight edges while retaining the vertex projection errors for tolerance estimates.
 * Shift the line when both errors agree within transfer precision and its parameter span matches the
 * vertex distance within 1e-7 working units. For coincident projections of distinct vertices, rebuild
 * the line through the vertices instead.
 * @param {object[]} faces Faces whose edge curves, parameter ranges and tolerances are updated in place.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options={}] STEP transfer units and precision.
 * @returns {void}
 */
export function retainDisplacedLineTransfers(faces, options = {}) {
    const scale = Number(options.lengthUnitScale) || 1
    const precision = (Number(options.modelPrecision) || 1e-3 / scale) * scale
    const corrections = new Map()
    for (const face of faces) {
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            if (!corrections.has(edge.id)) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                let correction = null
                if (curve?.type === 'line') {
                    const origin = curve.origin.map((value) => value * scale)
                    let direction = resolveTransferredLineDirection(curve, scale)
                    const vertices = [edge.start, edge.end].map((point) => point.map((value) => value * scale))
                    if (edge.curveMatchesEdgeOrientation === false) {
                        vertices.reverse()
                    }
                    const parameters = vertices.map((point) =>
                        Vector3.dot(
                            point.map((value, axis) => value - origin[axis]),
                            direction
                        )
                    )
                    const errors = vertices.map((point, endpoint) =>
                        distance(
                            point,
                            origin.map((value, axis) => parameters[endpoint] * direction[axis] + value)
                        )
                    )
                    if (parameters[0] > parameters[1]) {
                        // Reverse the direction and negate both parameters to make the interval
                        // increasing while preserving the STEP occurrence orientation.
                        direction = direction.map((value) => -value)
                        parameters[0] = -parameters[0]
                        parameters[1] = -parameters[1]
                        correction = {
                            origin: curve.origin.slice(), workingOrigin: origin,
                            workingDirection: direction, scale, parameters, errors
                        }
                    }
                    const vertexDistance = distance(vertices[0], vertices[1])
                    if (Math.abs(parameters[1] - parameters[0]) <= 1e-7 && vertexDistance > 1e-7) {
                        // A tiny extension of a collapsed interval still leaves coincident curve points.
                        // Use the segment joining the distinct vertices as the support.
                        correction = {
                            origin: vertices[0].map((value) => value / scale),
                            workingOrigin: vertices[0].slice(),
                            workingDirection: vertices[1].map((value, axis) => (value - vertices[0][axis]) / vertexDistance),
                            scale,
                            parameters: [0, vertexDistance],
                            errors
                        }
                    } else if (
                        errors.some((error) => error > precision) &&
                        Math.abs(errors[0] - errors[1]) < precision &&
                        Math.abs(parameters[1] - parameters[0] - vertexDistance) < 1e-7
                    ) {
                        const workingOrigin = vertices[0].map((value, axis) => value - direction[axis] * parameters[0])
                        correction = { origin: workingOrigin.map((value) => value / scale), workingOrigin, scale, parameters, errors,
                            ...(correction?.workingDirection ? { workingDirection: direction } : {}) }
                    }
                }
                corrections.set(edge.id, correction)
            }
            const correction = corrections.get(edge.id)
            if (!correction) {
                continue
            }
            // Several physical edges can share the same STEP curve. Store the correction
            // on the edge so the other edges keep the original support.
            edge.curve = { ...edge.curve, displacedLineTransfer: correction }
            edge.transferredParameterRange = correction.parameters.map((value) => value / scale)
            edge.workingParameterRange = correction.parameters.slice()
            edge.workingParameterScale = scale
            const errors = edge.curveMatchesEdgeOrientation === false ? correction.errors.toReversed() : correction.errors
            edge.transferredVertexTolerances = errors.map((error) => (error * 1.000001) / scale)
        }
    }
}

/**
 * Measures the Euclidean separation of two points in one coordinate system.
 * @param {number[]} first First point in working units.
 * @param {number[]} last Second point in working units.
 * @returns {number} Distance in working units.
 */
function distance(first, last) {
    const delta = first.map((value, axis) => value - last[axis])
    return Math.sqrt(Vector3.dot(delta, delta))
}
