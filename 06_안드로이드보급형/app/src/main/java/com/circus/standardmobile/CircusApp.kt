package com.circus.standardmobile

import android.app.Application
import com.circus.standardmobile.service.Notifier

class CircusApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Notifier.ensureChannels(this)
    }
}
