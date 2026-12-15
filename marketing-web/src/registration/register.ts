import { normalizeAddress, normalizePersonName, normalizeRegistrationNumber, normalizeVehicleText } from './fields.ts';
import { normalizeRiderPhone } from './phone.ts';
import { registrationPreviewEnabled } from './preview.ts';
import { beginVisit, clearSession, noteVerifiedPhone } from './session.ts';
import {
  cooldownRemaining,
  LICENCE_MAX_BYTES,
  LICENCE_MAX_EDGE,
  nextStep,
  readApplication,
  saveLicence,
  saveMotorbike,
  savePersonalDetails,
  searchAddresses,
  sendCode,
  verifyCode,
  type Application,
  type ReviewState,
} from './simulate.ts';

type Step = 'phone' | 'details' | 'licence' | 'motorbike' | 'status';

const STEPS: Step[] = ['phone', 'details', 'licence', 'motorbike', 'status'];

export function mountRegistration(root: HTMLElement, prod = false): void {
  if (!registrationPreviewEnabled(prod)) {
    return;
  }
  beginVisit();
  const phoneInput = requiredInput(root, 'reg-phone');
  const consent = requiredBox(root, 'reg-consent');
  const sendButton = requiredButton(root, 'reg-send');
  const codeInput = requiredInput(root, 'reg-code');
  const verifyButton = requiredButton(root, 'reg-verify');
  const resendButton = requiredButton(root, 'reg-resend');
  const nameInput = requiredInput(root, 'reg-name');
  const addressInput = requiredInput(root, 'reg-address');
  const detailsButton = requiredButton(root, 'reg-details-save');
  const licenceInput = requiredFile(root, 'reg-licence');
  const licenceButton = requiredButton(root, 'reg-licence-save');
  const registrationInput = requiredInput(root, 'reg-registration');
  const makeInput = requiredInput(root, 'reg-make');
  const modelInput = requiredInput(root, 'reg-model');
  const colourInput = requiredInput(root, 'reg-colour');
  const motorbikeButton = requiredButton(root, 'reg-motorbike-save');
  let phone = '';
  let application: Application | null = null;
  let previewUrl = '';
  let suggestionTimer = 0;
  let cooldownTimer = 0;

  sendButton.addEventListener('click', () => {
    void send(false);
  });
  resendButton.addEventListener('click', () => {
    void send(true);
  });
  verifyButton.addEventListener('click', () => {
    void verify();
  });
  detailsButton.addEventListener('click', () => {
    saveDetails();
  });
  licenceInput.addEventListener('change', () => {
    void previewLicence();
  });
  licenceButton.addEventListener('click', () => {
    void storeLicence();
  });
  motorbikeButton.addEventListener('click', () => {
    storeMotorbike();
  });
  addressInput.addEventListener('input', () => {
    window.clearTimeout(suggestionTimer);
    suggestionTimer = window.setTimeout(() => {
      void refreshSuggestions();
    }, 160);
  });
  addressInput.addEventListener('keydown', onAddressKey);
  root.addEventListener('click', (event) => {
    const step = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-reg-step]');
    if (step?.dataset.regStep) {
      show(step.dataset.regStep as Step);
      return;
    }
    const suggestion = (event.target as HTMLElement).closest<HTMLElement>('[data-address]');
    if (suggestion?.dataset.address) {
      chooseAddress(suggestion.dataset.address);
    }
  });
  document.addEventListener('click', (event) => {
    if (!root.contains(event.target as Node)) {
      setSuggestions([]);
    }
  });

  async function send(resend: boolean): Promise<void> {
    clearMessage('reg-phone-message');
    clearMessage('reg-code-message');
    if (!consent.checked) {
      setMessage('reg-phone-message', 'Confirm that Riders can send the verification code on WhatsApp.', true);
      return;
    }
    try {
      phone = normalizeRiderPhone(phoneInput.value);
    } catch (error) {
      setMessage('reg-phone-message', error instanceof Error ? error.message : 'Enter a valid mobile number.', true);
      return;
    }
    const remaining = cooldownRemaining(phone);
    if (resend && remaining > 0) {
      setMessage('reg-code-message', `A code was already sent. Wait ${formatSeconds(remaining)} before requesting another.`, true);
      return;
    }
    setBusy(resend ? resendButton : sendButton, resend ? 'Sending a new code' : 'Sending code');
    await wait(350);
    const result = sendCode(phone);
    clearBusy(resend ? resendButton : sendButton);
    if (result === 'limited') {
      setMessage('reg-phone-message', 'Too many verification attempts. Try again later.', true);
      return;
    }
    if (result === 'cooldown') {
      setMessage('reg-code-message', `A code was already sent. Wait ${formatSeconds(cooldownRemaining(phone))} before requesting another.`, true);
      return;
    }
    root.querySelector<HTMLElement>('#reg-otp')?.removeAttribute('hidden');
    setMessage('reg-code-message', 'Enter the 6-digit code. This preview does not send a WhatsApp message.', false);
    startCooldown();
  }

  async function verify(): Promise<void> {
    clearMessage('reg-code-message');
    const code = codeInput.value.trim();
    if (!/^\d{6}$/.test(code)) {
      setMessage('reg-code-message', 'Enter the 6-digit code.', true);
      return;
    }
    setBusy(verifyButton, 'Checking code');
    await wait(350);
    const result = verifyCode(phone, code);
    clearBusy(verifyButton);
    if (result === 'invalid') {
      setMessage('reg-code-message', 'Incorrect verification code.', true);
      return;
    }
    if (result === 'expired') {
      setMessage('reg-code-message', 'That code has expired. Request a new code.', true);
      return;
    }
    if (result === 'limited') {
      setMessage('reg-code-message', 'Too many verification attempts. Try again later.', true);
      return;
    }
    application = readApplication(phone);
    if (!application) {
      return;
    }
    noteVerifiedPhone(phone);
    fillDetails(application);
    fillMotorbike(application);
    renderLicence(application);
    renderStatus(application);
    show(nextStep(application));
  }

  function saveDetails(): void {
    if (!application) {
      return;
    }
    clearMessage('reg-details-message');
    let fullName = application.fullName ?? '';
    if (!application.nameLocked) {
      try {
        fullName = normalizePersonName(nameInput.value);
      } catch (error) {
        setMessage('reg-details-message', error instanceof Error ? error.message : 'Enter your full name.', true);
        return;
      }
    }
    let address = '';
    try {
      address = normalizeAddress(addressInput.value);
    } catch (error) {
      setMessage('reg-details-message', error instanceof Error ? error.message : 'Enter your address.', true);
      return;
    }
    application = savePersonalDetails(phone, fullName, address);
    fillDetails(application);
    renderStatus(application);
    show(application.licence === 'verified' && application.motorbike?.status === 'verified' ? 'status' : nextStep(application));
  }

  async function previewLicence(): Promise<void> {
    clearMessage('reg-licence-message');
    revokePreview();
    const file = licenceInput.files?.[0];
    const preview = root.querySelector<HTMLImageElement>('#reg-licence-preview');
    if (!file || !preview) {
      return;
    }
    const problem = await licenceProblem(file);
    if (problem) {
      licenceInput.value = '';
      preview.hidden = true;
      setMessage('reg-licence-message', problem, true);
      return;
    }
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
    preview.hidden = false;
  }

  async function storeLicence(): Promise<void> {
    if (!application || application.licence === 'verified') {
      return;
    }
    clearMessage('reg-licence-message');
    const file = licenceInput.files?.[0];
    if (!file) {
      setMessage('reg-licence-message', 'Choose a photo of your driving licence.', true);
      return;
    }
    const problem = await licenceProblem(file);
    if (problem) {
      setMessage('reg-licence-message', problem, true);
      return;
    }
    setBusy(licenceButton, 'Saving licence');
    await wait(300);
    application = saveLicence(phone);
    clearBusy(licenceButton);
    licenceInput.value = '';
    revokePreview();
    renderLicence(application);
    renderStatus(application);
    show(nextStep(application));
  }

  function storeMotorbike(): void {
    if (!application || application.motorbike?.status === 'verified') {
      return;
    }
    clearMessage('reg-motorbike-message');
    let registrationNumber = '';
    let make = '';
    let model = '';
    let colour = '';
    try {
      registrationNumber = normalizeRegistrationNumber(registrationInput.value);
      make = normalizeVehicleText(makeInput.value, 'make', 80);
      model = normalizeVehicleText(modelInput.value, 'model', 80);
      colour = normalizeVehicleText(colourInput.value, 'colour', 40);
    } catch (error) {
      setMessage('reg-motorbike-message', error instanceof Error ? error.message : 'Enter the motorbike details.', true);
      return;
    }
    const saved = saveMotorbike(phone, { registrationNumber, make, model, colour });
    if (!saved.ok) {
      setMessage('reg-motorbike-message', 'That registration number is already registered.', true);
      return;
    }
    application = saved.application;
    fillMotorbike(application);
    renderStatus(application);
    show('status');
  }

  async function refreshSuggestions(): Promise<void> {
    const list = root.querySelector<HTMLElement>('#reg-address-list');
    if (!list) {
      return;
    }
    const query = addressInput.value;
    if (query.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    const matches = await searchAddresses(query);
    if (addressInput.value !== query) {
      return;
    }
    setSuggestions(matches);
  }

  function setSuggestions(matches: string[]): void {
    const list = root.querySelector<HTMLElement>('#reg-address-list');
    if (!list) {
      return;
    }
    list.replaceChildren();
    if (matches.length === 0) {
      list.hidden = true;
      addressInput.setAttribute('aria-expanded', 'false');
      return;
    }
    for (const match of matches) {
      const option = document.createElement('li');
      option.role = 'option';
      option.tabIndex = -1;
      option.dataset.address = match;
      option.textContent = match;
      list.append(option);
    }
    list.hidden = false;
    addressInput.setAttribute('aria-expanded', 'true');
  }

  function chooseAddress(value: string): void {
    addressInput.value = value;
    setSuggestions([]);
    addressInput.focus();
  }

  function onAddressKey(event: KeyboardEvent): void {
    const list = root.querySelector<HTMLElement>('#reg-address-list');
    const options = [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    if (event.key === 'Escape') {
      setSuggestions([]);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') {
      return;
    }
    if (options.length === 0) {
      return;
    }
    event.preventDefault();
    const active = options.findIndex((option) => option.getAttribute('aria-selected') === 'true');
    if (event.key === 'Enter' && active >= 0) {
      chooseAddress(options[active]?.dataset.address ?? '');
      return;
    }
    const next = event.key === 'ArrowUp'
      ? (active <= 0 ? options.length - 1 : active - 1)
      : (active < 0 || active >= options.length - 1 ? 0 : active + 1);
    options.forEach((option, index) => {
      option.setAttribute('aria-selected', index === next ? 'true' : 'false');
    });
  }

  window.addEventListener('pagehide', () => {
    revokePreview();
    clearSession();
  });

  function show(step: Step): void {
    if (step !== 'licence') {
      revokePreview();
    }
    for (const name of STEPS) {
      root.querySelector<HTMLElement>(`#reg-step-${name}`)?.toggleAttribute('hidden', name !== step);
      const tab = root.querySelector<HTMLButtonElement>(`[data-reg-step="${name}"]`);
      if (!tab) {
        continue;
      }
      const available = canOpen(name);
      tab.disabled = !available;
      tab.setAttribute('aria-current', name === step ? 'step' : 'false');
    }
    if (step === 'status' && application) {
      renderStatus(application);
    }
  }

  function canOpen(step: Step): boolean {
    if (step === 'phone') {
      return true;
    }
    if (!application) {
      return false;
    }
    if (step === 'details') {
      return true;
    }
    if (!application.fullName || !application.address) {
      return false;
    }
    if (step === 'licence') {
      return true;
    }
    if (step === 'motorbike') {
      return application.licence !== 'missing';
    }
    return application.licence !== 'missing';
  }

  function fillDetails(value: Application): void {
    nameInput.value = value.fullName ?? '';
    nameInput.readOnly = value.nameLocked;
    addressInput.value = value.address ?? '';
    root.querySelector<HTMLElement>('#reg-name-note')?.toggleAttribute('hidden', !value.nameLocked);
  }

  function fillMotorbike(value: Application): void {
    const bike = value.motorbike;
    registrationInput.value = bike?.registrationNumber ?? '';
    makeInput.value = bike?.make ?? '';
    modelInput.value = bike?.model ?? '';
    colourInput.value = bike?.colour ?? '';
    const locked = bike?.status === 'verified';
    for (const input of [registrationInput, makeInput, modelInput, colourInput]) {
      input.readOnly = locked;
    }
    motorbikeButton.hidden = locked;
    const state = root.querySelector<HTMLElement>('#reg-motorbike-state');
    if (state) {
      state.hidden = !bike;
      state.textContent = bike ? reviewLabel(bike.status) : '';
    }
  }

  function renderLicence(value: Application): void {
    const state = root.querySelector<HTMLElement>('#reg-licence-state');
    const picker = root.querySelector<HTMLElement>('#reg-licence-picker');
    if (state) {
      state.hidden = value.licence === 'missing';
      state.textContent = value.licence === 'missing' ? '' : reviewLabel(value.licence);
    }
    if (picker) {
      picker.hidden = value.licence === 'verified';
    }
    const note = root.querySelector<HTMLElement>('#reg-licence-locked');
    if (note) {
      note.hidden = value.licence !== 'verified';
    }
    const rejected = root.querySelector<HTMLElement>('#reg-licence-rejected');
    if (rejected) {
      rejected.hidden = value.licence !== 'rejected';
    }
  }

  function renderStatus(value: Application): void {
    const title = root.querySelector<HTMLElement>('#reg-status-title');
    if (title) {
      title.textContent = statusTitle(value);
    }
    setStatusRow('reg-status-licence', value.licence === 'missing' ? 'Not submitted' : reviewLabel(value.licence));
    setStatusRow('reg-status-motorbike', value.motorbike ? reviewLabel(value.motorbike.status) : 'Not submitted');
    setStatusRow('reg-status-account', accountLabel(value.account));
  }

  function setStatusRow(id: string, text: string): void {
    const row = root.querySelector<HTMLElement>(`#${id}`);
    if (row) {
      row.textContent = text;
    }
  }

  function startCooldown(): void {
    window.clearInterval(cooldownTimer);
    const label = root.querySelector<HTMLElement>('#reg-resend-wait');
    const tick = () => {
      const remaining = cooldownRemaining(phone);
      if (label) {
        label.textContent = remaining > 0 ? `You can request another code in ${formatSeconds(remaining)}.` : '';
      }
      resendButton.disabled = remaining > 0;
      if (remaining <= 0) {
        window.clearInterval(cooldownTimer);
      }
    };
    tick();
    cooldownTimer = window.setInterval(tick, 250);
  }

  function revokePreview(): void {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = '';
    }
    const preview = root.querySelector<HTMLImageElement>('#reg-licence-preview');
    if (preview) {
      preview.removeAttribute('src');
      preview.hidden = true;
    }
  }
}

