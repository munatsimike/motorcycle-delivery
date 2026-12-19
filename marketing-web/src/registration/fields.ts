export function normalizePersonName(input: string): string {
  const name = input.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 200 || /[\u0000-\u001f]/.test(name)) {
    throw new Error('Enter your full name.');
  }
  return name;
}

export function normalizeAddress(input: string): string {
  const address = input.trim().replace(/\s+/g, ' ');
  if (address.length < 1 || address.length > 500 || /[\u0000-\u001f]/.test(address)) {
    throw new Error('Enter your address.');
  }
  return address;
}

export function normalizeRegistrationNumber(input: string): string {
  const value = input.trim().replace(/\s+/g, ' ');
  if (!value || value.length > 20) {
    throw new Error('Enter a registration number.');
  }
  return value.toUpperCase();
}

export function normalizeVehicleText(input: string, field: 'make' | 'model' | 'colour', max: number): string {
  const value = input.trim().replace(/\s+/g, ' ');
  if (!value || value.length > max) {
    throw new Error(`Enter a ${field}.`);
  }
  return value;
}
