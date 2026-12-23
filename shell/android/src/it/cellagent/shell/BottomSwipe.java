package it.cellagent.shell;

import android.os.Handler;
import android.os.HandlerThread;
import android.view.InputChannel;
import android.view.InputEvent;
import android.view.InputEventReceiver;
import android.view.MotionEvent;

import java.lang.reflect.Field;
import java.lang.reflect.Method;

/**
 * Lo swipe dal bordo basso, preso PRIMA di Android: così il carosello delle app recenti di Trebuchet non compare
 * proprio. Gira dentro l'aiutante root (RecentsHelper).
 *
 * Come fa Trebuchet stesso: chiede ad Android un "monitor" dei tocchi su tutto lo schermo (monitorGestureInput, che
 * va concesso solo a sistema e root) e, appena il dito parte dal bordo basso e si muove, se ne prende il gesto
 * (pilferPointers): l'app sotto e Trebuchet ricevono un annullamento e non fanno niente. I tocchi fermi (tap) sul
 * bordo restano all'app. Il gesto Indietro dai lati non si tocca: è di SystemUI.
 */
final class BottomSwipe {
    interface Actions {
        /** Dito su dal bordo basso. Il dito di lato lungo il bordo (cambio d'app di Android) si prende e basta. */
        void up();
    }

    interface Enabled {
        boolean get();
    }

    private BottomSwipe() {
    }

    private static Object monitor; // tenuto vivo qui: se il GC lo raccoglie il canale si chiude
    private static Receiver receiver;

    static void start(Actions actions, Enabled enabled, boolean debug) throws Exception {
        Class<?> img = Class.forName("android.hardware.input.InputManagerGlobal");
        Object im = img.getMethod("getInstance").invoke(null);
        monitor = img.getMethod("monitorGestureInput", String.class, int.class).invoke(im, "cell-swipe", 0);
        InputChannel channel = (InputChannel) monitor.getClass().getMethod("getInputChannel").invoke(monitor);
        Method pilfer = monitor.getClass().getMethod("pilferPointers");
        HandlerThread t = new HandlerThread("cell-swipe");
        t.start();
        Exception[] err = {null};
        Object lock = new Object();
        synchronized (lock) {
            new Handler(t.getLooper()).post(() -> {
                try {
                    receiver = new Receiver(channel, t, pilfer, actions, enabled, debug);
                } catch (Exception e) {
                    err[0] = e;
                }
                synchronized (lock) {
                    lock.notifyAll();
                }
            });
            lock.wait(5000);
        }
        if (err[0] != null) throw err[0];
    }

    private static final class Receiver extends InputEventReceiver {
        private final Method pilfer;
        private final Actions actions;
        private final Enabled enabled;
        private final boolean debug;
        private final Object wm; // IWindowManager, per sapere se c'è la schermata di blocco
        private boolean tracking, taken;
        private float x0, y0, dp = 2f, w = 720, h = 1600;

        Receiver(InputChannel ch, HandlerThread t, Method pilfer, Actions actions, Enabled enabled, boolean debug) throws Exception {
            super(ch, t.getLooper());
            this.pilfer = pilfer;
            this.actions = actions;
            this.enabled = enabled;
            this.debug = debug;
            wm = Class.forName("android.view.WindowManagerGlobal").getMethod("getWindowManagerService").invoke(null);
        }

        @Override
        public void onInputEvent(InputEvent event) {
            try {
                if (event instanceof MotionEvent) onMotion((MotionEvent) event);
            } catch (Throwable e) {
                if (debug) System.out.println("swipe: errore " + e);
                tracking = false;
            } finally {
                finishInputEvent(event, false);
            }
        }

        private void onMotion(MotionEvent e) throws Exception {
            if (debug && e.getActionMasked() != MotionEvent.ACTION_MOVE) System.out.println("swipe: evento " + MotionEvent.actionToString(e.getAction()) + " y=" + (int) e.getRawY());
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN: {
                    tracking = false;
                    taken = false;
                    if (!enabled.get()) return;
                    readDisplay();
                    float zone = 36 * dp; // la striscia in basso dove parte il gesto di sistema
                    if (e.getRawY() < h - zone || locked()) return;
                    tracking = true;
                    x0 = e.getRawX();
                    y0 = e.getRawY();
                    if (debug) System.out.println("swipe: dito giù sul bordo (" + (int) x0 + "," + (int) y0 + ")");
                    return;
                }
                case MotionEvent.ACTION_POINTER_DOWN:
                    if (!taken) tracking = false; // due dita: non è il gesto di sistema
                    return;
                case MotionEvent.ACTION_MOVE: {
                    if (!tracking || taken) return;
                    float up = y0 - e.getRawY(), side = Math.abs(e.getRawX() - x0);
                    // si prende il gesto prima di Trebuchet (che aspetta circa 8 dp): basta poco movimento
                    if ((up > 4 * dp && up >= side * 0.5f) || side > 12 * dp) {
                        taken = true;
                        pilfer.invoke(monitor);
                        if (debug) System.out.println("swipe: gesto preso (su " + (int) up + ", lato " + (int) side + ")");
                    }
                    return;
                }
                case MotionEvent.ACTION_UP: {
                    if (!taken) {
                        tracking = false;
                        return;
                    }
                    float up = y0 - e.getRawY(), side = Math.abs(e.getRawX() - x0);
                    tracking = taken = false;
                    if (side > up) {
                        if (debug) System.out.println("swipe: di lato → bloccato");
                    } else if (up > h * 0.06f) {
                        if (debug) System.out.println("swipe: su → Cell");
                        actions.up();
                    } else if (debug) System.out.println("swipe: troppo corto, niente");
                    return;
                }
                case MotionEvent.ACTION_CANCEL:
                    tracking = taken = false;
            }
        }

        /** Misure dello schermo nell'orientamento di adesso (cambiano se si gira il telefono). */
        private void readDisplay() {
            try {
                Class<?> dmg = Class.forName("android.hardware.display.DisplayManagerGlobal");
                Object g = dmg.getMethod("getInstance").invoke(null);
                Object info = dmg.getMethod("getDisplayInfo", int.class).invoke(g, 0);
                w = num(info, "logicalWidth", w);
                h = num(info, "logicalHeight", h);
                dp = num(info, "logicalDensityDpi", dp * 160) / 160f;
            } catch (Throwable ignored) {
            }
        }

        private boolean locked() {
            try {
                return (Boolean) wm.getClass().getMethod("isKeyguardLocked").invoke(wm);
            } catch (Throwable e) {
                return false;
            }
        }

        private static float num(Object o, String name, float fallback) {
            try {
                Field f = o.getClass().getField(name);
                return ((Number) f.get(o)).floatValue();
            } catch (Throwable e) {
                return fallback;
            }
        }
    }
}
