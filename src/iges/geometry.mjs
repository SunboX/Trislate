import { Vector3 } from '../brep/placement/vector3-utils.mjs'
import { countAt, flagAt, numberAt, xyzAt } from './directory.mjs'

/** @import { StepEntity } from '../step/types.mjs' */
/** @import { SolidModel } from '../brep/exchange/mesh.mjs' */
/** @import { IgesEntity } from './types.mjs' */
/** @import { SolidDirectory } from './directory.mjs' */

/**
 * Converts one expanded knot sequence to distinct values with multiplicities.
 * @param {IgesEntity} entity Type 126 or 128 geometry.
 * @param {number} offset Index of the first knot.
 * @param {number} size Number of poles along this axis.
 * @param {number} degree Polynomial degree.
 * @returns {{knots: number[], multiplicities: number[], next: number}} Compact knot data and next field offset.
 */
function axisKnots(entity, offset, size, degree) {
    const next = offset + size + degree + 1
    if (degree < 1 || degree > 25 || degree >= size || next > entity.params.length) {
        throw new SyntaxError('Unsupported IGES spline degree or pole count')
    }
    const knots = []
    const multiplicities = []
    for (let index = offset; index < next; index++) {
        const knot = numberAt(entity, index)
        if (knot < knots.at(-1)) {
            throw new SyntaxError('Decreasing IGES knot vector')
        }
        if (knot === knots.at(-1)) {
            multiplicities[knots.length - 1]++
        } else {
            knots.push(knot)
            multiplicities.push(1)
        }
    }
    if (knots.length < 2 || multiplicities.some((count, i) => count > degree + Number(i === 0 || i === knots.length - 1))) {
        throw new SyntaxError('Invalid IGES knot multiplicity')
    }
    return { knots, multiplicities, next }
}

/**
 * Converts a curve or surface into a single geometry record with an optional rational part.
 * @param {SolidModel} model Target topology.
 * @param {'CURVE'|'SURFACE'} kind Geometric dimension.
 * @param {unknown[]} geometry Degree, control net, form and flags.
 * @param {number[][]} knots Multiplicities and knot arrays, in axis order.
 * @param {number[]|number[][]} weights Weight vector or net matching the control points.
 * @returns {StepEntity} Polynomial or rational B-spline.
 */
function spline(model, kind, geometry, knots, weights) {
    const name = 'B_SPLINE_' + kind
    const values = weights.flat()
    if (values.some((weight) => weight <= 0)) {
        throw new SyntaxError('Nonpositive IGES spline weight')
    }
    if (values.every((weight) => weight === values[0])) {
        return model.entity(name + '_WITH_KNOTS', '', ...geometry, ...knots, '.UNSPECIFIED.')
    }
    return model.complex([
        model.entity(name, ...geometry),
        model.entity(name + '_WITH_KNOTS', ...knots, '.UNSPECIFIED.'),
        model.entity('RATIONAL_' + name, weights)
    ])
}

/**
 * Transfers a 3D line or spline. The declared edge endpoints trim the support in model space.
 * @param {SolidModel} model Target topology.
 * @param {SolidDirectory} directory Directory and occurrence placement.
 * @param {IgesEntity} entity Type 110 or 126 curve.
 * @returns {{curve: StepEntity, first: number[], last: number[]}} Support and endpoint positions in increasing parameter order.
 */
export function readCurve(model, directory, entity) {
    if (entity.type === 110) {
        const first = directory.point(xyzAt(entity, 1), entity)
        const last = directory.point(xyzAt(entity, 4), entity)
        const delta = Vector3.subtract(last, first)
        const vector = model.entity('VECTOR', '', model.direction(delta), Math.hypot(...delta))
        return { curve: model.entity('LINE', '', model.point(first), vector), first, last }
    }
    if (entity.type !== 126) {
        throw new SyntaxError('Unsupported IGES edge curve')
    }
    const count = countAt(entity, 1) + 1
    const degree = countAt(entity, 2)
    const closed = flagAt(entity, 4)
    const { knots, multiplicities, next } = axisKnots(entity, 7, count, degree)
    const start = next + count
    const end = start + 3 * count
    if (end + 2 > entity.params.length || numberAt(entity, end) >= numberAt(entity, end + 1)) {
        throw new SyntaxError('Invalid IGES curve interval')
    }
    const weights = Array.from({ length: count }, (_, i) => numberAt(entity, next + i))
    const poles = Array.from({ length: count }, (_, i) => directory.point(xyzAt(entity, start + 3 * i), entity))
    const geometry = [degree, poles.map((xyz) => model.point(xyz)), '.UNSPECIFIED.', closed ? '.T.' : '.F.', '.F.']
    const curve = spline(model, 'CURVE', geometry, [multiplicities, knots], weights)
    return { curve, first: poles[0], last: poles[count - 1] }
}

