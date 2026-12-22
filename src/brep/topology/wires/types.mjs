/**
 * @typedef {object} WirePcurveAdaptor
 * @property {string} curveType Type of the retained parameter-space curve.
 * @property {number[]} range First and last parameters in the basis curve's direction.
 * @property {boolean} [reversed] Whether the wire visits the sampled points in reverse order.
 * @property {number} [radius] Radius for a circular pcurve.
 * @property {{degree: number, knotVector: number[], periodic?: boolean, domain?: number[]}} [curve] Basis for a B-spline pcurve.
 * @property {(parameter: number) => ArrayLike<number>} value2d Evaluates a parameter in face UV coordinates. The adaptor can reuse its result buffer.
 * @property {((parameter: number, out: Float64Array, offset: number) => void)|null} [value2dInto] Optional in-place twin of value2d writing u and v at `offset` and `offset + 1`; must produce bit-identical values.
 */

/**
 * @typedef {object} StoredWireSpline
 * @property {'bspline_curve'} type Stored B-spline curve.
 * @property {number} degree Degree.
 * @property {number[][]} controlPoints Working pcurve poles.
 * @property {number[]} knotVector Expanded basis knots.
 * @property {number[]} [knots] Compact knots.
 * @property {number[]} [multiplicities] Compact knot multiplicities.
 * @property {number[]|null} [weights] Rational weights.
 * @property {number[]} [domain] The solver basis domain.
 * @property {number[]} [periodicDomain] Periodic parameter interval.
 * @property {boolean} [periodic] Whether the spline basis is periodic.
 * @property {boolean} [parameterPeriodic] Whether the adaptor wraps its parameter.
 */

/**
 * @typedef {object} StoredWireAdaptor
 * @property {StoredWireSpline|{type: 'line', origin: number[], direction: number[]}} curve Private or caller-provided stored pcurve.
 * @property {'line'|'bspline_curve'} curveType Type used for the sampling budget.
 * @property {number[]} range Ascending parameter bounds.
 * @property {boolean} reversed Whether the wire traverses the pcurve towards its lower bound.
 * @property {(parameter: number) => number[]} value2d Adaptor point evaluation in the face's UV space.
 * @property {((parameter: number, out: Float64Array, offset: number) => void)|null} [value2dInto] Writes the same two coordinates into the wire's station sequence.
 */

/**
 * @typedef {object} WireEdgeDescription
 * @property {number} id Source edge identity.
 * @property {string} curveType Canonical 3D geometry type.
 * @property {object} curve Linked 3D geometry, shared across occurrences.
 * @property {string|null} sourceCurveType Name of the source geometry before any surface curve is unwrapped.
 * @property {boolean} sameSense Whether this occurrence traverses the edge from start to end.
 * @property {boolean} curveSameSense Whether the basis curve follows the source edge.
 * @property {boolean} curveMatchesEdgeOrientation Whether basis parameters increase in traversal order.
 * @property {number|null} startVertexId First vertex in traversal order.
 * @property {number|null} endVertexId Last vertex in traversal order.
 * @property {number[]} start First vertex position in model space.
 * @property {number[]} end Last vertex position in model space.
 * @property {number[]} [transferredParameterRange] Exact limits in basis curve order when supplied by the exchange.
 * @property {{surfaceId: number|null, curve: object, sourceEntity: object}|null} pcurve Face-local parameter curve when available.
 */

export {}
