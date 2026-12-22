import { PlacementFrames } from '../../assembly/semantic-builder/shared-utils.mjs'

/**
 * Builds a similarity transform by placing the frame axes in rows,
 * applying the scale and inverting the representation operator. A reversed product-owned
 * relationship performs a second 3D transformation inversion, including its translation round trip.
 * @param {{axes: number[][], origin: number[], scale: number, reversed: boolean}} operator Transferred 3D coordinate frame and STEP scale.
 * @param {number} workingScale Working coordinates per document unit.
 * @returns {object} Compound transform, including its homogeneous matrix and uniform scale.
 */
export function cartesianOperatorPlacement(operator, workingScale) {
    let rotation = operator.axes
    let translation = PlacementFrames.multiplyMatrixVector3(rotation, operator.origin.map((value) => value * workingScale)).map((value) => -value)
    let scale = operator.scale
    for (let inversion = 0; inversion < (operator.reversed ? 2 : 1); inversion++) {
        scale = 1 / scale
        rotation = PlacementFrames.transpose3(rotation)
        translation = PlacementFrames.multiplyMatrixVector3(rotation, translation).map((value) => value * -scale)
    }
    const affine = scale === 1 ? rotation : rotation.map((row) => row.map((value) => value * scale))
    return { matrix: PlacementFrames.matrix4FromFrame(translation, affine), form: 7, ...(scale === 1 ? {} : { homogeneousRotation: rotation, uniformScale: scale }) }
}
