import { BoundedSurfaceTopology, extractTessellatedFaces, isTriangulatedItem, reorderFaceWires } from './faces/face-bounds.mjs'
import { PlanarFaceWireHealing, healPlanarShellIntersections } from '../planar/healing/face-wire-healing.mjs'
import { PlanarWirePublication } from '../planar/wires/wire-publication.mjs'
import { FaceColors } from './colors.mjs'
import { CircleConstruction, retainDisplacedLineTransfers, retainClosedCurveTransferRanges } from '../curves/curve-transfer.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { StepEdgeGeometry, bindPolyloopCurves, isSeamWire, publishPolyloopTolerances } from './wires/edge-curves.mjs'
import { ProfileHalf } from './wires/wire-vertices.mjs'
import { StepUnits } from '../../assembly/semantic-builder/units.mjs'
import { indexShapeRepresentationLinks } from '../../assembly/shape-representations.mjs'
import { MeshingProgress, isStepLineTransferValid } from '../transfer/step-meshing-scope.mjs'
import { retainCollapsedPeriodicPcurve } from '../pcurves/pcurve-wire-repair.mjs'
import { collectShellFaceGroups, createVoidSolidGroups, hasFreeShellBoundary } from './shells.mjs'
import { retainPeriodicVertexReplacementRanges } from '../placement/shared-edge-replacements.mjs'
import { LengthUnitUtils } from '../../mesh/settings/length-unit-utils.mjs'
import { closesAtAxis, hasInfiniteParameterDomain, resolveNaturalRectangle } from '../surfaces/analytic/descriptors/trims-and-offsets.mjs'
import { LongLists } from '../../runtime/data-utils.mjs'

/**
 * Recursively collects all items reachable from a representation through relationship links.
 *
 * @param {object|null} representation Source representation.
 * @param {Map<number, object[]>} representationLinks Linked representations by source id.
 * @param {Set<number>} [visited] Cycle guard.
 * @param {null} [stepDocument=null] Input STEP document supplying `entities`.
 * @returns {{item: object, representationId: number}[]} Representation items and their transfer owner.
 * @private
 */
export function collectRepresentationItems(representation, representationLinks, visited = new Set(), stepDocument = null) {
    if (!representation || visited.has(representation.id)) {
        return []
    }

    visited.add(representation.id)
    const items = []
    for (const item of representation.linkedArgs?.[1] ?? []) {
        if (representation.rejectedTransferItems?.has(item)) {
            continue
        }
        items.push({ item, representationId: representation.id })
        if (item?.name === 'MAPPED_ITEM') {
            const target = item.linkedArgs?.[2]
            const knownTypes = [
                'AXIS2_PLACEMENT_3D',
                'CARTESIAN_TRANSFORMATION_OPERATOR_3D',
                'CARTESIAN_TRANSFORMATION_OPERATOR_3DNON_UNIFORM'
            ]
            const recognized = knownTypes.includes(target?.name) || target?.parts?.some((part) => knownTypes.includes(part.name))
            const mapped = item.linkedArgs?.[1]?.linkedArgs?.[1]
            // Transfer of a STEP mapped item keeps the mapped shape and ignores
            // an unrecognized location. Owned parts use semantic child nodes;
            // an unowned mapped representation must remain in this shape transfer.
            if (
                !recognized &&
                mapped &&
                ![...(stepDocument?.entities?.values() ?? [])].some(
                    (entity) => entity.name === 'SHAPE_DEFINITION_REPRESENTATION' && entity.linkedArgs?.[1] === mapped
                )
            ) {
                LongLists.append(items, collectRepresentationItems(mapped, representationLinks, visited, stepDocument))
            }
        }
    }
    if (representation.directShapeTransfer) {
        return items
    }
    for (const relatedRepresentation of representationLinks.get(representation.id) ?? []) {
        LongLists.append(items, collectRepresentationItems(relatedRepresentation, representationLinks, visited, stepDocument))
    }
    return items
}

/**
 * Identifies direct mesh owners for representation placement and assembly result labels.
 * @param {object|null} item Linked representation item.
 * @returns {boolean} Whether the representation item can own renderable face geometry.
 */
export function isDirectRenderableRepresentationItem(item) {
    return (
        item?.name === 'MANIFOLD_SOLID_BREP' ||
        item?.name === 'FACETED_BREP' ||
        item?.name === 'SHELL_BASED_SURFACE_MODEL' ||
        item?.name === 'OPEN_SHELL' ||
        item?.name === 'CLOSED_SHELL' ||
        item?.name === 'CONNECTED_FACE_SET' ||
        item?.name === 'ADVANCED_FACE' ||
        item?.expandedOrientedFace != null ||
        item?.name === 'GEOMETRIC_SET' ||
        item?.name === 'CURVE_BOUNDED_SURFACE'
    )
}

const polygonLoopsByScope = new WeakMap()

