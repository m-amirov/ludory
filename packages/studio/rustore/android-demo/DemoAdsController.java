package org.ludory.rustore;

import android.app.Activity;
import android.app.AlertDialog;
import android.net.Uri;
import android.os.SystemClock;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import com.yandex.mobile.ads.common.AdError;
import com.yandex.mobile.ads.common.AdRequest;
import com.yandex.mobile.ads.common.AdRequestError;
import com.yandex.mobile.ads.common.ImpressionData;
import com.yandex.mobile.ads.common.YandexAds;
import com.yandex.mobile.ads.interstitial.InterstitialAd;
import com.yandex.mobile.ads.interstitial.InterstitialAdEventListener;
import com.yandex.mobile.ads.interstitial.InterstitialAdLoadListener;
import com.yandex.mobile.ads.interstitial.InterstitialAdLoader;
import java.util.ArrayDeque;

/** Test-only SDK adapter. No live ad-unit IDs, no reloading on no-fill. */
final class DemoAdsController {
    private static final String DEMO_UNIT = "demo-interstitial-yandex";
    private static final long COOLDOWN=300000,WINDOW=900000;
    private final Activity activity;
    private final WebView web;
    private final long started=SystemClock.elapsedRealtime();
    private final ArrayDeque<Long> attempts=new ArrayDeque<>();
    private boolean foreground,consented,initialized,disposed,loading,showing,preloadPending;
    private InterstitialAdLoader loader;
    private InterstitialAd loaded,active;
    private WebMessagePort port;

    DemoAdsController(Activity activity, WebView web) {
        this.activity=activity;this.web=web;
        // Automatic SDK initialization is disabled in this variant's manifest.
        new AlertDialog.Builder(activity).setTitle("Тест рекламы / Demo ads")
            .setMessage("Это тестовая сборка. Проверка деморекламы отправляет технические сетевые запросы Яндексу. Реальные объявления и заработок отключены. Можно играть без рекламы. / Optional network demo only. No earnings.")
            .setNegativeButton("Без рекламы",null)
            .setPositiveButton("Разрешить демотест",(d,w)->enable()).show();
    }
    void attach() {
        if(disposed)return;
        if(port!=null)port.close();
        WebMessagePort[] pair=web.createWebMessageChannel();
        port=pair[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback(){
            @Override public void onMessage(WebMessagePort channel,WebMessage msg){
                if(channel!=port||disposed)return;
                String data=msg.getData();
                if(data!=null&&data.matches("show:[1-9][0-9]{0,8}")) show(data.substring(5),channel);
            }
        });
        // The game WebView allows only the packaged HTTPS origin.
        web.postWebMessage(new WebMessage("LUDORY_ADS_DEMO_PORT_V1",new WebMessagePort[]{pair[1]}),
            Uri.parse("https://appassets.androidplatform.net"));
        ready();
    }
    private void send(WebMessagePort target,String text) {
        if(target==null||disposed)return;
        try{target.postMessage(new WebMessage(text));}catch(IllegalStateException ignored){}
    }
    private void ready(){send(port,"ready:"+(foreground&&!showing&&loaded!=null?"1":"0"));}
    void setForeground(boolean value) {
        foreground=value;
        ready();
        if(foreground&&preloadPending&&!disposed){preloadPending=false;preload();}
    }
    private void enable() {
        if(disposed||consented)return;consented=true;
        try{
            YandexAds.setUserConsent(false);
            YandexAds.setAgeRestricted(true);
            YandexAds.setLocationTracking(false);
            YandexAds.setAppAdAnalyticsReporting(false);
            YandexAds.initialize(activity.getApplicationContext(),()->activity.runOnUiThread(()->{
                if(disposed)return;
                initialized=true;
                loader=new InterstitialAdLoader(activity);
                preload();
            }));
        }catch(RuntimeException ignored){ready();}
    }
    private void preload() {
        if(disposed||!consented||!initialized||loader==null||loading||loaded!=null||showing)return;
        loading=true;
        try{
            loader.loadAd(new AdRequest.Builder(DEMO_UNIT).build(),new InterstitialAdLoadListener(){
                @Override public void onAdLoaded(InterstitialAd ad) {
                    if(disposed)return;
                    loading=false;loaded=ad;ready();
                }
                @Override public void onAdFailedToLoad(AdRequestError error){
                    loading=false;loaded=null;ready(); // Never retry in failure callback.
                }
            });
        }catch(RuntimeException ignored){loading=false;loaded=null;ready();}
    }
    private void show(String id,WebMessagePort reply) {
        long time=SystemClock.elapsedRealtime();
        while(!attempts.isEmpty()&&attempts.peekFirst()<=time-WINDOW)attempts.removeFirst();
        if(!foreground||disposed||showing||loaded==null||activity.isFinishing()||
            !consented||time-started<COOLDOWN||attempts.size()>=2||
            (!attempts.isEmpty()&&time-attempts.peekLast()<COOLDOWN)){
            send(reply,"result:"+id+":0");ready();return;
        }
        attempts.addLast(time);
        final InterstitialAd ad=loaded;loaded=null;active=ad;showing=true;ready();
        final boolean[] observed={false};
        final boolean[] terminal={false};
        final Runnable complete=()->{
            if(terminal[0])return;terminal[0]=true;
            ad.setAdEventListener(null);active=null;showing=false;
            send(reply,"result:"+id+":"+(observed[0]?"1":"0"));
            ready();
            preloadPending=true; if(foreground&&!disposed){preloadPending=false;preload();}
        };
        try {
            ad.setAdEventListener(new InterstitialAdEventListener() {
                @Override public void onAdShown(){observed[0]=true;}
                @Override public void onAdFailedToShow(AdError error){complete.run();}
                @Override public void onAdDismissed(){complete.run();}
                @Override public void onAdClicked(){}
                @Override public void onAdImpression(ImpressionData impressionData){}
            });
            ad.show(activity);
        }catch(RuntimeException ignored){complete.run();}
    }
    void dispose() {
        disposed=true;
        if(port!=null){port.close();port=null;}
        if(active!=null)active.setAdEventListener(null);
        if(loaded!=null)loaded.setAdEventListener(null);
        loader=null;active=null;loaded=null;
    }
}
