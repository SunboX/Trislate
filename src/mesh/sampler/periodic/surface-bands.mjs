import { RuledWireLoops } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { SurfaceBandStitching } from '../bands/fallback-bands.mjs'
import { PeriodicSeam } from './missing-seam.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { PeriodicUv } from './wire-domain.mjs'
import { sampleBsplineTrimControlReplay } from '../bspline/trim-control-replay.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/**
 * Reverses triangle winding in-place.
 *
 * @param {number[]} indices Triangle indices.
 * @private
 * @returns {void}
 */
export function reverseTriangleWinding(indices) {
    for (let index = 0; index < indices.length; index += 3) {
        const second = indices[index + 1]
        indices[index + 1] = indices[index + 2]
        indices[index + 2] = second
    }
}

/**
 * Compacts an indexed sample by removing unused grid vertices.
 *
 * @param {number[][]} positions Source positions.
 * @param {number[][]} normals Source normals.
 * @param {number[]} indices Source indices.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Compacted sample.
 * @private
 */
function compactIndexedSample(positions, normals, indices) {
    const remap = new Map()
    const compactPositions = []
    const compactNormals = []
    const compactIndices = []
    for (const index of indices) {
        let compactIndex = remap.get(index)
        if (compactIndex === undefined) {
            compactIndex = compactPositions.length
            remap.set(index, compactIndex)
            compactPositions.push(positions[index])
            compactNormals.push(normals[index])
        }
        compactIndices.push(compactIndex)
    }

    return {
        positions: compactPositions,
        normals: compactNormals,
        indices: compactIndices
    }
}

