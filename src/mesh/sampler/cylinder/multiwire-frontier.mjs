import { CylinderClassifierFace } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { AnalyticWireReplay } from '../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { BoundaryConstraintEdges } from '../bspline/polygons/boundary-constraint-edges.mjs'
import { ValidatedCylinderFace } from './validated-face.mjs'
import { WorkingUv } from '../geometry/working-point.mjs'
import { PeriodicSeam } from '../periodic/missing-seam.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { DelaunayTriangles } from '../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../bspline/polygons/sample.mjs'
import { collectFaceSeamIdentities, collectCoincidentSeamLinks } from '../periodic/seam-cuts.mjs'
import { resolveFaceWireOrientations } from '../../../brep/topology/faces/face-bounds.mjs'
import { createOrderedCylinderNodeRegistry } from './boundary-pcurves.mjs'
import { orientFrontierMaterialToLeft, resolveFrontierDirections } from '../triangulation/frontier.mjs'
import { pcurveWireArea } from '../../../brep/topology/wires/wire-vertices.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolveWireFaceDeflectionSettings } from '../sampling/edge-settings.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'

/**
 * Applies one or more contractible cylinder wires through the frontier registry.
 * Shape traversal puts the repaired outer wire first; mesh generation then allocates
 * every wire's physical curve nodes and material-directed links before Delaun.
 * @param {object} face Cylinder face with contractible wires.
 * @param {object} surface Transferred cylindrical support.
 * @param {object} settings Shared edge and working-unit settings.
 * @returns {object|null} Complete mesh, or unsupported/noncontractible wires.
 */
