import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineEvaluationTrace } from '../../../brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { pcurveWireArea } from '../../../brep/topology/wires/wire-area.mjs'
import { resolveFaceWireOrientations, resolveFaceWireDisposition } from '../../../brep/topology/faces/face-wire-orientation.mjs'

/** Classifies B-spline face wires and resolves their orientation in the surface domain. */
export class BsplineWireOrientation {
    static #retainedOrientations = new WeakMap()

    /**
     * Classifies the boundary wires by their orientation relative to one another.
     *
     * This transfer-stage decision uses stored pcurves before later owners can change shared
     * edge ranges. It must precede mesh repair and must not use a final tessellation polygon.
     * @param {object[]} wires Prepared pcurve records with owner, boundIndex, edges and chains.
     * @param {{faceId: number, surface: object}|null} [privateOwner=null] Face of importer-owned chains produced in serial STEP transfer.
     * @returns {boolean[]|null} Independently writable occurrence reversals, or null for unsupported pcurve inputs.
     */
    static resolveMultiwireOrientations(wires, privateOwner = null) {
        const adaptors = wires.map((wire) => BsplineWireOrientation.#buildWireAdaptors(wire))
        if (adaptors.some((wire) => !wire)) {
            return null
        }
        if (
            !privateOwner ||
            !Number.isInteger(privateOwner.faceId) ||
            !StepMeshingScope.getUnobservedGeometryState(privateOwner.surface)
        ) {
            return resolveFaceWireOrientations(adaptors)
        }
        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        if (flags.curveCache || flags.isoCache) {
            return resolveFaceWireOrientations(adaptors)
        }
        const input = StepMeshingScope.capturePrivateStepGeometryInput(privateOwner.surface)
        const prior = BsplineWireOrientation.#retainedOrientations.get(input)?.get(privateOwner.faceId)
        if (prior) {
            // The wire count needs no comparison of its own: each wire starts with its edge count.
            // Compare the current values with the prior classification in capture order.
            // A complete match reuses it without materializing another snapshot.
            const matcher = new WireSnapshotMatcher(prior.snapshot)
            if (!BsplineWireOrientation.#captureWires(adaptors, matcher)) {
                return resolveFaceWireOrientations(adaptors)
            }
            if (matcher.matchesAll) {
                return prior.reversed.slice()
            }
        }
        const snapshot = BsplineWireOrientation.#captureWires(adaptors, [])
        if (!snapshot) {
            return resolveFaceWireOrientations(adaptors)
        }
        let faces = BsplineWireOrientation.#retainedOrientations.get(input)
        if (!faces) {
            faces = new Map()
            BsplineWireOrientation.#retainedOrientations.set(input, faces)
        }
        const reversed = resolveFaceWireOrientations(adaptors)
        faces.set(privateOwner.faceId, { snapshot, reversed })
        return reversed.slice()
    }

    /**
     * Captures every wire of a face in source order. The classification of several wires samples and
     * bounds the same pcurves over the same ranges as the signed area of a single one, and these adaptors
     * carry no vertex identities. It receives no surface periods here and therefore translates no wire, so no
     * further input can change its result.
     * @param {import('../../../brep/topology/wires/types.mjs').StoredWireAdaptor[][]} wires Forward-face adaptors of all wires.
     * @param {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher} snapshot Destination or matcher, see `#captureSingleWire`.
     * @returns {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher|null} The destination, or null for an unsupported representation.
     */
    static #captureWires(wires, snapshot) {
        for (let index = 0; index < wires.length; index += 1) {
            // The edge count separates this wire from the next one.
            snapshot.push(wires[index].length)
            if (!BsplineWireOrientation.#captureSingleWire(wires[index], snapshot)) {
                return null
            }
        }
        return snapshot
    }

