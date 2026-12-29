package org.ludory.rustore;

public final class ProductionAdFrequencyTest {
    private static void must(boolean condition,String name){if(!condition)throw new AssertionError(name);}
    public static void main(String[] args){
        long base=1000000;
        ProductionAdFrequency a=new ProductionAdFrequency(0,0);
        must(a.eligible(base),"first attempt"); a.record(base);
        ProductionAdFrequency restart=new ProductionAdFrequency(a.older(),a.newer());
        must(!restart.eligible(base+299999),"activity restart preserves five minutes");
        must(restart.eligible(base+300000),"second attempt after five minutes");restart.record(base+300000);
        ProductionAdFrequency nextProcess=new ProductionAdFrequency(restart.older(),restart.newer());
        must(!nextProcess.eligible(base+600000),"process restart preserves two per window");
        must(!nextProcess.eligible(base+899999),"fifteen-minute cap");
        must(nextProcess.eligible(base+900000),"oldest entry expired");nextProcess.record(base+900000);
        must(!nextProcess.eligible(base+200000),"clock rewind blocked");
        must(nextProcess.eligible(base+1800000),"both expired");
        System.out.println("ProductionAdFrequency: 8/8 PASS");
    }
}
