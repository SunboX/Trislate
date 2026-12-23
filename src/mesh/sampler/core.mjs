import { RuledEdgeSampling } from './ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { RuledFaceSampling } from './ruled-surfaces/boundaries/patches/face-base.mjs'
import { BoundedSurfaceSampling } from './geometry/closed-circles.mjs'
import { MeshShapeTolerances, resolveFaceRepairSettings } from './wires/shape-tolerances.mjs'
import { PlanarEdgeAmplification } from './planar/edge-amplification.mjs'
import { SphericalEdgeAmplification } from './sphere/edge-amplification.mjs'
import { PeriodicSurfaceBands } from './periodic/surface-bands.mjs'
import { ClosedExtrusionShell } from './ruled-surfaces/strips/closed-linear-extrusion-shell.mjs'
import { TorusBandWithHole, TrimmedTorusPatches } from './torus/trimmed-faces/periodic-inner-wire.mjs'
import { TorusLatitudeBand } from './torus/trimmed-faces/periodic-latitude-band.mjs'
import { ConicalApexFrontier, sampleConicalTrimFrontier } from './bands/conical/trim-frontier.mjs'
import {
    DirectBsplinePatches,
    BilinearBsplinePatches,
    sampleDirectPureBsplineHoledClassifierPatch,
    sampleMixedBsplineReplay
} from './bspline/patches.mjs'
import { PeriodicExtrusionBands } from './extrusion/boundaries/periodic-analytic-bands.mjs'
import { PlanarToleranceCache } from './planar/transferred-tolerances.mjs'
import { FullTorus, sampleSeparateToroidalMeridianBoundsPatch } from './torus/trimmed-faces/separate-meridian-bounds.mjs'
import { WireHealingTolerances } from './wires/mesh-repair-tolerance-map.mjs'
import { WorkingPoint, CircularBoundGeometry } from './geometry/working-point.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { EdgePointAccess, EdgeSegmentOverrides } from './sampling/overrides/edge-point-access.mjs'
import { EdgePointOverrides } from './sampling/overrides/point.mjs'
import { DenseExtrusionStrips } from './extrusion/dense-strips.mjs'
import { GeneralFaceMesher } from './general/face-mesher.mjs'
import { PlanarGeometry } from './planar/geometry-utils.mjs'
import { sampleCylinderFaceFrontier } from './cylinder/multiwire-frontier.mjs'
import { removeSmallCylinderWires } from './cylinder/wire-pcurve-context.mjs'
import { MeshingFailure } from './triangulation/frontier.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import {
    LengthUnitUtils,
    DEFAULT_LINEAR_DEFLECTION as DEFAULT_BOUNDING_BOX_RATIO,
    DEFAULT_ANGULAR_DEFLECTION
} from '../settings/length-unit-utils.mjs'
import { sampleRevolutionMultiwireFrontier, sampleFullRailPeriodicCompoundClassifier } from './bands/revolution-frontier.mjs'
import { sampleGeometricSetSurfaceFace } from './geometric-sets.mjs'
import { DEFAULT_BOUNDING_BOX_GAP } from './geometry/bounds/toroidal-and-extrusion-bounds.mjs'
import { samplePlanarFaceWithHoles, sampleSingleLoopFace } from './planar/loops/loop-triangulation.mjs'
import { sampleFullSphericalVertexLoopFace } from './sphere/patches/triangles.mjs'

/** Records opt-in face, input, and toroidal sampling diagnostics. */
export class FaceSamplerTrace {
    /**
     * Reads the current diagnostic selector before each event. Avoid constructing a list
     * for the ordinary import. A nonempty selector without numeric IDs traces every face.
     * @param {{id?: number|string}|null|undefined} face Topology being sampled, if available.
     * @returns {boolean} Whether this face should emit the next trace record.
     */
    static #isSelected(face) {
        const traceValue = String(globalThis.process?.env?.TRACE_CAD_FACE_SAMPLER_IDS ?? '')
        if (traceValue.length === 0) {
            return false
        }
        const tracedFaceIds = traceValue
            .split(',')
            .map((value) => Number.parseInt(value, 10))
            .filter(Number.isInteger)
        return tracedFaceIds.length === 0 || tracedFaceIds.includes(Number(face?.id))
    }

    /**
     * Emits a temporary sampler-selection trace for two-bound torus diagnostics.
     *
     * @param {object} face Face descriptor.
     * @param {string} sampler Sampler label.
     * @param {{positions: number[][], indices: number[]}} sample Sampled geometry.
     * @returns {void}
     * @internal
     */
    static traceToroidalTwoBound(face, sampler, sample) {
        if (globalThis.process?.env?.TRACE_CAD_TORUS_TWO_BOUND !== '1') {
            return
        }

        console.error(
            'TRACE_TORUS_TWO_BOUND',
            JSON.stringify({ faceId: face.id, sampler, vertices: sample.positions.length, triangles: sample.indices.length / 3 })
        )
    }

    /**
     * Emits a face-scoped sampler-selection diagnostic.
     *
     * @param {object} face Face descriptor.
     * @param {string} sampler Sampler label.
     * @param {{positions: number[][], indices: number[]}} sample Sampled geometry.
     * @param {object|null} [settings=null] Effective face settings for diagnostics.
     * @returns {void}
     * @internal
     */
    static traceFace(face, sampler, sample, settings = null) {
        if (!FaceSamplerTrace.#isSelected(face)) {
            return
        }

        const coordinateBounds = sample.positions.reduce(
            (bounds, position) => ({
                minimum: bounds.minimum.map((value, axis) => Math.min(value, position[axis])),
                maximum: bounds.maximum.map((value, axis) => Math.max(value, position[axis]))
            }),
            {
                minimum: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
                maximum: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY]
            }
        )

        console.error(
            'TRACE_FACE_SAMPLER',
            JSON.stringify({
                faceId: face.id,
                sampler,
                vertices: sample.positions.length,
                triangles: sample.indices.length / 3,
                coordinateBounds,
                settings: settings
                    ? {
                          linearDeflection: settings.linearDeflection,
                          minimumCurveLength: settings.minimumCurveLength,
                          averageBoundingBoxSize: settings.averageBoundingBoxSize,
                          maxBoundingBoxSize: settings.maxBoundingBoxSize,
                          boundingBoxGap: settings.boundingBoxGap,
                          lengthUnitScale: settings.lengthUnitScale,
                          occurrenceLinearDeflection: settings.occurrenceLinearDeflection,
                          topologyLinearDeflection: settings.topologyLinearDeflection,
                          documentLinearDeflection: settings.documentLinearDeflection
                      }
                    : null
            })
        )
    }

    /**
     * Emits topology and surface data at sampler dispatch for a selected face.
     *
     * @param {object} face Face descriptor.
     * @param {object|null} surface Resolved surface descriptor.
     * @returns {void}
     * @internal
     */
    static traceInput(face, surface) {
        if (!FaceSamplerTrace.#isSelected(face)) {
            return
        }

        console.error(
            'TRACE_FACE_SAMPLER_INPUT',
            JSON.stringify({
                faceId: face?.id ?? null,
                sameSense: face?.sameSense ?? null,
                surfaceType: surface?.type ?? null,
                sourceKind: surface?.sourceKind ?? null,
                bounds: (face?.bounds ?? []).map((bound) => ({
                    type: bound?.type ?? null,
                    sameSense: bound?.sameSense ?? null,
                    edges: (bound?.edges ?? []).map((edge) => ({
                        id: edge?.id ?? null,
                        curveType: edge?.curveType ?? null,
                        sameSense: edge?.sameSense ?? null
                    }))
                }))
            })
        )
    }
}

