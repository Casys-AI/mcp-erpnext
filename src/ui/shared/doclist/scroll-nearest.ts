/**
 * Décalage `scrollTop` pour amener un enfant dans le cadre d'un scroller,
 * sans toucher aux ancêtres — `scrollIntoView` remonterait jusqu'à l'iframe
 * hôte.
 *
 * Même règle que `block: "nearest"` : rien si déjà visible ; le minimum
 * sinon ; si l'enfant dépasse le cadre, on aligne le haut (début du détail,
 * pas le pied du squelette qu'on venait de viser).
 */

export function nearestScrollDelta(
  scroller: { top: number; bottom: number },
  child: { top: number; bottom: number },
  margin = 0,
): number {
  const safeMargin = Math.max(0, margin);
  const childHeight = child.bottom - child.top;
  const frameHeight = scroller.bottom - scroller.top;
  const maxBottom = scroller.bottom - safeMargin;
  if (child.top >= scroller.top && child.bottom <= maxBottom) {
    return 0;
  }
  if (childHeight + safeMargin >= frameHeight || child.top < scroller.top) {
    if (child.top >= scroller.top && child.bottom <= scroller.bottom) {
      return 0;
    }
    return child.top - scroller.top;
  }
  return child.bottom - maxBottom;
}
