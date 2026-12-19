/** The simulated application is available only while the site is not a production build. */
export function registrationPreviewEnabled(prod: boolean): boolean {
  return prod !== true;
}
