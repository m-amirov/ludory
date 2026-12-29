package org.ludory.rustore;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.AssetFileDescriptor;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Offline Ludory player; local HTTPS origin gives the story secure localStorage and fetch.
 * No browsing, file access, JavaScript interface, network SDK, or remote navigation.
 */
public final class MainActivity extends Activity {
    private static final String DOMAIN="appassets.androidplatform.net";
    private static final String PAGE="https://"+DOMAIN+"/game/index.html";
    private static final Pattern SAFE=Pattern.compile("[a-zA-Z0-9._/-]+");
    private static final Pattern RANGE=Pattern.compile("bytes=(\\d*)-(\\d*)");
    private WebView web;
    private boolean foreground;
    private boolean exitDialog;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().getDecorView().setBackgroundColor(Color.rgb(16,30,42));
        initPlayer();
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher()
            .registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT,this::back);
        immerse();
    }
    private void initPlayer() {
        web=new WebView(this);
        web.setBackgroundColor(Color.rgb(16,30,42));
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setGeolocationEnabled(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        CookieManager.getInstance().setAcceptCookie(false);
        WebView.setWebContentsDebuggingEnabled(false);
        web.setHapticFeedbackEnabled(false);
        web.setOnLongClickListener(v -> true);
        web.setLongClickable(false);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest r) {
                return !r.isForMainFrame() || !allowedPage(r.getUrl());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView w,WebResourceRequest r) {
                return serve(r);
            }
            @Override public void onPageFinished(WebView w,String url) { if(allowedPage(Uri.parse(url))) signalLifecycle(); }
            @Override public boolean onRenderProcessGone(WebView w, RenderProcessGoneDetail d) {
                if(web==w) {setContentView(new View(MainActivity.this));w.destroy();web=null;}
                new AlertDialog.Builder(MainActivity.this).setMessage("Не удалось продолжить. Сохранение не удалено.")
                    .setPositiveButton("Повторить",(a,b)->{initPlayer();immerse();})
                    .setNegativeButton("Выйти",(a,b)->finish()).show();
                return true;
            }
        });
        setContentView(web);
        web.loadUrl(PAGE);
    }
    private static boolean origin(Uri u) {
        return "https".equals(u.getScheme()) && DOMAIN.equals(u.getHost()) &&
            u.getPort()==-1 && u.getUserInfo()==null;
    }
    private static boolean allowedPage(Uri u) {return origin(u)&&"/game/index.html".equals(u.getPath())&&u.getQuery()==null;}
    private static String assetName(Uri u) {
        if(!origin(u))return null;
        final String p=u.getPath(),encoded=u.getEncodedPath();
        if(p==null || encoded==null || !p.startsWith("/game/") || !SAFE.matcher(p).matches())return null;
        if(!p.equals(encoded))return null;
        for(String part:p.substring(1).split("/",-1)) if(part.isEmpty()||part.equals(".")||part.equals(".."))return null;
        return p.substring(1);
    }
    private static String mime(String p) {
        if(p.endsWith(".html"))return "text/html";
        if(p.endsWith(".js")||p.endsWith(".mjs"))return "application/javascript";
        if(p.endsWith(".json"))return "application/json";
        if(p.endsWith(".css"))return "text/css";
        if(p.endsWith(".txt"))return "text/plain";
        if(p.endsWith(".png"))return "image/png";
        if(p.endsWith(".jpg")||p.endsWith(".jpeg"))return "image/jpeg";
        if(p.endsWith(".webp"))return "image/webp";
        if(p.endsWith(".svg"))return "image/svg+xml";
        if(p.endsWith(".ttf"))return "font/ttf";
        if(p.endsWith(".woff2"))return "font/woff2";
        if(p.endsWith(".mp3"))return "audio/mpeg";
        if(p.endsWith(".ogg"))return "audio/ogg";
        if(p.endsWith(".wav"))return "audio/wav";
        return null;
    }
    private static Map<String,String> headers() {
        Map<String,String> h=new HashMap<>();
        h.put("Cache-Control","no-store");h.put("X-Content-Type-Options","nosniff");
        return h;
    }
    private static WebResourceResponse error(int code,String reason) {
        return new WebResourceResponse("text/plain","utf-8",code,reason,headers(),new ByteArrayInputStream(new byte[0]));
    }
    private WebResourceResponse serve(WebResourceRequest r) {
        String p=assetName(r.getUrl());
        if (p==null) return error(403,"Forbidden");
        if (!"GET".equals(r.getMethod()))return error(405,"Method Not Allowed");
        String mime=mime(p);
        if(mime==null)return error(403,"Forbidden");
        String range=null;
        for(Map.Entry<String,String> item:r.getRequestHeaders().entrySet())if("range".equalsIgnoreCase(item.getKey()))range=item.getValue();
        try {
            String encoding=(mime.startsWith("text/")||mime.equals("application/javascript")||mime.equals("application/json"))?"utf-8":null;
            if(range!=null && mime.startsWith("audio/")){
                Matcher m=RANGE.matcher(range);
                if(!m.matches() || m.group(1).isEmpty()&&m.group(2).isEmpty())return error(416,"Range Not Satisfiable");
                final AssetFileDescriptor fd=getAssets().openFd(p);
                final long len=fd.getLength();
                long first,last;
                try {
                    if(m.group(1).isEmpty()){long suffix=Long.parseLong(m.group(2));first=Math.max(0,len-suffix);last=len-1;}
                    else {first=Long.parseLong(m.group(1));last=m.group(2).isEmpty()?len-1:Math.min(len-1,Long.parseLong(m.group(2)));}
                } catch(NumberFormatException e){fd.close();return error(416,"Range Not Satisfiable");}
                if(first<0||first>=len||last<first){fd.close();return error(416,"Range Not Satisfiable");}
                InputStream stream=fd.createInputStream();
                long skipped=0;
                while(skipped<first){long x=stream.skip(first-skipped);if(x<=0){stream.close();return error(416,"Range Not Satisfiable");}skipped+=x;}
                long count=last-first+1;
                Map<String,String> h=headers();
                h.put("Content-Range","bytes "+first+"-"+last+"/"+len);
                h.put("Content-Length",Long.toString(count));h.put("Accept-Ranges","bytes");
                InputStream bounded=new FilterInputStream(stream){
                    long remaining=count;
                    @Override public int read() throws IOException{if(remaining<=0)return -1;int v=super.read();if(v>=0)remaining--;return v;}
                    @Override public int read(byte[] b,int offset,int size)throws IOException{if(size==0)return 0;if(remaining<=0)return -1;int n=super.read(b,offset,(int)Math.min(size,remaining));if(n>0)remaining-=n;return n;}
                };
                return new WebResourceResponse(mime,encoding,206,"Partial Content",h,bounded);
            }
            Map<String,String> h=headers();
            if(mime.startsWith("audio/"))h.put("Accept-Ranges","bytes");
            return new WebResourceResponse(mime,encoding,200,"OK",h,getAssets().open(p,AssetManager.ACCESS_STREAMING));
        }catch(IOException e){return error(404,"Not Found");}
    }
    private void signalLifecycle(){if(web!=null)web.evaluateJavascript("window.LudoryRuStore?.lifecycle("+foreground+")",null);}
    @Override protected void onResume(){super.onResume();foreground=true;if(web!=null){web.onResume();signalLifecycle();}immerse();}
    @Override protected void onPause(){foreground=false;signalLifecycle();if(web!=null)web.onPause();super.onPause();}
    @Override protected void onDestroy(){if(web!=null){web.destroy();web=null;}super.onDestroy();}
    @Override public void onWindowFocusChanged(boolean focused){super.onWindowFocusChanged(focused);if(focused)immerse();}
    private void immerse(){
        if(Build.VERSION.SDK_INT>=30){WindowInsetsController c=getWindow().getInsetsController();if(c!=null){c.hide(WindowInsets.Type.systemBars());c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);}}
        else getWindow().getDecorView().setSystemUiVisibility(5894);
    }
    @Override public void onBackPressed(){back();}
    private void back(){
        if(web==null){finish();return;}
        web.evaluateJavascript("window.LudoryRuStore?.goBack()===true",handled->{
            if("true".equals(handled)||exitDialog||isFinishing())return;
            exitDialog=true;
            boolean en=Locale.getDefault().getLanguage().equals("en");
            new AlertDialog.Builder(this).setMessage(en?"Exit the game?":"Выйти из игры?")
                .setNegativeButton(en?"Stay":"Остаться",null).setPositiveButton(en?"Exit":"Выйти",(a,b)->finish())
                .setOnDismissListener(d->exitDialog=false).show();
        });
    }
}
