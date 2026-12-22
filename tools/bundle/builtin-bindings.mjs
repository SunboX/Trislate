/**
 * Module variables for the built-in functions that the importer calls most often.
 *
 * `Math.abs(x)` looks up `Math` in the global object and then `abs` in `Math`. Code that has not run
 * often enough to be optimized repeats both lookups on every call. The bundler replaces each such
 * member access with the variable below, which holds the same function. Only functions that ignore
 * their receiver may appear here. `Array.from` therefore stays a member call.
 */
const { abs, acos, asin, atan2, ceil, clz32, cos, floor, fround, hypot, imul, max, min, round, sign, sin, sqrt, tan, trunc } = Math
const { isFinite, isInteger, isNaN, isSafeInteger } = Number
const { defineProperty, freeze, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, is, isExtensible, keys } = Object
const { isArray } = Array
const { ownKeys } = Reflect

export {
    abs as Math$abs,
    acos as Math$acos,
    asin as Math$asin,
    atan2 as Math$atan2,
    ceil as Math$ceil,
    clz32 as Math$clz32,
    cos as Math$cos,
    floor as Math$floor,
    fround as Math$fround,
    hypot as Math$hypot,
    imul as Math$imul,
    max as Math$max,
    min as Math$min,
    round as Math$round,
    sign as Math$sign,
    sin as Math$sin,
    sqrt as Math$sqrt,
    tan as Math$tan,
    trunc as Math$trunc,
    isFinite as Number$isFinite,
    isInteger as Number$isInteger,
    isNaN as Number$isNaN,
    isSafeInteger as Number$isSafeInteger,
    defineProperty as Object$defineProperty,
    freeze as Object$freeze,
    getOwnPropertyDescriptor as Object$getOwnPropertyDescriptor,
    getPrototypeOf as Object$getPrototypeOf,
    hasOwn as Object$hasOwn,
    is as Object$is,
    isExtensible as Object$isExtensible,
    keys as Object$keys,
    isArray as Array$isArray,
    ownKeys as Reflect$ownKeys
}
