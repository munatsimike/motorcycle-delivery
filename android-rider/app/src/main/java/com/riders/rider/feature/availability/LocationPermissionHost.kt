package com.riders.rider.feature.availability

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.riders.rider.feature.availability.domain.LocationPermissionAction
import com.riders.rider.feature.availability.domain.locationPermissionAction
import com.riders.rider.feature.availability.domain.shouldRequestLocationAtLaunch
import com.riders.rider.feature.availability.domain.showsLocationPermissionCard
import com.riders.rider.feature.offers.domain.shouldAskNotificationPermission
import com.riders.rider.feature.offers.notification.markNotificationPermissionAsked
import com.riders.rider.feature.offers.notification.notificationPermissionWasAsked

internal class LocationAccess(
    val action: LocationPermissionAction,
    private val disclosureAccepted: Boolean,
    private val needsRecovery: Boolean,
    private val dialogActive: Boolean,
    val canRequestNotifications: Boolean,
    val request: () -> Unit,
    val requestNotifications: () -> Unit,
) {
    val preciseGranted: Boolean get() = action == LocationPermissionAction.None

    fun showsCard(permissionNeeded: Boolean): Boolean =
        showsLocationPermissionCard(action, disclosureAccepted, needsRecovery, dialogActive, permissionNeeded)
}

internal val LocalLocationAccess = compositionLocalOf<LocationAccess> {
    error("LocationPermissionHost is missing")
}

@Composable
internal fun LocationPermissionHost(
    signedIn: Boolean,
    onLocationRestored: suspend () -> Unit,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val activity = LocalActivity.current
    val preferences = remember(context) { context.getSharedPreferences("rider_location_permission", Context.MODE_PRIVATE) }
    val fineLocation = Manifest.permission.ACCESS_FINE_LOCATION
    fun currentAction() = locationPermissionAction(
        granted = ContextCompat.checkSelfPermission(context, fineLocation) == PackageManager.PERMISSION_GRANTED,
        asked = preferences.getBoolean("asked", false),
        shouldShowRationale = activity?.shouldShowRequestPermissionRationale(fineLocation) == true,
    )

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val signedInNow by rememberUpdatedState(signedIn)
    val restoreLocation by rememberUpdatedState(onLocationRestored)
    var resumed by remember(lifecycle) { mutableStateOf(false) }
    var action by rememberSaveable { mutableStateOf(currentAction()) }
    val consentAtLaunch = rememberSaveable { preferences.getBoolean("disclosure_accepted", false) }
    var disclosureAccepted by rememberSaveable { mutableStateOf(consentAtLaunch) }
    var startupChecked by rememberSaveable { mutableStateOf(false) }
    var locationInFlight by rememberSaveable { mutableStateOf(false) }
    var notificationsInFlight by rememberSaveable { mutableStateOf(false) }
    var needsRecovery by rememberSaveable { mutableStateOf(false) }
    var trackingRecoveryPending by rememberSaveable { mutableStateOf(false) }

    fun refreshPermission() {
        val previous = action
        action = currentAction()
        if (action == LocationPermissionAction.None) {
            needsRecovery = false
            // A previously granted permission can expire or be revoked independently of a denial.
            if (preferences.getBoolean("asked", false)) preferences.edit().remove("asked").apply()
            if (previous != LocationPermissionAction.None) trackingRecoveryPending = true
        } else {
            trackingRecoveryPending = false
            if (previous == LocationPermissionAction.None ||
                (previous == LocationPermissionAction.Settings && action == LocationPermissionAction.Request)
            ) {
                needsRecovery = true
            }
        }
    }

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        // Android can dismiss the dialog without returning a permission decision.
        if (result.isNotEmpty()) preferences.edit().putBoolean("asked", true).apply()
        refreshPermission()
        needsRecovery = action != LocationPermissionAction.None
        locationInFlight = false
    }
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        notificationsInFlight = false
    }

    fun requestLocation() {
        if (!signedInNow || !resumed || locationInFlight || notificationsInFlight) return
        refreshPermission()
        if (action == LocationPermissionAction.None) return
        if (!disclosureAccepted) {
            preferences.edit().putBoolean("disclosure_accepted", true).apply()
            disclosureAccepted = true
        }
        when (action) {
            LocationPermissionAction.Request -> {
                locationInFlight = true
                permission.launch(arrayOf(fineLocation, Manifest.permission.ACCESS_COARSE_LOCATION))
            }
            LocationPermissionAction.Settings -> context.startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", context.packageName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                },
            )
            LocationPermissionAction.None -> Unit
        }
    }

    DisposableEffect(lifecycle, context, activity) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    refreshPermission()
                    resumed = true
                }
                Lifecycle.Event.ON_PAUSE -> resumed = false
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(signedIn, resumed, locationInFlight, notificationsInFlight, startupChecked) {
        if (!signedIn || !resumed || locationInFlight || notificationsInFlight || startupChecked) return@LaunchedEffect
        refreshPermission()
        val requestAtLaunch = shouldRequestLocationAtLaunch(action, consentAtLaunch, startupChecked)
        startupChecked = true
        if (requestAtLaunch) requestLocation()
    }
    LaunchedEffect(signedIn, resumed, trackingRecoveryPending) {
        if (signedIn && resumed && trackingRecoveryPending) {
            restoreLocation()
            trackingRecoveryPending = false
        }
    }

    val canRequestNotifications = signedIn && resumed && startupChecked && !locationInFlight && !notificationsInFlight
    CompositionLocalProvider(
        LocalLocationAccess provides LocationAccess(
            action = action,
            disclosureAccepted = disclosureAccepted,
            needsRecovery = needsRecovery,
            dialogActive = locationInFlight || notificationsInFlight,
            canRequestNotifications = canRequestNotifications,
            request = ::requestLocation,
            requestNotifications = {
                val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                    PackageManager.PERMISSION_GRANTED
                if (signedInNow && resumed && startupChecked && !locationInFlight && !notificationsInFlight &&
                    shouldAskNotificationPermission(Build.VERSION.SDK_INT, granted, notificationPermissionWasAsked(context))
                ) {
                    markNotificationPermissionAsked(context)
                    notificationsInFlight = true
                    notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
            },
        ),
        content = content,
    )
}