    /**
     * Captures the oriented edge ranges, sampling budget and geometry used to calculate the signed wire area.
     * Topology repair and mesh repair can copy or alter pcurves between stages. A face ID locates its prior
     * classification, while the numerical values establish whether it still describes the same wire.
     * @param {import('../../../brep/topology/wires/types.mjs').StoredWireAdaptor[]} edges Forward-face adaptors in wire order.
     * @param {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher} snapshot Empty destination array, or a matcher
     * that compares the same ordered values with a prior snapshot instead of storing them.
     * @returns {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher|null} The destination after receiving every
     * ordered scalar input, or null for an unsupported representation.
     */
    static #captureSingleWire(edges, snapshot) {
        // Indexed traversal visits the same adaptors, terms and poles as array iteration
        // without allocating an iterator per vector.
        for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
            const edge = edges[edgeIndex]
            const curve = edge.curve
            snapshot.push(edge.curveType, edge.reversed, edge.range[0], edge.range[1])
            if (curve.type === 'line') {
                if (!BsplineWireOrientation.#appendNumbers(snapshot, curve.origin) || !BsplineWireOrientation.#appendNumbers(snapshot, curve.direction)) {
                    return null
                }
            } else {
                if (
                    !Number.isInteger(curve.degree) ||
                    !Array.isArray(curve.controlPoints) ||
                    (curve.periodic != null && typeof curve.periodic !== 'boolean') ||
                    (curve.parameterPeriodic != null && typeof curve.parameterPeriodic !== 'boolean')
                ) {
                    return null
                }
                snapshot.push(curve.degree, curve.periodic, curve.parameterPeriodic)
                if (
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.domain) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.periodicDomain) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.knots) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.multiplicities) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.knotVector) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.weights)
                ) {
                    return null
                }
                const controlPoints = curve.controlPoints
                snapshot.push(controlPoints.length)
                for (let pointIndex = 0; pointIndex < controlPoints.length; pointIndex += 1) {
                    if (!BsplineWireOrientation.#appendNumbers(snapshot, controlPoints[pointIndex])) {
                        return null
                    }
                }
            }
        }
        return snapshot
    }

    /**
     * Copies a length-prefixed vector into the ordered geometry snapshot, preserving signed zero and absent optional arrays.
     * @param {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher} snapshot Destination owned by this classification,
     * or its matcher.
     * @param {number[]|null|undefined} values Coefficients, knots, weights, domain, or one pole.
     * @returns {boolean} Whether the vector consists of finite numeric data or is absent.
     */
    static #appendNumbers(snapshot, values) {
        if (values === undefined || values === null) {
            snapshot.push(values)
            return true
        }
        if (!Array.isArray(values)) {
            return false
        }
        snapshot.push(values.length)
        for (let index = 0; index < values.length; index += 1) {
            const value = values[index]
            if (!Number.isFinite(value)) {
                return false
            }
            snapshot.push(value)
        }
        return true
    }

    /**
     * Applies relative orientation and outer/inner grouping after composition.
     * @param {object[]} wires Prepared pcurve records.
     * @returns {{reversed: boolean[], groups: number[][]}|null} Face disposition, when supported.
     */
    static resolveMultiwireDisposition(wires) {
        const adaptors = wires.map((wire) => BsplineWireOrientation.#buildWireAdaptors(wire))
        if (adaptors.some((wire) => !wire)) {
            return null
        }
        return resolveFaceWireDisposition(adaptors)
    }

    /**
     * Determines whether a wire forms an outer boundary from its signed area.
     * @param {object} wire Prepared stored-pcurve wire and its face orientation.
     * @param {boolean} [workingPcurves=false] Whether to classify retained working-unit curve geometry.
     * @returns {boolean|null} Whether the wire is outer, or null when its pcurves cannot be classified.
     */
    static isWireOuter(wire, workingPcurves = false) {
        const adaptors = BsplineWireOrientation.#buildWireAdaptors(wire, workingPcurves)
        return adaptors ? pcurveWireArea(adaptors) >= 0 : null
    }

    /**
     * Builds stored pcurve adaptors in the forward face's wire traversal.
     * @param {object} wire Wire with edge occurrences in traversal order with `chains`, `owner`, `boundIndex`.
     * @param {boolean} [workingPcurves=false] Whether to use retained working-unit pcurves.
     * @returns {import('../../../brep/topology/wires/types.mjs').StoredWireAdaptor[]|null} Wire adaptors, or null when unavailable.
     */
    static #buildWireAdaptors(wire, workingPcurves = false) {
        if (!wire.chains?.length) {
            return null
        }
        const result = []
        for (const chain of wire.chains) {
            const first = chain[0]
            const last = chain.at(-1)
            const curve = workingPcurves ? (first?.pcurve?.workingUnitPcurve ?? first?.pcurve) : first?.pcurve
            if (
                !curve ||
                !['line', 'bspline_curve'].includes(curve.type) ||
                !Number.isFinite(first.parameter) ||
                !Number.isFinite(last.parameter)
            ) {
                return null
            }
            const range = [Math.min(first.parameter, last.parameter), Math.max(first.parameter, last.parameter)]
            // Curve sampling constructs a 2D curve evaluator for
            // each edge. Its span cache belongs to that adaptor, not to the mutable pcurve.
            const cacheIdentity = {}
            result.push({
                curve,
                curveType: curve.type,
                range,
                reversed: first.parameter > last.parameter,
                /**
                 * Evaluates an independently owned UV for the face classifier's retained polygon.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} UV coordinates at the requested curve parameter.
                 */
                value2d: (parameter) => {
                    if (curve.type === 'bspline_curve') {
                        const uv = [0, 0]
                        BsplineCurve.writeAdaptorUv(curve, parameter, range, cacheIdentity, uv, 0)
                        return uv
                    }
                    return CurveGeometry.evaluatePoint(curve, parameter).slice(0, 2)
                },
                /**
                 * Writes the spline UV directly into the packed sample array.
                 * @param {number} parameter Parameter in the bounded curve's units.
                 * @param {Float64Array} out UV sequence owned by the wire area computation.
                 * @param {number} offset First output coordinate of this station.
                 * @returns {void}
                 */
                value2dInto: curve.type === 'bspline_curve'
                    ? (parameter, out, offset) => BsplineCurve.writeAdaptorUv(curve, parameter, range, cacheIdentity, out, offset)
                    : null
            })
        }
        const reverseWire = (wire.owner.faceSameSense !== false) !== (wire.owner.faceBoundSameSenses?.[wire.boundIndex] !== false)
        if (reverseWire) {
            result.reverse()
            for (const edge of result) {
                edge.reversed = !edge.reversed
            }
        }
        return result
    }
}

