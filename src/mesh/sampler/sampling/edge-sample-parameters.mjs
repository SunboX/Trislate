import { MeshingScopeTable, StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { WorkingPoint, CoordinateSnapshot, WorkingUv } from '../geometry/working-point.mjs'
import { CircularCurveParameters } from '../../../brep/curves/curve-projection.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { BsplineSampleParameters } from '../bspline/sample-parameters.mjs'
import { PcurveWireOrder } from '../pcurves/wire-order.mjs'
import { BsplineSurface } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineIsoProjection } from '../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'

/** Retains transferred ellipse parameters on sampled points. */
export class EllipseSampleParameters {
    // Sample provenance has the same lifetime as the corresponding WorkingPoint record.
    static #ellipseSamples = new MeshingScopeTable()

    /**
     * Retains the original analytic ellipse parameter on an unchanged sampled point.
     * Edge discretization evaluates each stored pcurve at the 3D polygon's parameter;
     * recovering it from XYZ changes low bits even when that XYZ is bit-exact.
     * @param {number[]} point Sampled point.
     * @param {object} ellipse Source ellipse descriptor.
     * @param {number} parameter Original curve parameter.
     * @returns {number[]} Original sampled point.
     */
    static retainParameter(point, ellipse, parameter) {
        EllipseSampleParameters.#ellipseSamples.set(point, { ellipse, parameter, coordinates: point.slice() })
        return point
    }

    /**
     * Reads a retained parameter only for the unchanged point and ellipse frame.
     * @param {number[]} point Sampled point.
     * @param {object} ellipse Requested ellipse descriptor.
     * @returns {number|null} Exact retained parameter, or null when unavailable.
     */
    static getRetainedParameter(point, ellipse) {
        const sample = EllipseSampleParameters.#ellipseSamples.get(point)
        if (!sample || !CoordinateSnapshot.matches(point, sample.coordinates)) {
            return null
        }
        for (const key of ['majorRadius', 'minorRadius']) {
            if (sample.ellipse[key] !== ellipse?.[key]) {
                return null
            }
        }
        for (const key of ['origin', 'xAxis', 'yAxis', 'zAxis']) {
            if (!sample.ellipse[key]?.every((value, axis) => value === ellipse?.[key]?.[axis])) {
                return null
            }
        }
        return sample.parameter
    }

    /**
     * Preserves ellipse parameters when an immutable edge sample changes ownership.
     * @param {number[]} source Original sampled point.
     * @param {number[]} target Coordinate clone.
     * @param {boolean} [copyWorkingPoint=true] Whether to copy the shared XYZ registration along with the curve parameter.
     * @returns {number[]} Coordinate clone with valid provenance when unchanged.
     */
    static copyRetainedParameter(source, target, copyWorkingPoint = true) {
        const sample = EllipseSampleParameters.#ellipseSamples.get(source)
        if (sample && CoordinateSnapshot.matches(source, sample.coordinates)) {
            EllipseSampleParameters.retainParameter(target, sample.ellipse, sample.parameter)
        }
        return copyWorkingPoint ? WorkingPoint.copy(source, target) : target
    }
}

/** Records and recovers the parameters of circular edge samples. */
export class CircleSampleParameters {
    static #circularSamples = new MeshingScopeTable()
    /** Circle frame members whose components must match before a stored parameter is reused. */
    static #frameKeys = Object.freeze(['origin', 'xAxis', 'yAxis', 'zAxis'])

    /**
     * Retains a circular sample's source parameter alongside its immutable coordinate snapshot.
     *
     * @param {number[]} point Evaluated circular sample.
     * @param {object} circle Source circle descriptor.
     * @param {number} parameter Source curve parameter.
     * @returns {number[]} The original point.
     */
    static retainParameter(point, circle, parameter) {
        CircleSampleParameters.#circularSamples.set(point, { circle, parameter, coordinates: point.slice() })
        return point
    }

