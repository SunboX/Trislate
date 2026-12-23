import { StepEdgeGeometry } from '../../brep/topology/wires/edge-curves.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from './bspline/rails/tangential-deflection.mjs'
import { AnalyticCurveTessellation } from './ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { CurveBounds, BoundsMath } from './geometry/bounds/curve-geometry-bounds.mjs'
import { CurveGeometry } from '../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from './bands/circular-rail-parameters.mjs'
import { adjustPeriodicParameterRange } from '../../brep/curves/curve-transfer.mjs'
import { transferParametricEdge } from '../../brep/transfer/parametric-edge-transfer.mjs'
import { isStepLineTransferValid } from '../../brep/transfer/step-meshing-scope.mjs'
import { resolveAuxiliaryTrimmedLineEndpoints } from '../bounds/placed-topology.mjs'
import { DEFAULT_ANGULAR_DEFLECTION, DEFAULT_LINEAR_DEFLECTION } from '../settings/length-unit-utils.mjs'
import { sampleNonperiodicConicWithTangentialDeflection } from './sampling/projected-line-samples.mjs'
import { MeshGroupWriter, orderFaceEntries } from '../serialization/group.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { SurfaceSampler } from './core.mjs'

/** Samples standalone STEP curve and edge occurrences. */
export class StandaloneCurveSampling {
    /**
     * Samples the finite 3D curves explicitly owned by a STEP geometric set.
     * Each composite segment keeps its own stroke, so gaps and rejected members never acquire a connecting line.
     * @param {object} entity Linked STEP geometric-set member.
     * @param {object} settings STEP meshing parameters with absolute lengths in source units and an optional plane-angle factor.
     * @returns {number[][][]} Oriented polylines in source coordinates.
     */
    static sampleCurve(entity, settings = {}) {
        const edges = []
        StandaloneCurveSampling.#collectCurveEdges(entity, false, settings, new Set(), edges)
        if (!edges.length) {
            return []
        }
        const samplingSettings = {
            ...settings,
            angularDeflection: settings.angularDeflection ?? DEFAULT_ANGULAR_DEFLECTION,
            linearDeflection: StandaloneCurveSampling.#resolveWireDeflection(edges, settings)
        }
        const strokes = []
        for (const edge of edges) {
            const points = StandaloneCurveSampling.#sampleEdge(edge, samplingSettings)
            if (points.length > 1 && points.every(StandaloneCurveSampling.#isFinitePoint)) {
                strokes.push(edge.reversed ? points.reverse() : points)
            }
        }
        return strokes
    }

    /**
     * Samples one edge from an edge-based wireframe. Edge construction from a 3D curve
     * projects its two vertices onto the support before 3D edge parameter adjustment adjusts the interval.
     * A long spline control polygon or an infinite line therefore contributes only the owned span.
     * @param {object} entity Linked EDGE_CURVE.
     * @param {boolean} forward Whether the wire occurrence follows the edge's own orientation.
     * @param {object} settings STEP meshing tolerances and output-unit scale.
     * @returns {number[][][]} An independently indexed, finite stroke in source coordinates.
     */
    static sampleEdge(entity, forward, settings) {
        const edge = StepEdgeGeometry.describeCurve(entity, forward)
        if (!edge) {
            return []
        }
        const basis = AnalyticGeometry.describeCurve(edge.curve)
        const scale = settings.lengthUnitScale ?? 1
        const coincident = edge.start.every((value, axis) => value === edge.end[axis])
        if (basis.type === 'line') {
            return !coincident && isStepLineTransferValid(basis, scale) ? [[edge.start, edge.end]] : []
        }
        if (coincident && !basis.periodic && basis.type !== 'circle' && basis.type !== 'ellipse') {
            if (basis.type !== 'bspline_curve') {
                return []
            }
            // 3D edge parameter adjustment accepts a tolerance-closed spline. A coincident vertex pair
            // on an open support must not turn into a stroke spanning its natural domain.
            const first = CurveGeometry.evaluatePoint(basis, basis.domain[0])
            const last = CurveGeometry.evaluatePoint(basis, basis.domain[1])
            if (Math.hypot(...first.map((value, axis) => value - last[axis])) > (settings.modelPrecision ?? 1e-3 / scale)) {
                return []
            }
        }
        const { range, sourceCurve } = transferParametricEdge(edge, settings, basis)
        if (!range.every(Number.isFinite) || range[0] === range[1]) {
            return []
        }
        // Parabola uses a length parameter. The existing standalone sampler works
        // in the source representation's units, including its retained curve interval.
        const factor = basis.type === 'parabola' ? scale : 1
        edge.basis = sourceCurve
        edge.transferredParameterRange = [Math.min(...range) / factor, Math.max(...range) / factor]
        if (range[0] > range[1]) {
            edge.curveMatchesEdgeOrientation = !edge.curveMatchesEdgeOrientation
        }
        const points = StandaloneCurveSampling.#sampleEdge(edge, { ...settings, linearDeflection: StandaloneCurveSampling.#resolveWireDeflection([edge], settings) })
        if (points.length < 2) {
            return []
        }
        // Adjacent strokes meet at the shared topological vertices even when curve projection
        // and evaluation leave different rounding residuals on the two supports.
        points[0] = edge.start
        points[points.length - 1] = edge.end
        return points.every(StandaloneCurveSampling.#isFinitePoint) ? [points] : []
    }

    /**
     * Visits parent curves in STEP segment order and reverses complete nested occurrences when the STEP segment's same_sense flag is false.
     * @param {object} entity Input entity supplying name, `linkedArgs`.
     * @param {boolean} reversed Whether the occurrence runs in the opposite direction to the stored curve.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {Set<unknown>} ancestors Input ancestors supplying `delete`.
     * @param {object[]} edges Edges used by the operation.
     * @returns {void} Updates the supplied settings.
     */
    static #collectCurveEdges(entity, reversed, settings, ancestors, edges) {
        if (!entity || ancestors.has(entity)) {
            return
        }
        if (entity.name === 'COMPOSITE_CURVE' || surfaceCurves.has(entity.name)) {
            ancestors.add(entity)
            if (entity.name === 'COMPOSITE_CURVE') {
                const segments = entity.linkedArgs?.[1]
                if (Array.isArray(segments)) {
                    for (let i = 0; i < segments.length; i++) {
                        const segment = segments[reversed ? segments.length - 1 - i : i]
                        if (segment?.name !== 'COMPOSITE_CURVE_SEGMENT') {
                            continue
                        }
                        StandaloneCurveSampling.#collectCurveEdges(segment.linkedArgs?.[2], reversed !== (segment.linkedArgs?.[1] === '.F.'), settings, ancestors, edges)
                    }
                }
            } else {
                StandaloneCurveSampling.#collectCurveEdges(entity.linkedArgs?.[1], reversed, settings, ancestors, edges)
            }
            ancestors.delete(entity)
            return
        }
        const edge = StandaloneCurveSampling.#describeBoundedEdge(entity, settings)
        if (edge) {
            edges.push({ ...edge, reversed })
        }
    }

    /**
     * Builds an oriented, finite source interval without manufacturing endpoints for an unbounded STEP curve.
     * @param {object} entity Input entity supplying name.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `angleUnitScale`.
     * @returns {object|null} Value, or null when unavailable.
     */
    static #describeBoundedEdge(entity, settings) {
        const trim = entity.name === 'TRIMMED_CURVE' ? entity : null
        const basis = trim ? trim.linkedArgs?.[1] : entity
        if (!basis || (!basisTypes.has(basis.name) && basis.type !== 'complex_entity')) {
            return null
        }
        const curve = AnalyticGeometry.describeCurve(basis)
        if (!curve) {
            return null
        }
        if (trim && (!Array.isArray(trim.linkedArgs[2]) || !Array.isArray(trim.linkedArgs[3]))) {
            return null
        }
        if (curve.type === 'line') {
            if (!trim || !(curve.vectorMagnitude > 0)) {
                return null
            }
            // Trim parameter extraction scales a numeric select by VECTOR.Magnitude; a Cartesian select is projected on 3D line.
            const scale = settings.lengthUnitScale || 1
            const endpoints = resolveAuxiliaryTrimmedLineEndpoints(trim, curve, scale)
            if (!endpoints?.every(StandaloneCurveSampling.#isFinitePoint)) {
                return null
            }
            const [start, end] = endpoints.map((point) => point.map((value) => value / scale))
            if (start.every((value, axis) => value === end[axis])) {
                return null
            }
            return { basis: curve, start, end }
        }
        const periodicConic = curve.type === 'circle' || curve.type === 'ellipse'
        const domain = periodicConic ? [0, fullTurn] : curve.domain
        if (!domain) {
            return null
        }
        let [first, last] = domain
        if (trim) {
            const cartesianFirst = trim.linkedArgs[5] === '.CARTESIAN.'
            // ISO 10303-42 defines parabola Y = 2 * focal_dist * u. Parabola point evaluation takes that ordinate as its parameter.
            let scale = 1
            if (periodicConic) {
                scale = settings.angleUnitScale ?? trim.planeAngleUnitScale ?? 1
            }
            if (curve.type === 'parabola') {
                scale = 2 * curve.focalLength
            }
            first = StandaloneCurveSampling.#trimParameter(curve, trim.linkedArgs[2], cartesianFirst, scale)
            last = StandaloneCurveSampling.#trimParameter(curve, trim.linkedArgs[3], cartesianFirst, scale)
            if (!Number.isFinite(first) || !Number.isFinite(last)) {
                return null
            }
            if (periodicConic || curve.periodic) {
                // Trimmed curve construction interchanges the two limits before constructing a reversed periodic trim.
                const reversed = trim.linkedArgs[4] === '.F.'
                const adjusted = adjustPeriodicParameterRange(reversed ? [last, first] : [first, last], domain)
                first = adjusted[reversed ? 1 : 0]
                last = adjusted[reversed ? 0 : 1]
            } else {
                first = Math.max(domain[0], Math.min(domain[1], first))
                last = Math.max(domain[0], Math.min(domain[1], last))
            }
        }
        if (!Number.isFinite(first) || !Number.isFinite(last) || first === last) {
            return null
        }
        const start = CurveGeometry.evaluatePoint(curve, first)
        const end = CurveGeometry.evaluatePoint(curve, last)
        if (!StandaloneCurveSampling.#isFinitePoint(start) || !StandaloneCurveSampling.#isFinitePoint(end)) {
            return null
        }
        return {
            curve: basis,
            basis: curve,
            start,
            end,
            trimmedSweep: last - first,
            transferredParameterRange: [Math.min(first, last), Math.max(first, last)],
            curveMatchesEdgeOrientation: first < last
        }
    }

    /**
     * Reads a STEP trimming_select with its declared preference and projects a Cartesian alternative onto the basis.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {object} selects Selects used by the operation.
     * @param {boolean} cartesianFirst Whether to cartesian first.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {number} Value.
     */
    static #trimParameter(curve, selects, cartesianFirst, scale) {
        const numeric = selects.find((value) => typeof value === 'number' || value?.name === 'PARAMETER_VALUE')
        const point = selects.find((value) => value?.name === 'CARTESIAN_POINT')?.linkedArgs?.[1]
        const parameter = typeof numeric === 'number' ? numeric : numeric?.linkedArgs?.[0]
        if (StandaloneCurveSampling.#isFinitePoint(point) && (cartesianFirst || !Number.isFinite(parameter))) {
            return CurveGeometry.findClosestParameter(curve, point)
        }
        return Number.isFinite(parameter) ? parameter * scale : NaN
    }

