const logged = new Set<string>();

const COPY: Record<string, string> = {
  'Enter a valid mobile number.': 'Enter a valid phone number.',
  'Enter a valid Zimbabwean number': 'Enter a valid phone number.',
  'Account not found. Create an account to continue.': 'No account found. Sign up.',
  'This number already has an account. Sign in to continue.': 'Account already exists. Sign in.',
  'Enter the verification code sent to your phone.': 'Enter the code.',
  'Verification code is invalid': 'Incorrect verification code.',
  'Verification code is invalid.': 'Incorrect verification code.',
  'Verification failed.': 'Could not verify code. Try again.',
  'Verification could not be started.': 'Could not send the code. Try again.',
  'A new code could not be sent.': 'Could not send a new code. Try again.',
  'Verify your number again to finish creating the account.': 'Verify your number again.',
  'Request a new verification code.': 'Request a new code.',
  'Enter your first name and surname.': 'Enter your first and last name.',
  'Address is required': 'Enter your address.',
  'Registration could not be finished.': 'Could not create the account. Try again.',
  "We couldn't locate this address. Try a nearby street, business or landmark.": 'Address not found. Check and try again.',
  'Enter the pickup landmark': 'Hint is too long.',
  'Enter the drop-off landmark': 'Hint is too long.',
  'Enter the pickup instructions': 'Instructions are too long.',
  'Enter the drop-off instructions': 'Instructions are too long.',
  'Enter parcel instructions': 'Instructions are too long.',
  'Enter the pickup contact name': 'Enter the contact name.',
  'Enter the drop-off contact name': 'Enter the contact name.',
  'Enter the pickup contact phone': 'Enter a phone number.',
  'Enter the drop-off contact phone': 'Enter a phone number.',
  'Enter the contact phone': 'Enter a phone number.',
  'Invalid phone number': 'Enter a valid phone number.',
  'Enter a valid location': 'Address not found. Check and try again.',
  'Choose Home, Work, or a custom label': 'Choose Home or Work.',
  'Location permission is needed to detect your pickup point.': 'Allow location, or search for the pickup address.',
  "We couldn't detect your location. Try again or search for your pickup address.": 'Could not find your location. Search for the address.',
  'Address suggestions are unavailable.': 'Address search is unavailable. Type the address.',
  'Address suggestions are unavailable. You can type the address.': 'Address search is unavailable. Type the address.',
  'A price could not be quoted.': 'Could not get a price. Try again.',
  'Request a price before confirming.': 'Get a price before confirming.',
  'The price changed. Review the new price and confirm again.': 'The price changed. Review it and confirm.',
  'The delivery could not be booked.': 'Could not book this delivery. Try again.',
  'Could not search again.': 'Could not search again. Try again.',
  'Express and Flexible booking is unavailable right now.': 'Booking is unavailable right now.',
  'Enter the contact name and phone before saving.': 'Enter the contact name and phone.',
  'Unable to save this address. Please try again.': 'Unable to save address. Try again.',
  'The address could not be saved.': 'Unable to save address. Try again.',
  'Saved addresses are unavailable.': 'Could not load saved addresses.',
  'Saved address not found.': 'This address could not be found.',
  'The address could not be deleted.': 'Could not delete this address.',
  'Deliveries are unavailable.': 'Could not load deliveries. Try again.',
  'Delivery details are unavailable.': 'Could not load this delivery.',
  'Offers are unavailable.': 'Could not load offers.',
  'Account details are unavailable.': 'Could not load your account.',
  'Account details are unavailable': 'Could not load your account.',
  'Profile photo is too large': 'Photo is too large.',
  'Profile photo is unavailable.': 'Could not update the photo.',
  'Your price was saved, but this delivery could not be refreshed.': 'Price saved. This screen could not refresh.',
  'This offer could not be saved.': 'Could not save this price.',
  'This request could not be cancelled.': 'Could not cancel this request.',
  'This action could not be completed.': 'Could not complete that. Try again.',
  'This delivery could not be deleted.': 'Could not delete this delivery.',
  'The offer response window has ended.': 'Time to choose a rider has ended.',
  'This offer could not be accepted.': 'Could not confirm this rider.',
  'This offer could not be declined.': 'Could not decline this offer.',
  'The search started, but this delivery could not be refreshed.': 'Search started. This screen could not refresh.',
  'The search could not be started.': 'Could not start the search.',
  'Rider selection is already in progress.': 'Already confirming a rider.',
  'You are offline. Booking and account actions need a connection.': "You're offline. Check your connection.",
  'This service is not available right now.': 'This is unavailable right now. Try again.',
  'Rider availability is unavailable.': 'Could not check riders.',
  'The request timed out. Check your connection and try again.': 'The request timed out. Check your connection.',
  'Network request failed. Check your connection and try again.': 'No connection. Try again.',
  'Choose a parcel size': 'Select a parcel type.',
  'Enter the parcel description': 'Select a parcel type.',
  'A verification code is still valid for this phone number. Wait for it to expire before requesting another code.': 'A code is still active. Wait before requesting another.',
};

const TECHNICAL: Record<string, string> = {
  'Authentication failed': 'Could not sign in. Try again.',
  'Authentication failed.': 'Could not sign in. Try again.',
  'The published tariff cannot be quoted': 'Could not get a price. Try again.',
  'Express pricing is not available': 'Could not get a price. Try again.',
  'Flexible pricing is not available': 'Could not get a price. Try again.',
  'This booking attempt was abandoned': 'This booking was not sent. Confirm again.',
  'This idempotency key was already used': 'Check Deliveries before trying again.',
  'WhatsApp could not deliver the verification code to this number.': 'Could not send the code to this number.',
  'WhatsApp verification is not configured': 'Could not send the code. Try again.',
  'WhatsApp verification is unavailable': 'Could not send the code. Try again.',
};

function remember(original: string, shown: string): string {
  if (!logged.has(original)) {
    logged.add(original);
    console.warn('Customer message replaced a technical error', original);
  }
  return shown;
}

/** Customer-visible wording. Internal error text used for control flow stays unchanged. */
export function customerFacingMessage(message: string): string {
  const trimmed = message.trim();
  const copy = COPY[trimmed];
  if (copy) return copy;
  const technical = TECHNICAL[trimmed];
  if (technical) return remember(trimmed, technical);
  // The backend supplies the exact tariff minimum; preserve this actionable validation error.
  if (/^Pickup and drop-off must be at least \d+(?:\.\d+)? km apart\.$/.test(trimmed)) return trimmed;
  if (trimmed.startsWith('ROUTE_COOLDOWN_UNTIL ')) return remember(trimmed, 'Request expired. Try again shortly.');
  if (/^Invalid response from server \(\d+\)\.?$/.test(trimmed) || /^Request failed \(\d+\)\.?$/.test(trimmed)) {
    return remember(trimmed, 'Something went wrong. Try again.');
  }
  if (/^Enter an idempotency key\b/i.test(trimmed)) return remember(trimmed, 'Could not complete that. Try again.');
  if (/idempotency key/i.test(trimmed)) return remember(trimmed, 'Check Deliveries before trying again.');
  if (/infobip|trial account|whatsapp could not deliver/i.test(trimmed)) {
    return remember(trimmed, 'Could not send the code to this number.');
  }
  if (/prisma|postgres|syntax error|ECONN|sqlstate|duplicate key|violates|stack trace|TypeError:|P20\d{2}|\bmust be \b|\bshould not \b|\bmust not be \b/i.test(trimmed)) {
    return remember(trimmed, 'Something went wrong. Try again.');
  }
  return trimmed;
}
