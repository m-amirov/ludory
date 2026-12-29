package org.ludory.rustore;

/** A bounded wall-clock ledger survives Activity and process restart. */
final class ProductionAdFrequency {
    static final long COOLDOWN=300000,WINDOW=900000;
    private long older,newer;
    ProductionAdFrequency(long older,long newer){
        this.older=Math.max(0,older);this.newer=Math.max(this.older,newer);
    }
    private void prune(long now){
        // If the device clock moved backwards, keep future entries and fail closed.
        if(older>0&&now>=older&&now-older>=WINDOW)older=0;
        if(newer>0&&now>=newer&&now-newer>=WINDOW)newer=0;
    }
    boolean eligible(long now){
        prune(now);
        if(now<=0||newer>now||older>now)return false;
        if(older>0&&newer>0)return false;
        return newer==0||now-newer>=COOLDOWN;
    }
    void record(long now){if(!eligible(now))throw new IllegalStateException("Ad frequency limit");older=newer;newer=now;}
    long older(){return older;}
    long newer(){return newer;}
}
