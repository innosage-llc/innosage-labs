package co.innosage.recorderinterview;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.os.*;
import java.util.UUID;

/** Visible, non-restarting microphone lease. This service never opens an input or resumes a take. */
public final class LockedMicService extends Service {
    private static final String CHANNEL = "interview-lock-mic";
    private static final String STOP = "recorder.interview.STOP";
    private static final String DISMISS = "recorder.interview.DISMISS";
    private static final int ID = 0x494D;
    // Service and controller callbacks run on the main looper, same process. A process restart
    // starts with an empty lease; no persisted recording intent or cold-start receiver.
    private static Lease pending;
    private static LockedMicService live;
    private Lease owner;
    private BroadcastReceiver unlocked;
    static final class Lease {
        final String key = UUID.randomUUID().toString();
        final Runnable stop, lost, unlock, dismiss;
        Lease(Runnable stop, Runnable lost, Runnable unlock, Runnable dismiss) { this.stop=stop; this.lost=lost; this.unlock=unlock; this.dismiss=dismiss; }
    }
    private static boolean usable(Context c) {
        var manager = c.getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) return false;
        var channel = manager.getNotificationChannel(CHANNEL);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }
    static Lease request(Context context, Runnable stop, Runnable lost, Runnable unlock, Runnable dismiss) {
        if (pending != null || !usable(context)) return null;
        var lease = new Lease(stop, lost, unlock, dismiss);
        pending = lease;
        try {
            // Called only by the resumed Recorder activity. An immediate Stop/Mute/Home can
            // retire the lease before onStartCommand runs. A foreground-service *launch*
            // would still owe Android a promotion for that canceled request, even if the
            // service stops itself. Use an ordinary visible-activity start instead: only
            // a current lease promotes to a microphone FGS, synchronously in onStartCommand.
            if (context.startService(new Intent(context, LockedMicService.class)
                    .putExtra("lease", lease.key)) == null) { pending = null; return null; }
            return lease;
        } catch (RuntimeException unavailable) {
            pending = null; return null;
        }
    }
    static boolean active(Lease lease, Context context) {
        return lease != null && pending == lease && live != null && live.owner == lease && usable(context);
    }
    static void release(Lease lease) {
        if (lease == null || pending != lease) return;
        pending = null;
        if (live != null && live.owner == lease) live.end();
    }
    private void end() {
        owner=null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        var lease=pending;
        if (lease == null || intent == null || !lease.key.equals(intent.getStringExtra("lease"))) {
            if (lease == null && owner == null) stopSelfResult(startId);
            return START_NOT_STICKY;
        }
        if (DISMISS.equals(intent.getAction())) {
            if (owner == lease) lease.dismiss.run();
            return START_NOT_STICKY;
        }
        if (STOP.equals(intent.getAction())) {
            if (owner == lease) lease.stop.run();
            return START_NOT_STICKY;
        }
        try {
            var manager=getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Interview microphone", NotificationManager.IMPORTANCE_LOW));
            if (!usable(this)) throw new IllegalStateException("Recording notification is off");
            var stop=PendingIntent.getService(this, ID, new Intent(this, LockedMicService.class)
                .setAction(STOP).setData(android.net.Uri.fromParts("recording",lease.key,null)).putExtra("lease",lease.key),
                PendingIntent.FLAG_IMMUTABLE);
            var dismissed=PendingIntent.getService(this, ID, new Intent(this, LockedMicService.class)
                .setAction(DISMISS).setData(android.net.Uri.fromParts("recording",lease.key,null)).putExtra("lease",lease.key),
                PendingIntent.FLAG_IMMUTABLE);
            var builder=new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("Recorder · Interview microphone")
                .setContentText("Recording audio. Tap Stop to finish and save.").setOngoing(true)
                .setDeleteIntent(dismissed).setShowWhen(true).setUsesChronometer(true).setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC).addAction(new Notification.Action.Builder(null,"Stop",stop).build());
            if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
            if (Build.VERSION.SDK_INT >= 30) startForeground(ID, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            else startForeground(ID,builder.build());
            owner=lease; live=this;
            if (unlocked == null) {
                unlocked=new BroadcastReceiver(){ @Override public void onReceive(Context c, Intent i) {
                    if (owner != null && owner == pending) owner.unlock.run();
                }};
                var filter=new IntentFilter(Intent.ACTION_USER_PRESENT);
                if(Build.VERSION.SDK_INT>=33) registerReceiver(unlocked, filter, Context.RECEIVER_NOT_EXPORTED);
                else registerReceiver(unlocked,filter);
            }
        } catch(RuntimeException failure) {
            pending=null; end(); lease.lost.run();
        }
        return START_NOT_STICKY;
    }
    @Override public void onDestroy() {
        var old=owner; owner=null;
        if(live==this) live=null;
        if(unlocked!=null) { try {unregisterReceiver(unlocked);}catch(IllegalArgumentException ignored){} unlocked=null; }
        if(old!=null && pending==old){pending=null; old.lost.run();}
        super.onDestroy();
    }
}
