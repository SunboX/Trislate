import { cloneCurvePolygonPoint } from './curve-polygon-point.mjs'
import { PcurveWireOrder } from '../pcurves/wire-order.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'

/**
 * Utility methods for edge-local sample chains used by face boundary replay.
 */
export class EdgeSampleChainUtils {
    static #MIN_NORMAL_DOUBLE = 2.2250738585072014e-308

    /**
     * Applies wire ordering, including joining of separate pcurve loops.
     *
     * The mesher orders face edges from their oriented pcurve endpoint coordinates before the mesh model
     * healer joins tiny endpoint gaps. A closed wire may therefore be rotated or locally reversed
     * even when its source EDGE_LOOP is already continuous in 3D.
     *
     * @param {{position: number[], uv: number[], parameter?: number, pcurve?: object|null}[][]} rawEdgeSampleChains Source-order oriented pcurve chains.
     * @returns {{samples: {position: number[], uv: number[], parameter?: number, pcurve?: object|null}[], reversed: boolean, sourceIndex: number}[]} Cloned chains in wire order, or an empty array when no valid endpoint chains are supplied.
     */
    static orderConnectedWire(rawEdgeSampleChains) {
        return EdgeSampleChainUtils.orderWireIndices(rawEdgeSampleChains).map(({ sourceIndex, reversed }) => {
            const original = rawEdgeSampleChains[sourceIndex]
            const samples = (reversed ? original.slice().reverse() : original).map(EdgeSampleChainUtils.#cloneEdgeSample)
            return { samples, reversed, sourceIndex }
        })
    }

    /**
     * Returns wire ordering's occurrence indices and orientations from pcurve endpoint pairs.
     * An index-only consumer never needs the interior UVs, positions, or sample provenance.
     *
     * @param {{uv: number[]}[][]} rawEdgeSampleChains Source-order oriented pcurve chains.
     * @returns {{reversed: boolean, sourceIndex: number}[]} Occurrences in wire order.
     */
    static orderWireIndices(rawEdgeSampleChains) {
        if ((rawEdgeSampleChains?.length ?? 0) === 0 || rawEdgeSampleChains.some((samples) => (samples?.length ?? 0) < 2)) {
            return []
        }

        const begins = rawEdgeSampleChains.map((samples) => samples[0].uv)
        const ends = rawEdgeSampleChains.map((samples) => samples[samples.length - 1].uv)
        const orderedIndices = PcurveWireOrder.resolvePcurveWireOrder(begins, ends)

        return orderedIndices.map((signedIndex) => {
            const sourceIndex = Math.abs(signedIndex) - 1
            const reversed = signedIndex < 0
            return { reversed, sourceIndex }
        })
    }

    /**
     * Applies nearest endpoint connection for an ordered pcurve wire.
     *
     * The healer visits chains sequentially and copies neighboring endpoint UVs onto the
     * current pcurve. That visit order determines which projected endpoint owns each shared mesh
     * node, so averaging or independently reprojecting the endpoints changes the later Delaunay walk.
     *
     * @param {{samples: {position: number[], uv: number[], parameter?: number, pcurve?: object|null}[], reversed?: boolean, sourceIndex?: number}[]} orderedEdgeSampleChains Edge chains in traversal order.
     * @returns {{samples: {position: number[], uv: number[], parameter?: number, pcurve?: object|null}[], reversed?: boolean, sourceIndex?: number}[]} Healed cloned chains.
     */
    static healOrderedWire(orderedEdgeSampleChains) {
        const healedChains = (orderedEdgeSampleChains ?? []).map((chain) => ({
            ...chain,
            samples: (chain?.samples ?? []).map((sample) => EdgeSampleChainUtils.#cloneEdgeSample(sample))
        }))
        return EdgeSampleChainUtils.healOwnedEndpointCopies(healedChains)
    }

    /**
     * Connects the first and last UVs in each owned pcurve occurrence as mesh boundary repair does.
     * The caller owns the endpoint sample objects. All position arrays and interior samples are read-only.
     *
     * @param {{samples: {uv: number[]}[], topologyConnected?: boolean}[]} healedChains Independent occurrences in wire order.
     * @returns {typeof healedChains} The same occurrences with their endpoint UVs connected.
     */
    static healOwnedEndpointCopies(healedChains) {
        if (healedChains.length === 0 || healedChains.some((chain) => chain.samples.length < 2)) {
            return healedChains
        }

        for (let chainIndex = 0; chainIndex < healedChains.length; chainIndex += 1) {
            // Mesh repair only joins pcurves when the physical edge shares a
            // topological vertex with both neighbors in the stored wire order.
            if (healedChains[chainIndex].topologyConnected === false) {
                continue
            }
            const previousSamples = healedChains[(chainIndex + healedChains.length - 1) % healedChains.length].samples
            const currentSamples = healedChains[chainIndex].samples
            const nextSamples = healedChains[(chainIndex + 1) % healedChains.length].samples

            if (previousSamples === currentSamples) {
                currentSamples[0].uv = WorkingUv.clone(currentSamples[currentSamples.length - 1].uv)
                continue
            }

            const previousPair = EdgeSampleChainUtils.#selectClosestEndpointPair(previousSamples, currentSamples)
            if (previousSamples === nextSamples) {
                const otherPreviousEndpoint =
                    previousPair.firstEndpoint === previousSamples[0] ? previousSamples[previousSamples.length - 1] : previousSamples[0]
                const otherCurrentEndpoint =
                    previousPair.secondEndpoint === currentSamples[0] ? currentSamples[currentSamples.length - 1] : currentSamples[0]
                otherPreviousEndpoint.uv = WorkingUv.clone(otherCurrentEndpoint.uv)
                previousPair.firstEndpoint.uv = WorkingUv.clone(previousPair.secondEndpoint.uv)
                continue
            }

            const nextPair = EdgeSampleChainUtils.#selectClosestEndpointPair(nextSamples, currentSamples)
            if (previousPair.distance - nextPair.distance > EdgeSampleChainUtils.#MIN_NORMAL_DOUBLE) {
                EdgeSampleChainUtils.#adjustSamePoints(
                    nextPair.secondEndpoint,
                    nextPair.firstEndpoint,
                    previousPair.secondEndpoint,
                    previousPair.firstEndpoint,
                    currentSamples,
                    previousSamples
                )
            } else {
                EdgeSampleChainUtils.#adjustSamePoints(
                    previousPair.secondEndpoint,
                    previousPair.firstEndpoint,
                    nextPair.secondEndpoint,
                    nextPair.firstEndpoint,
                    currentSamples,
                    nextSamples
                )
            }
        }

        return healedChains
    }

