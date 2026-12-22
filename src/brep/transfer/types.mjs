/**
 * Records made during one private serial mesh construction.
 * @template {object} V
 * @typedef {object} MeshingScopeEntries
 * @property {object} input Private input that owns the records, compared by identity only.
 * @property {Map<object, V>} entries Records by object identity.
 * @property {MeshingScopeEntries<V>|null} outer Records of the suspended construction this one is nested in.
 */

export {}
