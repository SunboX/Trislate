/**
 * Computes triangle degeneracy gates and its unit normal using scalar scratch.
 * Triangle geometry calculation keeps three
 * 3D vector values on the stack. Preserve the same subtractions, products, summation
 * order, working-unit thresholds and final divisions without temporary JS arrays.
 * @param {object} first First registered point and stored UV.
 * @param {object} second Second registered point and stored UV.
 * @param {object} third Third registered point and stored UV.
 * @param {number} workingScale Length units per document unit.
 * @param {boolean} workingPositions Whether the nodes already contain working coordinates.
 * @param {Float64Array|number[]|null} [out=null] Destination for the three normal components. A caller that reads the
 * normal before its next call passes reusable storage; without it a new array is returned.
 * @returns {Float64Array|number[]|null} Unit normal (`out` when supplied) or null for a degenerate triangle, which leaves `out` unchanged.
 */
export function computeControlTriangleNormal(first, second, third, workingScale, workingPositions = false, out = null) {
    const a = workingPositions ? first.workingPosition : first.position
    const b = workingPositions ? second.workingPosition : second.position
    const c = workingPositions ? third.workingPosition : third.position
    const ax = b[0] - a[0]
    const ay = b[1] - a[1]
    const az = b[2] - a[2]
    const bx = c[0] - b[0]
    const by = c[1] - b[1]
    const bz = c[2] - b[2]
    const cx = a[0] - c[0]
    const cy = a[1] - c[1]
    const cz = a[2] - c[2]
    if (
        (ax * ax + ay * ay + az * az) * workingScale * workingScale < 1e-12 ||
        (bx * bx + by * by + bz * bz) * workingScale * workingScale < 1e-12 ||
        (cx * cx + cy * cy + cz * cz) * workingScale * workingScale < 1e-12
    ) {
        return null
    }
    const au = second.uv[0] - first.uv[0]
    const av = second.uv[1] - first.uv[1]
    const bu = third.uv[0] - second.uv[0]
    const bv = third.uv[1] - second.uv[1]
    if (Math.abs(au * bv - av * bu) <= 1e-9) {
        return null
    }
    const nx = ay * bz - az * by
    const ny = az * bx - ax * bz
    const nz = ax * by - ay * bx
    const square = nx * nx + ny * ny + nz * nz
    if (square <= 2.2250738585072014e-308) {
        return null
    }
    const length = Math.sqrt(square)
    if (out) {
        // Float64Array and array slots hold the same binary64 quotients.
        out[0] = nx / length
        out[1] = ny / length
        out[2] = nz / length
        return out
    }
    return [nx / length, ny / length, nz / length]
}

/**
 * Computes squared point-to-line distance with the original scalar operation order.
 * @param {number[]} point Probe point.
 * @param {number[]} first Chord start.
 * @param {number[]} last Chord end.
 * @returns {number} Squared distance to the supporting line, or to its degenerate endpoint.
 */
export function squareControlChordDeflection(point, first, last) {
    let dx = last[0] - first[0]
    let dy = last[1] - first[1]
    let dz = last[2] - first[2]
    const square = dx * dx + dy * dy + dz * dz
    const px = point[0] - first[0]
    const py = point[1] - first[1]
    const pz = point[2] - first[2]
    if (square <= 1e-7 * 1e-7) {
        return px * px + py * py + pz * pz
    }
    const length = Math.sqrt(square)
    dx /= length
    dy /= length
    dz /= length
    const x = py * dz - pz * dy
    const y = pz * dx - px * dz
    const z = px * dy - py * dx
    return x * x + y * y + z * z
}

/**
 * Computes `normal. (point - origin)`, the signed plane offset of the triangle-center test.
 * The three subtractions, the three products and the left-to-right sum equal
 * Vector3.dot(normal, Vector3.subtract(point, origin)); only the temporary difference vector is gone.
 * @param {number[]} normal Unit triangle normal.
 * @param {number[]} point Probe position.
 * @param {number[]} origin Position of the first triangle node, in the same frame as the probe.
 * @returns {number} Signed offset of the probe from the triangle plane.
 */
export function controlPlaneOffset(normal, point, origin) {
    return normal[0] * (point[0] - origin[0]) + normal[1] * (point[1] - origin[1]) + normal[2] * (point[2] - origin[2])
}

/**
 * Validates a coordinate copy retained with a cached control-node evaluation against the node's current coordinates.
 * Equals `stored.every((value, axis) => Object.is(value, current[axis]))` without a callback: only indices the
 * copy owns are compared, NaN matches NaN and -0 differs from +0. Neither array is modified or retained.
 * @param {number[]} stored Coordinates retained with a cached node evaluation.
 * @param {number[]} current Coordinates of the node in this pass.
 * @returns {boolean} Whether every stored component is identical to the current one.
 */
export function sameStoredComponents(stored, current) {
    for (let axis = 0; axis < stored.length; axis += 1) {
        if (axis in stored && !Object.is(stored[axis], current[axis])) {
            return false
        }
    }
    return true
}