    /**
     * Selects the closest pair among two endpoint pairs.
     *
     * @param {{uv: number[]}[]} firstSamples First pcurve samples.
     * @param {{uv: number[]}[]} secondSamples Second pcurve samples.
     * @returns {{firstEndpoint: {uv: number[]}, secondEndpoint: {uv: number[]}, distance: number}} Closest endpoints.
     * @private
     */
    static #selectClosestEndpointPair(firstSamples, secondSamples) {
        const firstEndpoint = firstSamples[0]
        const lastEndpoint = firstSamples[firstSamples.length - 1]
        const fromFirst = EdgeSampleChainUtils.#selectClosestEndpoint(firstEndpoint, secondSamples)
        const fromLast = EdgeSampleChainUtils.#selectClosestEndpoint(lastEndpoint, secondSamples)
        return fromFirst.distance - fromLast.distance < EdgeSampleChainUtils.#MIN_NORMAL_DOUBLE
            ? {
                  firstEndpoint,
                  secondEndpoint: fromFirst.endpoint,
                  distance: fromFirst.distance
              }
            : {
                  firstEndpoint: lastEndpoint,
                  secondEndpoint: fromLast.endpoint,
                  distance: fromLast.distance
              }
    }

    /**
     * Selects the closer endpoint of one sample chain.
     *
     * @param {{uv: number[]}} reference Reference endpoint.
     * @param {{uv: number[]}[]} samples Candidate sample chain.
     * @returns {{endpoint: {uv: number[]}, distance: number}} Closest endpoint and squared distance.
     * @private
     */
    static #selectClosestEndpoint(reference, samples) {
        const firstEndpoint = samples[0]
        const lastEndpoint = samples[samples.length - 1]
        const firstDistance = EdgeSampleChainUtils.#squareUvDistance(reference.uv, firstEndpoint.uv)
        const lastDistance = EdgeSampleChainUtils.#squareUvDistance(reference.uv, lastEndpoint.uv)
        return firstDistance < lastDistance
            ? { endpoint: firstEndpoint, distance: firstDistance }
            : { endpoint: lastEndpoint, distance: lastDistance }
    }

    /**
     * Copies neighboring pcurve endpoint ownership onto the current chain.
     *
     * @param {{uv: number[]}} majorFirst First current endpoint to update.
     * @param {{uv: number[]}} minorFirst Neighbor endpoint owning the first UV.
     * @param {{uv: number[]}} majorSecond Second current endpoint to update.
     * @param {{uv: number[]}} minorSecond Neighbor endpoint owning the second UV.
     * @param {{uv: number[]}[]} majorSamples Current pcurve samples.
     * @param {{uv: number[]}[]} minorSamples Neighbor pcurve samples used for conflict recovery.
     * @private
     * @returns {void}
     */
    static #adjustSamePoints(majorFirst, minorFirst, majorSecond, minorSecond, majorSamples, minorSamples) {
        let resolvedMajorSecond = majorSecond
        let resolvedMinorSecond = minorSecond
        if (resolvedMajorSecond === majorFirst) {
            resolvedMajorSecond = majorFirst === majorSamples[0] ? majorSamples[majorSamples.length - 1] : majorSamples[0]
            resolvedMinorSecond = EdgeSampleChainUtils.#selectClosestEndpoint(resolvedMajorSecond, minorSamples).endpoint
        }
        majorFirst.uv = WorkingUv.clone(minorFirst.uv)
        resolvedMajorSecond.uv = WorkingUv.clone(resolvedMinorSecond.uv)
    }

    /**
     * Clones one edge sample while preserving optional evaluation metadata.
     *
     * @param {{position: number[], uv: number[], parameter?: number, pcurve?: object|null}} sample Edge sample.
     * @returns {{position: number[], uv: number[], parameter?: number, pcurve?: object|null}} Cloned sample.
     * @private
     */
    static #cloneEdgeSample(sample) {
        return {
            ...sample,
            position: cloneCurvePolygonPoint(sample.position),
            uv: WorkingUv.clone(sample.uv)
        }
    }

    /**
     * Computes squared distance between two UV coordinates.
     *
     * @param {number[]} first First UV.
     * @param {number[]} second Second UV.
     * @returns {number} Squared distance.
     * @private
     */
    static #squareUvDistance(first, second) {
        const deltaU = first[0] - second[0]
        const deltaV = first[1] - second[1]
        return deltaU * deltaU + deltaV * deltaV
    }
}
