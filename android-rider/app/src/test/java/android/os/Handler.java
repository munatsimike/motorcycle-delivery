package android.os;

/**
 * Pairs with the unit-test {@link Looper}. Network callbacks are not delivered
 * on a device thread here; delayed work is retained only so it can be removed.
 */
public class Handler {
    public Handler(Looper looper) {
        if (looper == null) {
            throw new NullPointerException("looper");
        }
    }

    public final boolean post(Runnable runnable) {
        runnable.run();
        return true;
    }

    public final boolean postDelayed(Runnable runnable, long delayMillis) {
        return true;
    }

    public final void removeCallbacks(Runnable runnable) {
    }
}
