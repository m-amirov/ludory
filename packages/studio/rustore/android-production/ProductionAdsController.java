package org.ludory.rustore;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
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
import java.util.Locale;

/** Real ads only for a separately approved application-specific RSYA config. */
final class ProductionAdsController {
    private static final String UNIT = @AD_UNIT@;
    private static final String PRIVACY_URL = @PRIVACY_URL@;
    private static final long COOLDOWN=ProductionAdFrequency.COOLDOWN;
    private final Activity activity;
    private final WebView web;
    private final SharedPreferences preferences;
    private final long started=SystemClock.elapsedRealtime();
    private final ProductionAdFrequency frequency;
    private boolean foreground,allowed,initialized,initializing,disposed,loading,showing;
    private long loadGeneration=0,lastFailure=-1;
    private InterstitialAdLoader loader;
    private InterstitialAd loaded,active;
    private WebMessagePort port;
    private AlertDialog choiceDialog;

    ProductionAdsController(Activity activity, WebView web) {
        this.activity=activity;this.web=web;
        preferences=activity.getSharedPreferences("ludory_ad_privacy_v1",Activity.MODE_PRIVATE);
        allowed=preferences.getBoolean("allowed",false);
        frequency=new ProductionAdFrequency(preferences.getLong("ad_attempt_older",0),preferences.getLong("ad_attempt_newer",0));
        if(!preferences.contains("allowed"))openPrivacy(Locale.getDefault().getLanguage().equals("ru"));
    }
    private void openPrivacy(boolean ru) {
        if(disposed||showing||choiceDialog!=null)return;
        final boolean wasAllowed=allowed;
        AlertDialog.Builder builder=new AlertDialog.Builder(activity)
            .setTitle(ru?"Реклама и конфиденциальность":"Ads and privacy")
            .setMessage(ru?
                "Новелла бесплатна и работает без интернета. Если разрешить рекламу, SDK Рекламной сети Яндекса получит технические сведения о приложении, устройстве и подключении для показа неперсонализированных объявлений. Рекламный идентификатор Google и доступ к геолокации не запрашиваются. Вы вправе отказаться или изменить выбор в настройках. При отказе новые рекламные запросы прекращаются.":
                "The novel is free and works offline. If you allow ads, the Yandex Advertising Network SDK receives technical app, device and connection information to serve non-personalized ads. Google advertising ID and location permissions are not requested. You may decline or change your choice in settings. Declining stops new ad requests.")
            .setPositiveButton(ru?"Разрешить рекламу":"Allow ads",(d,w)->setAllowed(true))
            .setNegativeButton(ru?"Без рекламы":"No ads",(d,w)->setAllowed(false))
            .setNeutralButton(ru?"Политика":"Privacy policy",(d,w)->{
                try {activity.startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(PRIVACY_URL)));}catch(RuntimeException ignored){}
            });
        choiceDialog=builder.create();
        choiceDialog.setOnCancelListener(d->{if(!wasAllowed)setAllowed(false);});
        choiceDialog.setOnDismissListener(d->choiceDialog=null);
        choiceDialog.show();
    }
    private void setAllowed(boolean value){
        if(disposed)return;
        preferences.edit().putBoolean("allowed",value).apply();
        allowed=value;
        if(!allowed){
            loadGeneration++;
            loading=false;loaded=null;
            if(loader!=null)try{loader.cancelLoading();}catch(RuntimeException ignored){}
            if(initialized||initializing)try{YandexAds.setUserConsent(false);}catch(RuntimeException ignored){}
            ready();
        }else {
            if(foreground)enable();
        }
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
                if(data!=null&&data.matches("show:[1-9][0-9]{0,8}"))show(data.substring(5),channel);
                else if("privacy:ru".equals(data)||"privacy:en".equals(data))openPrivacy("privacy:ru".equals(data));
            }
        });
        web.postWebMessage(new WebMessage("LUDORY_ADS_PRODUCTION_PORT_V1",new WebMessagePort[]{pair[1]}),
            Uri.parse("https://appassets.androidplatform.net"));
        ready();
    }
    private void send(WebMessagePort target,String text) {
        if(target==null||disposed)return;
        try{target.postMessage(new WebMessage(text));}catch(IllegalStateException ignored){}
    }
    private void ready(){send(port,"ready:"+(foreground&&allowed&&!showing&&loaded!=null?"1":"0"));}
    void setForeground(boolean value) {
        foreground=value;
        ready();
        if(foreground&&allowed&&!disposed)enable();
    }
    private void enable() {
        if(disposed||!allowed||!foreground)return;
        if(initialized){preload();return;}
        if(initializing)return;
        initializing=true;
        try{
            // The optional ad opt-in does not grant consent to personalization.
            YandexAds.setUserConsent(false);
            YandexAds.setAgeRestricted(true);
            YandexAds.setLocationTracking(false);
            YandexAds.setAppAdAnalyticsReporting(false);
            YandexAds.enableLogging(false);
            YandexAds.initialize(activity.getApplicationContext(),()->activity.runOnUiThread(()->{
                if(disposed)return;
                initializing=false;initialized=true;
                loader=new InterstitialAdLoader(activity);
                if(allowed&&foreground)preload();
            }));
        }catch(RuntimeException ignored){initializing=false;ready();}
    }
    private void preload() {
        if(disposed||!allowed||!foreground||!initialized||loader==null||loading||loaded!=null||showing)return;
        long time=SystemClock.elapsedRealtime();
        if(lastFailure>=0&&time-lastFailure<COOLDOWN)return;
        loading=true;
        final long generation=++loadGeneration;
        try{
            loader.loadAd(new AdRequest.Builder(UNIT).build(),new InterstitialAdLoadListener(){
                @Override public void onAdLoaded(InterstitialAd ad) {
                    if(disposed||generation!=loadGeneration||!allowed)return;
                    loading=false;loaded=ad;lastFailure=-1;ready();
                }
                @Override public void onAdFailedToLoad(AdRequestError error){
                    if(disposed||generation!=loadGeneration)return;
                    loading=false;loaded=null;lastFailure=SystemClock.elapsedRealtime();ready();
                    // Never recursively retry; foreground after cooldown can make a new request.
                }
            });
        }catch(RuntimeException ignored){loading=false;loaded=null;lastFailure=SystemClock.elapsedRealtime();ready();}
    }
    private void show(String id,WebMessagePort reply) {
        long time=SystemClock.elapsedRealtime();
        final long wall=System.currentTimeMillis();
        if(!foreground||disposed||showing||loaded==null||activity.isFinishing()||
            !allowed||time-started<COOLDOWN||!frequency.eligible(wall)){
            send(reply,"result:"+id+":0");ready();return;
        }
        frequency.record(wall);
        // Persist before show. If disk write fails, don't risk an uncapped attempt.
        if(!preferences.edit().putLong("ad_attempt_older",frequency.older())
            .putLong("ad_attempt_newer",frequency.newer()).commit()){
            send(reply,"result:"+id+":0");ready();return;
        }
        final InterstitialAd ad=loaded;loaded=null;active=ad;showing=true;ready();
        final boolean[] observed={false};
        final boolean[] terminal={false};
        final Runnable complete=()->{
            if(terminal[0])return;terminal[0]=true;
            ad.setAdEventListener(null);active=null;showing=false;
            send(reply,"result:"+id+":"+(observed[0]?"1":"0"));
            ready();
            if(foreground&&allowed&&!disposed)preload();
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
        disposed=true;loadGeneration++;
        if(choiceDialog!=null){choiceDialog.dismiss();choiceDialog=null;}
        if(port!=null){port.close();port=null;}
        if(loader!=null)try{loader.cancelLoading();}catch(RuntimeException ignored){}
        if(active!=null)active.setAdEventListener(null);
        if(loaded!=null)loaded.setAdEventListener(null);
        loader=null;active=null;loaded=null;
    }
}
