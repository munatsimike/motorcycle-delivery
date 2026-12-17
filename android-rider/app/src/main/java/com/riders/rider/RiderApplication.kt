package com.riders.rider

import android.app.ActivityManager
import android.app.Application
import android.os.Build
import com.riders.rider.core.session.SessionCleanup
import com.riders.rider.core.session.SessionStore
import com.riders.rider.feature.availability.domain.LocationRestoreGate
import com.riders.rider.feature.availability.domain.automaticLocationRestoreSuppressed
import dagger.hilt.android.HiltAndroidApp
import javax.inject.Inject
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.collect

@HiltAndroidApp
class RiderApplication : Application() {
    @Inject lateinit var sessions: SessionStore
    @Inject lateinit var cleanup: SessionCleanup
    override fun onCreate() {
        super.onCreate()
        LocationRestoreGate.suppressed = automaticLocationRestoreSuppressed(latestExitReason())
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            sessions.identity.collect { cleanup.prepare(it) }
        }
    }

    private fun latestExitReason(): Int? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        val activity = getSystemService(ActivityManager::class.java) ?: return null
        return activity.getHistoricalProcessExitReasons(packageName, 0, 1).firstOrNull()?.reason
    }
}
