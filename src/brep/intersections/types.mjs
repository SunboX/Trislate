/**
 * Initial uniform sampling of one 2D curve polygon before any reciprocal box refinement.
 * The arrays are shared by every polygon restored from the same lattice and must not be written.
 * @typedef {object} CurvePolygonLattice
 * @property {number} count Number of lattice nodes, after the minimum of three.
 * @property {number} first Lower parameter of the sampled trim interval.
 * @property {number} last Upper parameter of the sampled trim interval.
 * @property {number} tolerance Intersection tolerance that seeded the deflection.
 * @property {number[][]} points Curve point evaluation values at the lattice parameters, in lattice order.
 * @property {number[]} parameters Lattice parameters in increasing order.
 * @property {number[]} min Lower corner of the lattice box before its gap.
 * @property {number[]} max Upper corner of the lattice box before its gap.
 * @property {number} gap 2D bounding box gap after the constructor's 1.5 deflection enlargement.
 * @property {boolean} empty Whether the lattice box received no point.
 * @property {number} deflection Largest midpoint distance from its lattice chord, including the floor.
 */

export {}