async function licenceProblem(file: File): Promise<string | null> {
  const type = file.type.toLowerCase();
  const allowed = type === 'image/jpeg' || type === 'image/png' || type === 'image/webp';
  if (!allowed) {
    return 'Licence image must be a JPEG, PNG, or WebP file.';
  }
  if (file.size <= 0 || file.size > LICENCE_MAX_BYTES) {
    return 'Licence image is too large.';
  }
  const edge = await imageEdge(file);
  if (edge === null || edge > LICENCE_MAX_EDGE) {
    return edge === null ? 'Licence image must be a JPEG, PNG, or WebP file.' : 'Licence image is too large.';
  }
  return null;
}

function imageEdge(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(Math.max(image.naturalWidth, image.naturalHeight));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
}

function statusTitle(application: Application): string {
  if (application.account === 'suspended') {
    return 'Account suspended';
  }
  if (application.account === 'approved') {
    return 'Account approved';
  }
  if (application.licence === 'rejected') {
    return 'Licence rejected';
  }
  if (application.motorbike?.status === 'rejected') {
    return 'Motorbike rejected';
  }
  if (application.account === 'pending') {
    return 'Account pending approval';
  }
  if (application.licence === 'pending' && !application.motorbike) {
    return 'Licence pending review';
  }
  if (application.motorbike?.status === 'pending' && application.licence === 'missing') {
    return 'Motorbike pending review';
  }
  return 'Incomplete application';
}