/** Orchestrates face sampling and resolves the surface meshing settings. */
export class SurfaceSampler {
    /**
     * Builds ordered meshing settings from a caller-supplied shape bounding box.
     *
     * The mesher computes deflection from the shape passed to the mesher. Assembly
     * import paths pass placed free shapes, so assembly-aware callers can provide that occurrence box
     * while still deriving owner maps and edge overrides from the scope's unplaced topology faces.
     *
     * @param {object[]} faces Topology faces used by the meshing scope.
     * @param {object|null} params Import meshing parameters.
     * @param {object|null} lengthUnit Source document length unit.
     * @param {{min: number[], max: number[]}|null} boundingBox Raw shape extrema, or null for a private absolute pass after the nonvoid check.
     * @param {number} boundingBoxGap Ordered 3D bounding box gap for the shape.
     * @param {{minimumAverageDimension?: number, skipTopologyMaps?: boolean, edgePolygonFaces?: object[], toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}|null} [options=null]
     * Bounding-box interpretation options. `edgePolygonFaces` limits `edgePointOverrides` to the faces whose unplaced polygons stay in use.
     * When they retain none, the map still tells whether the shape retains a shared polygon.
     * @returns {object} Ordered meshing settings.
     */
    static buildMeshingSettingsForBoundingBox(faces, params, lengthUnit, boundingBox, boundingBoxGap, options = null) {
        const workingUnitScale = LengthUnitUtils.transferUnitScale(lengthUnit, params?.linearUnit)
        if (options?.workingBoundingBox?.min?.every(Number.isFinite)) {
            // Every sampler uses the transferred restricted-surface box. Keeping a
            // wider source-coordinate estimate here while only the curve stepper
            // sees the box gives face and edge meshing different budgets.
            boundingBox = {
                min: options.workingBoundingBox.min.map((value) => value / workingUnitScale),
                max: options.workingBoundingBox.max.map((value) => value / workingUnitScale)
            }
        }
        if (options?.workingBoundingBox?.computedZeroGap === true) {
            boundingBoxGap = 0
        }
        // An ordinary absolute import only needs a proven nonvoid physical shape.
        // Full dimensions remain available for ratio budgets, diagnostic and custom jobs.
        const effectiveBoundingBoxGap = boundingBox ? SurfaceSampler.#resolveBoundingBoxGapInDocumentUnits(boundingBoxGap, workingUnitScale) : undefined
        const averageDimension = boundingBox ? SurfaceSampler.#boundingBoxAverageDimensionFromBox(boundingBox, effectiveBoundingBoxGap, options, workingUnitScale) : undefined
        const maxDimension = boundingBox ? SurfaceSampler.#boundingBoxMaxDimensionFromBox(boundingBox, effectiveBoundingBoxGap, options, workingUnitScale) : undefined
        const linearDeflectionType = params?.linearDeflectionType ?? 'bounding_box_ratio'
        const angularDeflection = Number(params?.angularDeflection) || DEFAULT_ANGULAR_DEFLECTION

        let linearDeflection = 0
        if (linearDeflectionType === 'absolute_value') {
            const sourceUnitName = params?.linearUnit ?? 'millimeter'
            linearDeflection =
                CircularBoundGeometry.convertBetweenUnits(Number(params?.linearDeflection ?? DEFAULT_BOUNDING_BOX_RATIO), sourceUnitName, 'millimeter') /
                LengthUnitUtils.declaredScaleInMillimeters(lengthUnit)
        } else {
            linearDeflection = SurfaceSampler.#resolveRatioLinearDeflection(
                averageDimension,
                Number(params?.linearDeflection ?? DEFAULT_BOUNDING_BOX_RATIO),
                workingUnitScale
            )
            // Shape triangulation tests linear tolerance after STEP transfer into
            // the requested assembly unit, then falls back to one millimetre.
            if (linearDeflection * workingUnitScale < 1e-7) {
                linearDeflection = 1 / LengthUnitUtils.declaredScaleInMillimeters(lengthUnit)
            }
        }