    /**
     * Resolves the chordal tolerance for a wire, including extrema between its endpoints.
     * @param {{start: number[], end: number[], curve?: object}[]} edges Nonempty set of bounded edges in working coordinates.
     * @param {{linearDeflection?: number, linearDeflectionType?: string}} settings Absolute tolerance or ratio, using the default when omitted.
     * @returns {number} Maximum chordal deviation in working length units.
     */
    static #resolveWireDeflection(edges, settings) {
        const deflection = settings.linearDeflection ?? DEFAULT_LINEAR_DEFLECTION
        if (settings.linearDeflectionType === 'absolute_value') {
            return deflection
        }
        const min = [Infinity, Infinity, Infinity]
        const max = [-Infinity, -Infinity, -Infinity]
        for (const edge of edges) {
            BoundsMath.accumulatePoint(edge.start, min, max)
            BoundsMath.accumulatePoint(edge.end, min, max)
            if (edge.curve) {
                CurveBounds.accumulateBoundsCurvePoints(edge, min, max)
            }
        }
        // A relative tolerance scales with the mean of the three bounding-box dimensions.
        return deflection * ((max[0] - min[0] + (max[1] - min[1]) + (max[2] - min[2])) / 3)
    }

    /**
     * Samples one independent edge with the same analytic and tangential-deflection routines as the face mesher.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `basis`, `start`, `end`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current edge.
     */
    static #sampleEdge(edge, settings) {
        const curve = edge.basis
        if (curve.type === 'line') {
            return [edge.start, edge.end]
        }
        if (curve.type === 'parabola' || curve.type === 'hyperbola') {
            return sampleNonperiodicConicWithTangentialDeflection(edge, curve, settings)
        }
        const [first, last] = edge.transferredParameterRange
        let parameters
        if (curve.type === 'circle') {
            const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, last - first, settings)
            parameters = Array.from({ length: count + 1 }, (_, index) => first + (index / count) * (last - first))
        } else if (curve.type === 'ellipse') {
            parameters = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(curve, first, last, settings)
        } else if (curve.degree === 1) {
            // A STEP POLYLINE is an exact degree-one curve. Every interior knot can be a sharp corner.
            parameters = [first, ...new Set(curve.knotVector.filter((knot) => knot > first && knot < last)), last]
        } else {
            parameters = TangentialDeflection.resolveBsplineParameters(curve, first, last, settings)
        }
        if (!edge.curveMatchesEdgeOrientation) {
            parameters.reverse()
        }
        return parameters.map((parameter) => CurveGeometry.evaluatePoint(curve, parameter))
    }

    /**
     * Requires a complete model-space position, including its Z coordinate.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {boolean} Whether the input meets the finite point condition.
     */
    static #isFinitePoint(point) {
        return Array.isArray(point) && point.length === 3 && point.every(Number.isFinite)
    }
}