    /**
     * Stores the immutable numeric snapshot of a freshly evaluated circular point evaluation node.
     * A copied polygon node has the same retained source parameter while its own
     * topological vertex can subsequently acquire a different parameter.
     * @param {number[]} point Fresh circular point evaluation node.
     * @param {object} circle Supporting curve.
     * @param {number} parameter Source parameter.
     * @returns {number[]} Original sample.
     */
    static retainEvaluatedParameter(point, circle, parameter) {
        CircleSampleParameters.#circularSamples.set(point, {
            circle,
            parameter,
            coordinates: [point[0], point[1], point[2]],
            shareable: true
        })
        return point
    }

    /**
     * Copies unchanged circular provenance across an endpoint or override coordinate clone.
     * @param {number[]} source Sample with a retained circular parameter.
     * @param {number[]} target Independent sample or replacement topological vertex.
     * @param {boolean} [copyWorkingPoint=true] Whether to copy the shared XYZ registration along with the curve parameter.
     * @returns {number[]} Target with the parameter of the unchanged source sample.
     */
    static copyRetainedParameter(source, target, copyWorkingPoint = true) {
        const sample = CircleSampleParameters.#circularSamples.get(source)
        if (sample && CoordinateSnapshot.matches(source, sample.coordinates)) {
            if (sample.shareable && target.length === 3 && CircleSampleParameters.#sameComponents(sample.coordinates, target)) {
                CircleSampleParameters.#circularSamples.set(target, sample)
            } else {
                CircleSampleParameters.retainParameter(target, sample.circle, sample.parameter)
            }
        }
        return copyWorkingPoint ? WorkingPoint.copy(source, target) : target
    }

    /**
     * Reads a retained circular parameter when the point and source frame are unchanged.
     *
     * @param {number[]} point Circular sample point.
     * @param {object} circle Source circle descriptor.
     * @returns {number|null} Stored parameter, or null when the sample provenance differs.
     */
    static getRetainedParameter(point, circle) {
        const sample = CircleSampleParameters.#circularSamples.get(point)
        if (!sample || !CoordinateSnapshot.matches(point, sample.coordinates)) {
            return null
        }
        // A missing descriptor compares as undefined. Branching on it first keeps the radius and the
        // frame components plain numbers instead of joining each one with undefined.
        const hasCircle = circle !== null && circle !== undefined
        if (hasCircle ? sample.circle.radius !== circle.radius : sample.circle.radius !== undefined) {
            return null
        }
        // Each sampled curve station references the same circle. Within the
        // private transfer its frame cannot change, but a malformed frame (e.g. NaN)
        // must still pass the ordinary component check once before we trust identity.
        const state = sample.circle === circle && StepMeshingScope.getUnobservedGeometryState(circle)
        if (state?.validatedCircleFrame) {
            return sample.parameter
        }
        // Compare each frame vector component-wise in the original key and axis order
        // without allocating a key list or per-key comparison closures for every sample.
        // An indexed walk of the frozen key list also avoids an array iterator per call
        // in tiers without escape analysis.
        const frameKeys = CircleSampleParameters.#frameKeys
        for (let keyIndex = 0; keyIndex < frameKeys.length; keyIndex += 1) {
            const key = frameKeys[keyIndex]
            const stored = sample.circle[key]
            if (!stored) {
                return null
            }
            const current = hasCircle ? circle[key] : undefined
            if (current === null || current === undefined) {
                for (let axis = 0; axis < stored.length; axis += 1) {
                    if (stored[axis] !== undefined) {
                        return null
                    }
                }
            } else {
                for (let axis = 0; axis < stored.length; axis += 1) {
                    if (stored[axis] !== current[axis]) {
                        return null
                    }
                }
            }
        }
        if (state) {
            state.validatedCircleFrame = true
        }
        return sample.parameter
    }

    /**
     * Tests whether every present slot of a retained snapshot is the same value as the same slot of a point.
     * This is exactly `coordinates.every((value, axis) => Object.is(value, target[axis]))`: the length is read
     * once, missing snapshot slots are skipped, +0 and -0 differ and NaN matches NaN. Writing SameValue as
     * comparisons keeps the components unboxed, where a callback and Object.is() receive heap numbers.
     * @param {number[]} coordinates Retained coordinate snapshot of the source sample.
     * @param {number[]} target Candidate coordinate clone indexed like `coordinates`.
     * @returns {boolean} Whether the clone repeats the snapshot bit for bit.
     */
    static #sameComponents(coordinates, target) {
        const length = coordinates.length
        for (let axis = 0; axis < length; axis += 1) {
            if (!(axis in coordinates)) {
                continue
            }
            const stored = coordinates[axis]
            const other = target[axis]
            // Strictly equal values differ only as +0 and -0, whose reciprocals have opposite signs;
            // unequal values are the same value only when both are NaN.
            if (stored === other) {
                if (stored === 0 && 1 / stored !== 1 / other) {
                    return false
                }
            } else if (stored === stored || other === other) {
                return false
            }
        }
        return true
    }

    /**
     * Evaluates a stored circular parameter on the cylinder's linear pcurve.
     *
     * Cylindrical curve projection(circle) constructs U as the signed frame angle plus or minus
     * the curve parameter; V is the projected circle origin. Reprojecting sampled XYZ through
     * atan2 loses that exact parameter and can reverse Delaunay decisions for cocircular cells.
     *
     * @param {object} surface Cylinder descriptor.
     * @param {number[]} point Circular sample point.
     * @param {number[]} projectedUv Ordinary projection used when circular provenance is unavailable.
     * @param {object|null} [settings=null] Working-unit settings.
     * @returns {number[]} Source-derived UVs, or the ordinary projection when provenance is unavailable.
     */
    static projectRetainedCircularSampleToCylinder(surface, point, projectedUv, settings = null) {
        const sample = CircleSampleParameters.#circularSamples.get(point)
        if (surface?.type !== 'cylinder' || !sample || !CoordinateSnapshot.matches(point, sample.coordinates)) {
            return projectedUv
        }
        const circle = sample.circle
        const cross = [
            surface.zAxis[1] * circle.zAxis[2] - surface.zAxis[2] * circle.zAxis[1],
            surface.zAxis[2] * circle.zAxis[0] - surface.zAxis[0] * circle.zAxis[2],
            surface.zAxis[0] * circle.zAxis[1] - surface.zAxis[1] * circle.zAxis[0]
        ]
        if (cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2] > 1e-24) {
            return projectedUv
        }

        return CircleSampleParameters.projectCircularParameterToCylinder(surface, circle, sample.parameter, settings)
    }

    /**
     * Evaluates cylinder projection's linear pcurve for a circle parallel to the cylinder frame.
     *
     * @param {object} surface Cylinder descriptor.
     * @param {object} circle Circle descriptor.
     * @param {number} parameter Source circle parameter.
     * @param {object|null} [settings=null] Working-unit settings.
     * @returns {number[]} Linear pcurve coordinates.
     */
    static projectCircularParameterToCylinder(surface, circle, parameter, settings = null) {
        const orientation = Vector3.dot(surface.zAxis, circle.zAxis) > 0 ? 1 : -1
        const offset = CircularCurveParameters.directionAngleWithReference(surface.xAxis, circle.xAxis, surface.zAxis)
        const u = offset + orientation * parameter
        const scale = settings ? LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1) : 1
        // STEP transfers lengths before curve projection projects the circle origin. Subtracting source
        // coordinates first loses meaningful bits when close origins use inch or metre units.
        const v =
            Vector3.dot(
                circle.origin.map((value, axis) => value * scale - surface.origin[axis] * scale),
                surface.zAxis
            ) / scale
        return [u, v]
    }
}