        if (linearDeflection <= 0) {
            linearDeflection = averageDimension * DEFAULT_BOUNDING_BOX_RATIO
        }

        const minimumCurveLength = Math.max(linearDeflection * 0.1, 1e-7)
        const workingBudget = SurfaceSampler.#resolveWorkingMeshingBudget(
            boundingBox,
            boundingBoxGap,
            params,
            lengthUnit,
            linearDeflection,
            options?.workingBoundingBox
        )
        const modelPrecision = SurfaceSampler.resolveModelPrecisionInDocumentUnits(lengthUnit, workingUnitScale)
        const repairPrecision = SurfaceSampler.resolveRepairPrecisionInDocumentUnits(lengthUnit, workingUnitScale)
        const workingRepairPrecision = Number((modelPrecision * workingUnitScale).toPrecision(6))

        const settings = {
            linearDeflection,
            angularDeflection,
            minimumCurveLength,
            workingLinearDeflection: workingBudget.linearDeflection,
            workingMinimumCurveLength: workingBudget.minimumCurveLength,
            workingDeflectionSource: linearDeflection,
            workingMinimumCurveLengthSource: minimumCurveLength,
            modelPrecision,
            repairPrecision,
            workingRepairPrecision,
            lengthUnitScale: workingUnitScale,
            averageBoundingBoxSize: averageDimension,
            maxBoundingBoxSize: maxDimension,
            boundingBoxGap: effectiveBoundingBoxGap,
            linearDeflectionType,
            linearDeflectionRatio:
                linearDeflectionType === 'bounding_box_ratio' ? Number(params?.linearDeflection ?? DEFAULT_BOUNDING_BOX_RATIO) : null,
            shapeBoundingBoxCenter: boundingBox && Number.isFinite(boundingBox.min[0])
                ? [
                      (boundingBox.min[0] + boundingBox.max[0]) / 2,
                      (boundingBox.min[1] + boundingBox.max[1]) / 2,
                      (boundingBox.min[2] + boundingBox.max[2]) / 2
                  ]
                : boundingBox ? [0, 0, 0] : undefined,
            relativeLinearDeflection: false
        }
        if (options?.skipTopologyMaps === true) {
            return settings
        }

        const toleranceSettings =
            options?.toleranceCache instanceof Map || options?.projectionGapCache instanceof Map
                ? {
                      ...settings,
                      toleranceCache: options?.toleranceCache,
                      projectionGapCache: options?.projectionGapCache,
                      computedPointProjectionCache: options?.computedPointProjectionCache
                  }
                : settings
        settings.edgeOwnerSurfaceTypes = EdgePointAccess.buildEdgeOwnerSurfaceTypes(faces)
        settings.edgeOwnerSamplingInputs = EdgePointAccess.buildEdgeOwnerSamplingInputs(faces)
        const toleranceMaps = MeshShapeTolerances.buildShapeToleranceMaps(
            faces,
            settings.edgeOwnerSamplingInputs,
            toleranceSettings,
            WireHealingTolerances.createShapeToleranceStorage(settings.edgeOwnerSamplingInputs, true)
        )
        settings.edgeToleranceById = toleranceMaps.edgeToleranceById
        settings.vertexToleranceById = toleranceMaps.vertexToleranceById
        settings.faceShapeToleranceById = toleranceMaps.faceShapeToleranceById
        if (toleranceMaps.revolutionWireTolerances) {
            settings.revolutionWireTolerances = toleranceMaps.revolutionWireTolerances
        }
        // The first edge discretization may amend physical polygons and owner tolerances.
        // Later free shapes therefore start with ordinary tolerance resolution.
        PlanarToleranceCache.releaseTransferredTolerances(options?.toleranceCache)
        // Edge discretization builds provisional 3D curve/2D curve polygons before mesh repair.
        // Refinement uses the final occurrence placement in the later meshing phase.
        const initialEdgeSettings = { ...settings, skipEdgeAmplification: true }
        // The first placed owner of shared geometry rebuilds its polygons from the source curves.
        const polygonFaces = options?.edgePolygonFaces ?? faces
        settings.edgePointOverrides = EdgePointOverrides.build(polygonFaces, initialEdgeSettings)
        if (settings.edgePointOverrides.size === 0 && polygonFaces.length !== faces.length) {
            settings.edgePointOverrides = EdgePointOverrides.findFirst(faces, initialEdgeSettings)
        }
        settings.edgeSegmentOverrides = EdgeSegmentOverrides.defer(faces, initialEdgeSettings)
        return settings
    }

    /**
     * Resolves STEP transfer precision for projection and topology-repair decisions.
     *
     * @param {{precision?: number}|null} lengthUnit Source document length unit descriptor.
     * @param {number|null} [workingUnitScale=null] Source-to-assembly working-coordinate factor.
     * @returns {number} Positive precision in document units.
     * @internal
     */
    static resolveModelPrecisionInDocumentUnits(lengthUnit, workingUnitScale = null) {
        const precision = Number(lengthUnit?.precision)
        if (Number.isFinite(precision) && precision > 0) {
            return precision
        }

        // Representation unit selection uses default read precision directly when
        // no uncertainty is declared. That default is 1e-3 in the requested assembly unit;
        // only a declared STEP uncertainty is multiplied by the source length factor.
        const workingScale = workingUnitScale ?? LengthUnitUtils.transferUnitScale(lengthUnit)
        return 1e-3 / Math.max(workingScale, 1e-12)
    }

    /**
     * Resolves the precision passed through the string-backed shape-process parameter map.
     *
     * `shape processing parameter assignment(double)` serializes the transfer precision through
     * ASCII string, whose `%g` conversion keeps six significant digits. Generated
     * pcurves are rebuilt by the later topology-repair pass and therefore observe that rounded value in
     * The transferred working unit. Convert the serialized value back to document units so a
     * non-millimetre model does not round before the STEP unit conversion.
     *
     * @param {{precision?: number, scale?: number, unitConversionFactor?: number}|null} lengthUnit Source document length unit descriptor.
     * @param {number|null} [workingUnitScale=null] Source-to-assembly working-coordinate factor.
     * @returns {number} Positive topology-repair precision in document units.
     */
    static resolveRepairPrecisionInDocumentUnits(lengthUnit, workingUnitScale = null) {
        const workingScale = Math.max(
            workingUnitScale ?? LengthUnitUtils.workingUnitScale(Number(lengthUnit?.scale) || 1, Number(lengthUnit?.unitConversionFactor)),
            1e-12
        )
        const precision = SurfaceSampler.resolveModelPrecisionInDocumentUnits(lengthUnit, workingScale)
        return Number((precision * workingScale).toPrecision(6)) / workingScale
    }

    /**
     * Samples a supported face into positions, normals, and triangle indices.
     *
     * @param {object} face Face descriptor from topology extraction.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {boolean} [indexedOutput=false] True when the indexed exporter will compute normals from the stored triangulation.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry.
     */
    static sample(face, settings, indexedOutput = false) {
        if (face?.storedTriangulation) {
            return {
                positions: face.storedTriangulation.positions.map((point) => point.slice()),
                normals: face.storedTriangulation.positions.map(() => [0, 0, 0]),
                indices: face.storedTriangulation.indices.slice(),
                preserveWinding: true,
                preserveVertices: true,
                preserveUnusedVertices: true
            }
        }
        WorkingPoint.restoreEdgeVertices(face, Number(settings?.lengthUnitScale) || 1)
        const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        try {
            const sample =
                surface?.type === 'bspline_surface'
                    ? withBsplineSurfaceEvaluationContext(surface, () => SurfaceSampler.#sampleFaceWithSurface(face, surface, settings, indexedOutput))
                    : SurfaceSampler.#sampleFaceWithSurface(face, surface, settings, indexedOutput)
            // The face sampler indexes its triangulation nodes. A periodic seam can have
            // separate UV nodes with identical XYZ and analytic normals. Face serializer exports
            // those identities by index, including after applying an occurrence location.
            if (sample.indices.length > 0) {
                sample.preserveVertices = true
            }
            return sample
        } catch (error) {
            return SurfaceSampler.#createSampleAfterFailure(face, error)
        }
    }

    /**
     * Leaves a face empty whose mesh data became invalid. Base triangulation catches such failures before committing the face.
     * @param {object} face Face descriptor from topology extraction.
     * @param {unknown} error Caught exception. Any other failure is thrown again.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Empty sample.
     * @private
     */
    static #createSampleAfterFailure(face, error) {
        if (!(error instanceof MeshingFailure)) {
            throw error
        }
        if (globalThis.process?.env?.TRACE_CAD_IMPORT_FAILURE === '1') {
            console.error('TRACE_FACE_MESH_FAILURE', face.id, error)
        }
        return PlanarGeometry.createEmptySample()
    }

    /**
     * Resolves the meshing budget in the transferred working coordinates.
     *
     * STEP transfer scales every box extremum before expanded bounding box limits expands it by the stored
     * gap. The importer then averages those expanded spans and applies the deflection ratio. Retaining
     * that result avoids a document-unit divide/multiply round trip that can shift the curve
     * tessellator's first step by one ULP.
     *
     * @param {{min?: number[], max?: number[]}|null} boundingBox Shape box in document coordinates.
     * @param {number} boundingBoxGap Shape-box gap before document-unit normalization.
     * @param {object|null} params Import meshing parameters.
     * @param {{name?: string, scale?: number, unitConversionFactor?: number}|null} lengthUnit Source length unit.
     * @param {number} documentLinearDeflection Resolved public document-unit deflection.
     * @param {{min:number[],max:number[]}|null} [workingBoundingBox=null] Support bounds evaluated after transfer.
     * @returns {{linearDeflection: number, minimumCurveLength: number}} Working meshing budget.
     * @private
     */
    static #resolveWorkingMeshingBudget(
        boundingBox,
        boundingBoxGap,
        params,
        lengthUnit,
        documentLinearDeflection,
        workingBoundingBox = null
    ) {
        const workingScale = Math.max(LengthUnitUtils.transferUnitScale(lengthUnit, params?.linearUnit), 1e-12)
        const linearDeflectionType = params?.linearDeflectionType ?? 'bounding_box_ratio'
        let workingLinearDeflection = documentLinearDeflection * workingScale
        if (linearDeflectionType === 'absolute_value') {
            // Shape triangulation receives the public value directly in the assembly document unit. Avoid
            // dividing by the source STEP unit and multiplying back before curve sampling evaluates its steps.
            workingLinearDeflection = Number(params?.linearDeflection ?? DEFAULT_BOUNDING_BOX_RATIO)
        }

        if (linearDeflectionType === 'bounding_box_ratio' && Number.isFinite(boundingBox?.min?.[0]) && Number.isFinite(boundingBox?.max?.[0])) {
            const sourceGap = Number(boundingBoxGap) || 0
            const workingGap =
                Math.abs(sourceGap - DEFAULT_BOUNDING_BOX_GAP) <= DEFAULT_BOUNDING_BOX_GAP * 1e-6
                    ? sourceGap
                    : Math.max(sourceGap * workingScale, sourceGap > 0 ? DEFAULT_BOUNDING_BOX_GAP : 0)
            const workingMin = workingBoundingBox
                ? workingBoundingBox.min.map((coordinate) => coordinate - workingGap)
                : boundingBox.min.map((coordinate) => coordinate * workingScale - workingGap)
            const workingMax = workingBoundingBox
                ? workingBoundingBox.max.map((coordinate) => coordinate + workingGap)
                : boundingBox.max.map((coordinate) => coordinate * workingScale + workingGap)
            const averageWorkingDimension =
                (workingMax[0] - workingMin[0] + (workingMax[1] - workingMin[1]) + (workingMax[2] - workingMin[2])) / 3
            const ratio = Number(params?.linearDeflection ?? DEFAULT_BOUNDING_BOX_RATIO)
            workingLinearDeflection = averageWorkingDimension * ratio
            if (globalThis.process?.env?.TRACE_CAD_WORKING_BUDGET === '1') {
                console.error(
                    'TRACE_WORKING_BUDGET',
                    JSON.stringify({
                        workingMin,
                        workingMax,
                        workingGap,
                        averageWorkingDimension,
                        workingLinearDeflection,
                        providedWorkingBox: workingBoundingBox
                    })
                )
            }
            if (workingLinearDeflection < 1e-7) {
                workingLinearDeflection = 1 / LengthUnitUtils.scaleInMillimeters(params?.linearUnit ?? 'millimeter')
            }
        }

        if (!Number.isFinite(workingLinearDeflection) || workingLinearDeflection <= 0) {
            workingLinearDeflection = Math.max(documentLinearDeflection * workingScale, 1e-9)
        }

        return {
            linearDeflection: workingLinearDeflection,
            minimumCurveLength: Math.max(workingLinearDeflection * 0.1, 1e-7)
        }
    }

    /**
     * Converts the untouched default 3D bounding box gap into the document coordinate unit.
     *
     * STEP transfer expands boxes after converting geometry to the target length unit, while
     * `src` keeps topology coordinates in the document unit and scales only final mesh vertices.
     * Derived edge gaps are measured in document coordinates. STEP face transfer creates
     * every geometric face with linear tolerance, and shape bounding box expansion enlarges the box by that
     * face tolerance even when a converted edge gap is smaller. Preserve that working-unit floor.
     *
     * @param {number} boundingBoxGap Raw gap returned by the ordered bounding-box resolver.
     * @param {number} workingUnitScale Source-to-assembly working-coordinate factor.
     * @returns {number} Gap in document coordinate units.
     * @private
     */
    static #resolveBoundingBoxGapInDocumentUnits(boundingBoxGap, workingUnitScale) {
        const gap = Number(boundingBoxGap) || 0
        const scale = Math.max(Number(workingUnitScale) || 1, 1e-12)
        if (Math.abs(gap - DEFAULT_BOUNDING_BOX_GAP) > DEFAULT_BOUNDING_BOX_GAP * 1e-6) {
            return Math.max(gap, gap > 0 ? DEFAULT_BOUNDING_BOX_GAP / scale : 0)
        }

        return gap / scale
    }

    /**
     * Resolves the average dimension from a raw shape box and gap.
     *
     * @param {{min: number[], max: number[]}} boundingBox Raw bounding-box extrema.
     * @param {number} boundingBoxGap Ordered 3D bounding box gap.
     * @param {{minimumAverageDimension?: number}|null} [options=null] Bounding-box interpretation options.
     * @param {number} [workingUnitScale=1] Source-to-assembly working-coordinate factor.
     * @returns {number} Average box dimension including the gap on both sides.
     * @private
     */
    static #boundingBoxAverageDimensionFromBox(boundingBox, boundingBoxGap, options = null, workingUnitScale = 1) {
        const min = boundingBox?.min ?? []
        const max = boundingBox?.max ?? []
        const gap = Number(boundingBoxGap) || 0
        const minimumAverageDimension = Number.isFinite(Number(options?.minimumAverageDimension))
            ? Math.max(Number(options.minimumAverageDimension), 0)
            : 1
        if (!Number.isFinite(min[0])) {
            return Math.max(1, minimumAverageDimension)
        }

        const unitScale = Math.max(Number(workingUnitScale) || 1, 1e-12)
        const scaledGap = gap * unitScale
        const expandedMinimum = min.map((value) => value * unitScale - scaledGap)
        const expandedMaximum = max.map((value) => value * unitScale + scaledGap)
        const averageDimension =
            (expandedMaximum[0] - expandedMinimum[0] + (expandedMaximum[1] - expandedMinimum[1]) + (expandedMaximum[2] - expandedMinimum[2])) /
            3 /
            unitScale
        return Math.max(averageDimension, minimumAverageDimension)
    }

    /**
     * Resolves the largest bounding-box dimension from a caller-supplied shape box.
     *
     * The relative edge deflection uses the model max size, not the average dimension used for the
     * global face deflection reported by incremental meshing. Preserve both values so edge
     * tessellation can replay absolute deflection calculation directly.
     *
     * @param {{min: number[], max: number[]}} boundingBox Raw bounding-box extrema.
     * @param {number} boundingBoxGap Ordered 3D bounding box gap.
     * @param {{minimumAverageDimension?: number}|null} [options=null] Bounding-box interpretation options.
     * @param {number} [workingUnitScale=1] Source-to-assembly working-coordinate factor.
     * @returns {number} Maximum box dimension including the gap on both sides.
     * @private
     */
    static #boundingBoxMaxDimensionFromBox(boundingBox, boundingBoxGap, options = null, workingUnitScale = 1) {
        const min = boundingBox?.min ?? []
        const max = boundingBox?.max ?? []
        const gap = Number(boundingBoxGap) || 0
        const minimumDimension = Number.isFinite(Number(options?.minimumAverageDimension))
            ? Math.max(Number(options.minimumAverageDimension), 0)
            : 1
        if (!Number.isFinite(min[0])) {
            return Math.max(1, minimumDimension)
        }

        const unitScale = Math.max(Number(workingUnitScale) || 1, 1e-12)
        const scaledGap = gap * unitScale
        const expandedMinimum = min.map((value) => value * unitScale - scaledGap)
        const expandedMaximum = max.map((value) => value * unitScale + scaledGap)
        const maxDimension =
            Math.max(
                expandedMaximum[0] - expandedMinimum[0],
                expandedMaximum[1] - expandedMinimum[1],
                expandedMaximum[2] - expandedMinimum[2]
            ) / unitScale
        return Math.max(maxDimension, minimumDimension)
    }

    /**
     * Resolves ratio-derived deflection with the working-unit operation order.
     *
     * STEP transfer scales non-millimeter geometry into the working unit before applying the
     * bounding-box ratio. Computing the ratio in document units and scaling it later is algebraically
     * equivalent but not IEEE-754 equivalent. Round-tripping working-unit product back to document
     * units preserves the public-unit API while later meshing arithmetic recovers the exact working
     * deflection used by incremental meshing.
     *
     * @param {number} averageDimension Average bounding-box dimension in document units.
     * @param {number} ratio Requested bounding-box deflection ratio.
     * @param {number} workingUnitScale Source-to-assembly working-coordinate factor.
     * @returns {number} Linear deflection rounded in working units and converted to document units.
     * @private
     */
    static #resolveRatioLinearDeflection(averageDimension, ratio, workingUnitScale) {
        const unitScale = Number(workingUnitScale) || 1
        // A nonvoid 3D bounding box can have an infinite gap after shared parameterization healing.
        if (!(averageDimension > 0) || !Number.isFinite(ratio) || ratio <= 0) {
            return 0
        }

        // `averageDimension` has already been rounded back into document units after the ordered
        // transferred-coordinate box calculation. Apply the ratio before restoring working units so
        // the public document-unit value rescales to the exact deflection retained by the solver.
        const workingUnitDeflection = averageDimension * ratio * unitScale
        return workingUnitDeflection / unitScale
    }

    /**
     * Samples one face after its support surface and evaluator scope have been resolved.
     *
     * @param {object} face Face descriptor from topology extraction.
     * @param {object|null} surface Resolved support surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {boolean} [indexedOutput=false] True when the indexed exporter will compute normals from the stored triangulation.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry.
     * @private
     */
    static #sampleFaceWithSurface(face, surface, settings, indexedOutput) {
        face = removeSmallCylinderWires(face, surface, settings)
        FaceSamplerTrace.traceInput(face, surface)
        if (ConicalApexFrontier.shouldSkipApexFrontier(face, surface)) {
            return PlanarGeometry.createEmptySample()
        }
        // Assembly triangulates each free shape once; every face retains that job's budget and edge maps.
        const faceSettings = {
            ...resolveFaceRepairSettings(face, settings),
            // Indexed jobs ordinarily skip surface derivatives. CAD shading needs the
            // derivative at the retained UV even when its shared boundary XYZ is off the surface.
            indexedOutput: indexedOutput && settings?.includeSurfaceNormals !== true,
            // Surface-node generation uses the face threshold after mesh repair's
            // tolerance propagation; shared edge tessellation keeps its own budget.
            faceChordTolerance: MeshShapeTolerances.resolveFaceDeflection(face, settings)
        }
        // Face discretization skips mesh repair failures before selecting any surface algorithm.
        if (SurfaceSampler.#hasCrossingEdges(face, surface, faceSettings)) {
            const emptySample = PlanarGeometry.createEmptySample()
            // The polygons of a curved face can also seem to cross at the seam of its surface. The general mesher tests them once more.
            return surface.type === 'plane' ? emptySample : SurfaceSampler.#completeCurvedFace(face, surface, faceSettings, emptySample)
        }
        const curveBoundedSurfaceSample = BoundedSurfaceSampling.sampleCurveBoundedSurfaceFace(face, surface, faceSettings)
        if (curveBoundedSurfaceSample.indices.length > 0) {
            FaceSamplerTrace.traceFace(face, 'curve-bounded-surface', curveBoundedSurfaceSample)
            return curveBoundedSurfaceSample
        }

        const geometricSetSurfaceSample = sampleGeometricSetSurfaceFace(face, surface, faceSettings)
        if (geometricSetSurfaceSample.indices.length > 0) {
            FaceSamplerTrace.traceFace(face, 'geometric-set-surface', geometricSetSurfaceSample)
            return geometricSetSurfaceSample
        }

        if (surface?.type === 'plane') {
            // Meshing algorithm selection selects one boundary-only Watson mesh for a plane,
            // whatever curves its wires contain. A wire that fails there has no triangulation.
            const singleLoop = face.bounds.length === 1
            const planarSample = singleLoop ? sampleSingleLoopFace(face, surface, faceSettings) : samplePlanarFaceWithHoles(face, surface, faceSettings)
            FaceSamplerTrace.traceFace(face, singleLoop ? 'planar-single-loop' : 'planar-holed', planarSample, faceSettings)
            return planarSample
        }

        return RuledEdgeSampling.withFacePolygons(faceSettings, () => {
            let curvedSample
            try {
                curvedSample = SurfaceSampler.#sampleCurvedFace(face, surface, faceSettings)
            } catch (error) {
                curvedSample = SurfaceSampler.#createSampleAfterFailure(face, error)
            }
            return SurfaceSampler.#completeCurvedFace(face, surface, faceSettings, curvedSample)
        })
    }

    /**
     * Tests whether the polygons of the edges still cross after the mesh repair amplified them.
     * @param {object} face Face descriptor from topology extraction.
     * @param {object|null} surface Resolved support surface descriptor.
     * @param {object} faceSettings Meshing settings of the face.
     * @returns {boolean} Whether the mesh repair gave up on this face.
     * @private
     */
    static #hasCrossingEdges(face, surface, faceSettings) {
        if (surface?.type === 'sphere') {
            return SphericalEdgeAmplification.hasSphericalAmplificationFailure(face, faceSettings)
        }
        return (
            ['plane', 'bspline_surface', 'linear_extrusion'].includes(surface?.type) &&
            PlanarEdgeAmplification.hasSharedEdgeAmplificationFailure(face, faceSettings)
        )
    }

    /**
     * Replaces the mesh of a curved face when it does not cover the face.
     * @param {object} face Face descriptor from topology extraction.
     * @param {object|null} surface Resolved support surface descriptor.
     * @param {object} faceSettings Meshing settings of the face.
     * @param {{positions: number[][], normals: number[][], indices: number[]}} curvedSample Mesh of a specialized sampler, which can be empty.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Mesh of the face, or an empty sample.
     * @private
     */
    static #completeCurvedFace(face, surface, faceSettings, curvedSample) {
        const sample = GeneralFaceMesher.complete(face, surface, faceSettings, curvedSample)
        if (sample !== curvedSample) {
            // Either no sampler knows this combination of wires, or its mesh does not cover the face.
            FaceSamplerTrace.traceFace(face, 'general-face', sample, faceSettings)
        } else if (sample.indices.length === 0) {
            // Face meshing marks a face without a usable wire, mesh algorithm or frontier as
            // Meshing failure and stores no triangulation. It never closes such a face with a flat polygon.
            FaceSamplerTrace.traceFace(face, 'unmeshed', sample)
        }
        return sample
    }

    /**
     * Selects the sampler for the surface type and the wires of a curved face.
     * @param {object} face Face descriptor from topology extraction.
     * @param {object|null} surface Resolved support surface descriptor.
     * @param {object} faceSettings Meshing settings of the face.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry, empty when no sampler handles
     *     the face or when its replay stops.
     * @private
     */
    static #sampleCurvedFace(face, surface, faceSettings) {
        if (surface?.type === 'linear_extrusion' && face.bounds.length === 1) {
            const extrusionSample = DenseExtrusionStrips.sampleDenseLinearExtrusionBsplineStrip(face, surface, faceSettings)
            if (extrusionSample.replayComplete || extrusionSample.indices.length > 0) {
                FaceSamplerTrace.traceFace(face, 'ordered-linear-extrusion-frontier', extrusionSample, faceSettings)
                return extrusionSample
            }
        }

        if (surface?.type === 'linear_extrusion' && face.bounds.length === 2) {
            const periodicAnalyticBandSample = PeriodicExtrusionBands.sampleBandPatch(face, surface, faceSettings)
            if (periodicAnalyticBandSample.indices.length > 0) {
                FaceSamplerTrace.traceFace(face, 'periodic-analytic-linear-extrusion-band', periodicAnalyticBandSample, faceSettings)
                return periodicAnalyticBandSample
            }

            const closedShellSample = ClosedExtrusionShell.sampleClosedLinearExtrusionBsplineShell(face, surface, faceSettings)
            if (closedShellSample.indices.length > 0) {
                FaceSamplerTrace.traceFace(face, 'closed-linear-extrusion-bspline-shell', closedShellSample, faceSettings)
                return closedShellSample
            }
        }

        if ((surface?.type === 'cylinder' || surface?.type === 'cone') && face.bounds.length > 1) {
            if (surface.type === 'cylinder') {
                const frontier = sampleCylinderFaceFrontier(face, surface, faceSettings)
                if (frontier.replayComplete) {
                    FaceSamplerTrace.traceFace(face, 'ordered-cylinder-multiwire-frontier', frontier, faceSettings)
                    return frontier
                }
            }
            const fullRailCompoundClassifier = sampleFullRailPeriodicCompoundClassifier(face, surface, faceSettings)
            if (fullRailCompoundClassifier.indices.length > 0) {
                FaceSamplerTrace.traceFace(face, 'full-rail-periodic-compound-classifier', fullRailCompoundClassifier, faceSettings)
                return fullRailCompoundClassifier
            }

            const periodicBandSample = PeriodicSurfaceBands.sampleTwoBoundPatch(face, surface, faceSettings)
            if (periodicBandSample.indices.length > 0) {
                FaceSamplerTrace.traceFace(face, 'periodic-two-bound-surface-band', periodicBandSample, faceSettings)
                return periodicBandSample
            }

            const ruledSample = RuledFaceSampling.sample(face, surface, faceSettings)
            if (ruledSample.indices.length > 0) {
                FaceSamplerTrace.traceFace(face, 'multi-bound-ruled-face', ruledSample, faceSettings)
                return ruledSample
            }
        }

        if (surface?.type === 'bspline_surface' && surface?.sourceKind === 'direct' && face.bounds.length >= 2) {
            const holedSample = sampleDirectPureBsplineHoledClassifierPatch(face, surface, faceSettings)
            if (holedSample.indices.length > 0 || holedSample.replayComplete === true) {
                FaceSamplerTrace.traceFace(face, 'ordered-bspline-multiwire-control', holedSample, faceSettings)
                return holedSample
            }
        }

        if (surface?.type === 'torus' && face.bounds.length === 2) {
            const toroidalMeridianSample = sampleSeparateToroidalMeridianBoundsPatch(face, surface, faceSettings)
            if (toroidalMeridianSample.indices.length > 0) {
                FaceSamplerTrace.traceToroidalTwoBound(face, 'separate-meridian', toroidalMeridianSample)
                return toroidalMeridianSample
            }

            const constantVBandSample = TorusLatitudeBand.sample(face, surface, faceSettings)
            if (constantVBandSample.indices.length > 0) {
                FaceSamplerTrace.traceToroidalTwoBound(face, 'constant-v', constantVBandSample)
                return constantVBandSample
            }

            const fullPeriodBandSample = TorusBandWithHole.sample(face, surface, faceSettings)
            if (fullPeriodBandSample.indices.length > 0) {
                FaceSamplerTrace.traceToroidalTwoBound(face, 'full-period-inner-loop', fullPeriodBandSample)
                return fullPeriodBandSample
            }

            const periodicBandSample = PeriodicSurfaceBands.sampleTwoBoundPatch(face, surface, faceSettings)
            if (periodicBandSample.indices.length > 0) {
                FaceSamplerTrace.traceToroidalTwoBound(face, 'periodic-two-bound', periodicBandSample)
                return periodicBandSample
            }
        }

        if (surface?.type === 'torus' && face.bounds.length > 1) {
            const multiwireSample = TrimmedTorusPatches.sampleRectangularPatch(face, surface, faceSettings)
            if (multiwireSample.indices.length > 0) {
                FaceSamplerTrace.traceFace(face, 'ordered-toroidal-multiwire', multiwireSample, faceSettings)
                return multiwireSample
            }
        }

        if (surface?.type === 'surface_of_revolution' && face.bounds.length > 1) {
            const multiwireSample = sampleRevolutionMultiwireFrontier(face, surface, faceSettings)
            if (multiwireSample?.indices.length > 0) {
                FaceSamplerTrace.traceFace(face, 'ordered-revolution-multiwire', multiwireSample, faceSettings)
                return multiwireSample
            }
        }

        if (surface?.type === 'bspline_surface' && face.bounds.length === 2) {
            const periodicBandSample = PeriodicSurfaceBands.sampleTwoBoundPatch(face, surface, faceSettings)
            if (periodicBandSample.indices.length > 0) {
                FaceSamplerTrace.traceFace(face, 'periodic-two-bound-bspline', periodicBandSample)
                return periodicBandSample
            }
        }

        if (surface?.type === 'bspline_surface' && surface?.sourceKind === 'complex' && face.bounds.length > 1) {
            const trimmedHoledSample = TrimmedTorusPatches.sampleTrimmedSurfaceLoop(face, surface, faceSettings)
            if (trimmedHoledSample.indices.length > 0 || trimmedHoledSample.replayComplete === true) {
                FaceSamplerTrace.traceFace(face, 'trimmed-holed-complex-bspline', trimmedHoledSample)
                return trimmedHoledSample
            }
        }

        if (surface?.type === 'bspline_surface' && surface?.sourceKind === 'direct' && face.bounds.length === 1) {
            const directLoopSample = BilinearBsplinePatches.sampleLoopPatch(face, surface, faceSettings)
            if (directLoopSample.indices.length > 0 || directLoopSample.replayComplete === true) {
                return directLoopSample
            }
        }

        if (surface && (face.bounds.length === 1 || face.computedNaturalBoundary === true)) {
            if (surface.type === 'sphere') {
                const fullSphereSample = sampleFullSphericalVertexLoopFace(face, surface, faceSettings)
                if (fullSphereSample.indices.length > 0) {
                    return fullSphereSample
                }
            }

            if (surface.type === 'torus') {
                const fullTorusSample = FullTorus.sample(face, surface, faceSettings)
                if (fullTorusSample.indices.length > 0 || fullTorusSample.replayComplete === true) {
                    return fullTorusSample
                }

                const toroidalSample = TrimmedTorusPatches.sampleRectangularPatch(face, surface, faceSettings)
                if (toroidalSample.indices.length > 0) {
                    FaceSamplerTrace.traceFace(face, 'ordered-toroidal-wire', toroidalSample, faceSettings)
                    return toroidalSample
                }
            }

            if (surface.type === 'cone') {
                const conicalFrontier = sampleConicalTrimFrontier(face, surface, faceSettings)
                if (conicalFrontier.indices.length > 0 || conicalFrontier.replayComplete === true) {
                    return conicalFrontier
                }
            }

            if (surface.type === 'bspline_surface') {
                // Meshing algorithm selection selects NURBS range splitting and deflection control
                // for every B-spline support, independently of its pole or trim counts.
                if (surface.sourceKind === 'complex') {
                    const complexSample = sampleMixedBsplineReplay(face, surface, faceSettings)
                    if (complexSample.indices.length > 0 || complexSample.replayComplete === true) {
                        FaceSamplerTrace.traceFace(face, 'ordered-complex-bspline', complexSample, faceSettings)
                        return complexSample
                    }
                }

                const rangeDirectSample = DirectBsplinePatches.sampleRangePatch(face, surface, faceSettings)
                if (rangeDirectSample.indices.length > 0 || rangeDirectSample.replayComplete === true) {
                    FaceSamplerTrace.traceFace(face, 'ordered-range-direct', rangeDirectSample, faceSettings)
                    return rangeDirectSample
                }
            }

            if (surface.type === 'cylinder' || surface.type === 'cone' || surface.type === 'linear_extrusion') {
                const cylinderFrontierSample = sampleCylinderFaceFrontier(face, surface, faceSettings)
                if (cylinderFrontierSample.indices.length > 0 || cylinderFrontierSample.replayComplete === true) {
                    FaceSamplerTrace.traceFace(face, 'ordered-cylinder-face-frontier', cylinderFrontierSample)
                    return cylinderFrontierSample
                }

                const ruledSample = RuledFaceSampling.sample(face, surface, faceSettings)
                if (ruledSample.indices.length > 0) {
                    FaceSamplerTrace.traceFace(face, 'ruled-face', ruledSample)
                    return ruledSample
                }
            }

            const trimmedSample = TrimmedTorusPatches.sampleTrimmedSurfaceLoop(face, surface, faceSettings)
            if (trimmedSample.indices.length > 0 || trimmedSample.replayComplete === true) {
                FaceSamplerTrace.traceFace(face, 'trimmed-surface-loop', trimmedSample)
                return trimmedSample
            }
        }

        return PlanarGeometry.createEmptySample()
    }
}