const fullTurn = 2 * Math.PI
const surfaceCurves = new Set(['SURFACE_CURVE', 'SEAM_CURVE', 'INTERSECTION_CURVE'])
const basisTypes = new Set([
    'B_SPLINE_CURVE_WITH_KNOTS', 'QUASI_UNIFORM_CURVE', 'POLYLINE', 'LINE', 'CIRCLE', 'ELLIPSE', 'PARABOLA', 'HYPERBOLA'
])

/** Samples transferred faces and builds their mesh attributes. */
export class FaceMeshBuilder {
    static #orientedFaceSampleCache = new WeakMap()

    /**
     * Serializes sampled faces into the mesh format exposed by the public API.
     *
     * @param {object[]} faces Face descriptors.
     * @param {object} options Mesh build options.
     * @returns {object|null} Public mesh payload.
     * @internal
     */
    static build(faces, options) {
        if (!Array.isArray(faces) || faces.length === 0) {
            return options.retainEmptyShape ? MeshGroupWriter.write([], options) : null
        }

        const sampledFaceEntries = []
        const previousSignature = { values: null, key: null }
        const tracedFaceIndexes = new Set(
            String(typeof process !== 'undefined' ? (process?.env?.TRACE_CAD_MESH_FACES ?? '') : '')
                .split(',')
                .map((value) => Number.parseInt(value, 10))
                .filter(Number.isInteger)
        )
        for (let faceIndex = 0; faceIndex < faces.length; faceIndex += 1) {
            const face = faces[faceIndex]
            if (tracedFaceIndexes.has(faceIndex)) {
                console.error(
                    'TRACE_MESH_FACE',
                    JSON.stringify({
                        meshName: options?.name ?? null,
                        faceIndex,
                        faceId: face?.id,
                        sourceKind: face?.sourceKind,
                        sameSense: face?.sameSense,
                        surfaceEntityId: face?.surface?.entity?.id,
                        surfaceEntityName: face?.surface?.entity?.name,
                        surface: AnalyticGeometry.describeSurface(face?.surface?.entity ?? null),
                        bounds: (face?.bounds ?? []).map((bound) => ({
                            type: bound?.type,
                            edges: (bound?.edges ?? []).map((edge) => ({
                                id: edge?.id,
                                curveType: edge?.curveType,
                                sameSense: edge?.sameSense,
                                curveMatchesEdgeOrientation: edge?.curveMatchesEdgeOrientation,
                                startVertexId: edge?.startVertexId,
                                endVertexId: edge?.endVertexId,
                                start: edge?.start,
                                end: edge?.end
                            }))
                        }))
                    })
                )
            }
            sampledFaceEntries.push({
                face,
                sample: FaceMeshBuilder.#resolveCachedOrientedFaceSample(
                    face,
                    FaceMeshBuilder.#attachSurfaceTransform(
                        options.meshingSettings,
                        options.matrix
                    ),
                    previousSignature
                )
            })
            options.progressReporter?.completeFace?.(face)
        }
        return MeshGroupWriter.write(orderFaceEntries(sampledFaceEntries), options)
    }

    /**
     * Attaches the geometry-to-node transform used by surface adaptors during face sampling.
     *
     * @param {object} settings Effective meshing settings.
     * @param {number[][]} matrix Geometry-to-node transform.
     * @returns {object} Settings with surface-transform context.
     * @private
     */
    static #attachSurfaceTransform(settings, matrix) {
        return {
            ...settings,
            // Deflection candidates and retained boundary nodes are both stored in geometry-local
            // coordinates. Keep their rigid-invariant comparisons in that common frame; the separately
            // accumulated working transform is reserved for range-splitter point evaluation.
            supportTransform: matrix ?? AffineTransform.identity(),
            // Shared shapes retain the first triangulation's located surface adaptor.
            // Later assembly occurrences transform that stored mesh at export; they do
            // not measure its range again in the later occurrence's coordinate frame.
            workingSurfaceTransform: settings?.triangulationWorkingLocation ?? settings?.occurrenceWorkingSurfaceTransform
        }
    }

    /**
     * Resolves a reusable oriented sample for one face/settings pair.
     *
     * Semantic assemblies can serialize the same topology through several nodes. Sampling is pure for a
     * fixed face, edge-override map, and effective deflection settings, so caching the oriented sample
     * avoids replaying expensive tessellation while preserving per-occurrence transforms.
     *
     * @param {object} face Topology face descriptor.
     * @param {object} meshingSettings Effective meshing settings.
     * @param {{values: (number|null)[]|null, key: string|null}} previousSignature Last numerical signature in this mesh group.
     * @returns {{positions: number[][], normals: number[][], indices: number[], preserveWinding?: boolean}} Oriented face sample.
     * @private
     */
    static #resolveCachedOrientedFaceSample(face, meshingSettings, previousSignature) {
        const edgePointOverrides = meshingSettings?.edgePointOverrides
        if (!face || !edgePointOverrides || typeof edgePointOverrides !== 'object') {
            return FaceMeshBuilder.#orientSampleIndices(SurfaceSampler.sample(face, meshingSettings, true))
        }

        let settingsCache = FaceMeshBuilder.#orientedFaceSampleCache.get(face)
        if (!settingsCache) {
            settingsCache = new WeakMap()
            FaceMeshBuilder.#orientedFaceSampleCache.set(face, settingsCache)
        }

        let samplesByKey = settingsCache.get(edgePointOverrides)
        if (!samplesByKey) {
            samplesByKey = new Map()
            settingsCache.set(edgePointOverrides, samplesByKey)
        }

        const key = FaceMeshBuilder.#buildFaceSampleSettingsKey(face, meshingSettings, previousSignature)
        if (globalThis.process?.env?.DEBUG_RANGE_FACE_ID === String(face?.id ?? '')) {
            console.error(
                'DEBUG_FACE_SAMPLE_CACHE',
                JSON.stringify({
                    faceId: face.id,
                    key,
                    cacheHit: samplesByKey.has(key),
                    supportTransform: meshingSettings?.supportTransform,
                    workingSurfaceTransform: meshingSettings?.workingSurfaceTransform,
                    edgePointOverrides: (face?.bounds ?? []).flatMap((bound) =>
                        (bound?.edges ?? []).map((edge) => ({
                            edgeId: edge.id,
                            points: edgePointOverrides.get?.(edge.id)?.points ?? null
                        }))
                    )
                })
            )
        }
        if (!samplesByKey.has(key)) {
            samplesByKey.set(key, FaceMeshBuilder.#orientSampleIndices(SurfaceSampler.sample(face, meshingSettings, true)))
        }
        return samplesByKey.get(key)
    }

    /**
     * Builds the numeric settings signature that can change face sampling.
     *
     * @param {object} face Topology face descriptor.
     * @param {object} settings Effective meshing settings.
     * @param {{values: (number|null)[]|null, key: string|null}} previous Last numerical signature compared in this group.
     * @returns {string} Stable cache key.
     * @private
     */
    static #buildFaceSampleSettingsKey(face, settings, previous) {
        const transformKeyValues = FaceMeshBuilder.#shouldKeyFaceSampleBySurfaceTransform(face)
            ? FaceMeshBuilder.#flattenLinearMatrixForSettingsKey(settings?.workingSurfaceTransform ?? settings?.supportTransform)
            : []
        const values = [
            Number(settings?.includeSurfaceNormals === true),
            settings?.linearDeflection,
            settings?.angularDeflection,
            settings?.minimumCurveLength,
            settings?.averageBoundingBoxSize,
            settings?.maxBoundingBoxSize,
            settings?.boundingBoxGap,
            settings?.occurrenceLinearDeflection,
            settings?.occurrenceMinimumCurveLength,
            settings?.occurrenceAverageBoundingBoxSize,
            settings?.occurrenceMaxBoundingBoxSize,
            settings?.occurrenceBoundingBoxGap,
            ...transformKeyValues
        ]
        // Mesh preprocessing reuses a stored triangulation for a compatible budget.
        // Adjacent faces usually share a budget. Compare its live numbers before formatting
        // the key again, so changes made during progress callbacks remain visible.
        let unchanged = previous.values?.length === values.length
        for (let index = 0; index < values.length; index += 1) {
            const value = Number(values[index])
            values[index] = Number.isFinite(value) ? value : null
            if (unchanged && previous.values[index] !== values[index]) {
                unchanged = false
            }
        }
        if (!unchanged) {
            previous.values = values
            previous.key = values.map((value) => (value === null ? 'none' : value.toPrecision(17))).join('|')
        }
        return previous.key
    }

    /**
     * Reports whether a face sample depends on the surface-location transform.
     *
     * Only the B-spline refinement and direct parameter-range replay paths evaluate transformed surface
     * positions. Analytic samplers already serialize through the mesh matrix, so keeping placement out
     * of their cache key lets repeated library parts reuse identical face tessellation.
     *
     * @param {object} face Topology face descriptor.
     * @returns {boolean} Whether the face-sample cache key must include the transform matrix.
     * @private
     */
    static #shouldKeyFaceSampleBySurfaceTransform(face) {
        return AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)?.type === 'bspline_surface'
    }

    /**
     * Flattens the linear part of a transform matrix into the face-sampling cache key.
     *
     * The mesher stores triangulation on the shared topology record after the first located occurrence is meshed.
     * Later translated occurrences reuse that triangulation, so translation must not split the cache.
     * Rotation remains part of the key for independently owned located faces.
     *
     * @param {number[][]|undefined} matrix Candidate transform matrix.
     * @returns {number[]} Linear matrix entries in stable row-major order.
     * @private
     */
    static #flattenLinearMatrixForSettingsKey(matrix) {
        if (!Array.isArray(matrix)) {
            return []
        }

        const values = []
        for (let row = 0; row < 3; row += 1) {
            for (let column = 0; column < 3; column += 1) {
                values.push(matrix?.[row]?.[column])
            }
        }
        return values
    }

    /**
     * Reverses a face sample when its emitted winding opposes the sampled vertex normals.
     *
     * @param {{positions: number[][], normals: number[][], indices: number[], preserveWinding?: boolean}} faceSample Sampled face geometry.
     * @returns {{positions: number[][], normals: number[][], indices: number[], preserveWinding?: boolean}} Winding-corrected face sample.
     * @private
     */
    static #orientSampleIndices(faceSample) {
        if (faceSample?.preserveWinding === true) {
            return faceSample
        }

        const winding = FaceMeshBuilder.#sampleWindingAgainstNormals(faceSample)
        if (winding >= 0) {
            return faceSample
        }

        const reversedIndices = []
        for (let index = 0; index < faceSample.indices.length; index += 3) {
            reversedIndices.push(faceSample.indices[index], faceSample.indices[index + 2], faceSample.indices[index + 1])
        }

        return {
            ...faceSample,
            indices: reversedIndices
        }
    }

    /**
     * Measures whether the first non-degenerate sampled triangle follows its averaged vertex normal.
     *
     * @param {{positions: number[][], normals: number[][], indices: number[]}} faceSample Sampled face geometry.
     * @returns {number} Positive when aligned, negative when reversed, and zero when degenerate.
     * @private
     */
    static #sampleWindingAgainstNormals(faceSample) {
        const positions = faceSample.positions ?? []
        const normals = faceSample.normals ?? []
        for (let index = 0; index < (faceSample.indices?.length ?? 0); index += 3) {
            const first = positions[faceSample.indices[index]]
            const second = positions[faceSample.indices[index + 1]]
            const third = positions[faceSample.indices[index + 2]]
            const firstNormal = normals[faceSample.indices[index]] ?? [0, 0, 0]
            const secondNormal = normals[faceSample.indices[index + 1]] ?? [0, 0, 0]
            const thirdNormal = normals[faceSample.indices[index + 2]] ?? [0, 0, 0]

            const edgeA = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
            const edgeB = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
            const cross = [
                edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1],
                edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2],
                edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]
            ]
            const averagedNormal = [
                firstNormal[0] + secondNormal[0] + thirdNormal[0],
                firstNormal[1] + secondNormal[1] + thirdNormal[1],
                firstNormal[2] + secondNormal[2] + thirdNormal[2]
            ]
            const dot = cross[0] * averagedNormal[0] + cross[1] * averagedNormal[1] + cross[2] * averagedNormal[2]
            if (Math.abs(dot) > 1e-9) {
                return dot
            }
        }

        return 0
    }
}
