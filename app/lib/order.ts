/**
 * Strings in code-unit order: what `sort()` does with no compare function, written out. Keys
 * and file names sort this way on purpose, the way S3 and the other stores list them; a
 * locale-aware order would differ between servers and from the stores' own listings.
 */
export const codeUnitOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
