import riderNorth from '../assets/motorcycle/rider-north.webp';
import riderNortheast from '../assets/motorcycle/rider-northeast.webp';
import riderEast from '../assets/motorcycle/rider-east.webp';
import riderSoutheast from '../assets/motorcycle/rider-southeast.webp';
import riderSouth from '../assets/motorcycle/rider-south.webp';
import riderSouthwest from '../assets/motorcycle/rider-southwest.webp';
import riderWest from '../assets/motorcycle/rider-west.webp';
import riderNorthwest from '../assets/motorcycle/rider-northwest.webp';
import {
  preloadDirectionalMotorcycles,
  stableMotorcycleDirection,
  type MotorcycleDirection,
} from '../deliveries/motorcycleDirection';

export const DIRECTIONAL_MOTORCYCLE_ICONS: Record<MotorcycleDirection, string> = {
  north: riderNorth,
  northeast: riderNortheast,
  east: riderEast,
  southeast: riderSoutheast,
  south: riderSouth,
  southwest: riderSouthwest,
  west: riderWest,
  northwest: riderNorthwest,
};

/** Decode the eight sprites once a home or tracking map is actually mounting. */
export function preloadMapMotorcycles(): void {
  preloadDirectionalMotorcycles(Object.values(DIRECTIONAL_MOTORCYCLE_ICONS));
}

export function directionalMotorcycleUrl(id: string): string {
  return DIRECTIONAL_MOTORCYCLE_ICONS[stableMotorcycleDirection(id)];
}
