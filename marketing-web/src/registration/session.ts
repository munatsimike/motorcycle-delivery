export type RiderBrowserSession = {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
};

type Memory = {
  session: RiderBrowserSession | null;
  registrationProof: string | null;
  verifiedPhone: string | null;
};

const empty = (): Memory => ({
  session: null,
  registrationProof: null,
  verifiedPhone: null,
});

let memory: Memory = empty();
let generation = 0;
let refreshInFlight: Promise<RiderBrowserSession> | null = null;

export function readSession(): RiderBrowserSession | null {
  return memory.session ? { ...memory.session } : null;
}

export function rememberSession(session: RiderBrowserSession): void {
  memory.session = { ...session };
  memory.registrationProof = null;
}

export function rememberRegistrationProof(proof: string): void {
  if (proof.trim() !== proof || proof.length < 20 || /[\s?#]/.test(proof)) {
    throw new Error('The registration proof cannot be stored.');
  }
  memory.registrationProof = proof;
  memory.session = null;
}

export function readRegistrationProof(): string | null {
  return memory.registrationProof;
}

export function noteVerifiedPhone(phone: string): void {
  memory.verifiedPhone = phone;
}

export function readVerifiedPhone(): string | null {
  return memory.verifiedPhone;
}

export function clearSession(): void {
  generation += 1;
  memory = empty();
}

/** A new page load starts signed out. Saved server progress is loaded again only after a new verification. */
export function beginVisit(): void {
  clearSession();
}

export function refreshSession(
  rotate: (refreshToken: string) => Promise<RiderBrowserSession>,
): Promise<RiderBrowserSession> {
  const current = memory.session;
  if (!current) {
    return Promise.reject(new Error('Sign in again.'));
  }
  if (refreshInFlight) {
    return refreshInFlight;
  }
  const started = generation;
  const token = current.refreshToken;
  const flight = rotate(token)
    .then((next) => {
      if (generation !== started) {
        throw new Error('Sign in again.');
      }
      memory.session = { ...next };
      return { ...memory.session };
    })
    .catch((error: unknown) => {
      if (generation === started) {
        clearSession();
      }
      throw error;
    })
    .finally(() => {
      if (refreshInFlight === flight) {
        refreshInFlight = null;
      }
    });
  refreshInFlight = flight;
  return flight;
}

/** Live registration stays disconnected until the website is approved to call the API. */
export function registrationRequest(): Promise<never> {
  return Promise.reject(new Error('Live registration is not connected.'));
}
