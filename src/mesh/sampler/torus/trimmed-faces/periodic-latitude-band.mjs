import { TorusFacePcurveContext } from './pcurves/face-pcurve-context.mjs'
import { TorusSeamCurve } from './pcurves/seam-curve.mjs'
import { PeriodicCircleSeam } from '../../periodic/circular-periodic-seam-sampling.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircleSampleParameters } from '../../sampling/circular-sample-parameters.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { TorusRangeReplay } from './range-replay.mjs'
import { PeriodicReplacementRange } from '../../periodic/replacement-range.mjs'
import { PeriodicSeam } from '../../periodic/missing-seam.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { collectTriangulationNodes } from '../../triangulation/triangulation-commit.mjs'
import { buildToroidalLatitudeFrontier } from './latitude-frontier.mjs'
import { resolveToroidalCircleOwnerCuts } from './circle-owner-cuts.mjs'

/** Samples a full-period toroidal band bounded by constant-V rails. */
export class TorusLatitudeBand {
    /**
     * Reconstructs the missing seam between two closed latitude wires before meshing.
     * The original circle polygons, retained pcurves and one inserted 3D curve determine
     * the frontier; toroidal subdivision and constrained Delaunay determine its interior.
     * @param {object} face Original face with two closed latitude wires.
     * @param {object} surface Toroidal support.
     * @param {object} settings Owner meshing settings.
     * @returns {object} Sampled mesh, or empty geometry for a different trim structure.
     */
    static sample(face, surface, settings) {
        if (surface?.type !== 'torus' || face?.bounds?.length !== 2 || face.bounds.some((bound) => bound.edges.length !== 1)) {
            return PlanarGeometry.createEmptySample()
        }
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, settings)
        const chains = context?.wires.flatMap((wire) => wire.chains)
        if (!context?.missingSeam || !chains?.every(TorusLatitudeBand.#isFullLatitude)) {
            return PlanarGeometry.createEmptySample()
        }
        const { selection, rawEntries, shiftV, placedSeamRangeU, computedSurfaceBounds } = context.missingSeam
        const workingScale = context.workingUnitScale
        const seamU = placedSeamRangeU?.[0] ?? selection.seamU
        const ordered = chains.slice().sort((a, b) => TorusLatitudeBand.#latitude(a) - TorusLatitudeBand.#latitude(b))
        const [lowerChain, upperChain] = ordered
        const rawLower = rawEntries.find((entry) => entry.edge.id === lowerChain.edge.id)
        const rawUpper = rawEntries.find((entry) => entry.edge.id === upperChain.edge.id)
        const compositionSeamU = computedSurfaceBounds?.rangeU[0] ?? selection.seamU
        const first = TorusPcurveWire.intersectLatitudeAtSeam(rawLower, compositionSeamU)
        const splitLast = TorusPcurveWire.intersectLatitudeAtSeam(rawUpper, compositionSeamU)
        const firstIsUpper = chains[0] === upperChain
        const retainedSeam = TorusLatitudeBand.#retainOriginalSurfaceSeam(rawLower, rawUpper, compositionSeamU, first, splitLast, firstIsUpper)
        // Wire assignment to surface patches copies the edge before pcurve reassignment. Edge range copy computes
        // its default beta=1 endpoint as first + (last-first), preserving that rounding.
        const last = first + (splitLast - first)
        const seamCurve = TorusSeamCurve.buildMissingSeamCurve(
            surface,
            retainedSeam.origin[0],
            first,
            last,
            false,
            settings,
            retainedSeam.origin[1]
        )
        if (!seamCurve) {
            return PlanarGeometry.createEmptySample()
        }
        const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        let parameters = TangentialDeflection.resolveBsplineParameters(seamCurve, first, last, edgeSettings)
        const initialNodeCount = parameters.length
        const seamUs = placedSeamRangeU ?? [seamU, seamU + TAU]
        // Curve tessellation checks both pcurves against the support after sampling
        // the approximated 3D curve. Its frozen prefix count precedes either owner pass.
        for (const u of firstIsUpper ? seamUs : seamUs.toReversed()) {
            parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, seamCurve, surface, edgeSettings, {
                initialNodeCount,
                evaluation: {
                    /**
                     * Evaluates the retained seam's translated line pcurve.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                     */
                    evaluateUv(parameter) {
                        return [u, shiftV + parameter]
                    }
                }
            })
        }
        const lower = TorusLatitudeBand.#sampleLatitude(lowerChain, surface, settings, seamU, face.id)
        const upper = TorusLatitudeBand.#sampleLatitude(upperChain, surface, settings, seamU, face.id)
        if (lower.length < 2 || upper.length < 2 || parameters.length < 2) {
            return PlanarGeometry.createEmptySample()
        }
        /**
         * Builds one occurrence of the shared seam curve with its own UV identity.
         * @param {number} u U coordinate in the surface parameter space.
         * @param {unknown} low Low used by the operation.
         * @param {unknown} high High used by the operation.
         * @returns {unknown} Value produced by the current operation.
         */
        const seam = (u, low, high) => [
            { ...low, parameter: first, uv: [u, shiftV + first] },
            ...parameters.slice(1, -1).map((parameter) => ({
                parameter,
                uv: [u, shiftV + parameter],
                position: WorkingPoint.retain(
                    BsplineCurve.evaluatePoint(seamCurve, parameter),
                    BsplineCurve.evaluatePoint(seamCurve.workingUnitCurve ?? seamCurve, parameter),
                    workingScale
                )
            })),
            { ...high, parameter: last, uv: [u, shiftV + last] }
        ]
        const left = seam(seamU, lower[0], upper[0])
        const right = seam(placedSeamRangeU?.[1] ?? seamU + TAU, lower.at(-1), upper.at(-1))
        const { frontier, classifier, constraintEdges } = buildToroidalLatitudeFrontier(lower, upper, left, right, firstIsUpper)
        const polygon = classifier.map((sample) => sample.uv)
        // The range replay returns only nodes strictly inside `polygon`.
        const interior = TorusRangeReplay.resolveInteriorUvs(
            { parameterSamples: classifier },
            polygon,
            surface,
            settings,
            [],
            computedSurfaceBounds
        ).map((uv) => ({
            uv,
            // Meshing algorithm evaluates the transferred support before storing a node.
            // Evaluating source lengths and scaling afterwards changes the
            // double triangle edges used by indexed triangulation's float normals.
            position: WorkingPoint.retain(
                AnalyticGeometry.evaluateSurface(surface, uv).position,
                AnalyticGeometry.evaluateSurface(context.workingSurface, uv).position,
                workingScale
            )
        }))
        const geometryScale = TorusRangeReplay.buildRangeScale({ parameterSamples: classifier }, surface, settings, computedSurfaceBounds)
        const traceFace = String(globalThis.process?.env?.DEBUG_TORUS_REPLAY_FACE_ID ?? '')
        const traceReplay = traceFace === '*' || traceFace === String(face.id)
        let replay = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
            frontier.map((sample) => sample.uv),
            interior.map((sample) => sample.uv),
            {
                boundaryInsertionOrder: 'sum',
                interiorInsertionOrder: 'sum',
                constraintMode: 'replay',
                retainReplayState: traceReplay,
                constraintEdges,
                constraintBoundaryEdges: constraintEdges,
                collectReplayOutcomes: traceReplay,
                geometryScale
            }
        )
        if (traceReplay) {
            globalThis.__torusReplayDebugResult = {
                seamCurve,
                context,
                faceId: face.id,
                face,
                surface,
                settings,
                wire: { frontierLoop: frontier, classifierLoop: classifier, constraintEdges, boundaryConstraintEdges: constraintEdges },
                geometryScale,
                seedUvs: interior.map((sample) => sample.uv),
                frontier: StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
                    frontier.map((sample) => sample.uv),
                    [],
                    {
                        boundaryInsertionOrder: 'sum',
                        constraintMode: 'replay',
                        constraintEdges,
                        constraintBoundaryEdges: constraintEdges,
                        geometryScale
                    }
                ),
                triangulation: replay
            }
        }
        let samples = [...frontier, ...interior]
        if (globalThis.process?.env?.TRACE_CAD_TORUS_CONSTANT_V === '1') {
            console.error(
                'TRACE_TORUS_CONSTANT_V',
                JSON.stringify({
                    faceId: face.id,
                    seamU,
                    rawRange: [first, last],
                    shiftV,
                    retainedSeam,
                    seamCurve,
                    parameters,
                    geometryScale,
                    frontierUvs: frontier.map((sample) => sample.uv),
                    interiorUvs: interior.map((sample) => sample.uv)
                })
            )
        }
        // Preserve the registered frontier and bind interior nodes as triangles first reference them.
        const committed = collectTriangulationNodes(
            replay.indices,
            frontier.map((_, index) => index)
        )
        samples = committed.sourceIndices.map((index) => samples[index])
        replay = { ...replay, indices: committed.indices }
        const positions = samples.map((sample) => sample.position)
        const normals = samples.map((sample) => {
            const normal = AnalyticGeometry.evaluateSurface(surface, sample.uv).normal
            return face.sameSense ? normal : normal.map((value) => -value)
        })
        const indices = []
        for (let index = 0; index < replay.indices.length; index += 3) {
            // Triangle collection preserves node order, including triangles
            // whose physical trim points depart from the analytic support. Reference importer
            // reverses the whole face only; a local normal check changes winding.
            const [first, second, third] = replay.indices.slice(index, index + 3)
            indices.push(first, face.sameSense === false ? third : second, face.sameSense === false ? second : third)
        }
        return { positions, normals, indices, preserveWinding: true, retainedBoundaryVertexCount: frontier.length }
    }

    /**
     * Reports whether a transferred circle is a complete latitude, including either wire sense.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, `domain`, `curve`.
     * @returns {boolean} Whether the input meets the full latitude condition.
     */
    static #isFullLatitude(chain) {
        return (
            chain.curve?.type === 'circle' &&
            !chain.pcurve.controlPoints &&
            Math.abs(chain.pcurve.direction[1]) < 1e-9 &&
            Math.abs(chain.domain[1] - chain.domain[0] - TAU) < 1e-9
        )
    }

    /**
     * Returns a latitude representative for ordering two already healed rails.
     * @param {unknown[]} chain Ordered samples and parameter range for one edge occurrence.
     * @returns {number} Value.
     */
    static #latitude(chain) {
        return 0.5 * (chain[0].uv[1] + chain.at(-1).uv[1])
    }

    /**
     * Retains the shared circle polygon in increasing parameter order, including its closing endpoint.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `edge`, `domain`, `curve`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
     * @param {unknown} seamU Seam u used by the operation.
     * @param {unknown} faceId Face ID used by the operation.
     * @returns {unknown} Value produced by the current latitude.
     */
    static #sampleLatitude(chain, surface, settings, seamU, faceId) {
        const [first, last] = chain.domain
        const split = PeriodicCircleSeam.sampleMissingSeamEdge(chain.edge, chain.curve, settings)
        if (split?.computedSplitSampleChains) {
            // Shell assembly orders only the children present while this face is
            // healed. A later owner's topology replacement expands that stored
            // edge in child order, without restarting shell wire collection on this face.
            const currentOwner = settings.edgeOwnerSamplingInputs?.get(chain.edge.id)?.find((owner) => owner.faceId === faceId)
            const earlierCuts = PeriodicSeam.resolveEarlierOwnerCircleCuts(chain.edge, chain.curve, faceId, TAU, settings)
            const compositionCuts = [
                ...new Set([
                    ...earlierCuts,
                    ...(currentOwner ? resolveToroidalCircleOwnerCuts(currentOwner, chain.edge.id, chain.domain, settings) : [])
                ])
            ].sort((a, b) => a - b)
            // Topology replacement's physical children keep their normalized 3D curve ranges.
            // Wrapping those parameters into the unsplit parent's interval loses
            // Edge range copy/edge range alignment and moves part of the pcurve outside the patch.
            const pieces = split.computedSplitSampleChains.map((piece) => {
                let from = piece[0].parameter
                let to = piece.at(-1).parameter
                while (from < first - 1e-9) {
                    from += TAU
                    to += TAU
                }
                while (from > last - 1e-9) {
                    from -= TAU
                    to -= TAU
                }
                let copied = PeriodicReplacementRange.copyPeriodicPcurveRange({ type: 'line', ...chain.pcurve }, chain.domain, [from, to], TAU)
                if (earlierCuts.length) {
                    // These children were projected before missing seam repair and have
                    // already followed wire assignment to surface patches onto the trimmed patch. Reuse
                    // their stored coefficients: reprojecting and aligning by 2*pi
                    // discards the rectangular support's actual subtracted period.
                    const center = 0.5 * (piece[0].parameter + piece.at(-1).parameter)
                    const child = chain.replacementChains?.find(
                        (entry) => center >= entry.domain[0] - 1e-9 && center <= entry.domain[1] + 1e-9
                    )
                    if (child) {
                        copied = PeriodicReplacementRange.copyPeriodicPcurveRange(
                            { type: 'line', ...child.pcurve },
                            child.domain,
                            [piece[0].parameter, piece.at(-1).parameter],
                            TAU
                        )
                    }
                }
                const midpoint = TorusPcurveWire.evaluatePcurve(copied.pcurve, 0.5 * (copied.domain[0] + copied.domain[1]))
                const shift = TAU * Math.round((seamU + Math.PI - midpoint[0]) / TAU)
                const pcurve = { ...copied.pcurve, origin: [copied.pcurve.origin[0] + shift, copied.pcurve.origin[1]] }
                const samples = piece.map((sample) => ({ ...sample, uv: TorusPcurveWire.evaluatePcurve(pcurve, sample.parameter) }))
                const center = 0.5 * (from + to)
                samples.computedCompositionGroupIndex = compositionCuts.filter((cut) => cut < center).length
                return samples
            })
            const samples = pieces.flat().sort((a, b) => a.uv[0] - b.uv[0])
            samples.physicalPieces = pieces
            samples.compositionGroupCount = compositionCuts.length + 1
            // Only an existing replacement wire inherits its source occurrence's
            // container orientation. Current-owner cuts are ordered by shell wire collection.
            samples.sourceCurveReversed = earlierCuts.length > 0 && chain.edge.curveMatchesEdgeOrientation === false
            return samples
        }
        const samples = RuledEdgeSampling.sampleEdgePoints(chain.edge, surface, settings).map((position) => {
            let parameter = CircleSampleParameters.getRetainedParameter(position, chain.curve)
            while (parameter < first - 1e-9) {
                parameter += TAU
            }
            while (parameter > last + 1e-9) {
                parameter -= TAU
            }
            return { parameter, position, uv: TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter) }
        })
        // 2D edge sampling writes each stored 3D curve station once per pcurve.
        // A closed polygon can already carry its terminal parameter at the same XYZ as its
        // first vertex. Mesh repair must adjust that physical endpoint before node registration.
        if (!samples.some((sample) => sample.parameter === last)) {
            samples.push({ parameter: last, position: chain.edge.end, uv: TorusPcurveWire.evaluatePcurve(chain.pcurve, last) })
        }
        return samples.sort((a, b) => a.uv[0] - b.uv[0])
    }

    /**
     * Applies shell assembly's original-surface wire repair before pcurve reassignment.
     * Wire splitting along a line creates two independent seam lines. Wire assignment to surface patches offsets the
     * opposite line by period along U, repairs the composed wire, then moves the first
     * occurrence onto the trimmed face. Pcurve reassignment leaves its opposite on the
     * original support; 3D curve reconstruction visits that indexed representation first.
     * @param {unknown} lower Lower used by the operation.
     * @param {unknown} upper Upper used by the operation.
     * @param {unknown} seamU Seam u used by the operation.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {boolean} firstIsUpper Whether to first is upper.
     * @returns {unknown} Value produced by the current operation.
     */
    static #retainOriginalSurfaceSeam(lower, upper, seamU, first, last, firstIsUpper) {
        /**
         * Retains the original rail endpoints in the classifier's wire direction.
         * @param {object} entry Entry selected from the current index or cache with pcurve, `domain`.
         * @param {boolean} decreasing Whether to decreasing.
         * @returns {unknown} Value produced by the current operation.
         */
        const rail = (entry, decreasing) => {
            const samples = entry.domain.map((parameter) => ({ parameter, uv: TorusPcurveWire.evaluatePcurve(entry.pcurve, parameter) }))
            samples.sort((a, b) => (decreasing ? b.uv[0] - a.uv[0] : a.uv[0] - b.uv[0]))
            samples.pcurve = entry.pcurve
            return samples
        }
        /**
         * Creates one independent line representation inserted by wire splitting along a line.
         * @param {number} u U coordinate in the surface parameter space.
         * @param {boolean} reverse Whether to reverse.
         * @returns {{ parameter: unknown, uv: unknown[] }[]} Value.
         */
        const seam = (u, reverse) => {
            const pcurve = { origin: [u, 0], direction: [0, 1] }
            const samples = (reverse ? [last, first] : [first, last]).map((parameter) => ({
                parameter,
                uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter)
            }))
            samples.pcurve = pcurve
            return samples
        }
        const left = seam(seamU, true)
        const right = seam(seamU + TAU, false)
        const upperRail = rail(upper, true)
        const lowerRail = rail(lower, false)
        TorusPcurveWire.alignPeriodicPcurveWire(firstIsUpper ? [upperRail, left, lowerRail, right] : [lowerRail, right, upperRail, left])
        return (firstIsUpper ? right : left).pcurve
    }
}

const TAU = Math.PI * 2
