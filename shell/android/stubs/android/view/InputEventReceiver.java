package android.view;

import android.os.Looper;

/**
 * SOLO PER COMPILARE: sagoma della classe nascosta android.view.InputEventReceiver (riceve gli eventi da un
 * InputChannel). Sul telefono si usa quella vera del framework.
 */
public abstract class InputEventReceiver {
    public InputEventReceiver(InputChannel inputChannel, Looper looper) {
    }

    public void onInputEvent(InputEvent event) {
    }

    public final void finishInputEvent(InputEvent event, boolean handled) {
    }

    public void dispose() {
    }
}
