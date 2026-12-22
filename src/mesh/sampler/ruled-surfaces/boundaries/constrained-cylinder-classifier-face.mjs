import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { AffineTransform } from '../../../../brep/placement/transforms.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { resolveCurveOrderedFrontierEdges } from '../../triangulation/frontier-edge-order.mjs'

/** Triangulates the constrained frontier of a cylindrical classifier face. */
export class CylinderClassifierFace {
    /**
     * Triangulates retained cylinder classifier loops with ordered constrained insertion.
     *
     * Curved B-spline rails on cylinders are not constant-V rows, so the simple row zipper is not
     * applicable. The mesher keeps the same boundary samples but triangulates them as a constrained
     * UV polygon instead of a fan-like planar ear clipping pass.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} orientedLoop Positively oriented loop samples.
     * @param {object|null} [settings=null] Meshing settings used by the cylinder range splitter.
     * @param {null} [options=null] Optional overrides for this operation.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Ordered classifier sample or an empty sample.
     */
    static sampleConstrainedCylinderClassifierFace(face, surface, orientedLoop, settings = null, options = null) {
        const edges = face?.bounds?.[0]?.edges ?? []
        if (
            surface?.type !== 'cylinder' ||
            edges.some(
                (edge) =>
                    edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' &&
                    edge.curveType !== 'LINE' &&
                    edge.curveType !== 'CIRCLE' &&
                    edge.curveType !== 'ELLIPSE'
            ) ||
            (orientedLoop?.length ?? 0) < 3
        ) {
            return PlanarGeometry.createEmptySample()
        }

        const classifierLoop =
            options?.preserveClassifierUvs === true ? orientedLoop.map(CylinderClassifierFace.#cloneClassifierSample) : CylinderClassifierFace.#unwrapCylinderClassifierLoop(orientedLoop)
        const boundaryUvs = classifierLoop.map((sample) => sample.uv)
        const geometryScale = settings ? CylinderClassifierFace.buildCylinderRangeScale(boundaryUvs, surface, settings) : null
        const constraintEdges = options?.constraintEdges ?? resolveCurveOrderedFrontierEdges(edges, classifierLoop)
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundaryUvs, [], {
            constraintMode: 'replay',
            retainReplayState: false,
            boundaryInsertionOrder: 'sum',
            ...(options?.boundaryBaseMode ? { boundaryBaseMode: options.boundaryBaseMode } : {}),
            ...(options?.boundaryBaseUvs ? { boundaryBaseUvs: options.boundaryBaseUvs } : {}),
            ...(constraintEdges ? { constraintEdges } : {}),
            ...(options?.boundaryConstraintEdges ? { constraintBoundaryEdges: options.boundaryConstraintEdges } : {}),
            ...(geometryScale ? { geometryScale } : {})
        })
        // The mesher commits the accepted Delaunay domain. Reprojecting pcurves or choosing
        // another graph to satisfy an n - 2 count discards endpoint and trim semantics.
        if (globalThis.process?.env?.TRACE_CAD_CONSTRAINED_CYLINDER === '1') {
            console.error(
                'TRACE_CONSTRAINED_CYLINDER',
                JSON.stringify({
                    faceId: face?.id ?? null,
                    boundaryCount: boundaryUvs.length,
                    boundaryUvs,
                    classifierUvs: options?.boundaryBaseUvs ?? boundaryUvs,
                    classifierWorkingUvs: (options?.boundaryBaseUvs ?? boundaryUvs).map(
                        (uv) =>
                            WorkingUv.read(uv, [1, geometryScale?.sourceScaleV ?? 1]) ?? [
                                uv[0],
                                uv[1] * (geometryScale?.sourceScaleV ?? 1)
                            ]
                    ),
                    surface,
                    meshingBudget: {
                        linearDeflection: settings?.linearDeflection,
                        faceChordTolerance: settings?.faceChordTolerance,
                        workingLinearDeflection: settings?.workingLinearDeflection,
                        workingDeflectionSource: settings?.workingDeflectionSource,
                        angularDeflection: settings?.angularDeflection,
                        minimumCurveLength: settings?.minimumCurveLength,
                        lengthUnitScale: settings?.lengthUnitScale
                    },
                    workingSurfaceTransform: settings?.workingSurfaceTransform ?? null,
                    geometryScale,
                    constraintEdges,
                    boundaryConstraintEdges: options?.boundaryConstraintEdges ?? null,
                    edgePolygons: options?.edgePolygons ?? null,
                    indices: triangulation.indices
                })
            )
        }
        if (triangulation.positions.length !== orientedLoop.length || triangulation.indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        return DelaunayTriangles.buildTrimmedSurfacePolygonSample(
            surface,
            face.sameSense,
            classifierLoop,
            triangulation,
            null,
            options?.preserveClassifierUvs === true ? { triangleOrientation: 'parametric-winding' } : null
        )
    }

    /**
     * Builds the face-basis scaling used by the cylinder range splitter.
     *
     * cylindrical parameter subdivision keeps `V` in model units and scales angular `U` by
     * the angular step divided by `max(lengthV, rangeV)`.
     *
     * @param {number[][]} boundaryUvs Ordered boundary-loop UV coordinates.
     * @param {{radius: number}} surface Cylindrical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, lengthUnitScale?: number}} settings Meshing settings.
     * @param {{rangeU: number[], rangeV: number[]}|null} [computedSurfaceBounds=null] Geometric trimmed-surface bounds in working units.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, sourceScaleV: number}} Ordered range scale.
     */
    static buildCylinderRangeScale(boundaryUvs, surface, settings, computedSurfaceBounds = null) {
        const uValues = boundaryUvs.map((uv) => uv[0])
        const vValues = boundaryUvs.map((uv) => uv[1])
        const rangeU = [Math.min(...uValues), Math.max(...uValues)]
        const rangeV = [Math.min(...vValues), Math.max(...vValues)]
        const workingUnitScale = Math.max(Math.abs(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)), 1e-12)
        const resolvedSamplingSettings = {
            // Radius and both length budgets below are already transferred. Arc angle increment
            // compares them directly with linear tolerance in those same units.
            angularDeflection: settings.angularDeflection,
            // Reset receives the transferred face budget directly. Converting it back
            // through document units can change arc angle increment across an acos rounding tie.
            linearDeflection:
                Number.isFinite(Number(settings?.workingLinearDeflection)) &&
                Number(settings?.workingDeflectionSource) === Number(settings?.linearDeflection)
                    ? Number(settings.workingLinearDeflection)
                    : Math.max(Number(settings?.linearDeflection) || 0, 0) * workingUnitScale,
            minimumCurveLength:
                Number.isFinite(Number(settings?.workingMinimumCurveLength)) &&
                Number(settings?.workingMinimumCurveLengthSource) === Number(settings?.minimumCurveLength)
                    ? Number(settings.workingMinimumCurveLength)
                    : Math.max(Number(settings?.minimumCurveLength) || 0, 0) * workingUnitScale
        }
        // Cylindrical range initialization uses face deflection after
        // Mesh deflection raises it to twice maximum face tolerance. Edge tessellation
        // and the requested minimum mesh size retain their independent, original budgets.
        const faceLinearDeflection = Number(settings?.faceChordTolerance)
        // An unchanged source-unit threshold must retain its original working scalar:
        // dividing and multiplying by the unit factor can increase it by one ULP.
        if (Number.isFinite(faceLinearDeflection) && faceLinearDeflection > Number(settings?.linearDeflection)) {
            resolvedSamplingSettings.linearDeflection = Math.max(resolvedSamplingSettings.linearDeflection, faceLinearDeflection * workingUnitScale)
        }
        if (Number.isFinite(settings?.workingFaceLinearDeflection)) {
            resolvedSamplingSettings.linearDeflection = settings.workingFaceLinearDeflection
        }
        const angularStep = Math.max(CircularRailSampling.resolveArcAngularStep(surface.radius * workingUnitScale, resolvedSamplingSettings), 1e-12)
        const workingUvs = boundaryUvs.map((uv) => WorkingUv.read(uv, [1, workingUnitScale]) ?? [uv[0], uv[1] * workingUnitScale])
        const domainBoundsU = [Math.min(...workingUvs.map((uv) => uv[0])), Math.max(...workingUvs.map((uv) => uv[0]))]
        const domainBoundsV = [Math.min(...workingUvs.map((uv) => uv[1])), Math.max(...workingUvs.map((uv) => uv[1]))]
        if (computedSurfaceBounds) {
            CylinderClassifierFace.#updateCylinderDiscreteRange(domainBoundsU, computedSurfaceBounds.rangeU, true)
            CylinderClassifierFace.#updateCylinderDiscreteRange(domainBoundsV, computedSurfaceBounds.rangeV, false)
            rangeU[0] = domainBoundsU[0]
            rangeU[1] = domainBoundsU[1]
            rangeV[0] = domainBoundsV[0] / workingUnitScale
            rangeV[1] = domainBoundsV[1] / workingUnitScale
        }
        const computedVRange = domainBoundsV[1] - domainBoundsV[0]
        const gridLengthV = CylinderClassifierFace.#computeCylinderAxisLengthV(surface, rangeU, workingUnitScale, settings, domainBoundsV)

        return {
            rangeU,
            rangeV,
            domainBoundsU,
            domainBoundsV,
            deltaU: angularStep / Math.max(gridLengthV, computedVRange),
            deltaV: 1,
            sourceScaleV: workingUnitScale,
            angularStep,
            gridLengthV,
            computedVRange
        }
    }