export function sampleCylinderMultiwireFrontier(face, surface, settings) {
    if (surface?.type !== 'cylinder' || face.bounds.length < 1) {
        return null
    }
    // Topology repair joins period-open wires before shape traversal measures the face.
    // A separate latitude has zero axial extent and cannot initialize its own
    // Cylinder domain subdivision; it belongs to the composed missing-seam path.
    if (
        Number.isFinite(
            PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, Math.PI * 2, { ...settings, includeSingleClosedRail: true })
        )
    ) {
        return null
    }
    const seamIdentities = face.bounds.length > 1 ? collectFaceSeamIdentities(face) : null
    // A single wire already contributes every classifier point to this discrete face.
    // Node insertion adjusts its range once, before mesh generation registers the boundary.
    let singleWireScale
    /**
     * Supplies the wire replay with the face registry when its full classifier is available.
     * @param {number[][]} uvs Classifier points in source surface parameters.
     * @param {object[]} edges Curve occurrences determining the physical face deflection.
     * @returns {{register(uv: number[]): number}} Ordered registry for this replay.
     */
    function createFaceRegistry(uvs, edges) {
        if (face.bounds.length > 1) {
            return createWireSampleRegistry(settings.lengthUnitScale ?? 1)
        }
        const faceSettings = resolveWireFaceDeflectionSettings([edges], settings)
        singleWireScale = CylinderClassifierFace.buildCylinderRangeScale(
            uvs,
            surface,
            faceSettings,
            face.composedCylinderSurfaceBounds
        )
        return createOrderedCylinderNodeRegistry(surface, uvs, faceSettings, singleWireScale)
    }
    let wires = face.bounds.map((bound) => describeCylinderWire(face, bound, surface, settings, seamIdentities, createFaceRegistry))
    if (wires.some((wire) => !wire)) {
        return null
    }
    // Wire orientation correction also repairs a single outer wire. Omitting
    // that step changes shape traversal's cyclic start and all later link identities.
    const reversals = face.wireOrientationHealed
        ? wires.map(() => false)
        : resolveFaceWireOrientations(wires.map((wire) => wire.adaptors))
    for (let index = 0; index < wires.length; index += 1) {
        if (!reversals[index]) {
            continue
        }
        const bound = wires[index].bound
        wires[index] = describeCylinderWire(
            face,
            { ...bound, sameSense: bound.sameSense === false },
            surface,
            settings,
            seamIdentities,
            createFaceRegistry
        )
        if (!wires[index]) {
            return null
        }
    }
    // Outer wire selection returns the first nonnegative signed wire area wire,
    // falling back to the last. STEP bound labels do not select the outer wire.
    const outer = wires.findIndex((wire, index) => index === wires.length - 1 || cylinderWireArea(wire.adaptors) >= 0)
    if (outer > 0) {
        wires.unshift(...wires.splice(outer, 1))
    }
    if (wires[0].replay.frontierLoop.length < 3) {
        return null
    }
    let geometryScale = singleWireScale
    let registry
    if (!geometryScale) {
        const classifierUvs = wires.flatMap((wire) => wire.replay.classifierLoop.map((sample) => sample.uv))
        const faceSettings = resolveWireFaceDeflectionSettings(
            wires.map((wire) => wire.replay.deflectionEdges),
            settings
        )
        geometryScale = CylinderClassifierFace.buildCylinderRangeScale(
            classifierUvs,
            surface,
            faceSettings,
            face.composedCylinderSurfaceBounds
        )
        registry = createOrderedCylinderNodeRegistry(surface, classifierUvs, faceSettings, geometryScale)
    }
    // The complete wire already stores the face registry's indices in physical allocation order.
    const boundary = singleWireScale ? wires[0].replay.frontierLoop.slice() : []
    const constraints = []
    const fixedByWire = wires.some((wire) => wire.replay.seamPcurves)
        ? collectCoincidentSeamLinks(
              wires.map((wire) => wire.replay),
              settings.lengthUnitScale ?? 1
          )
        : null
    const registered = wires.length > 1 ? new Set() : null
    const fixedLinks = new Set()
    for (let index = 0; index < wires.length; index += 1) {
        const wire = wires[index].replay
        if (wire.frontierLoop.length >= 3) {
            orientFrontierMaterialToLeft(wire.frontierLoop, wire.boundaryConstraintEdges, index === 0)
        }
        const nodeIndexes =
            registry &&
            wire.frontierLoop.map((sample) => {
                const nodeIndex = registry.register(sample.uv)
                if (nodeIndex === boundary.length) {
                    boundary.push(sample)
                }
                return nodeIndex
            })
        const directions = resolveFrontierDirections(wire.constraintEdges, wire.boundaryConstraintEdges)
        const fixedWire = fixedByWire?.get(wire)
        // Link insertion applies the pcurve orientation while preserving curve
        // allocation order. An independent classifier walk changes IDs.
        for (let linkIndex = 0; linkIndex < wire.constraintEdges.length; linkIndex += 1) {
            const edge = wire.constraintEdges[linkIndex]
            const fixed = fixedWire?.has(BoundaryConstraintEdges.edgeKey(edge[0], edge[1]))
            const directed = fixed ? edge : directions[linkIndex]
            if (!directed) {
                return null
            }
            const link = nodeIndexes ? directed.map((nodeIndex) => nodeIndexes[nodeIndex]) : directed.slice()
            if (link[0] === link[1]) {
                continue
            }
            if (registered || fixed) {
                const linkKey = BoundaryConstraintEdges.edgeKey(...link)
                // Mesh initialization promotes an existing link visited by an inner
                // wire to Fixed. Coarse edge polygons can retrace one another even on distinct pcurves.
                const repeated = registered?.has(linkKey)
                if (fixed || (index > 0 && repeated)) {
                    fixedLinks.add(linkKey)
                }
                if (repeated) {
                    continue
                }
                registered?.add(linkKey)
            }
            constraints.push(link)
        }
    }
    const frontierConstraints = fixedLinks.size
        ? constraints.filter((link) => !fixedLinks.has(BoundaryConstraintEdges.edgeKey(...link)))
        : constraints
    const traceFace = globalThis.process?.env?.TRACE_CAD_CYLINDER_MULTIWIRE
    const trace = Boolean(traceFace && (traceFace === '*' || traceFace === String(face.id)))
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
        boundary.map((sample) => sample.uv),
        [],
        {
            constraintMode: 'replay',
            retainReplayState: trace,
            boundaryInsertionOrder: 'sum',
            constraintEdges: constraints,
            constraintBoundaryEdges: frontierConstraints,
            geometryScale,
            applyReplayFrontierAdjust: true,
            preserveReplayTriangleOrder: true
        }
    )
    const result = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, boundary, triangulation, null, {
        triangleOrientation: 'parametric-winding',
        indexedOutput: settings.indexedOutput
    })
    if (trace) {
        globalThis.__cylinderMultiwireDebugResult = {
            face,
            surface,
            settings,
            wires,
            boundary,
            constraints,
            geometryScale,
            triangulation
        }
    }
    return { ...result, retainedBoundaryVertexCount: boundary.length }
}

