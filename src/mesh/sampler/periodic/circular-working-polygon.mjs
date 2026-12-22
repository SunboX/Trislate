import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'

/**
 * Retains curve tessellation's point evaluation values after STEP transfers the circle frame and radius.
 * Edge discretization replaces the first and last samples with topological vertices. Keep those
 * coordinates, and keep the original source samples used by pcurve projection unchanged.
 * @param {object} edge Circular topological edge occurrence.
 * @param {number[][]} points Parameter-bearing polygon in source coordinates.
 * @param {object} settings Working-unit meshing settings.
 * @param {number[]|null} [curveParameterValues=null] Parameters in a physical replacement's copied curve range.
 * @returns {number[][]} Original polygon with transferred XYZ provenance.
 */
export function retainTransferredCircularPolygon(edge, points, settings, curveParameterValues = null) {
    if (points.computedSplitSampleChains?.length) {
        for (const chain of points.computedSplitSampleChains) {
            const positions = chain.map((sample) => sample.position)
            retainTransferredCircularPolygon(
                { ...edge, start: positions[0], end: positions.at(-1) },
                positions,
                settings,
                chain.map((sample) => sample.curveParameterValue)
            )
        }
        return points
    }
    const circle = AnalyticGeometry.describeCurve(edge.curve)
    if (circle?.type !== 'circle') {
        return points
    }
    const scale = Number(settings?.lengthUnitScale) || 1
    // The transferred circle is only needed for interior samples evaluated from a stored
    // parameter, so build it on first use. Its fields and scaled values are unchanged.
    let workingCircle = null
    let interiorPoints = null
    const lastIndex = points.length - 1
    for (let index = 0; index < points.length; index += 1) {
        const point = points[index]
        const vertex = index === 0 && sameCoordinates(point, edge.start)
            || index === lastIndex && sameCoordinates(point, edge.end)
        const parameter = curveParameterValues?.[index] ?? CircleSampleParameters.getRetainedParameter(point, circle)
        if (vertex || Number.isFinite(parameter)) {
            const physicalVertex = WorkingPoint.isRetainedPhysicalVertex(point, scale)
            let working
            if (vertex || physicalVertex) {
                working = WorkingPoint.read(point, scale) ?? point.map((value) => value * scale)
            } else {
                if (!workingCircle) {
                    workingCircle = { ...circle, origin: circle.origin.map((value) => value * scale), radius: circle.radius * scale }
                    interiorPoints = workingCircleStations(circle, scale)
                }
                // A diagnostic can expose the curve during a wire walk. From then on
                // evaluate the working frame again, including observable axis changes.
                if (interiorPoints && !StepMeshingScope.hasUnobservedMeshingInput()) {
                    interiorPoints = null
                }
                // Circle point evaluation preserves the sign of a zero parameter. Map keys conflate both signs.
                working = interiorPoints && parameter !== 0 ? interiorPoints.get(parameter) : null
                if (!working) {
                    working = AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter)
                    if (interiorPoints && parameter !== 0) {
                        interiorPoints.set(parameter, working)
                    }
                }
            }
            WorkingPoint.retain(point, working, scale, null, null, physicalVertex)
        }
    }
    return points
}

/**
 * Retrieves the interior points of one unobserved transferred circle at its current length scale.
 * 3D edge sampling stores one XYZ per parameter for use by all incident pcurves.
 * Physical replacement vertices keep their independent vertex position registration.
 * @param {object} circle Source circle descriptor from this mesh operation.
 * @param {number} scale Working units per source unit.
 * @returns {Map<number, number[]>|null} Private points, or null for geometry that can be observed or edited.
 */
function workingCircleStations(circle, scale) {
    const state = StepMeshingScope.getUnobservedGeometryState(circle)
    if (!state) {
        return null
    }
    if (state.circularWorkingPolygon?.scale !== scale) {
        state.circularWorkingPolygon = { scale, points: new Map() }
    }
    return state.circularWorkingPolygon.points
}

/**
 * Checks whether every component of a polygon sample equals the matching topological vertex
 * component with `===`, in axis order, without allocating a comparison closure.
 * @param {number[]} point Polygon sample in source coordinates.
 * @param {number[]} vertex Topological edge endpoint in source coordinates.
 * @returns {boolean} Whether each sample component equals the vertex component.
 */
function sameCoordinates(point, vertex) {
    for (let axis = 0; axis < point.length; axis += 1) {
        if (point[axis] !== vertex[axis]) {
            return false
        }
    }
    return true
}
