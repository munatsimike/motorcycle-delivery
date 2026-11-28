package android.os;

/**
 * Unit tests run against the Android SDK stubs, which throw when asked for the
 * main looper. This stand-in supplies that looper so production classes can
 * initialise without a device.
 */
public final class Looper {
    private static final Looper MAIN = new Looper();
    private static final ThreadLocal<Looper> CURRENT = new ThreadLocal<>();

    private Looper() {}

    public static void prepare() {
        if (CURRENT.get() != null) {
            throw new RuntimeException("Only one Looper may be created per thread");
        }
        CURRENT.set(new Looper());
    }

    public static void prepareMainLooper() {
        CURRENT.set(MAIN);
    }

    public static Looper getMainLooper() {
        return MAIN;
    }

    public static Looper myLooper() {
        return CURRENT.get();
    }

    public Thread getThread() {
        return Thread.currentThread();
    }
}
