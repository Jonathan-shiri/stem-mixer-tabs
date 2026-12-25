package com.musimix.studio;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MusiMixOnnxPlugin.class);
        super.onCreate(savedInstanceState);
        MusiMixOnnxPlugin.handleIncomingIntent(this, getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        MusiMixOnnxPlugin.handleIncomingIntent(this, intent);
    }
}
