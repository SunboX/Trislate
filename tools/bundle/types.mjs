/**
 * @typedef {object} StaticMethod
 * @property {number} start Index of the `static` token.
 * @property {number} parameters Index of the parenthesis that opens the parameter list.
 * @property {number} end Index of the brace that closes the body.
 * @property {string} keyword Function keyword with its modifiers, for example `async function*`.
 * @property {string} functionName Name of the module function that replaces the method.
 */

/**
 * @typedef {object} StaticMethodOwner
 * @property {string} file Module that declares the class.
 * @property {number} name Token index of the class name in its declaration.
 * @property {Map<string, StaticMethod>} methods Static methods by member name. Private names keep their `#`.
 */

/**
 * @typedef {object} ArrayPattern
 * @property {string} variable Generated variable that holds the array while its elements are read.
 * @property {number} count Number of elements that the pattern asks for, including holes.
 * @property {string[]} declarators One declarator per named element, in evaluation order.
 */

/**
 * @typedef {object} TextEdit
 * @property {number} from Offset of the first replaced character.
 * @property {number} to Offset behind the last replaced character, equal to `from` for an insertion.
 * @property {string} text Replacement.
 */

export {}