/** Samples trimmed periodic bands and aligns their common boundary rails. */
export class PeriodicSurfaceBands {
    /**
     * Samples two-bound periodic surface bands that the mesher classifies in a cut rectangular domain.
     *
     * This covers the general pattern where one parameter axis is periodic and the two wires are
     * rails on the other parameter axis. The rails may be full rows, or one wire may be a small cap loop
     * attached to a full-period row. The sampler derives the periodic axis, row range, and cap exclusions
     * from the sampled pcurves instead of using any model identifiers.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @param {{linearDeflection?: number, angularDeflection?: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled band or an empty sample.
     */
    static sampleTwoBoundPatch(face, surface, settings) {
        const composedBspline = sampleBsplineTrimControlReplay(face, surface, settings, { requireMissingSeam: true })
        if (composedBspline.indices.length > 0 || composedBspline.replayComplete === true) {
            return composedBspline
        }

        const config = PeriodicSurfaceBands.#resolvePeriodicTwoBoundSurfaceBandConfig(face, surface, settings)
        if (!config) {
            return PlanarGeometry.createEmptySample()
        }

        const boundaryRailSample = PeriodicSurfaceBands.#sampleCompoundPeriodicBoundaryRails(face, surface, config, settings)
        if (boundaryRailSample.indices.length > 0) {
            return boundaryRailSample
        }

        const positions = []
        const normals = []
        const uvs = []
        for (let rowIndex = 0; rowIndex <= config.rowSegmentCount; rowIndex += 1) {
            const rowValue = config.rowRange[0] + ((config.rowRange[1] - config.rowRange[0]) * rowIndex) / config.rowSegmentCount
            for (let periodicIndex = 0; periodicIndex <= config.periodicSegmentCount; periodicIndex += 1) {
                const periodicValue =
                    config.periodicRange[0] +
                    ((config.periodicRange[1] - config.periodicRange[0]) * periodicIndex) / config.periodicSegmentCount
                const uv = config.periodicAxis === 0 ? [periodicValue, rowValue] : [rowValue, periodicValue]
                const evaluation = AnalyticGeometry.evaluateSurface(surface, uv)
                positions.push(evaluation.position)
                normals.push(face?.sameSense === false ? evaluation.normal.map((value) => -value) : evaluation.normal)
                uvs.push(uv)
            }
        }

        const indices = []
        /**
         * Computes vertex index for surface bands.
         * @param {number} periodicIndex Index or identity for periodic.
         * @param {number} rowIndex Index or identity for row.
         * @returns {number} Value.
         */
        const vertexIndex = (periodicIndex, rowIndex) => rowIndex * (config.periodicSegmentCount + 1) + periodicIndex
        for (let rowIndex = 0; rowIndex < config.rowSegmentCount; rowIndex += 1) {
            for (let periodicIndex = 0; periodicIndex < config.periodicSegmentCount; periodicIndex += 1) {
                const lowerLeft = vertexIndex(periodicIndex, rowIndex)
                const lowerRight = vertexIndex(periodicIndex + 1, rowIndex)
                const upperRight = vertexIndex(periodicIndex + 1, rowIndex + 1)
                const upperLeft = vertexIndex(periodicIndex, rowIndex + 1)
                PeriodicSurfaceBands.#appendAcceptedPeriodicBandTriangle(indices, uvs, config, lowerLeft, lowerRight, upperRight)
                PeriodicSurfaceBands.#appendAcceptedPeriodicBandTriangle(indices, uvs, config, lowerLeft, upperRight, upperLeft)
            }
        }

        if (indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        if (face?.sameSense === false) {
            reverseTriangleWinding(indices)
        }

        return compactIndexedSample(positions, normals, indices)
    }

    /**
     * Resolves the structural configuration for a periodic two-bound band.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @param {{linearDeflection?: number}} settings Meshing settings.
     * @returns {{period: number, periodicAxis: number, periodicRange: number[], rowAxis: number, rowRange: number[], periodicSegmentCount: number, rowSegmentCount: number, holeLoops: number[][][], fullRailLoops: {position: number[], uv: number[]}[][]}|null} Band configuration.
     * @private
     */
    static #resolvePeriodicTwoBoundSurfaceBandConfig(face, surface, settings) {
        if (!PeriodicSurfaceBands.#isSupportedPeriodicBandSurface(surface) || (face?.bounds?.length ?? 0) !== 2) {
            return null
        }

        const period = FULL_PERIOD
        const loops = PeriodicSurfaceBands.#collectPeriodicBandLoops(face, surface, settings)
        if (loops.length !== 2 || loops.some((loop) => loop.length < 3)) {
            return null
        }

        const periodicAxis = PeriodicSurfaceBands.#resolvePeriodicBandAxis(loops, period)
        if (periodicAxis === null) {
            return null
        }

        const rowAxis = periodicAxis === 0 ? 1 : 0
        const loopRanges = loops.map((loop) => PeriodicSurfaceBands.#resolveLoopUvRanges(loop))
        const fullRailLoops = loops.filter(
            (loop, index) => loopRanges[index][periodicAxis][1] - loopRanges[index][periodicAxis][0] >= period * 0.75
        )
        if (fullRailLoops.length === 0) {
            return null
        }

        const holeLoops = loops.map((loop) => loop.map((sample) => sample.uv)).filter((loop) => Math.abs(PeriodicSurfaceBands.#signedUvPolygonArea(loop)) > 1e-5)

        if (surface?.type === 'torus' && holeLoops.length > 0) {
            return null
        }

        const rowRange = PeriodicSurfaceBands.#resolvePeriodicBandRowRange(loops, rowAxis)
        if (!rowRange || rowRange[1] - rowRange[0] <= 1e-9) {
            return null
        }

        const periodicSegmentCount = PeriodicSurfaceBands.#resolvePeriodicBandSegmentCount(loops, periodicAxis)
        const rowSegmentCount = PeriodicSurfaceBands.#resolvePeriodicBandRowSegmentCount(surface, rowRange, holeLoops, settings, fullRailLoops.length)
        if (periodicSegmentCount < 3 || rowSegmentCount < 1) {
            return null
        }

        const config = {
            period,
            periodicAxis,
            periodicRange: [0, period],
            rowAxis,
            rowRange,
            periodicSegmentCount,
            rowSegmentCount,
            holeLoops,
            fullRailLoops
        }
        if (typeof process !== 'undefined' && process?.env?.DEBUG_PERIODIC_BAND_FACE_ID === String(face?.id ?? '')) {
            globalThis.__periodicBandDebugResult = { faceId: face.id, loops, loopRanges, config }
        }
        return config
    }

    /**
     * Stitches two closed compound cylinder rails through the periodic boundary frontier.
     *
     * Unlike constant-row circle rails, plane/cylinder intersection chains can span a full period while
     * their non-periodic parameter varies along every analytic edge. The mesher retains those sampled edge
     * nodes and triangulates between the two closed wires; replacing them with a rectangular support
     * grid changes both the boundary and the visible surface.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @param {{period: number, periodicAxis: number, fullRailLoops: {position: number[], uv: number[]}[][]}} config Periodic band configuration.
     * @param {{linearDeflection?: number, angularDeflection?: number, supportTransform?: number[][]}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Boundary-rail sample or an empty sample.
     * @private
     */
    static #sampleCompoundPeriodicBoundaryRails(face, surface, config, settings) {
        if (
            surface?.type !== 'cylinder' ||
            (config?.fullRailLoops?.length ?? 0) !== 2 ||
            config.fullRailLoops.some((loop) => loop.length < 3)
        ) {
            return PlanarGeometry.createEmptySample()
        }

        const orderedLoops = config.fullRailLoops
            .slice()
            .sort(
                (first, second) =>
                    PeriodicSurfaceBands.#averagePeriodicRailRowParameter(first, config.rowAxis) - PeriodicSurfaceBands.#averagePeriodicRailRowParameter(second, config.rowAxis)
            )
        const anchorParameter = PeriodicSurfaceBands.#resolveCommonPeriodicRailAnchor(
            orderedLoops[0],
            orderedLoops[1],
            config.periodicAxis,
            config.period,
            face,
            surface
        )
        const firstRail = PeriodicSurfaceBands.#buildIncreasingSeamedPeriodicRail(orderedLoops[0], config.periodicAxis, anchorParameter, config.period)
        const secondRail = PeriodicSurfaceBands.#buildIncreasingSeamedPeriodicRail(orderedLoops[1], config.periodicAxis, anchorParameter, config.period)
        if (firstRail.length < 4 || secondRail.length < 4) {
            return PlanarGeometry.createEmptySample()
        }

        const positions = [...firstRail, ...secondRail]
        const normals = positions.map((position) => {
            const evaluation = AnalyticGeometry.evaluateSurface(surface, PeriodicSurfaceBands.#projectPeriodicRailPointToUv(surface, position))
            return face?.sameSense === false ? evaluation.normal.map((value) => -value) : evaluation.normal
        })
        const firstRailUvs = PeriodicSurfaceBands.#buildIncreasingPeriodicRailUvs(surface, firstRail, config.period)
        const secondRailUvs = PeriodicSurfaceBands.#buildIncreasingPeriodicRailUvs(surface, secondRail, config.period)
        const boundaryVertexMap = [
            ...Array.from({ length: firstRail.length }, (unusedValue, index) => index),
            ...Array.from({ length: secondRail.length }, (unusedValue, index) => firstRail.length + secondRail.length - index - 1)
        ]
        const boundaryUvs = [...firstRailUvs, ...secondRailUvs.slice().reverse()]
        const boundaryIndices = SurfaceBandStitching.triangulateCylinderBoundaryLoop(surface, boundaryUvs, {
            angularStep: CircularRailSampling.resolveArcAngularStep(Math.max(Number(surface.radius) || 0, 1e-9), settings),
            supportTransform: settings?.supportTransform,
            applyReplayFrontierAdjust: true
        })
        const indices = boundaryIndices.map((index) => boundaryVertexMap[index])
        if (typeof process !== 'undefined' && process?.env?.DEBUG_PERIODIC_BAND_FACE_ID === String(face?.id ?? '')) {
            globalThis.__periodicBandDebugResult = {
                ...(globalThis.__periodicBandDebugResult ?? {}),
                firstRail,
                secondRail,
                stitchedIndices: indices
            }
        }
        if (indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        return { positions, normals, indices }
    }

    /**
     * Resolves the mean non-periodic parameter of one closed rail.
     *
     * @param {{uv: number[]}[]} loop Periodic rail samples.
     * @param {number} rowAxis Non-periodic UV axis.
     * @returns {number} Mean row parameter.
     * @private
     */
    static #averagePeriodicRailRowParameter(loop, rowAxis) {
        if ((loop?.length ?? 0) === 0) {
            return Infinity
        }
        return loop.reduce((sum, sample) => sum + (Number(sample?.uv?.[rowAxis]) || 0), 0) / loop.length
    }

    /**
     * Resolves the shared sampled seam retained on two periodic boundary rails.
     *
     * The mesher connects separate rails at a parameter represented by both edge polygons. Compound rails
     * can begin at unrelated STEP vertices, so using either loop's first sample may cut the periodic
     * classifier through the middle of the other rail and discard one side of the band.
     *
     * @param {{position: number[], uv: number[]}[]} firstLoop First closed rail.
     * @param {{position: number[], uv: number[]}[]} secondLoop Second closed rail.
     * @param {number} periodicAxis Periodic UV axis.
     * @param {number} period Surface period.
     * @param {object} face Topology face descriptor.
     * @param {object} surface Hosting periodic surface.
     * @returns {number} Common seam parameter in the natural periodic interval.
     * @private
     */
    static #resolveCommonPeriodicRailAnchor(firstLoop, secondLoop, periodicAxis, period, face, surface) {
        const cutAnchor = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period)
        if (Number.isFinite(cutAnchor)) {
            return cutAnchor
        }

        let bestDistance = Infinity
        let bestParameter = Number(secondLoop?.[0]?.uv?.[periodicAxis]) || 0
        for (const firstSample of firstLoop ?? []) {
            for (const secondSample of secondLoop ?? []) {
                const firstParameter = Number(firstSample?.uv?.[periodicAxis])
                const secondParameter = Number(secondSample?.uv?.[periodicAxis])
                if (!Number.isFinite(firstParameter) || !Number.isFinite(secondParameter)) {
                    continue
                }

                const distance = PeriodicSurfaceBands.#periodicParameterDistance(firstParameter, secondParameter, period)
                let normalizedParameter = secondParameter % period
                if (normalizedParameter < 0) {
                    normalizedParameter += period
                }
                if (distance < bestDistance - 1e-10 || (Math.abs(distance - bestDistance) <= 1e-10 && normalizedParameter < bestParameter)) {
                    bestDistance = distance
                    bestParameter = normalizedParameter
                }
            }
        }
        return bestParameter
    }