    /**
     * Clones one classifier sample without changing its selected periodic branch.
     *
     * @private
     * @param {{position: number[], uv: number[]}} sample Classifier sample.
     * @returns {{position: number[], uv: number[]}} Cloned sample.
     */
    static #cloneClassifierSample(sample) {
        return {
            ...sample,
            position: WorkingPoint.copy(sample.position, sample.position.slice()),
            uv: WorkingUv.clone(sample.uv)
        }
    }

    /**
     * Restores the continuous periodic branch retained by the ordered cylinder pcurves.
     *
     * wire point collection feeds the ordered pcurve coordinates
     * directly to both the classifier and range splitter. It does not re-center them onto the
     * minimum-span circular interval. Replaying the ordered wire one point at a time therefore keeps a
     * seam-crossing terminal chain on the adjacent `2*pi` branch selected by its preceding point.
     *
     * @param {{position: number[], uv: number[]}[]} loopSamples Ordered cylinder classifier samples.
     * @returns {{position: number[], uv: number[]}[]} Cloned samples on one continuous U branch.
     * @private
     */
    static #unwrapCylinderClassifierLoop(loopSamples) {
        const period = Math.PI * 2
        const halfPeriodTolerance = 1e-12
        const unwrapped = []
        for (const sample of loopSamples) {
            const clonedSample = {
                ...sample,
                position: WorkingPoint.copy(sample.position, sample.position.slice()),
                uv: WorkingUv.clone(sample.uv)
            }
            clonedSample.uv[0] = CylinderClassifierFace.#snapPeriodicCoordinateToSeam(clonedSample.uv[0], period)
            const previousU = unwrapped.at(-1)?.uv?.[0]
            if (Number.isFinite(previousU)) {
                while (clonedSample.uv[0] - previousU > Math.PI - halfPeriodTolerance) {
                    clonedSample.uv[0] -= period
                }
                while (clonedSample.uv[0] - previousU < -Math.PI + halfPeriodTolerance) {
                    clonedSample.uv[0] += period
                }
            }
            unwrapped.push(clonedSample)
        }
        return unwrapped
    }

    /**
     * Snaps floating-point projections of the periodic seam back to an exact period multiple.
     *
     * Cylinder pcurves retain exact seam parameters such as zero. A 3D reprojection can instead
     * produce a value a few ulps to either side of that seam, which changes cocircular Delaunay choices.
     *
     * @param {number} value Periodic coordinate.
     * @param {number} period Surface period.
     * @returns {number} Seam-stable periodic coordinate.
     * @private
     */
    static #snapPeriodicCoordinateToSeam(value, period) {
        const seam = Math.round(value / period) * period
        return Math.abs(value - seam) <= Math.max(Math.abs(period) * 1e-12, 1e-12) ? seam : value
    }

    /**
     * Applies parameter range update against a repaired surface's bounds.
     * A periodic interval retains its first parameter and caps its length; a nonperiodic
     * interval intersects the geometric domain when the two intervals overlap.
     * @param {number[]} discrete Mutable sampled parameter range.
     * @param {number[]} geometric Geometric surface parameter range.
     * @param {boolean} periodic Whether the surface is periodic along this axis.
     * @returns {void}
     * @private
     */
    static #updateCylinderDiscreteRange(discrete, geometric, periodic) {
        if (discrete[0] >= geometric[0] && discrete[1] <= geometric[1]) {
            return
        }
        if (periodic) {
            if (discrete[1] - discrete[0] > geometric[1] - geometric[0]) {
                discrete[1] = discrete[0] + (geometric[1] - geometric[0])
            }
        } else if (discrete[0] < geometric[1] && discrete[1] > geometric[0]) {
            if (geometric[0] > discrete[0]) {
                discrete[0] = geometric[0]
            }
            if (geometric[1] < discrete[1]) {
                discrete[1] = geometric[1]
            }
        }
    }

    /**
     * Estimates the V length from 20 segments in transferred working coordinates.
     *
     * The accumulated length is intentionally evaluated after the unit conversion and occurrence
     * transform. Translation cancellation changes the final few bits, and those bits participate in
     * the cylinder range-splitter Delaunay predicates.
     *
     * @param {{origin: number[], xAxis: number[], yAxis: number[], zAxis: number[], radius: number}} surface Cylinder descriptor.
     * @param {number[]} rangeU Local angular parameter range.
     * @param {number} workingUnitScale Source-to-length scale.
     * @param {{workingSurfaceTransform?: number[][]}} settings Meshing placement settings.
     * @param {number[]} domainBoundsV Exact transferred axial range.
     * @returns {number} Accumulated V-axis length.
     * @private
     */
    static #computeCylinderAxisLengthV(surface, rangeU, workingUnitScale, settings, domainBoundsV) {
        const deltaV = 0.05 * (domainBoundsV[1] - domainBoundsV[0])
        const uParameters = [rangeU[0], 0.5 * (rangeU[0] + rangeU[1]), rangeU[1]]
        const origin = surface.origin.map((value) => value * workingUnitScale)
        const radius = surface.radius * workingUnitScale
        const radialVectors = uParameters.map((u) => {
            const [sine, cosine] = Trigonometry.sinCos(u)
            const radialX = radius * cosine
            const radialY = radius * sine
            return surface.xAxis.map((x, index) => x * radialX + surface.yAxis[index] * radialY)
        })
        const { workingSurfaceTransform: placement = AffineTransform.identity() } = settings ?? {}
        /**
         * Evaluates the three cylinder generators in cylinder point evaluation order before applying the occurrence placement.
         * @param {number} v V coordinate in the surface parameter space.
         * @returns {number[][]} Value.
         */
        function pointsAtV(v) {
            return radialVectors.map((radial) => {
                const point = radial.map((value, axis) => value + surface.zAxis[axis] * v + origin[axis])
                return AffineTransform.point(point, placement)
            })
        }
        let previousPoints = pointsAtV(domainBoundsV[0])
        let currentV = domainBoundsV[0] + deltaV
        let accumulatedLength = 0
        for (let slabIndex = 0; slabIndex < 20; slabIndex += 1, currentV += deltaV) {
            const currentPoints = pointsAtV(currentV)
            const firstDistance = CylinderClassifierFace.#pointDistance3D(previousPoints[0], currentPoints[0])
            const secondDistance = CylinderClassifierFace.#pointDistance3D(previousPoints[1], currentPoints[1])
            const thirdDistance = CylinderClassifierFace.#pointDistance3D(previousPoints[2], currentPoints[2])
            accumulatedLength += firstDistance + secondDistance + thirdDistance
            previousPoints = currentPoints
        }
        return accumulatedLength / 3
    }

    /**
     * Measures the Euclidean distance between two 3D points.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Point distance.
     * @private
     */
    static #pointDistance3D(first, second) {
        // 3D distance takes sqrt(squared distance), without hypot's rescaling.
        const dx = first[0] - second[0]
        const dy = first[1] - second[1]
        const dz = first[2] - second[2]
        return Math.sqrt(dx * dx + dy * dy + dz * dz)
    }
}
