import { TorusFacePcurveContext } from './face-pcurve-context.mjs'
import { AnalyticWireReplay } from '../../../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { TorusPcurveWire } from './periodic-pcurve-wire.mjs'
import { TorusRangeReplay, buildToroidalPolygonSample } from '../periodic-latitude-band.mjs'
import { PlanarGeometry } from '../../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../../../bspline/polygons/sample.mjs'
import { resolveToroidalNaturalBoundary, buildToroidalNaturalWire, TorusMultiwireFrontier } from '../natural-boundary.mjs'

/** Samples and triangulates toroidal wires from retained pcurves. */
export class TorusStoredWire {
    /**
     * Triangulates circular and B-spline torus wires from their retained owner pcurves.
     *
     * Meshing allocates and heals the actual pcurve chains before the torus range splitter sees
     * their parameters. Keeping those chains avoids replacing small line-origin residuals with
     * an ideal rectangle, which changes Delaunay diagonals even when the 3D nodes agree.
     * @param {object} face Topological face with one or more wires.
     * @param {object} surface Toroidal support surface.
     * @param {object} settings Meshing settings.
     * @returns {object|null} Sampled geometry, or null for another pcurve structure.
     */
    static sampleStoredPcurveTorusWire(face, surface, settings) {
        const wire = TorusStoredWire.buildWireReplay(face, surface, settings)
        if (!wire || wire.frontierLoop.length < 3) {
            return wire ? PlanarGeometry.createEmptySample() : null
        }
        const geometryScale = TorusRangeReplay.buildRangeScale(wire.classifierLoop, surface, settings)
        const seedUvs = TorusRangeReplay.resolveInteriorUvs(
            wire.classifierLoop,
            wire.classifierLoop.map((sample) => sample.uv),
            surface,
            settings,
            wire.innerBoundaryUvs
        )
        const traceFace = String(globalThis.process?.env?.DEBUG_TORUS_REPLAY_FACE_ID ?? '')
        const traceReplay = traceFace === '*' || traceFace === String(face.id)
        const triangulation = TorusStoredWire.triangulateWire(wire, geometryScale, seedUvs, {
            collectReplayOutcomes: traceReplay,
            retainReplayState: traceReplay
        })
        const sample = {
            // Mesh generation preserves triangle node order. The importer reverses only
            // the face orientation. A shared 3D trim can depart from the analytic torus,
            // so a local XYZ normal test must not reverse individual triangles.
            ...buildToroidalPolygonSample(surface, face.sameSense, wire.frontierLoop, triangulation, settings, {
                triangleOrientation: 'face-winding'
            }),
            // Mesh generation binds all registered frontier nodes, then triangle traversal binds
            // only referenced interior nodes. Rejected surface candidates are bookkeeping.
            retainedBoundaryVertexCount: wire.frontierLoop.length
        }
        // Like meshing trace, retain the actual live stages only under an explicit
        // diagnostic request. Rebuilding an isolated face loses owner and occurrence inputs.
        if (traceReplay) {
            globalThis.__torusReplayDebugResult = {
                faceId: face.id,
                face,
                surface,
                settings,
                wire,
                geometryScale,
                seedUvs,
                frontier: TorusStoredWire.triangulateWire(wire, geometryScale),
                triangulation,
                sample
            }
        }
        return sample
    }

    /**
     * Builds the pcurve classifier and curve-ordered node allocation for a supported torus wire.
     * @param {object} face Face topology with one or more wires.
     * @param {object} surface Toroidal support.
     * @param {object} settings Transfer and meshing settings.
     * @returns {object|null} Retained wire replay, or null when a curve cannot be projected.
     */
    static buildWireReplay(face, surface, settings) {
        if (surface?.type !== 'torus' || !face?.bounds?.length || face.bounds.some((bound) => !bound.edges?.length)) {
            return null
        }
        // Pcurve construction's endpoint cache belongs to the whole wire. Analytic circles
        // consume the preceding edge's raw projection endpoints just like spline trims.
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, settings)
        if (!context) {
            return null
        }
        const natural = resolveToroidalNaturalBoundary(face, context)
        if (natural?.isBlocked) {
            // The rectangle of the torus would divide a hole. The general mesher cuts the surface from hole to hole instead.
            return null
        }
        if (natural) {
            for (const [index, wire] of context.wires.entries()) {
                for (const chain of wire.chains) {
                    TorusPcurveWire.translatePcurveChain(chain, natural.wireShifts[index])
                }
            }
            TorusMultiwireFrontier.publishTranslatedPcurves(context)
        }
        if (face.bounds.length > 1) {
            const holes = natural && TorusMultiwireFrontier.buildHoles(face, surface, settings, context)
            return natural
                ? holes && buildToroidalNaturalWire(surface, settings, natural, holes)
                : TorusMultiwireFrontier.build(face, surface, settings, context)
        }
        const retainedPcurvesByEdge = new Map(context.entries.map((entry) => [entry.edge, entry]))
        const wire = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense !== false, {
            retainedPcurvesByEdge
        })
        return natural && wire ? buildToroidalNaturalWire(surface, settings, natural, wire) : wire
    }

    /**
     * Inserts surface candidates into the retained curve-order frontier.
     * @param {object} wire Classifier, allocated nodes, and material links.
     * @param {object} geometryScale Torus parameter metric.
     * @param {number[][]} [seedUvs=[]] Range-splitter candidates.
     * @param {{collectReplayOutcomes?: boolean, collectReplayDetails?: boolean}} [options={}] Diagnostic replay recording.
     * @returns {object} Constrained Delaunay triangulation in allocated-node order.
     */
    static triangulateWire(wire, geometryScale, seedUvs = [], options = {}) {
        // Meshing allocates nodes in curve order, while its links put material on the left.
        // Reallocating in classifier order preserves incidence but changes packed triangle
        // enumeration, and therefore indexed triangulation's float normal accumulation.
        const boundaryLoop = wire.frontierLoop
        const materialLinks = new Map(wire.boundaryConstraintEdges.map(([a, b]) => [a < b ? `${a}:${b}` : `${b}:${a}`, [a, b]]))
        const constraintEdges = wire.constraintEdges.map(([a, b]) => materialLinks.get(a < b ? `${a}:${b}` : `${b}:${a}`))
        return StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
            boundaryLoop.map((sample) => sample.uv),
            seedUvs,
            {
                constraintMode: 'replay',
                collectReplayOutcomes: options.collectReplayOutcomes === true,
                collectReplayDetails: options.collectReplayDetails === true,
                retainReplayState: options.retainReplayState,
                constraintEdges,
                constraintBoundaryEdges: wire.boundaryConstraintEdges,
                boundaryInsertionOrder: 'sum',
                interiorInsertionOrder: 'sum',
                geometryScale,
                circleCellCounts: geometryScale?.circleCellCounts,
                preserveReplayTriangleOrder: true
            }
        )
    }
}