/**
 * Transfers a plane or tensor-product B-spline to the trimmed-face evaluator.
 * @param {SolidModel} model Target topology.
 * @param {SolidDirectory} directory Directory and occurrence placement.
 * @param {IgesEntity} entity Type 190 plane or type 128 spline surface.
 * @returns {StepEntity} Support in output length units.
 */
export function readSurface(model, directory, entity) {
    if (entity.type === 190) {
        const point = directory.entry(entity.params[1], 116)
        const origin = directory.point(xyzAt(point, 1), point)
        const normal = directory.direction(directory.entry(entity.params[2], 123))
        // Form zero leaves the in-plane axis unspecified. The frame evaluator
        // selects its perpendicular from the smallest absolute normal component.
        const frame =
            entity.form === 1
                ? model.frame(origin, normal, directory.direction(directory.entry(entity.params[3], 123)))
                : model.entity('AXIS2_PLACEMENT_3D', '', model.point(origin), model.direction(normal), null)
        return model.entity('PLANE', '', frame)
    }
    if (entity.type !== 128) {
        throw new SyntaxError('Unsupported IGES face surface')
    }
    const nu = countAt(entity, 1) + 1
    const nv = countAt(entity, 2) + 1
    const du = countAt(entity, 3)
    const dv = countAt(entity, 4)
    const u = axisKnots(entity, 10, nu, du)
    const v = axisKnots(entity, u.next, nv, dv)
    const start = v.next + nu * nv
    const end = start + 3 * nu * nv
    if (
        end + 4 > entity.params.length ||
        numberAt(entity, end) >= numberAt(entity, end + 1) ||
        numberAt(entity, end + 2) >= numberAt(entity, end + 3)
    ) {
        throw new SyntaxError('Invalid IGES surface interval')
    }
    // The file varies U fastest. The evaluator stores an outer array of U columns.
    const weights = []
    const poles = []
    for (let i = 0; i < nu; i++) {
        const column = []
        const values = []
        for (let j = 0; j < nv; j++) {
            const index = j * nu + i
            column.push(model.point(directory.point(xyzAt(entity, start + 3 * index), entity)))
            values.push(numberAt(entity, v.next + index))
        }
        weights.push(values)
        poles.push(column)
    }
    const geometry = [du, dv, poles, '.UNSPECIFIED.', flagAt(entity, 5) ? '.T.' : '.F.', flagAt(entity, 6) ? '.T.' : '.F.', '.F.']
    return spline(model, 'SURFACE', geometry, [u.multiplicities, v.multiplicities, u.knots, v.knots], weights)
}

/**
 * Constructs the six supporting planes of an IGES type 150 block. Opposite
 * sides use opposite cyclic axis orders so each wire follows its outward normal.
 * @param {SolidModel} model Target topology.
 * @param {SolidDirectory} directory Placement of this primitive.
 * @param {IgesEntity} entity Block lengths, origin, X and Z directions.
 * @returns {StepEntity} Closed solid with shared edges.
 */
export function buildBlock(model, directory, entity) {
    const lengths = xyzAt(entity, 1)
    const origin = xyzAt(entity, 4, [0, 0, 0])
    const x = Vector3.normalize(xyzAt(entity, 7, [1, 0, 0]))
    const z = Vector3.normalize(xyzAt(entity, 10, [0, 0, 1]))
    const y = Vector3.normalize(Vector3.cross(z, x))
    if (lengths.some((value) => value <= 0) || !y.some(Boolean) || Math.abs(Vector3.dot(x, z)) > 1e-7) {
        throw new SyntaxError('Invalid IGES block dimensions or frame')
    }
    const axes = [x, y, z].map((axis, i) => Vector3.scale(axis, lengths[i]))
    const corners = Array.from({ length: 8 }, (_, code) => {
        let point = origin
        for (let i = 0; i < 3; i++) {
            if (code & (1 << i)) {
                point = Vector3.add(point, axes[i])
            }
        }
        return directory.point(point)
    })
    const vertices = corners.map((corner) => model.vertex(corner))
    const edges = new Map()
    const faces = []
    for (let axis = 0; axis < 3; axis++) {
        for (const side of [0, 1]) {
            const base = side << axis
            const u = 1 << ((axis + 2 - side) % 3)
            const v = 1 << ((axis + 1 + side) % 3)
            const loop = [base, base | u, base | u | v, base | v]
            const uses = loop.map((a, i) => {
                const b = loop[(i + 1) % loop.length]
                const lo = Math.min(a, b)
                const hi = Math.max(a, b)
                const key = lo * vertices.length + hi
                if (!edges.has(key)) {
                    edges.set(key, model.edge(vertices[lo], vertices[hi]))
                }
                return model.use(edges.get(key), a === lo)
            })
            const du = Vector3.subtract(corners[base | u], corners[base])
            const dv = Vector3.subtract(corners[base | v], corners[base])
            const frame = model.frame(corners[base], Vector3.cross(du, dv), du)
            faces.push(model.face([model.bound(uses)], model.entity('PLANE', '', frame)))
        }
    }
    return model.solid(faces)
}