/**
 * Builds stored-pcurve adaptors before repairing and allocating a wire.
 * @param {object} face Transferred cylinder face.
 * @param {object} bound Oriented face wire.
 * @param {object} surface Cylindrical support.
 * @param {object} settings Shape and edge deflection settings.
 * @param {Set<unknown>|null} seamIdentities Physical edges represented on multiple wires.
 * @param {function(number[][], object[]): {register(uv: number[]): number}} createFaceRegistry Builds the wire's local or face-wide registry.
 * @returns {object|null} Retained wire representation, or an unsupported trim.
 */
function describeCylinderWire(face, bound, surface, settings, seamIdentities, createFaceRegistry) {
    let chains = null
    const replay = AnalyticWireReplay.buildWireReplay(bound, surface, settings, face.sameSense, {
        physicalCylinderPcurves: ValidatedCylinderFace.readValidatedWire(face, surface, settings, bound),
        collectDeflectionEdges: true,
        createCylinderNodeRegistry: createFaceRegistry,
        collectSeamPcurves: true,
        sharedSeamIdentities: seamIdentities,
        /**
         * Retains the shifted stored curves before mesh repair joins endpoints.
         * @param {object} state Working state shared by this operation with `shiftedEdgeSampleChains`.
         * @returns {void} Updates the supplied state.
         */
        onPcurveReplay(state) {
            chains = state.shiftedEdgeSampleChains
        }
    })
    if (!replay || !chains) {
        return null
    }
    // Missing-seam rails are handled by shell assembly's separate path.
    // A contractible wire closes in UV before joining any other face wire.
    const winding = chains.reduce((sum, chain) => sum + chain.at(-1).uv[0] - chain[0].uv[0], 0)
    if (Math.abs(winding) > Math.PI) {
        return null
    }
    // AnalyticWireReplay has already walked the oriented links for its classifier.
    // An open or disconnected frontier yields no classifier boundary.
    if (replay.classifierBoundaryUvs.length !== replay.frontierLoop.length) {
        return null
    }
    const reverseWire = (face.sameSense !== false) !== (bound.sameSense !== false)
    const workingScale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const adaptors = chains.map((samples) => {
        const pcurve = samples[0]?.pcurve
        const first = samples[0]?.parameter
        const last = samples.at(-1)?.parameter
        if (!['line', 'bspline_curve'].includes(pcurve?.type) || !Number.isFinite(first) || !Number.isFinite(last)) {
            return null
        }
        /**
         * Evaluates the stored pcurve in the face's working units.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} UV coordinates at the requested curve parameter.
         */
        const value2d = (parameter) => {
            const uv = [0, 0]
            if (writeWorkingSplineUv(pcurve, parameter, workingScale, uv, 0)) {
                return uv
            }
            const evaluated = ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
            return WorkingUv.read(evaluated, [1, workingScale]) ?? [evaluated[0], evaluated[1] * workingScale]
        }
        /**
         * Writes the 2D point into the packed sample sequence.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {Float64Array} out UV sequence owned by the wire area computation.
         * @param {number} offset First output coordinate of this station.
         * @returns {void}
         */
        const value2dInto = (parameter, out, offset) => {
            if (!writeWorkingSplineUv(pcurve, parameter, workingScale, out, offset)) {
                const uv = value2d(parameter)
                out[offset] = uv[0]
                out[offset + 1] = uv[1]
            }
        }
        return {
            curve: pcurve.workingUnitPcurve ?? pcurve,
            curveType: pcurve.type,
            range: [Math.min(first, last), Math.max(first, last)],
            reversed: first > last !== reverseWire,
            value2d,
            value2dInto
        }
    })
    if (adaptors.some((adaptor) => !adaptor)) {
        return null
    }
    if (reverseWire) {
        adaptors.reverse()
    }
    return { bound, replay, adaptors }
}

