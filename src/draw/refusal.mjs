/** Why an element cannot be drawn, changed or erased as asked. The caller says it in its own words. */
export class DrawRefusal extends Error {
  /**
   * @param {string} message what is wrong
   * @param {{ field?: string, advice?: string }} [more] the value that is wrong, and what to do
   */
  constructor(message, { field, advice } = {}) {
    super(message);
    this.field = field;
    this.advice = advice;
  }
}
