// Bundling replaces `Array.isArray` with a variable that injected modules cannot see.
const { isArray } = Array

/**
 * Presents an iterable that is not an array to a loop that reads elements by index.
 *
 * The loop reads `length` before every step. That read advances the iterator by one element and
 * stores the element under its position, so a loop that changes its own Map or Set sees the same
 * elements as a `for…of` loop. A loop that ends early leaves the iterator where it is.
 */
class SteppedList {
    #iterator
    #next
    #position = 0

    /**
     * @param {Iterable<unknown>} iterable Any iterable that is not an array.
     * @throws {TypeError} If the value is not iterable.
     */
    constructor(iterable) {
        this.#iterator = iterable[Symbol.iterator]()
        this.#next = this.#iterator.next
    }

    /** @returns {number} Infinity after a step that produced an element, 0 at the end. */
    get length() {
        const step = this.#next.call(this.#iterator)
        if (step.done) {
            return 0
        }
        const position = this.#position
        if (position > 0) {
            this[position - 1] = undefined
        }
        this[position] = step.value
        this.#position = position + 1
        return Infinity
    }
}

/**
 * Prepares the right-hand side of a `for…of` loop for access by index.
 * @param {Iterable<unknown>} iterable Value that the loop visits.
 * @returns {ArrayLike<unknown>} Arrays and typed arrays themselves, or a list that advances with every read of its length.
 * @throws {TypeError} If the value is not iterable.
 */
export function $list(iterable) {
    return isArray(iterable) || iterable?.BYTES_PER_ELEMENT ? iterable : new SteppedList(iterable)
}

/**
 * Prepares the right-hand side of an array pattern for access by index.
 * @param {Iterable<unknown>} iterable Value that the pattern takes apart.
 * @param {number} count Number of elements in the pattern, at least one.
 * @returns {ArrayLike<unknown>} An array itself, or the first `count` elements of another iterable.
 * @throws {TypeError} If the value is not iterable.
 */
export function $elements(iterable, count) {
    if (isArray(iterable)) {
        return iterable
    }
    const elements = []
    for (const element of iterable) {
        elements.push(element)
        if (elements.length === count) {
            break
        }
    }
    return elements
}
