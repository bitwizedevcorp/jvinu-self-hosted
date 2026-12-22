/** Keep the left side quiet for the label and the cabin visible on the right. */
export function HomeLandscape() {
  return (
    <span
      aria-hidden="true"
      className="lake-view absolute inset-0 transition-transform duration-500 group-hover:scale-105"
    >
      <span className="absolute inset-0 bg-linear-to-br from-canvas via-canvas/75 via-40% to-transparent to-65%" />
    </span>
  );
}