/** Compares ordered snapshot values with a prior single-wire classification without storing them. */
class WireSnapshotMatcher {
    #prior
    #index = 0
    #matches = true

    /**
     * Starts a comparison at the first value of the prior snapshot.
     * @param {(number|string|boolean|null|undefined)[]} prior Snapshot stored with the prior classification.
     */
    constructor(prior) {
        this.#prior = prior
    }

    /**
     * Whether every received value equals the prior snapshot under `Object.is` and both have the same length.
     * @returns {boolean} Whether the prior classification describes the same wire.
     */
    get matchesAll() {
        return this.#matches && this.#index === this.#prior.length
    }

    /**
     * Receives up to four consecutive snapshot values, mirroring `Array.prototype.push` at the capture call sites.
     * Signed zero and NaN follow `Object.is`, exactly as the stored-array comparison did.
     * @param {number|string|boolean|null|undefined} first First value.
     * @param {number|string|boolean|null|undefined} [second] Second value, when supplied.
     * @param {number|string|boolean|null|undefined} [third] Third value, when supplied.
     * @param {number|string|boolean|null|undefined} [fourth] Fourth value, when supplied.
     * @returns {void}
     */
    push(first, second, third, fourth) {
        const count = arguments.length
        if (count > 4) {
            throw new RangeError('WireSnapshotMatcher accepts at most four values per push')
        }
        if (this.#matches) {
            const prior = this.#prior
            const index = this.#index
            this.#matches =
                Object.is(prior[index], first) &&
                (count < 2 || Object.is(prior[index + 1], second)) &&
                (count < 3 || Object.is(prior[index + 2], third)) &&
                (count < 4 || Object.is(prior[index + 3], fourth))
        }
        this.#index += count
    }
}