/**
 * Reserves the stable identities of a translated polygon's line edges. Other topology replacement
 * edges may already occupy its conventional STEP-derived interval, and a loop can
 * have more edges than the spacing between two successive polygon labels.
 * @param {{nextId:number}} scope Transfer-local numeric topology record allocator.
 * @param {object} loop Linked POLY_LOOP record shared between shape representations.
 * @param {number} count Number of edges in the loop.
 * @returns {number} First edge ID. Remaining edges follow in decreasing order.
 */
export function reservePolygonLoopEdgeIds(scope, loop, count) {
    let loops = polygonLoopsByScope.get(scope)
    if (!loops) {
        loops = new WeakMap()
        polygonLoopsByScope.set(scope, loops)
    }
    const previous = loops.get(loop)
    if (previous !== undefined) {
        return previous
    }
    const first = Math.min(scope.nextId, -(loop.id ?? 0) * 1000) - 1
    scope.nextId = first - (count - 1)
    loops.set(loop, first)
    return first
}

/** Builds topology groups and document inputs for STEP meshing. */
export class PlanarTopology {
    /**
     * Extracts the subset of B-Rep topology that the JavaScript mesher can currently consume.
     *
     * @param {object|null} stepDocument Linked STEP document.
     * @param {object|null} representation Shape representation associated with a semantic node.
     * @param {{fixPlanarIntersections?: boolean, topologyDocumentInputs?: object}} [options] Internal transfer-stage controls for diagnostics.
     * @returns {{faces: object[], groups: {item: object|null, kind: string, faces: object[]}[]}} Supported face descriptors in ordered bucket order.
     */
    static build(stepDocument, representation, options = {}) {
        if (!stepDocument?.entities || !representation) {
            return {
                faces: [],
                groups: []
            }
        }

        // Document indexes are private to this synchronous topology-cache build. Do not carry the
        // linked document through edge/face worker payloads. Excluding the key from the copy keeps the
        // remaining keys in their spread order. Deleting it afterwards left a non-final property gap,
        // which turns the shared transfer options into a dictionary-mode object: every topology
        // pass then reads it through generic IC handlers and deoptimizes on its per-GC normalized map.
        const { topologyDocumentInputs, ...forwardedOptions } = options
        const indexed = topologyDocumentInputs?.document === stepDocument ? topologyDocumentInputs : null
        const lengthUnit = indexed?.lengthUnit ?? StepUnits.resolveLength(stepDocument)
        const lengthUnitScale = options.lengthUnitScale ?? lengthUnit.unitConversionFactor ?? lengthUnit.scale
        const targetLengthUnit = options.targetLengthUnit ?? (options.lengthUnitScale === undefined ? 'millimeter' : null)
        const transferOptions = {
            lengthUnitScale,
            diagnostics: (stepDocument.diagnostics ??= []),
            modelPrecision: (indexed ? indexed.modelPrecision : StepUnits.resolveLengthPrecision(stepDocument, lengthUnit)) ?? 1e-3 / lengthUnitScale,
            ...forwardedOptions
        }
        // An SRR transfers each endpoint representation. Shape indexing deduplicates equal shell
        // identities within that binder, while two distinct shells can both contain the same face.
        if (representation.directShapeTransfer) {
            transferOptions.transferredShells = new Set()
        }
        transferOptions.generatedShapeIds ??= indexed?.generatedShapeIds ?? { nextId: 0 }
        const representationLinks = indexed?.representationLinks ?? indexShapeRepresentationLinks(stepDocument)
        const faceColors = indexed ? FaceColors.createIsolatedColors(indexed.faceColors) : FaceColors.indexColors(stepDocument)
        const items = collectRepresentationItems(representation, representationLinks, new Set(), stepDocument)
        const solidGroups = []
        const shellGroups = []
        const standaloneCandidates = []
        const consumedFaceIds = new Set()

        for (const { item, representationId } of items) {
            const itemRepresentation = stepDocument.entities.get(representationId)
            const planeAngleUnitScale = StepUnits.resolveRepresentationPlaneAngleScale(itemRepresentation, stepDocument.entities)
            // A standalone topology transfer may run directly on a linked document,
            // before assembly has bound its representation items.
            if (itemRepresentation?.shapeBinding === undefined && CircleConstruction.hasShapeItemConstructionFailure(item, lengthUnitScale, planeAngleUnitScale)) {
                continue
            }
            const representationPrecision = StepUnits.resolveRepresentationLengthPrecision(
                itemRepresentation,
                stepDocument.entities,
                lengthUnit
            )
            const setLengthUnit =
                item?.name === 'GEOMETRIC_SET' || item?.name === 'GEOMETRIC_CURVE_SET'
                    ? StepUnits.resolveRepresentationLength(itemRepresentation, stepDocument.entities)
                    : null
            // STEP topology builder uses one Tool for every shell or connected face set
            // in a representation item. A later shell can reuse an earlier shell's chord.
            const polyloopTransfer = { edges: new Map(), conflictingRanges: new Set() }
            // STEP import transfers each representation in the selected assembly document unit.
            const setHasSeparateUnits = setLengthUnit && (setLengthUnit.unitConversionFactor ?? setLengthUnit.scale) !== (lengthUnit.unitConversionFactor ?? lengthUnit.scale)
            const bucket = PlanarTopology.#extractPlanarMeshBucketsFromItem(item, faceColors, consumedFaceIds, {
                extrusionWorkingTransfer: setHasSeparateUnits && targetLengthUnit
                    ? { documentScale: lengthUnitScale, profileScale: LengthUnitUtils.transferUnitScale(setLengthUnit, targetLengthUnit) }
                    : null,
                ...transferOptions,
                polyloopTransfer,
                planeAngleUnitScale,
                extrusionLengthRatio: setLengthUnit ? StepUnits.convertLengthFactor(setLengthUnit, lengthUnit) : 1,
                modelPrecision: representationPrecision ?? 1e-3 / lengthUnitScale
            })
            // STEP import transfers each related representation separately before assembly expands
            // its compound. Retain that ownership through meshing instead of inferring it from
            // the number of emitted meshes (one representation may contain many shells).
            const shapeGroups = [...bucket.solidGroups, ...bucket.shellGroups]
            if (polyloopTransfer.conflictingRanges.size) {
                publishPolyloopTolerances(shapeGroups.map((group) => group.faces), polyloopTransfer.conflictingRanges, transferOptions)
            }
            for (const group of shapeGroups) {
                group.representationId = representationId
                group.representationAssembly = stepDocument.entities.get(representationId)?.shapeBinding?.assembly === true
                group.representationShapeType = stepDocument.entities.get(representationId)?.shapeBinding?.type
                for (const face of group.faces) {
                    face.representationPrecision = representationPrecision
                }
            }
            for (const face of bucket.standaloneFaces) {
                face.representationId = representationId
                face.representationPrecision = representationPrecision
            }
            LongLists.append(solidGroups, bucket.solidGroups)
            LongLists.append(shellGroups, bucket.shellGroups)
            LongLists.append(standaloneCandidates, bucket.standaloneFaces)
        }

        const groups = [...solidGroups, ...shellGroups]
        const standaloneFaces = []

        const standaloneFaceIds = new Set()
        for (const face of standaloneCandidates) {
            if (consumedFaceIds.has(face.id) || standaloneFaceIds.has(face.id)) {
                continue
            }

            retainDisplacedLineTransfers([face], transferOptions)
            // Select the current representation's uncertainty before edge transfer.
            retainClosedCurveTransferRanges([face], {
                ...transferOptions,
                modelPrecision: face.representationPrecision ?? 1e-3 / lengthUnitScale
            })
            standaloneFaces.push(
                ...healPlanarShellIntersections([face], transferOptions)
                    .flatMap(PlanarFaceWireHealing.splitIndependentPlanarFaceWires)
                    .map((candidate) => PlanarWirePublication.publishShellWireOrientation(candidate, transferOptions))
            )
            standaloneFaceIds.add(face.id)
        }

        const standaloneGroups = new Map()
        for (const face of standaloneFaces) {
            const representationId = face.representationId
            if (!standaloneGroups.has(representationId)) {
                standaloneGroups.set(representationId, { item: null, kind: 'standalone-face', representationId, faces: [] })
            }
            standaloneGroups.get(representationId).faces.push(face)
        }
        LongLists.append(groups, standaloneGroups.values())

        return {
            faces: groups.flatMap((group) => group.faces),
            groups
        }
    }

    /**
     * Builds document-wide unit, representation and face-style indexes and a shared allocator for generated topology.
     * STEP assembly transfer reads colors once after its shape loop, and
     * its import session retains the representation graph and document length unit.
     * Representation-specific precision is still resolved for every transfer. Use this input only during
     * a synchronous transfer whose unit/style/representation graph remains unchanged.
     * @param {object} stepDocument Linked STEP document.
     * @returns {object} Document-bound lookup inputs and transfer-local generated shape identities.
     */
    static createDocumentInputs(stepDocument) {
        const lengthUnit = StepUnits.resolveLength(stepDocument)
        return {
            generatedShapeIds: { nextId: 0 },
            document: stepDocument,
            lengthUnit,
            modelPrecision: StepUnits.resolveLengthPrecision(stepDocument, lengthUnit),
            representationLinks: indexShapeRepresentationLinks(stepDocument),
            faceColors: FaceColors.indexColors(stepDocument)
        }
    }

    /**
     * Extracts supported faces from one shell entity.
     *
     * @param {object|null} shell Shell entity.
     * @param {{faceColorsById: Map<number, {color: object}>}} faceColors Face colors by id.
     * @param {Set<number>} consumedFaceIds Face ids that are already grouped.
     * @param {object} options Topology transfer options.
     * @returns {object[]} Supported face descriptors.
     * @private
     */
    static #extractPlanarFacesFromShell(shell, faceColors, consumedFaceIds, options) {
        const faces = []
        const visited = new Set()
        // Oriented shell face traversal delegates to underlying shell; STEP shell transfer
        // does not apply the wrapper's orientation. The solid builder reverses voids.
        while (shell?.name === 'ORIENTED_CLOSED_SHELL' || shell?.name === 'ORIENTED_OPEN_SHELL') {
            if (visited.has(shell.id)) {
                return faces
            }
            visited.add(shell.id)
            shell = shell.linkedArgs?.[2]
        }
        if (options.transferredShells?.has(shell)) {
            return faces
        }
        options.transferredShells?.add(shell)
        const shellFaceIds = options.transferredShells ? new Set() : consumedFaceIds
        let hadPreviousFace = false

        // Keep shell traversal order stable so emitted meshes and `brep_faces` spans match the public interface.
        for (const face of shell?.linkedArgs?.[1] ?? []) {
            if (face?.id !== undefined && face?.id !== null && shellFaceIds?.has(face.id)) {
                hadPreviousFace = true
                continue
            }

            const extractedFace = PlanarTopology.#extractSupportedFace(face, faceColors, options)
            if (extractedFace) {
                faces.push(extractedFace)
                if (face?.id !== undefined && face?.id !== null) {
                    consumedFaceIds?.add(face.id)
                    shellFaceIds?.add(face.id)
                }
            }
        }

        // STEP shell transfer constructs and binds a topological shell even when every face's
        // supporting surface fails to transfer. Assembly traversal later enumerates this shape.
        if (PlanarTopology.#isShellEntity(shell) && !faces.length && !hadPreviousFace) {
            options.emptyShells ??= new Set()
            options.emptyShells.add(shell)
        }
        return faces
    }

    /**
     * Extracts grouped faces from one representation item.
     *
     * @param {object|null} item Representation item.
     * @param {{faceColorsById: Map<number, {color: object}>}} faceColors Face colors by id.
     * @param {Set<number>} consumedFaceIds Face ids that are already grouped.
     * @param {object} options Topology transfer options.
     * @returns {{solidGroups: object[], shellGroups: object[], standaloneFaces: object[]}} Ordered mesh buckets.
     * @private
     */
    static #extractPlanarMeshBucketsFromItem(item, faceColors, consumedFaceIds, options) {
        // Topology repair owns one wire fixer for the transferred shape. Its minimum
        // tolerance carries across the shape's faces and shells, but not other items.
        options = { ...options, wireFixToleranceState: { minimumTolerance: 1e-7 } }
        const solidGroups = []
        const shellGroups = []
        const standaloneFaces = []

        const faceOwner = { TESSELLATED_SHELL: 'shell', TESSELLATED_SOLID: 'solid' }[item?.name]
        if (faceOwner || isTriangulatedItem(item)) {
            // Shells and solids own their faces. A free face joins the other free faces of its
            // representation, where faces that a shell or solid owns are left out.
            const faces = extractTessellatedFaces(item, faceOwner ? consumedFaceIds : new Set()).map((face) => ({
                ...face,
                color: FaceColors.resolveColor(face.id, faceColors)
            }))
            if (!faceOwner) {
                LongLists.append(standaloneFaces, faces)
            } else if (faces.length) {
                (faceOwner === 'solid' ? solidGroups : shellGroups).push({ item, kind: faceOwner, faces })
            }
            return { solidGroups, shellGroups, standaloneFaces }
        }

        if (item?.name === 'BREP_WITH_VOIDS') {
            solidGroups.push(
                ...createVoidSolidGroups(
                    item,
                    (shell) =>
                        PlanarTopology.#createConnectedFaceGroups(
                            item,
                            'solid',
                            PlanarTopology.#extractPlanarFacesFromShell(shell, faceColors, consumedFaceIds, options),
                            options
                        ),
                    hasFreeShellBoundary,
                    options
                )
            )
            return { solidGroups, shellGroups, standaloneFaces }
        }

        if (item?.name === 'MANIFOLD_SOLID_BREP' || item?.name === 'FACETED_BREP') {
            const shell = item.linkedArgs?.[1]
            const faces = PlanarTopology.#extractPlanarFacesFromShell(shell, faceColors, consumedFaceIds, options)
            const groups = PlanarTopology.#createConnectedFaceGroups(item, 'solid', faces, options, shell)
            if (groups.length === 1) {
                // Solid repair orients a single closed shell with solid construction from shells.
                groups[0].computedSolidShell = true
            }
            LongLists.append(solidGroups, groups)
            return {
                solidGroups,
                shellGroups,
                standaloneFaces
            }
        }

        if (item?.name === 'SHELL_BASED_SURFACE_MODEL' || item?.name === 'FACE_BASED_SURFACE_MODEL') {
            for (const shell of item.linkedArgs?.[1] ?? []) {
                const faces = PlanarTopology.#isShellEntity(shell)
                    ? PlanarTopology.#extractPlanarFacesFromShell(shell, faceColors, consumedFaceIds, options)
                    : PlanarTopology.#isConnectedFaceSetEntity(shell)
                      ? PlanarTopology.#extractPlanarFacesFromFaceSet(shell, faceColors, consumedFaceIds, options)
                      : []
                const owner = item.name === 'SHELL_BASED_SURFACE_MODEL' ? shell : null
                LongLists.append(shellGroups, PlanarTopology.#createConnectedFaceGroups(shell, 'shell', faces, options, owner))
            }
            return {
                solidGroups,
                shellGroups,
                standaloneFaces
            }
        }

        if (PlanarTopology.#isShellEntity(item)) {
            const faces = PlanarTopology.#extractPlanarFacesFromShell(item, faceColors, consumedFaceIds, options)
            LongLists.append(shellGroups, PlanarTopology.#createConnectedFaceGroups(item, 'shell', faces, options, item))
            return {
                solidGroups,
                shellGroups,
                standaloneFaces
            }
        }

        if (PlanarTopology.#isConnectedFaceSetEntity(item)) {
            const faces = PlanarTopology.#extractPlanarFacesFromFaceSet(item, faceColors, consumedFaceIds, options)
            LongLists.append(shellGroups, PlanarTopology.#createConnectedFaceGroups(item, 'shell', faces, options, item))
            return {
                solidGroups,
                shellGroups,
                standaloneFaces
            }
        }

        // GEOMETRIC_CURVE_SET inherits GEOMETRIC_SET. Dispatch its members
        // by their runtime types, including finite surfaces in damaged exchanges.
        if (['GEOMETRIC_SET', 'GEOMETRIC_CURVE_SET'].includes(item?.name)) {
            const faces = BoundedSurfaceTopology.extractFacesFromGeometricSet(item, faceColors, consumedFaceIds, options)
            if (faces.length > 0) {
                shellGroups.push({
                    item,
                    kind: 'geometric-set',
                    faces
                })
            }
            return {
                solidGroups,
                shellGroups,
                standaloneFaces
            }
        }

        if (item?.name === 'CURVE_BOUNDED_SURFACE') {
            if (item.id !== undefined && item.id !== null && consumedFaceIds.has(item.id)) {
                return {
                    solidGroups,
                    shellGroups,
                    standaloneFaces
                }
            }

            const face = BoundedSurfaceTopology.extractFace(item, faceColors, options)
            if (face) {
                standaloneFaces.push(face)
            }
        }

        if (item?.name === 'ADVANCED_FACE' || item?.name === 'ORIENTED_FACE') {
            if (item.id !== undefined && item.id !== null && consumedFaceIds.has(item.id)) {
                return {
                    solidGroups,
                    shellGroups,
                    standaloneFaces
                }
            }

            const face = PlanarTopology.#extractSupportedFace(item, faceColors, options)
            if (face) {
                standaloneFaces.push(face)
            }
        }

        return {
            solidGroups,
            shellGroups,
            standaloneFaces
        }
    }

    /**
     * Splits one transferred topology item into connected face components.
     *
     * The geometry kernel can emit multiple triangulation buckets from a single shell when that shell contains
     * disconnected face islands. Edge identity, traversal order, and orientation determine
     * whether the original shell is retained or replaced with connected groups.
     *
     * @param {object|null} item Source topology item.
     * @param {string} kind Mesh group kind.
     * @param {object[]} faces Extracted supported faces in source traversal order.
     * @param {object} options Optional overrides for this operation with `emptyShells`, `polyloopTransfer`.
     * @param {unknown} shell Shell used by the operation.
     * @returns {{item: object|null, kind: string, faces: object[]}[]} Connected mesh groups.
     * @private
     */
    static #createConnectedFaceGroups(item, kind, faces, options, shell) {
        if (!Array.isArray(faces) || faces.length === 0) {
            return options.emptyShells?.has(shell) ? [{ item, kind, faces: [], emptyShape: true }] : []
        }
        // Topology repair visits the transferred shell before its final connected-face ordering.
        // Retain that order for shared pcurve/range repairs performed by the surface transfer.
        faces.forEach((face, index) => {
            face.shapeTransferOrder = index
            face.transferFaceSameSense = face.sameSense
            for (const bound of face.bounds ?? []) {
                bound.transferBoundSameSense = bound.sameSense
            }
        })
        bindPolyloopCurves(faces, options.polyloopTransfer)
        retainDisplacedLineTransfers(faces, options)
        retainClosedCurveTransferRanges(faces, options)
        reorderFaceWires(faces, options)
        const healed = retainPeriodicVertexReplacementRanges(healPlanarShellIntersections(faces, options), options)
        const changed = healed.some((face, index) => face !== faces[index])
        const groups = collectShellFaceGroups(
            healed.flatMap(PlanarFaceWireHealing.splitIndependentPlanarFaceWires).map((face) => PlanarWirePublication.publishShellWireOrientation(face, options))
        )
        return groups.map((componentFaces) => ({
            item,
            kind,
            hasFreeBoundary: changed && hasFreeShellBoundary(componentFaces),
            faces: componentFaces
        }))
    }

    /**
     * Reports whether one STEP entity is a standalone shell container.
     *
     * @param {object|null} entity STEP entity.
     * @returns {boolean} `true` when the entity is a shell container.
     * @private
     */
    static #isShellEntity(entity) {
        return entity?.name === 'OPEN_SHELL' || entity?.name === 'CLOSED_SHELL'
    }

    /**
     * Reports whether one STEP entity is a connected face set container.
     *
     * @param {object|null} entity STEP entity.
     * @returns {boolean} `true` when the entity is a connected face set container.
     * @private
     */
    static #isConnectedFaceSetEntity(entity) {
        return entity?.name === 'CONNECTED_FACE_SET'
    }

    /**
     * Extracts supported faces from a connected face set entity.
     *
     * @param {object|null} faceSet Connected face set entity.
     * @param {{faceColorsById: Map<number, {color: object}>}} faceColors Face colors by id.
     * @param {Set<number>} consumedFaceIds Face ids that are already grouped.
     * @param {object} options Topology transfer options.
     * @returns {object[]} Supported face descriptors.
     * @private
     */
    static #extractPlanarFacesFromFaceSet(faceSet, faceColors, consumedFaceIds, options) {
        const faces = []

        for (const face of faceSet?.linkedArgs?.[1] ?? []) {
            if (face?.id !== undefined && face?.id !== null && consumedFaceIds?.has(face.id)) {
                continue
            }

            if (PlanarTopology.#isShellEntity(face)) {
                LongLists.append(faces, PlanarTopology.#extractPlanarFacesFromShell(face, faceColors, consumedFaceIds, options))
                continue
            }

            const extractedFace = PlanarTopology.#extractSupportedFace(face, faceColors, options)
            if (extractedFace) {
                faces.push(extractedFace)
                if (face?.id !== undefined && face?.id !== null) {
                    consumedFaceIds?.add(face.id)
                }
            }
        }

        return faces
    }

    /**
     * Converts an edge-based face into a mesher-friendly descriptor.
     *
     * @param {object|null} occurrence STEP face or oriented use of a face.
     * @param {{faceColorsById: Map<number, {color: object}>}} faceColors Face colors by id.
     * @param {object} options Topology transfer options.
     * @returns {object|null} Supported face descriptor.
     * @private
     */
    static #extractSupportedFace(occurrence, faceColors, options) {
        MeshingProgress.advance(0.1)
        const oriented = occurrence?.expandedOrientedFace
        const face = oriented?.element ?? occurrence
        const surface = face?.linkedArgs?.[2] ?? null
        if (face?.name !== 'ADVANCED_FACE' && face?.name !== 'FACE_SURFACE') {
            return null
        }

        // STEP face construction rejects a null/unconvertible support before building
        // its wires. Keep other faces in the shell; never substitute a plane.
        const transferredSurface = AnalyticGeometry.markSurfaceForFaceTransfer(surface, options?.lengthUnitScale ?? 1, options?.planeAngleUnitScale)
        if (!surface || CircleConstruction.hasUnconstructibleFaceSupport(surface, options.lengthUnitScale ?? 1) || !AnalyticGeometry.describeSurface(transferredSurface)) {
            return null
        }

        const bounds = face.linkedArgs?.[1] ?? []
        if (!Array.isArray(bounds)) {
            return null
        }
        const isReversed = oriented?.reversed === true
        const sameSense = StepEdgeGeometry.tokenToBoolean(face.linkedArgs?.[3]) !== isReversed
        const wires = bounds.map((bound) => {
            const wire = PlanarTopology.#isReadableFaceBound(bound) ? PlanarTopology.#extractFaceBound(bound, surface, options) : null
            if (wire && isReversed) {
                wire.sameSense = !wire.sameSense
            }
            return wire
        })
        const faceSurface = ProfileHalf.select(transferredSurface, wires, sameSense, options)
        const support = AnalyticGeometry.describeSurface(faceSurface)
        // A ball closes without its seam, and so does a profile that is turned from one point of the axis to another one.
        const closesAtTips =
            support.type === 'sphere' ||
            (support.type === 'surface_of_revolution' && closesAtAxis(support, 1e-7 / (options.lengthUnitScale ?? 1)))
        // STEP face transfer continues after a null bound or a failed loop transfer.
        // Retain readable wires and report each omission instead of discarding the
        // entire face (or pretending the damaged wire was successfully read).
        const extractedBounds = wires.flatMap((readable) => {
            const extracted = closesAtTips && readable && isSeamWire(readable.edges) ? PlanarTopology.#shrinkToVertex(readable) : readable
            // A point-only wire on a plane has no material boundary. Face repair
            // removes it; curved supports can instead retain degenerate pole wires.
            if (extracted?.loopType === 'vertex' && support.type === 'plane') {
                return []
            }
            if (extracted) {
                return [extracted]
            }
            options?.diagnostics?.push({ stage: 'topology', entityId: face.id, message: 'Skipped an unreadable face bound' })
            return []
        })
        // STEP face transfer retains the supporting face after failed wire transfer.
        // Natural boundary insertion rebuilds an empty face when its support
        // has finite UV bounds. Reuse the natural-domain samplers for finite supports.
        const finiteRectangle = resolveNaturalRectangle(support) !== null
        // Topology repair removes the 3D curve-less point wires on a bounded support and
        // Natural boundary insertion then builds its finite supporting rectangle. Whole spheres and tori keep their point.
        const finitePointWire =
            finiteRectangle &&
            (support.rectangularTrimmed || !['sphere', 'torus'].includes(support.type)) &&
            extractedBounds.length > 0 &&
            extractedBounds.every((bound) => bound.loopType === 'vertex')
        const degeneratePeriodicWire =
            support?.type === 'torus' &&
            extractedBounds.length > 0 &&
            extractedBounds.every((bound) => bound.edges.length > 0 && bound.edges.every((edge) => edge.degeneratePeriodicPcurve)) &&
            extractedBounds.some((bound) => {
                const delta = bound.edges.reduce((sum, edge) => {
                    const pcurve = edge.degeneratePeriodicPcurve
                    return sum + pcurve.direction[0] * (pcurve.domain[1] - pcurve.domain[0]) * (edge.curveMatchesEdgeOrientation === false ? -1 : 1)
                }, 0)
                return Math.abs(Math.abs(delta) - 2 * Math.PI) < 0.1 * 2 * Math.PI
            })
        const computedNaturalBoundary = finitePointWire || degeneratePeriodicWire || (extractedBounds.length === 0 && finiteRectangle)
        // Natural boundary insertion leaves a face without wires on an infinite support. STEP shell transfer has already
        // added it to its shell, which keeps the face although meshing cannot triangulate it.
        const unboundedFace =
            extractedBounds.length === 0 &&
            !computedNaturalBoundary &&
            hasInfiniteParameterDomain(support) &&
            bounds.every(
                (bound) =>
                    !PlanarTopology.#isReadableFaceBound(bound) ||
                    (bound.linkedArgs?.[1]?.name !== 'POLY_LOOP' && StepEdgeGeometry.isRegularLoopFailure(bound.linkedArgs?.[1]))
            )
        if (extractedBounds.length === 0 && !computedNaturalBoundary && !unboundedFace) {
            return null
        }

        return {
            id: occurrence.id,
            sameSense,
            surface: {
                type: surface.name,
                entity: faceSurface
            },
            bounds: finitePointWire ? [] : extractedBounds,
            ...(computedNaturalBoundary ? { computedNaturalBoundary: true } : {}),
            ...(unboundedFace ? { unboundedFace: true } : {}),
            color: (oriented && FaceColors.resolveColor(occurrence.id, faceColors)) ?? FaceColors.resolveColor(face.id, faceColors)
        }
    }

    /**
     * Tests whether the reader knows the entity type of a face bound.
     *
     * AP214 schema reader knows FACE_BOUND and FACE_OUTER_BOUND. STEP advanced face reader leaves the bound null
     * for any other entity type, and STEP face transfer continues with the next one without reading its loop.
     *
     * @param {object|null} bound Entity from the bound list of a face.
     * @returns {boolean} Whether the loop of the bound is transferred.
     * @private
     */
    static #isReadableFaceBound(bound) {
        return bound?.name === 'FACE_BOUND' || bound?.name === 'FACE_OUTER_BOUND'
    }

    /**
     * Extracts the ordered edge list of a face bound.
     *
     * @param {object|null} bound Face bound entity.
     * @param {object|null} surface Face surface entity used to select owner pcurves.
     * @param {{lengthUnitScale?: number}} [options={}] STEP length transfer factor.
     * @returns {object|null} Bound descriptor or `null` when no supported edges are present.
     * @private
     */
    static #extractFaceBound(bound, surface, options = {}) {
        const loop = bound?.linkedArgs?.[1] ?? null
        if (loop?.name === 'VERTEX_LOOP') {
            return PlanarTopology.#extractVertexLoopFaceBound(bound, loop)
        }

        if (loop?.name === 'POLY_LOOP') {
            return PlanarTopology.#extractPolyLoopFaceBound(bound, loop, options.generatedShapeIds)
        }

        const orientedEdges = loop?.linkedArgs?.[1] ?? []
        if (!Array.isArray(orientedEdges)) {
            return null
        }

        const edges = []
        let transferredEmptyWire = false

        for (const orientedEdge of orientedEdges) {
            // STEP edge loop transfer skips missing/non-curve edge elements, and unwraps
            // one nested oriented edge using the inner occurrence (#29979).
            const element = orientedEdge?.linkedArgs?.[3]
            const effective = element?.name === 'ORIENTED_EDGE' ? element : orientedEdge
            if (effective?.linkedArgs?.[3]?.name !== 'EDGE_CURVE') {
                continue
            }
            const edge = effective.linkedArgs[3]
            // Circle construction returns null before inspecting the radius when its 3D frame
            // is absent. STEP edge loop transfer skips failed closed edges and binds the
            // resulting empty wire, so STEP face transfer can retain its support.
            if (CircleConstruction.curveConstructionError(edge.linkedArgs?.[3], options.lengthUnitScale ?? 1) === 'null') {
                const first = edge.linkedArgs?.[1]
                if (!first || first !== edge.linkedArgs?.[2]) {
                    return null
                }
                transferredEmptyWire = true
                continue
            }
            const extractedEdge = StepEdgeGeometry.describeCurve(edge, StepEdgeGeometry.tokenToBoolean(effective.linkedArgs?.[4]), surface)
            if (!extractedEdge) {
                const first = edge?.linkedArgs?.[1]
                const last = edge?.linkedArgs?.[2]
                // STEP edge loop transfer skips failed occurrences closed on one vertex.
                if (first?.name === 'VERTEX_POINT' && first === last) {
                    continue
                }
                return null
            }
            if (
                extractedEdge.curveType === 'LINE' &&
                !isStepLineTransferValid(AnalyticGeometry.describeCurve(extractedEdge.curve), options.lengthUnitScale ?? 1)
            ) {
                if (extractedEdge.startVertexId === extractedEdge.endVertexId) {
                    continue
                }
                return null
            }
            // Edge loop pcurve validation removes a pcurve with an equal-parameter 3D curve range.
            // Short edge repair then removes the collapsed line, including occurrences
            // between distinct STEP vertices at the same physical position.
            if (extractedEdge.curveType === 'LINE' && extractedEdge.start.every((value, axis) => value === extractedEdge.end[axis])) {
                const retained = retainCollapsedPeriodicPcurve(extractedEdge, AnalyticGeometry.describeSurface(surface), options)
                if (retained) {
                    edges.push(retained)
                }
                continue
            }
            edges.push(extractedEdge)
        }

        if (edges.length === 0 && !transferredEmptyWire) {
            return null
        }

        return {
            type: bound?.name === 'FACE_OUTER_BOUND' ? 'outer' : 'inner',
            sameSense: StepEdgeGeometry.tokenToBoolean(bound?.linkedArgs?.[2]),
            sourceLoopId: loop.id,
            edges
        }
    }

    /**
     * Replaces a wire that does not limit its face with a point-only face bound.
     *
     * @param {object} bound Bound descriptor with at least one edge.
     * @returns {object} Descriptor of the first vertex.
     * @private
     */
    static #shrinkToVertex(bound) {
        const [{ start, startVertexId }] = bound.edges
        return { ...bound, loopType: 'vertex', vertex: start, startVertexId, endVertexId: startVertexId, edges: [] }
    }

    /**
     * Converts a STEP `VERTEX_LOOP` into a point-only face bound.
     *
     * @param {object|null} bound Face bound entity.
     * @param {object|null} loop `VERTEX_LOOP` entity.
     * @returns {object|null} Bound descriptor or `null` when the vertex is invalid.
     * @private
     */
    static #extractVertexLoopFaceBound(bound, loop) {
        const vertex = loop?.linkedArgs?.[1] ?? null
        if (vertex?.name !== 'VERTEX_POINT' || !StepEdgeGeometry.hasFiniteCartesianPoint(vertex.linkedArgs?.[1])) {
            return null
        }

        return {
            type: bound?.name === 'FACE_OUTER_BOUND' ? 'outer' : 'inner',
            sameSense: StepEdgeGeometry.tokenToBoolean(bound?.linkedArgs?.[2]),
            loopType: 'vertex',
            vertex: StepEdgeGeometry.vertexPointToCoordinates(vertex),
            startVertexId: vertex.id ?? null,
            endVertexId: vertex.id ?? null,
            edges: []
        }
    }

    /**
     * Converts a faceted `POLY_LOOP` into synthetic line edges.
     *
     * @param {object|null} bound Face bound entity.
     * @param {object|null} loop `POLY_LOOP` entity.
     * @param {object} identities Document-scoped generated topology record IDs.
     * @returns {object|null} Bound descriptor or `null` when the polygon is invalid.
     * @private
     */
    static #extractPolyLoopFaceBound(bound, loop, identities) {
        const points = loop?.linkedArgs?.[1] ?? []
        if (!Array.isArray(points) || points.length < 3 || !points.every(StepEdgeGeometry.hasFiniteCartesianPoint)) {
            return null
        }

        const firstId = reservePolygonLoopEdgeIds(identities, loop, points.length)
        const edges = []
        for (let index = 0; index < points.length; index += 1) {
            const startPoint = points[index]
            const endPoint = points[(index + 1) % points.length]
            // Polygon loop construction passes over a repeated point entity and
            // creates neither a vertex nor an edge for it.
            if (startPoint === endPoint) {
                continue
            }
            const start = StepEdgeGeometry.cartesianPointToCoordinates(startPoint)
            const end = StepEdgeGeometry.cartesianPointToCoordinates(endPoint)
            edges.push({
                id: firstId - index,
                curveType: 'LINE',
                curve: null,
                sourceCurveType: 'POLY_LOOP',
                sameSense: true,
                curveSameSense: true,
                curveMatchesEdgeOrientation: true,
                startVertexId: startPoint?.id ?? null,
                endVertexId: endPoint?.id ?? null,
                start,
                end,
                // Topology repair children retain this occurrence's original per-face pcurve, including its orientation.
                polylineSourceStart: start,
                polylineSourceEnd: end
            })
        }

        return {
            type: bound?.name === 'FACE_OUTER_BOUND' ? 'outer' : 'inner',
            sameSense: StepEdgeGeometry.tokenToBoolean(bound?.linkedArgs?.[2]),
            edges
        }
    }
}
