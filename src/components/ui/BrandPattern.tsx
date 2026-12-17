/**
 * Decorative pattern for large maroon brand areas, built from the graphic elements of the YÖDT brand guide: the
 * logo's open book (page lines with a rounded spine and a hanging ribbon), the vertical bars and the diamond. Shapes
 * are a shade darker than the maroon behind them, as on the guide's cover pages; the thin set echoes the guide's
 * "logo outline" element. Purely decorative, so it is hidden from assistive technology.
 */
export function BrandPattern() {
  const book = (
    <>
      <path d="M0 12h140a50 50 0 0 1 0 100H0" />
      <path d="M0 62h150" />
      <path d="M126 62v78l14-13 14 13V62" className="ribbon" />
    </>
  );
  return (
    <svg className="brand-pattern" viewBox="0 0 640 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g className="bold">
        <g transform="translate(-30 70) scale(2)">{book}</g>
        <path d="M455 720v180M523 680v220M591 760v140" />
        <rect x="478" y="78" width="74" height="74" transform="rotate(45 515 115)" className="fill" />
      </g>
      <g className="thin">
        <g transform="translate(40 560) scale(1.2)">{book}</g>
        <rect x="566" y="306" width="48" height="48" transform="rotate(45 590 330)" />
      </g>
    </svg>
  );
}
