import { MeshGroupWriter } from '../serialization/group.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { SurfaceSampler } from './core.mjs'
import { orderFaceEntries } from '../serialization/face-rules.mjs'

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