/**
 * Writes a stored spline pcurve's UV in the face's working units without intermediate UV records.
 *
 * Equivalent to ProjectedPcurveEvaluation.evaluateUv followed by WorkingUv.read(uv, [1, workingScale])
 * and its document-unit fallback. evaluateUv evaluates the 2D curve evaluator through
 * BsplineCurve.evaluateAdaptorPoint over the curve's own domain; writeAdaptorUv is that same evaluator
 * writing its two coordinates. A working curve's retained provenance is returned exactly when read()
 * would accept it: both document coordinates are not NaN and the retained scale equals [1, workingScale]
 * (signed zero included). Otherwise the result is the document UV with V multiplied by workingScale.
 * @param {object} pcurve Stored pcurve of one cylinder wire occurrence.
 * @param {number} parameter Curve parameter in the pcurve's units.
 * @param {number} workingScale Working length units per source unit along the cylinder axis.
 * @param {number[]|Float64Array} out Destination for the two working coordinates.
 * @param {number} offset Index of the first coordinate to write.
 * @returns {boolean} False, with `out` unchanged, for lines, curves carrying a parameter scale or curves without an explicit domain.
 * @internal
 */
export function writeWorkingSplineUv(pcurve, parameter, workingScale, out, offset) {
    // evaluateUv multiplies the parameter by any present scale (even 0 or NaN) and rebases scaled curves.
    if (pcurve.type !== 'bspline_curve' || pcurve.parameterUnitScale != null) {
        return false
    }
    if (!(pcurve.workingUnitPcurve && pcurve.parameterScaleFactor)) {
        if (!Array.isArray(pcurve.domain)) {
            return false
        }
        BsplineCurve.writeAdaptorUv(pcurve, parameter, pcurve.domain, null, out, offset)
        out[offset + 1] = out[offset + 1] * workingScale
        return true
    }
    const working = pcurve.workingUnitPcurve
    if (!Array.isArray(working.domain)) {
        return false
    }
    BsplineCurve.writeAdaptorUv(working, parameter, working.domain, null, out, offset)
    const scaleU = pcurve.parameterScaleFactor[0]
    const scaleV = pcurve.parameterScaleFactor[1]
    const u = out[offset] / scaleU
    const v = out[offset + 1] / scaleV
    // WorkingUv.read compares the stored document pair with itself (rejecting NaN) and the requested scale.
    const retained =
        u === u && v === v && scaleU === 1 && workingScale === scaleV && (workingScale !== 0 || Object.is(workingScale, scaleV))
    if (!retained) {
        out[offset] = u
        out[offset + 1] = v * workingScale
    }
    return true
}

/**
 * Indexes the exact working UVs within a wire before the complete face range is available.
 * Mesh node insertion sizes its mesh vertex index from all classifier wires. An inner wire with
 * constant sampled U or V can still contribute fixed links within that two-dimensional face.
 * @param {number} scale Working length units per source length unit along cylinder V.
 * @returns {{register(uv: number[]): number}} Wire-local IDs in first-visit order.
 */