    /**
     * Wraps a parameter into the positive natural period.
     *
     * @param {number} parameter Periodic parameter.
     * @param {number} period Period length.
     * @returns {number} Positive normalized parameter.
     * @private
     */
    static #normalizePositivePeriodicParameter(parameter, period) {
        let normalized = parameter % period
        if (normalized < 0) {
            normalized += period
        }
        return normalized
    }

    /**
     * Projects an increasing duplicated-seam rail into one continuous cylinder interval.
     *
     * @param {object} surface Analytic cylinder descriptor.
     * @param {number[][]} rail Increasing rail positions with a duplicate seam endpoint.
     * @param {number} period Periodic surface interval.
     * @returns {number[][]} Continuously unwrapped rail UVs.
     * @private
     */
    static #buildIncreasingPeriodicRailUvs(surface, rail, period) {
        const uvs = rail.map((point) => PeriodicSurfaceBands.#projectPeriodicRailPointToUv(surface, point))
        for (let index = 1; index < uvs.length; index += 1) {
            while (uvs[index][0] < uvs[index - 1][0] - 1e-9) {
                uvs[index][0] += period
            }
            if (index === uvs.length - 1) {
                while (uvs[index][0] <= uvs[index - 1][0] + 1e-9) {
                    uvs[index][0] += period
                }
            }
        }
        return uvs
    }

    /**
     * Rotates and orients a closed periodic rail into one increasing full-period row with a duplicate seam endpoint.
     *
     * @param {{position: number[], uv: number[]}[]} loop Closed rail samples without a duplicate endpoint.
     * @param {number} periodicAxis Periodic UV axis.
     * @param {number} anchorParameter Parameter used for the shared seam.
     * @param {number} period Surface period.
     * @returns {number[][]} Increasing rail positions including the duplicated seam endpoint.
     * @private
     */
    static #buildIncreasingSeamedPeriodicRail(loop, periodicAxis, anchorParameter, period) {
        let anchorIndex = 0
        let anchorDistance = Infinity
        for (let index = 0; index < loop.length; index += 1) {
            const distance = PeriodicSurfaceBands.#periodicParameterDistance(loop[index].uv[periodicAxis], anchorParameter, period)
            if (distance < anchorDistance) {
                anchorDistance = distance
                anchorIndex = index
            }
        }

        const forward = PeriodicSurfaceBands.#buildPeriodicRailCandidate(loop, periodicAxis, anchorIndex, 1, period)
        const reverse = PeriodicSurfaceBands.#buildPeriodicRailCandidate(loop, periodicAxis, anchorIndex, -1, period)
        const selected = forward.maximumStep <= reverse.maximumStep ? forward.samples : reverse.samples
        return [...selected.map((sample) => sample.position), selected[0].position]
    }

    /**
     * Builds one cyclic rail direction and measures its largest positive periodic step.
     *
     * @param {{position: number[], uv: number[]}[]} loop Closed rail samples.
     * @param {number} periodicAxis Periodic UV axis.
     * @param {number} anchorIndex Seam sample index.
     * @param {1|-1} direction Cyclic traversal direction.
     * @param {number} period Surface period.
     * @returns {{samples: {position: number[], uv: number[]}[], maximumStep: number}} Oriented rail candidate.
     * @private
     */
    static #buildPeriodicRailCandidate(loop, periodicAxis, anchorIndex, direction, period) {
        const samples = []
        let previousParameter = PeriodicSurfaceBands.#normalizePositivePeriodicParameter(Number(loop[anchorIndex].uv[periodicAxis]), period)
        let maximumStep = 0
        for (let offset = 0; offset < loop.length; offset += 1) {
            const index = (anchorIndex + direction * offset + loop.length * 2) % loop.length
            const sample = loop[index]
            let parameter = PeriodicSurfaceBands.#normalizePositivePeriodicParameter(Number(sample.uv[periodicAxis]), period)
            if (offset > 0) {
                while (parameter < previousParameter - 1e-12) {
                    parameter += period
                }
                maximumStep = Math.max(maximumStep, parameter - previousParameter)
            }
            const uv = sample.uv.slice()
            uv[periodicAxis] = parameter
            samples.push({ position: sample.position, uv })
            previousParameter = parameter
        }

        return { samples, maximumStep }
    }

    /**
     * Measures the shortest distance between two periodic parameters.
     *
     * @param {number} first First parameter.
     * @param {number} second Second parameter.
     * @param {number} period Period length.
     * @returns {number} Shortest periodic distance.
     * @private
     */
    static #periodicParameterDistance(first, second, period) {
        const delta = Math.abs(first - second) % period
        return Math.min(delta, period - delta)
    }

    /**
     * Projects one retained rail point back to its analytic surface coordinates.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} position Retained 3D point.
     * @returns {number[]} Surface UV coordinates.
     * @private
     */
    static #projectPeriodicRailPointToUv(surface, position) {
        const delta = [position[0] - surface.origin[0], position[1] - surface.origin[1], position[2] - surface.origin[2]]
        const x = delta[0] * surface.xAxis[0] + delta[1] * surface.xAxis[1] + delta[2] * surface.xAxis[2]
        const y = delta[0] * surface.yAxis[0] + delta[1] * surface.yAxis[1] + delta[2] * surface.yAxis[2]
        const v = delta[0] * surface.zAxis[0] + delta[1] * surface.zAxis[1] + delta[2] * surface.zAxis[2]
        return [Math.atan2(y, x), v]
    }

    /**
     * Reports whether a surface can use the generic periodic two-bound band sampler.
     *
     * @param {object|null} surface Surface descriptor.
     * @returns {boolean} Whether the surface is supported.
     * @private
     */
    static #isSupportedPeriodicBandSurface(surface) {
        return ['cone', 'cylinder', 'torus'].includes(surface?.type) && !surface.sourceSurfaceOfRevolution
    }

    /**
     * Samples and unwraps two-bound band loops on all potentially periodic axes.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @param {{linearDeflection?: number, angularDeflection?: number}} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[][]} Unwrapped loops.
     * @private
     */
    static #collectPeriodicBandLoops(face, surface, settings) {
        const periodicAxes = surface?.type === 'cone' || surface?.type === 'cylinder' ? [true, false] : [true, true]
        return (face?.bounds ?? [])
            .map((bound) => {
                const samples = RuledWireLoops.sampleLoop(bound, surface, settings)
                const uvs = PeriodicUv.unwrapCoordinates(samples, periodicAxes)
                return samples.map((sample, index) => ({
                    position: sample.position,
                    uv: uvs[index]
                }))
            })
            .filter((loop) => loop.length >= 3)
    }

    /**
     * Resolves which UV axis is the periodic rail direction.
     *
     * @param {{position: number[], uv: number[]}[][]} loops Unwrapped loops.
     * @param {number} period Period length.
     * @returns {number|null} Periodic axis index.
     * @private
     */
    static #resolvePeriodicBandAxis(loops, period) {
        const axisScores = [0, 1].map((axis) =>
            loops.reduce((score, loop) => {
                const values = loop.map((sample) => sample.uv[axis])
                return score + (LongLists.maximum(values) - LongLists.minimum(values) >= period * 0.75 ? 1 : 0)
            }, 0)
        )

        if (axisScores[0] === 0 && axisScores[1] === 0) {
            return null
        }

        return axisScores[1] > axisScores[0] ? 1 : 0
    }

    /**
     * Resolves min/max UV ranges for a loop.
     *
     * @param {{position: number[], uv: number[]}[]} loop Loop samples.
     * @returns {number[][]} Per-axis ranges.
     * @private
     */
    static #resolveLoopUvRanges(loop) {
        const uValues = loop.map((sample) => sample.uv[0])
        const vValues = loop.map((sample) => sample.uv[1])
        return [
            [LongLists.minimum(uValues), LongLists.maximum(uValues)],
            [LongLists.minimum(vValues), LongLists.maximum(vValues)]
        ]
    }

    /**
     * Resolves the non-periodic row range from repeated constant-row samples.
     *
     * @param {{position: number[], uv: number[]}[][]} loops Unwrapped loops.
     * @param {number} rowAxis Non-periodic row axis.
     * @returns {number[]|null} Row range or null.
     * @private
     */
    static #resolvePeriodicBandRowRange(loops, rowAxis) {
        const rowCounts = new Map()
        for (const loop of loops) {
            for (const sample of loop) {
                const key = PeriodicSurfaceBands.#roundedParameterKey(sample.uv[rowAxis])
                rowCounts.set(key, (rowCounts.get(key) ?? 0) + 1)
            }
        }

        const repeatedRows = [...rowCounts.entries()]
            .filter(([, count]) => count >= 3)
            .map(([key]) => Number(key))
            .sort((left, right) => left - right)
        if (repeatedRows.length >= 2) {
            return [repeatedRows[0], repeatedRows[repeatedRows.length - 1]]
        }

        const values = loops.flatMap((loop) => loop.map((sample) => sample.uv[rowAxis]))
        return values.length > 0 ? [LongLists.minimum(values), LongLists.maximum(values)] : null
    }

    /**
     * Resolves the segment budget along the full periodic rail.
     *
     * @param {{position: number[], uv: number[]}[][]} loops Unwrapped loops.
     * @param {number} periodicAxis Periodic axis.
     * @returns {number} Segment count.
     * @private
     */
    static #resolvePeriodicBandSegmentCount(loops, periodicAxis) {
        const fullLoopLengths = loops
            .filter((loop) => {
                const values = loop.map((sample) => sample.uv[periodicAxis])
                return LongLists.maximum(values) - LongLists.minimum(values) >= FULL_PERIOD * 0.75
            })
            .map((loop) => loop.length)
        return Math.max(12, Math.min(128, Math.max(LongLists.maximum(fullLoopLengths), 0)))
    }

    /**
     * Resolves the segment budget across the non-periodic row direction.
     *
     * @param {object} surface Surface descriptor.
     * @param {number[]} rowRange Row range.
     * @param {number[][][]} holeLoops Trim-cap hole loops.
     * @param {{linearDeflection?: number}} settings Meshing settings.
     * @param {number} fullRailLoopCount Number of loops spanning the periodic axis.
     * @returns {number} Segment count.
     * @private
     */
    static #resolvePeriodicBandRowSegmentCount(surface, rowRange, holeLoops, settings, fullRailLoopCount) {
        if ((surface?.type === 'cone' || surface?.type === 'cylinder') && fullRailLoopCount === 2) {
            return 1
        }

        if ((surface?.type === 'cone' || surface?.type === 'cylinder') && holeLoops.length > 0) {
            return 2
        }

        const rowSpan = Math.abs(rowRange[1] - rowRange[0])
        const rowStep = Math.max((Number(settings?.linearDeflection) || 1e-3) * 16, 1e-6)
        return Math.max(1, Math.min(160, Math.ceil(rowSpan / rowStep)))
    }

    /**
     * Appends a triangle if its centroid is outside all cap exclusions.
     *
     * @param {number[]} indices Mutable triangle index list.
     * @param {number[][]} uvs Grid UVs.
     * @param {object} config Periodic band configuration.
     * @param {number} first First index.
     * @param {number} second Second index.
     * @param {number} third Third index.
     * @private
     * @returns {void}
     */
    static #appendAcceptedPeriodicBandTriangle(indices, uvs, config, first, second, third) {
        const centroid = [(uvs[first][0] + uvs[second][0] + uvs[third][0]) / 3, (uvs[first][1] + uvs[second][1] + uvs[third][1]) / 3]
        if (config.holeLoops.some((loop) => PeriodicSurfaceBands.#pointInsidePeriodicBandPolygon(centroid, loop, config.periodicAxis, config.period))) {
            return
        }

        indices.push(first, second, third)
    }

    /**
     * Tests a UV point against periodic copies of one cap polygon.
     *
     * @param {number[]} point UV point.
     * @param {number[][]} polygon Cap polygon.
     * @param {number} periodicAxis Periodic axis.
     * @param {number} period Period length.
     * @returns {boolean} Whether the point is inside.
     * @private
     */
    static #pointInsidePeriodicBandPolygon(point, polygon, periodicAxis, period) {
        for (let periodOffset = -2; periodOffset <= 2; periodOffset += 1) {
            const shifted = point.slice()
            shifted[periodicAxis] += periodOffset * period
            if (PlanarGeometry.pointInsidePolygon(shifted, polygon)) {
                return true
            }
        }

        return false
    }

    /**
     * Computes signed UV polygon area.
     *
     * @param {number[][]} polygon Polygon UVs.
     * @returns {number} Signed area.
     * @private
     */
    static #signedUvPolygonArea(polygon) {
        let area = 0
        for (let index = 0, previousIndex = polygon.length - 1; index < polygon.length; previousIndex = index, index += 1) {
            area += polygon[previousIndex][0] * polygon[index][1] - polygon[index][0] * polygon[previousIndex][1]
        }
        return area * 0.5
    }

    /**
     * Rounds a parameter for row bucketing.
     *
     * @param {number} value Parameter value.
     * @returns {string} Rounded key.
     * @private
     */
    static #roundedParameterKey(value) {
        return (Number(value) || 0).toFixed(6)
    }
}

const FULL_PERIOD = Math.PI * 2
