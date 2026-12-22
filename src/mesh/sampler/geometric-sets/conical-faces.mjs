import { ConeRange } from '../bands/conical/cone-range.mjs'
import { ConicalApexFrontier } from '../bands/conical/apex-frontier.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { StructuredBsplinePolygon } from '../bspline/polygons/sample.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { createConicalNodeRegistry } from '../cone/node-registry.mjs'

/**
 * Meshes a finite cone through face construction's four natural iso edges.
 * The preprocessor amplifies shared seam generators with conical subdivision
 * V steps before registering both pcurves; circular 3D curve edges retain their own
 * tangential-deflection samples. Interior allocation uses the cone's surface grid.
 * @param {object} face Natural finite face.
 * @param {object} surface Source-unit cone with axial V bounds.
 * @param {object} settings Transfer and meshing settings.
 * @returns {object} Source-unit triangulation with retained working positions.
 */
export function sampleGeometricSetConicalFace(face, surface, settings) {
    const scale = Number(settings.lengthUnitScale) || 1
    const cosine = Trigonometry.cos(surface.semiAngle)
    const sine = Trigonometry.sin(surface.semiAngle)
    const working = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const rangeU = surface.uDomain
    const rangeV = surface.vDomain.map((value) => value * scale / cosine)
    const options = ConicalApexFrontier.resolveWorkingSettings(settings, scale)
    const steps = ConeRange.splitSteps(working, options, rangeU, rangeV)
    if (!steps) {
        return PlanarGeometry.createEmptySample()
    }
    const registry = createConicalNodeRegistry(working, [
        WorkingUv.create(rangeU[0], rangeV[0] * cosine, rangeU[0], rangeV[0], 1, 1 / cosine),
        WorkingUv.create(rangeU[1], rangeV[1] * cosine, rangeU[1], rangeV[1], 1, 1 / cosine)
    ], options)
    if (!registry) {
        return PlanarGeometry.createEmptySample()
    }
    const samples = []
    const constraints = []
    const seamParameters = [rangeV[0]]
    const closedU = Math.abs(rangeU[1] - rangeU[0] - Math.PI * 2) <= 1e-9
    if (closedU) {
        for (let index = 1; rangeV[0] + index * steps.dv < rangeV[1] - 1e-9; index += 1) {
            seamParameters.push(rangeV[0] + index * steps.dv)
        }
    }
    seamParameters.push(rangeV[1])
    const seams = rangeU.map((u) => seamParameters.map((v) => {
        const pointU = closedU ? rangeU[0] : u
        const origin = ConeRange.evaluatePoint(working, [pointU, 0])
        const rawDirection = working.xAxis.map((value, axis) =>
            sine * Trigonometry.cos(pointU) * value + sine * Trigonometry.sin(pointU) * working.yAxis[axis] + cosine * working.zAxis[axis])
        const magnitude = Math.sqrt(rawDirection[0] ** 2 + rawDirection[1] ** 2 + rawDirection[2] ** 2)
        const direction = rawDirection.map((value) => value / magnitude)
        return { uv: [u, v], position: origin.map((value, axis) => value + v * direction[axis]) }
    }))
    // Mesh generation allocates both occurrences of one seam before the next edge.
    const seamIndices = [seams[0].map(register), closedU ? seams[1].map(register) : null]
    appendLinks(seamIndices[0], false)
    for (let end = 0; end < 2; end += 1) {
        const v = rangeV[end]
        const signedRadius = working.radius + v * sine
        const circle = {
            ...working,
            type: 'circle',
            origin: working.origin.map((value, axis) => value + v * cosine * working.zAxis[axis]),
            radius: Math.abs(signedRadius),
            xAxis: signedRadius < 0 ? working.xAxis.map((value) => -value) : working.xAxis,
            yAxis: signedRadius < 0 ? working.yAxis.map((value) => -value) : working.yAxis
        }
        const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, rangeU[1] - rangeU[0], options)
        const step = (rangeU[1] - rangeU[0]) / count
        let u = rangeU[0]
        const indices = []
        for (let index = 0; index <= count; index += 1, u += step) {
            const parameter = index === count ? rangeU[1] : u
            const position = index === 0 ? seams[0][end ? seams[0].length - 1 : 0].position :
                index === count ? seams[1][end ? seams[1].length - 1 : 0].position : AnalyticGeometry.evaluateCirclePoint(circle, parameter)
            indices.push(register({ uv: [parameter, v], position }))
        }
        appendLinks(indices, end === 0)
        if (end === 0) {
            seamIndices[1] ??= seams[1].map(register)
            appendLinks(seamIndices[1], true)
        }
    }
    const interior = []
    for (let v = rangeV[0] + steps.dv; v < rangeV[1] - steps.dv * 0.5; v += steps.dv) {
        for (let u = rangeU[0] + steps.du; u < rangeU[1] - steps.du * 0.5; u += steps.du) {
            interior.push([u, v])
        }
    }
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(samples.map((sample) => sample.uv), interior, {
        constraintMode: 'replay', retainReplayState: false, constraintEdges: constraints, constraintBoundaryEdges: constraints,
        boundaryInsertionOrder: 'sum', interiorInsertionOrder: 'sum', preserveReplayTriangleOrder: true,
        geometryScale: ConeRange.geometryScale(working, rangeU, rangeV, options)
    })
    const workingUnitPositions = triangulation.positions.map((uv, index) => samples[index]?.position ?? ConeRange.evaluatePoint(working, uv))
    const normals = triangulation.positions.map(([u, v]) => {
        const sign = (working.radius + v * sine < 0 ? -1 : 1) * (face.sameSense === false ? -1 : 1)
        return working.xAxis.map((value, axis) => sign *
            ((value * Trigonometry.cos(u) + working.yAxis[axis] * Trigonometry.sin(u)) * cosine - working.zAxis[axis] * sine))
    })
    const indices = triangulation.indices.slice()
    if (face.sameSense === false) {
        for (let index = 0; index < indices.length; index += 3) {
            [indices[index + 1], indices[index + 2]] = [indices[index + 2], indices[index + 1]]
        }
    }
    return { positions: workingUnitPositions.map((point) => point.map((value) => value / scale)), normals, indices,
        workingUnitPositions, preserveVertices: true, preserveWinding: true }

    /**
     * Registers an iso sample with slant-coordinate endpoint merging.
     * @param {{ uv: unknown[], position: unknown }} sample Input sample supplying `uv`.
     * @returns {number} Value.
     */
    function register(sample) {
        const [u, v] = sample.uv
        const index = registry.register(WorkingUv.create(u, v * cosine, u, v, 1, 1 / cosine))
        if (!samples[index]) {
            samples[index] = sample
        }
        return index
    }

    /**
     * Preserves boundary construction's wire occurrence order when publishing frontier links.
     * @param {number[]} nodes Nodes used by the operation.
     * @param {boolean} forward Whether to use the forward traversal direction.
     * @returns {void} Updates the supplied nodes.
     */
    function appendLinks(nodes, forward) {
        for (let index = 1; index < nodes.length; index += 1) {
            if (nodes[index - 1] !== nodes[index]) {
                constraints.push(forward ? [nodes[index - 1], nodes[index]] : [nodes[index], nodes[index - 1]])
            }
        }
    }
}
