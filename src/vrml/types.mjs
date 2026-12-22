/**
 * @typedef {{start: number, end: number}} VrmlTokenRange Token indices of a node or its body. The end is exclusive.
 * @typedef {{nodeType: string, body: VrmlTokenRange}} VrmlDefinition
 * @typedef {{definitions: Map<string, VrmlDefinition>, fileName: string, meshes: import('../api/types.mjs').ImportMesh[], scale: number}} VrmlParserState
 * @typedef {{diffuseColor: number[]}} VrmlMaterial
 * @typedef {{type: 'material', value: VrmlMaterial}|{type: 'coordinates'|'colors', value: ArrayLike<number>}|{type: 'shape'|'group'|'transform', value: null}|{type: 'mesh', value: import('../api/types.mjs').ImportMesh}} VrmlNodeValue
 * @typedef {{color: number[], coordinates: ArrayLike<number>, coordIndex: ArrayLike<number>, ccw: boolean, fileName: string, meshIndex: number, scale: number, transform: number[]}} VrmlMeshOptions
 */

export {}
