import { normalizeRiderPhone } from './phone.ts';

export const RESEND_COOLDOWN_MS = 60_000;
export const MAX_SENDS_PER_HOUR = 5;
export const LICENCE_MAX_BYTES = 5 * 1024 * 1024;
export const LICENCE_MAX_EDGE = 8_000;
const TAKEN_REGISTRATION = 'TAKEN 1';

export type ReviewState = 'missing' | 'pending' | 'verified' | 'rejected';
export type AccountState = 'incomplete' | 'pending' | 'approved' | 'suspended';

export type Motorbike = {
  registrationNumber: string;
  make: string;
  model: string;
  colour: string;
  status: Exclude<ReviewState, 'missing'>;
};

export type Application = {
  phone: string;
  fullName: string | null;
  nameLocked: boolean;
  address: string | null;
  licence: ReviewState;
  motorbike: Motorbike | null;
  account: AccountState;
};

export type SendCodeResult = 'sent' | 'cooldown' | 'limited';
export type VerifyCodeResult = 'ok' | 'invalid' | 'expired' | 'limited';

type Clock = {
  sentAt: number;
  sends: number;
};

const clocks = new Map<string, Clock>();
const applications = new Map<string, Application>();

seed('0771000002', {
  fullName: 'Tendai Moyo',
  nameLocked: true,
  address: '12 First Street',
  licence: 'missing',
  motorbike: null,
  account: 'incomplete',
});
seed('0771000003', {
  fullName: 'Rudo Ncube',
  nameLocked: true,
  address: 'Shop 4, Market Square',
  licence: 'pending',
  motorbike: null,
  account: 'incomplete',
});
seed('0771000004', {
  fullName: 'Farai Dube',
  nameLocked: true,
  address: 'Unit 2, Industrial Site',
  licence: 'missing',
  motorbike: { registrationNumber: 'AEF 2041', make: 'Honda', model: 'CB125', colour: 'Black', status: 'pending' },
  account: 'incomplete',
});
seed('0771000005', {
  fullName: 'Chipo Sibanda',
  nameLocked: true,
  address: 'Opposite OK Supermarket',
  licence: 'pending',
  motorbike: { registrationNumber: 'AEG 1180', make: 'Yamaha', model: 'YBR', colour: 'Red', status: 'pending' },
  account: 'pending',
});
seed('0771000006', {
  fullName: 'Tawanda Ndlovu',
  nameLocked: true,
  address: '8 Second Avenue',
  licence: 'verified',
  motorbike: { registrationNumber: 'AEH 3302', make: 'Honda', model: 'Ace', colour: 'Black', status: 'verified' },
  account: 'approved',
});
seed('0771000007', {
  fullName: 'Nyasha Gumbo',
  nameLocked: true,
  address: '15 Station Road',
  licence: 'rejected',
  motorbike: null,
  account: 'incomplete',
});
seed('0771000008', {
  fullName: 'Kuda Mlilo',
  nameLocked: true,
  address: '4 Workshop Close',
  licence: 'pending',
  motorbike: { registrationNumber: 'AEJ 9094', make: 'Boxer', model: 'BM150', colour: 'Blue', status: 'rejected' },
  account: 'incomplete',
});
seed('0771000009', {
  fullName: 'Sipho Nkomo',
  nameLocked: true,
  address: '21 Border Road',
  licence: 'verified',
  motorbike: { registrationNumber: 'AEK 4417', make: 'Honda', model: 'CB125', colour: 'Black', status: 'verified' },
  account: 'suspended',
});

const SAMPLE_ADDRESSES = [
  '12 First Street',
  'Shop 4, Market Square',
  'Opposite OK Supermarket',
  'Unit 2, Industrial Site',
  '8 Second Avenue',
  '15 Station Road',
];

function seed(phone: string, application: Omit<Application, 'phone'>): void {
  const normalized = normalizeRiderPhone(phone);
  applications.set(normalized, { phone: normalized, ...application });
}

export function resetSimulation(): void {
  clocks.clear();
  applications.clear();
}

