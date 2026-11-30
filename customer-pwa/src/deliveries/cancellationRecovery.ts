const STATUS_CONFLICT = 409;

export async function recoverCancellation(input: {
  cancel: () => Promise<void>;
  reload: () => Promise<{ status: string }>;
}): Promise<{ ok: true } | { ok: false; error: unknown }> {
  try {
    await input.cancel();
    return { ok: true };
  } catch (error) {
    if (!isCancellationConflict(error)) return { ok: false, error };
    try {
      const delivery = await input.reload();
      if (delivery.status === 'CANCELLED') return { ok: true };
    } catch {
      return { ok: false, error };
    }
    return { ok: false, error };
  }
}

function isCancellationConflict(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'status' in error
    && (error as { status: unknown }).status === STATUS_CONFLICT;
}
