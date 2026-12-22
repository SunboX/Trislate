/**
 * Creates a self-contained VRML 2 mesh with a material, winding, and placement.
 *
 * @param {{ccw?: boolean, translation?: number[]}} [options={}] Geometry options.
 * @returns {string} Synthetic VRML source.
 */
export function createVrmlFixture({ ccw = true, translation = [0, 0, 0] } = {}) {
    return `#VRML V2.0 utf8
Transform {
  translation ${translation.join(' ')}
  children [
    Shape {
      appearance Appearance { material Material { diffuseColor 0.8 0.1 0.2 } }
      geometry IndexedFaceSet {
        ccw ${ccw ? 'TRUE' : 'FALSE'}
        coord Coordinate { point [0 0 0, 1 0 0, 1 1 0, 0 1 0] }
        coordIndex [0, 1, 2, 3, -1]
      }
    }
  ]
}
`
}
