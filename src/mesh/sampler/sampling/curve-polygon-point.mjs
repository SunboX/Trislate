import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { BsplineSampleParameters } from '../bspline/sample-parameters.mjs'
import { CircleSampleParameters } from './circular-sample-parameters.mjs'
import { EllipseSampleParameters } from './ellipse-sample-parameters.mjs'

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
