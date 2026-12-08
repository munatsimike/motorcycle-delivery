export type DeliveryEstimate = {
  distanceMeters: number;
  suggestedPrice: string;
  pricingVersion: number;
};

export function readDeliveryEstimate(value: unknown): DeliveryEstimate | null {
  if (typeof value !== 'object' || value === null) return null;
  const { distanceMeters, suggestedPrice, pricingVersion } = value as Partial<DeliveryEstimate>;
  if (typeof distanceMeters !== 'number' || !Number.isSafeInteger(distanceMeters) || distanceMeters <= 0 ||
      typeof suggestedPrice !== 'string' || !/^\d{1,10}\.\d{2}$/.test(suggestedPrice) ||
      typeof pricingVersion !== 'number' || !Number.isSafeInteger(pricingVersion) || pricingVersion < 1) return null;
  return { distanceMeters, suggestedPrice, pricingVersion };
}
