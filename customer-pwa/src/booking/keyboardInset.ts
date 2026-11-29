/** Space the booking sheet keeps above the on-screen keyboard. */
export function keyboardViewportInset(innerHeight: number, viewportHeight: number, offsetTop: number): number {
  return Math.max(0, innerHeight - viewportHeight - offsetTop);
}
