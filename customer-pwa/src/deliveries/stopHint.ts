import { formatStopHint } from '../text/format.ts';
import { deliveryGroup, type DeliveryStatus } from './rules.ts';

/** Keep hints visible on deliveries that are active or can be searched again. */
export function showsCustomerStopHints(status: DeliveryStatus): boolean {
  return deliveryGroup(status) === 'active';
}

/** A typed hint in sentence case. Blank text stays hidden, and the stored value is left unchanged. */
export function visibleStopHint(value: string | null | undefined): string | null {
  const text = formatStopHint(value ?? '');
  return text ? text : null;
}
