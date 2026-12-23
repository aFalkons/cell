package it.cellagent.shell;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** All'accensione riparte il servizio delle notifiche, anche prima che la home si apra. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        if (Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) || Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(intent.getAction())) {
            Watcher.start(c);
        }
    }
}