/**
 * Clones the 3D polygon point shared by a face's pcurve and its curve parameter records.
 * Edge discretization stores the same working XYZ for all representations of this station.
 * @param {number[]} point Sample from a discretized edge in document coordinates.
 * @returns {number[]} Independent coordinates with the same transferred XYZ and curve parameters.
 */
export function cloneCurvePolygonPoint(point) {
    const copy = BsplineSampleParameters.copyRetainedParameter(point, point.slice())
    // The B-spline copier has already transferred XYZ, even if the point has no B-spline parameter.
    // Diagnostic vectors may expose getters, so retain their original per-representation reads.
    const copyWorkingPoint = !StepMeshingScope.hasUnobservedMeshingInput()
    CircleSampleParameters.copyRetainedParameter(point, copy, copyWorkingPoint)
    EllipseSampleParameters.copyRetainedParameter(point, copy, copyWorkingPoint)
    return copy
}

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
            let isNextFirst = previousPair.distance - nextPair.distance > EdgeSampleChainUtils.#MIN_NORMAL_DOUBLE
            if (previousPair.secondEndpoint === nextPair.secondEndpoint) {
                // Both neighbors lie at the same end. The neighbor that goes first can touch the other end as well, like the second half
                // of a circle. Then the closest pair is a tie that rounding decides, and only the other neighbor needs this end.
                const { secondEndpoint } = previousPair
                const oppositeEndpoint = secondEndpoint === currentSamples[0] ? currentSamples.at(-1) : currentSamples[0]
                const [firstGap, lastGap] = (isNextFirst ? [nextSamples, previousSamples] : [previousSamples, nextSamples]).map(
                    (samples) => EdgeSampleChainUtils.#selectClosestEndpoint(oppositeEndpoint, samples).distance
                )
                if (firstGap <= SQUARED_UV_COINCIDENCE_TOLERANCE && lastGap > SQUARED_UV_COINCIDENCE_TOLERANCE) {
                    isNextFirst = !isNextFirst
                }
            }
            if (isNextFirst) {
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

/**
 * Unclamped surface point evaluation options shared by every evaluation in this module. The surface
 * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
 * @type {Readonly<{clampUv: false}>}
 */
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

const UV_COINCIDENCE_TOLERANCE = 1e-9
const SQUARED_UV_COINCIDENCE_TOLERANCE = UV_COINCIDENCE_TOLERANCE ** 2

/**
 * Resolves endpoint parameters already lying on a non-degenerate surface boundary iso.
 *
 * isoparametric curve test checks the four bounded-surface
 * isocurves before its projection walk. Exact boundary endpoints are consumed in lower/upper
 * variable-parameter order, so a closed boundary can retain the two distinct seam parameters even
 * when both ends occupy the same 3D point. A collapsed boundary is not an iso-curve candidate.
 *
 * @param {object} surface Hosting B-spline surface descriptor.
 * @param {number[][]} endpointPoints Source-first and source-last 3D endpoint positions.
 * @param {number} [precision=1e-7] Geometric coincidenceTolerance tolerance.
 * @returns {(number[]|null)[]} Exact boundary UV for each endpoint, or `null` when it is not on a boundary iso.
 */
export function resolveProjectedAnalyticBoundaryIsoEndpoints(surface, endpointPoints, precision = 1e-7) {
    const result = [null, null]
    let pair = null
    let pairSquaredDistance = 4 * precision * precision
    const bestSquaredDistances = [4 * precision * precision, 4 * precision * precision]
    if (!Array.isArray(endpointPoints) || endpointPoints.length < 2) {
        return result
    }

    const squaredPrecision = precision * precision
    const boundarySpecs = [
        { fixedAxis: 0, fixedValue: surface?.uDomain?.[0] },
        { fixedAxis: 0, fixedValue: surface?.uDomain?.[1] },
        { fixedAxis: 1, fixedValue: surface?.vDomain?.[0] },
        { fixedAxis: 1, fixedValue: surface?.vDomain?.[1] }
    ]

    for (const boundary of boundarySpecs) {
        const variableDomain = boundary.fixedAxis === 0 ? surface?.vDomain : surface?.uDomain
        if (!Number.isFinite(boundary.fixedValue) || !Array.isArray(variableDomain) || !variableDomain.every(Number.isFinite)) {
            continue
        }

        const firstUv = boundary.fixedAxis === 0 ? [boundary.fixedValue, variableDomain[0]] : [variableDomain[0], boundary.fixedValue]
        const lastUv = boundary.fixedAxis === 0 ? [boundary.fixedValue, variableDomain[1]] : [variableDomain[1], boundary.fixedValue]
        const middleUv =
            boundary.fixedAxis === 0
                ? [boundary.fixedValue, 0.5 * (variableDomain[0] + variableDomain[1])]
                : [0.5 * (variableDomain[0] + variableDomain[1]), boundary.fixedValue]
        const firstPoint = BsplineSurface.evaluatePoint(surface, firstUv, UNCLAMPED_SURFACE_VALUE)
        const lastPoint = BsplineSurface.evaluatePoint(surface, lastUv, UNCLAMPED_SURFACE_VALUE)
        const middlePoint = BsplineSurface.evaluatePoint(surface, middleUv, UNCLAMPED_SURFACE_VALUE)
        if (
            Vector3.squareDistance(firstPoint, lastPoint) <= squaredPrecision &&
            Vector3.squareDistance(firstPoint, middlePoint) <= squaredPrecision
        ) {
            continue
        }

        const matches = [null, null]
        let firstExtremityConsumed = false
        let lastExtremityConsumed = false
        for (let endpointIndex = 0; endpointIndex < 2; endpointIndex += 1) {
            const endpoint = endpointPoints[endpointIndex]
            let squaredDistance = Vector3.squareDistance(endpoint, firstPoint)
            if (squaredDistance <= squaredPrecision && !firstExtremityConsumed) {
                matches[endpointIndex] = { parameter: variableDomain[0], squaredDistance }
                firstExtremityConsumed = true
                continue
            }

            squaredDistance = Vector3.squareDistance(endpoint, lastPoint)
            if (squaredDistance <= squaredPrecision && !lastExtremityConsumed) {
                matches[endpointIndex] = { parameter: variableDomain[1], squaredDistance }
                lastExtremityConsumed = true
                continue
            }

            const projected = BsplineIsoProjection.projectPointToIsoLine(surface, endpoint, boundary.fixedAxis, boundary.fixedValue, {
                precision,
                // Point-to-curve projection extends the adaptor by curve
                // resolution before solving, even for the bounded iso supplied
                // by the isoparametric test. Test the result against its natural
                // domain afterwards; changing the solve interval changes roots.
                extendBounds: true
            })
            const parameter = projected?.uv?.[1 - boundary.fixedAxis]
            if (
                projected?.distance <= squaredPrecision &&
                Number.isFinite(parameter) &&
                parameter >= variableDomain[0] &&
                parameter <= variableDomain[1]
            ) {
                matches[endpointIndex] = { parameter, squaredDistance: projected.distance }
            }
        }

        if (matches[0] && matches[1] && Math.abs(matches[0].parameter - matches[1].parameter) < UV_COINCIDENCE_TOLERANCE) {
            continue
        }

        if (matches.every(Boolean)) {
            const distance = matches[0].squaredDistance + matches[1].squaredDistance
            if (distance < pairSquaredDistance) {
                pairSquaredDistance = distance
                pair = matches.map((match) => boundary.fixedAxis === 0
                    ? [boundary.fixedValue, match.parameter]
                    : [match.parameter, boundary.fixedValue])
            }
        }

        for (let endpointIndex = 0; endpointIndex < 2; endpointIndex += 1) {
            const match = matches[endpointIndex]
            if (!match || !(match.squaredDistance < bestSquaredDistances[endpointIndex])) {
                continue
            }
            bestSquaredDistances[endpointIndex] = match.squaredDistance
            result[endpointIndex] =
                boundary.fixedAxis === 0 ? [boundary.fixedValue, match.parameter] : [match.parameter, boundary.fixedValue]
        }
    }

    return pair ?? result
}
/**
 * Applies the whole-boundary isoparametric projection before cubic pcurve interpolation.
 *
 * Isoparametric curve test first tests whether source and iso
 * parameters coincide. Otherwise seeded curve projection walks the one-dimensional
 * iso from the previous root; both paths retain the exact fixed boundary coordinate.
 *
 * @param {object} surface B-spline surface in working units.
 * @param {{parameter: number, point: number[]}[]} samples Source-parameter interpolation lattice.
 * @param {(number[]|null)[]|null} [boundaryEndpoints=null] Previously projected source endpoints from the same surface and sample lattice, if available.
 * @returns {{parameter: number, uv: number[]}[]|null} Accepted iso lattice.
 */
export function resolveAnalyticBoundaryIsoSamples(surface, samples, boundaryEndpoints = null) {
    if (samples.length < 2) {
        return null
    }
    const precision = 1e-7
    const endpoints = boundaryEndpoints ?? resolveProjectedAnalyticBoundaryIsoEndpoints(surface, [samples[0].point, samples.at(-1).point], precision)
    if (!endpoints.every(Array.isArray)) {
        return null
    }
    for (const fixedAxis of [0, 1]) {
        const fixedValue = endpoints[0][fixedAxis]
        const fixedDomain = fixedAxis === 0 ? surface.uDomain : surface.vDomain
        const variableDomain = fixedAxis === 0 ? surface.vDomain : surface.uDomain
        const variableAxis = 1 - fixedAxis
        if (endpoints[1][fixedAxis] !== fixedValue || !fixedDomain.includes(fixedValue)) {
            continue
        }
        const followsIso = endpoints[1][variableAxis] > endpoints[0][variableAxis]
        const sourceIsoParameters = samples.map((sample) => followsIso
            ? sample.parameter
            : variableDomain[0] + variableDomain[1] - sample.parameter)
        const alignedCurveParameters = endpoints.every((uv) => variableDomain.includes(uv[variableAxis])) &&
            samples.slice(1, -1).every((sample, index) => {
                const parameter = sourceIsoParameters[index + 1]
                const uv = fixedAxis === 0 ? [fixedValue, parameter] : [parameter, fixedValue]
                return Vector3.squareDistance(sample.point, BsplineSurface.evaluatePoint(surface, uv, UNCLAMPED_SURFACE_VALUE)) <= precision * precision
            })
        const projected = [{ parameter: samples[0].parameter, uv: endpoints[0] }]
        let previousParameter = endpoints[0][variableAxis]
        for (let index = 1; index < samples.length - 1; index += 1) {
            const sample = samples[index]
            const isoParameter = sourceIsoParameters[index]
            const projection = alignedCurveParameters
                ? { uv: fixedAxis === 0 ? [fixedValue, isoParameter] : [isoParameter, fixedValue], distance: 0 }
                : BsplineIsoProjection.projectPointToIsoLine(surface, sample.point, fixedAxis, fixedValue, {
                      precision,
                      extendBounds: false,
                      seedVariable: previousParameter
                  })
            const parameter = projection.uv[variableAxis]
            if (projection.distance > precision * precision || parameter < variableDomain[0] || parameter > variableDomain[1]) {
                break
            }
            projected.push({ parameter: sample.parameter, uv: projection.uv })
            previousParameter = parameter
        }
        if (projected.length === samples.length - 1) {
            projected.push({ parameter: samples.at(-1).parameter, uv: endpoints[1] })
            return projected
        }
    }
    return null
}