function createWireSampleRegistry(scale) {
    const ids = new Map()
    return {
        /**
         * Retains UVs distinct until the shared face mesh vertex index applies its tolerance.
         * @param {number[]} uv Source UV pair, optionally carrying working coordinates.
         * @returns {number} First local ID of these exact working coordinates.
         */
        register(uv) {
            const working = WorkingUv.read(uv, [1, scale])
            const key = working ? `${working[0]},${working[1]}` : `${uv[0]},${uv[1] * scale}`
            let index = ids.get(key)
            if (index === undefined) {
                index = ids.size
                ids.set(key, index)
            }
            return index
        }
    }
}

/**
 * Computes the stored-curve area after face-relative wire repair.
 * The adaptors are in forward-face traversal order. Each carries the
 * curve, range and orientation needed to compute the signed area. The packed evaluator writes the
 * same working coordinates as value2d.
 * @param {import('../../../brep/topology/wires/types.mjs').WirePcurveAdaptor[]} adaptors Repaired wire adaptors.
 * @returns {number} Signed area, including the closing segment.
 */
function cylinderWireArea(adaptors) {
    return pcurveWireArea(adaptors)
}

/**
 * Applies an ordinary single-wire cylinder through its stored pcurves.
 *
 * Composite circle/spline trims use the same physical edge allocation, endpoint
 * healing, range splitter and constrained Watson mesh as other cylinders. Neither
 * the curve-type counts nor reconstructed rail rows determine connectivity.
 * @param {object} face Transferred single-wire face.
 * @param {object} surface Cylinder descriptor.
 * @param {object} settings Shared-edge/working-unit settings.
 * @returns {object} Complete frontier mesh, or an empty sample when unsupported.
 */
export function sampleCylinderFaceFrontier(face, surface, settings) {
    const multiwire = sampleCylinderMultiwireFrontier(face, surface, settings)
    if (multiwire) {
        return { ...multiwire, replayComplete: true }
    }
    const edges = face.bounds?.[0]?.edges ?? []
    if (
        surface?.type !== 'cylinder' ||
        face.bounds?.length !== 1 ||
        !edges.every((edge) => ['LINE', 'CIRCLE', 'ELLIPSE', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType))
    ) {
        return PlanarGeometry.createEmptySample()
    }
    const wire = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense, {
        collectDeflectionEdges: true,
        collectSeamPcurves: true
    })
    if (!wire || wire.frontierLoop.length < 3) {
        return PlanarGeometry.createEmptySample()
    }
    // Mesh initialization allocates links in increasing curve-parameter
    // order, applying the pcurve occurrence orientation during link insertion. The
    // classifier walk must not replace either that node order or that link history.
    const fixed = wire.seamPcurves ? collectCoincidentSeamLinks([wire], settings.lengthUnitScale ?? 1).get(wire) : null
    const boundary = fixed ? wire.boundaryConstraintEdges.filter((edge) => !fixed.has(BoundaryConstraintEdges.edgeKey(...edge))) : wire.boundaryConstraintEdges
    const directions = new Map(boundary.map((edge) => [BoundaryConstraintEdges.edgeKey(...edge), edge]))
    const constraintEdges = wire.constraintEdges.map((edge) => (fixed?.has(BoundaryConstraintEdges.edgeKey(...edge)) ? edge : directions.get(BoundaryConstraintEdges.edgeKey(...edge))))
    if (constraintEdges.some((edge) => !edge)) {
        return PlanarGeometry.createEmptySample()
    }
    const faceSettings = resolveWireFaceDeflectionSettings([wire.deflectionEdges], settings)
    const sample = CylinderClassifierFace.sampleConstrainedCylinderClassifierFace(face, surface, wire.frontierLoop, faceSettings, {
        boundaryConstraintEdges: boundary,
        constraintEdges,
        edgePolygons: wire.edgePolygons,
        preserveClassifierUvs: true
    })
    // Mesh generation binds every registered frontier node before collecting live
    // triangles. Nearly collapsed cells can leave genuine boundary nodes unused.
    return { ...sample, retainedBoundaryVertexCount: wire.frontierLoop.length, replayComplete: true }
}
