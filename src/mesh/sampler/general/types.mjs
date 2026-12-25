/**
 * One node of a boundary wire, a seam or the interior of a trimmed face.
 * @typedef {object} ChartNode
 * @property {number[]} position XYZ position in document units. A boundary node keeps the point of the shared edge polygon, and the
 *     two sides of a seam share one array.
 * @property {number[]} uv Surface parameters. Neighboring nodes of a wire never jump by a period.
 * @property {boolean} [pole] Whether the node lies on a parameter line that collapses to a point.
 */

/**
 * A place on the surface.
 * @typedef {object} SurfacePoint
 * @property {number[]} uv Surface parameters.
 * @property {number[]} position XYZ position in document units.
 * @property {number[]} normal Unit normal of the surface.
 */

/**
 * A boundary wire in the unrolled parameter plane, with the material on its left.
 * @typedef {object} ParameterLoop
 * @property {ChartNode[]} nodes Nodes without the repeated first one.
 * @property {number[]} turns Turns around the surface in U and V. Both are zero when the wire closes in the parameter plane.
 * @property {boolean} [isSeam] Whether the wire runs there and straight back or is a single point, with the face on all sides.
 */

/**
 * A simply bounded part of the parameter plane with its holes.
 * @typedef {object} TrimmedRegion
 * @property {ChartNode[]} outer Outer polygon in counterclockwise order, including the seams that cut a band open.
 * @property {ChartNode[][]} holes Hole polygons in clockwise order inside the outer polygon.
 */

/**
 * A side of a wire that a seam must not cross, in one of the periods in which the seam can meet it.
 * @typedef {object} SeamObstacle
 * @property {number[]} from Surface parameters of its start.
 * @property {number[]} to Surface parameters of its end.
 * @property {number} low Lowest value of the parameter in which the rings run.
 * @property {number} high Highest value of this parameter.
 * @property {number} reach Highest value of this side and all sides sorted before it.
 */

/**
 * An outline that a cut meets. A cut starts and ends at a ring, or at the same hole in the next period. Every hole between them is divided.
 * @typedef {object} CutStop
 * @property {ParameterLoop} loop Outline.
 * @property {number} enter Index of the node at which the cut arrives.
 * @property {number} leave Index of the node at which it continues.
 * @property {number[]} shift Translation of the outline in U and V, a whole number of periods.
 */

/**
 * A node of an outline in one of the periods.
 * @typedef {object} RouteNode
 * @property {ParameterLoop} loop Outline.
 * @property {number} index Index of the node.
 * @property {number[]} shift Translation of the outline in U and V.
 * @property {number[]} uv Translated parameters of the node.
 */

/**
 * A place where a parameter line crosses the side of an outline.
 * @typedef {object} RouteCrossing
 * @property {ParameterLoop} loop Outline.
 * @property {number} side Index of the first node of the side.
 * @property {number[]} shift Translation of the outline in U and V.
 * @property {number} position Parameter along the line.
 */

/**
 * A parameter line that collapses to one point of the surface.
 * @typedef {object} SurfacePole
 * @property {0|1} axis Parameter that is constant on the line.
 * @property {number} value Value of this parameter.
 * @property {number[]} position XYZ position of the point.
 */

/**
 * Limits for the interior of a face.
 * @typedef {object} RefinementLimits
 * @property {number} deflection Largest distance between a triangle and the surface in document units.
 * @property {number} drift Largest distance between an edge and its line on the surface in document units, in any direction. It is
 *     infinite where the triangulation can still replace an edge that comes close to other nodes.
 * @property {number} angle Largest angle between the normals at the ends of an edge in radians.
 * @property {number} minimumSize Edge length in document units below which nothing is divided.
 */

export {}
