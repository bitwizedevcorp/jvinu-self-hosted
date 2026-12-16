/**
 * `value` without any of `chars` at its end: `trimEndOf("a/b//", "/")` is "a/b". A loop, so
 * it takes time in proportion to the string: a regular expression such as /\/+$/ is retried
 * at every run of the characters and slows down on long ones, which a request can contain.
 */
export function trimEndOf(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value[end - 1])) end--;
  return value.slice(0, end);
}
