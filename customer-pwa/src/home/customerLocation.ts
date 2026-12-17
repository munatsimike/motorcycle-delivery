/** Blue person silhouette for the customer's own device location. Never a motorcycle. */
export const CUSTOMER_LOCATION_SILHOUETTE = {
  path: 'M16 1.2 A4.8 4.8 0 1 1 16 10.8 A4.8 4.8 0 1 1 16 1.2 Z M12 12 H20 Q23 12 24 16 L27 23 Q28 26 25 27 Q23 28 21 24 L20 21 V35 Q20 38 17.5 38 Q15 38 15 35 V28 H14 V35 Q14 38 11.5 38 Q9 38 9 35 V21 L7 25 Q6 27 4 26 Q2 25 3.5 22 L8 15 Q9.5 12 12 12 Z',
  fillColor: '#1A73E8',
  fillOpacity: 1,
  strokeColor: '#FFFFFF',
  strokeWeight: 1.5,
  scale: 0.7,
} as const;

// Anchor the feet of the silhouette at the customer's actual coordinates.
export const CUSTOMER_LOCATION_ANCHOR = { x: 16, y: 38 } as const;

export function customerLocationIcon<T>(anchor: T) {
  return { ...CUSTOMER_LOCATION_SILHOUETTE, anchor };
}