export function sendCode(phone: string, now = Date.now()): SendCodeResult {
  const clock = clocks.get(phone) ?? { sentAt: 0, sends: 0 };
  if (clock.sends >= MAX_SENDS_PER_HOUR) {
    return 'limited';
  }
  if (clock.sentAt > 0 && now - clock.sentAt < RESEND_COOLDOWN_MS) {
    return 'cooldown';
  }
  clocks.set(phone, { sentAt: now, sends: clock.sends + 1 });
  return 'sent';
}

export function cooldownRemaining(phone: string, now = Date.now()): number {
  const clock = clocks.get(phone);
  if (!clock) {
    return 0;
  }
  return Math.max(0, RESEND_COOLDOWN_MS - (now - clock.sentAt));
}

export function verifyCode(phone: string, code: string): VerifyCodeResult {
  if (code === '222222') {
    return 'limited';
  }
  if (code === '111111') {
    return 'expired';
  }
  if (!/^\d{6}$/.test(code) || code === '000000') {
    return 'invalid';
  }
  if (!applications.has(phone)) {
    applications.set(phone, {
      phone,
      fullName: null,
      nameLocked: false,
      address: null,
      licence: 'missing',
      motorbike: null,
      account: 'incomplete',
    });
  }
  return 'ok';
}

export function readApplication(phone: string): Application | null {
  const application = applications.get(phone);
  return application ? structuredClone(application) : null;
}

export function savePersonalDetails(phone: string, fullName: string, address: string): Application {
  const application = required(phone);
  if (!application.nameLocked) {
    application.fullName = fullName;
    application.nameLocked = true;
  }
  application.address = address;
  return structuredClone(application);
}

export function saveLicence(phone: string): Application {
  const application = required(phone);
  if (application.licence === 'verified') {
    return structuredClone(application);
  }
  application.licence = 'pending';
  refreshAccount(application);
  return structuredClone(application);
}

export function saveMotorbike(
  phone: string,
  motorbike: Omit<Motorbike, 'status'>,
): { ok: true; application: Application } | { ok: false; error: 'duplicate' } {
  const application = required(phone);
  if (application.motorbike?.status === 'verified') {
    return { ok: true, application: structuredClone(application) };
  }
  if (motorbike.registrationNumber === TAKEN_REGISTRATION && application.motorbike?.registrationNumber !== TAKEN_REGISTRATION) {
    return { ok: false, error: 'duplicate' };
  }
  const status = application.motorbike?.status === 'rejected' || application.motorbike?.status === 'pending'
    ? 'pending'
    : 'pending';
  application.motorbike = { ...motorbike, status };
  refreshAccount(application);
  return { ok: true, application: structuredClone(application) };
}

export async function searchAddresses(query: string): Promise<string[]> {
  const text = query.trim().toLowerCase();
  if (text.length < 2) {
    return [];
  }
  await delay(180);
  return SAMPLE_ADDRESSES.filter((address) => address.toLowerCase().includes(text));
}

export function nextStep(application: Application): 'details' | 'licence' | 'motorbike' | 'status' {
  if (!application.fullName || !application.address) {
    return 'details';
  }
  if (application.account === 'approved' || application.account === 'suspended') {
    return 'status';
  }
  if (application.licence === 'rejected' || application.licence === 'missing') {
    return 'licence';
  }
  if (!application.motorbike || application.motorbike.status === 'rejected') {
    return 'motorbike';
  }
  return 'status';
}

function required(phone: string): Application {
  const application = applications.get(phone);
  if (!application) {
    throw new Error('Verify the mobile number first.');
  }
  return application;
}

function refreshAccount(application: Application): void {
  if (application.account === 'approved' || application.account === 'suspended') {
    return;
  }
  const licenceReady = application.licence === 'pending' || application.licence === 'verified';
  const motorbikeReady = application.motorbike?.status === 'pending' || application.motorbike?.status === 'verified';
  application.account = licenceReady && motorbikeReady ? 'pending' : 'incomplete';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