function reviewLabel(status: ReviewState): string {
  if (status === 'pending') return 'Pending review';
  if (status === 'verified') return 'Verified';
  if (status === 'rejected') return 'Rejected';
  return 'Not submitted';
}

function accountLabel(status: Application['account']): string {
  if (status === 'pending') return 'Pending approval';
  if (status === 'approved') return 'Approved';
  if (status === 'suspended') return 'Suspended';
  return 'Incomplete';
}

function formatSeconds(ms: number): string {
  return `${Math.ceil(ms / 1000)}s`;
}

function setMessage(id: string, text: string, error: boolean): void {
  const node = document.getElementById(id);
  if (!node) {
    return;
  }
  node.textContent = text;
  node.className = error ? 'reg-message reg-message-error' : 'reg-message';
}

function clearMessage(id: string): void {
  const node = document.getElementById(id);
  if (node) {
    node.textContent = '';
    node.className = 'reg-message';
  }
}

function setBusy(button: HTMLButtonElement, label: string): void {
  button.dataset.label = button.textContent ?? '';
  button.textContent = label;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
}

function clearBusy(button: HTMLButtonElement): void {
  button.textContent = button.dataset.label ?? button.textContent;
  button.disabled = false;
  button.removeAttribute('aria-busy');
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function requiredInput(root: ParentNode, id: string): HTMLInputElement {
  const node = root.querySelector<HTMLInputElement>(`#${id}`);
  if (!node) {
    throw new Error(`Missing #${id}`);
  }
  return node;
}

function requiredFile(root: ParentNode, id: string): HTMLInputElement {
  return requiredInput(root, id);
}

function requiredButton(root: ParentNode, id: string): HTMLButtonElement {
  const node = root.querySelector<HTMLButtonElement>(`#${id}`);
  if (!node) {
    throw new Error(`Missing #${id}`);
  }
  return node;
}

function requiredBox(root: ParentNode, id: string): HTMLInputElement {
  return requiredInput(root, id);
}
