package android.os;

/** Unit-test clock. The SDK stub does not advance a monotonic time. */
public final class SystemClock {
    private static final long STARTED = System.nanoTime();

    private SystemClock() {}

    public static long elapsedRealtime() {
        return (System.nanoTime() - STARTED) / 1_000_000L;
    }

    public static long uptimeMillis() {
        return elapsedRealtime();
    }
}
