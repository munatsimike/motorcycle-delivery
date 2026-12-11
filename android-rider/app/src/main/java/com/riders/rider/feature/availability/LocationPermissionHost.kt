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
import com.riders.rider.feature.availability.domain.LocationOnlineRequest
import com.riders.rider.feature.availability.domain.LocationPermissionAction
import com.riders.rider.feature.availability.domain.locationPermissionAction
import com.riders.rider.feature.availability.domain.shouldRequestLocationForSharing
import com.riders.rider.feature.availability.domain.showsLocationPermissionCard
import com.riders.rider.feature.offers.domain.shouldAskNotificationPermission
import com.riders.rider.feature.offers.notification.markNotificationPermissionAsked
import com.riders.rider.feature.offers.notification.notificationPermissionWasAsked

internal class LocationAccess(
    private val action: LocationPermissionAction,
    val disclosureAccepted: Boolean,
    private val trackingNeedsPermission: Boolean,
    val canRequestLocation: Boolean,
    val canAutomaticallyRequest: Boolean,
    val canRequestNotifications: Boolean,
    val onlineGrantPending: Boolean,
    val consumeOnlineGrant: () -> Boolean,
    val request: () -> Unit,
    val requestAutomatically: () -> Unit,
    val requestNotifications: () -> Unit,
) {
    val preciseGranted: Boolean get() = action == LocationPermissionAction.None
    val canGoOnline: Boolean get() = preciseGranted && disclosureAccepted

    fun showsCard(permissionNeeded: Boolean) =
        showsLocationPermissionCard(action, disclosureAccepted, permissionNeeded || trackingNeedsPermission)
}

internal val LocalLocationAccess = compositionLocalOf<LocationAccess> {
    error("LocationPermissionHost is missing")
}

@Composable
internal fun LocationPermissionHost(
    signedIn: Boolean,
    sessionIdentity: String,
    trackingNeedsPermission: Boolean,
    onLocationRestored: suspend () -> Unit,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val activity = LocalActivity.current
    val preferences = remember(context) { context.getSharedPreferences("rider_location_permission", Context.MODE_PRIVATE) }
    val fineLocation = Manifest.permission.ACCESS_FINE_LOCATION
    fun currentAction(deniedByAndroid: Boolean = false) = locationPermissionAction(
        granted = ContextCompat.checkSelfPermission(context, fineLocation) == PackageManager.PERMISSION_GRANTED,
        shouldShowRationale = activity?.shouldShowRequestPermissionRationale(fineLocation) == true,
        deniedByAndroid = deniedByAndroid,
    )

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val signedInNow by rememberUpdatedState(signedIn)
    val restoreLocation by rememberUpdatedState(onLocationRestored)
    var resumed by remember(lifecycle) { mutableStateOf(false) }
    var action by rememberSaveable { mutableStateOf(currentAction()) }
    var disclosureAccepted by rememberSaveable { mutableStateOf(preferences.getBoolean("disclosure_accepted", false)) }
    var automaticRequestHandled by rememberSaveable { mutableStateOf(false) }
    var locationInFlight by rememberSaveable { mutableStateOf(false) }
    var manualRequestPending by rememberSaveable { mutableStateOf(false) }
    var onlineRequest by rememberSaveable { mutableStateOf(LocationOnlineRequest.None) }
    var onlineRequestOwner by rememberSaveable { mutableStateOf<String?>(null) }
    var notificationsInFlight by rememberSaveable { mutableStateOf(false) }
    var trackingRecoveryPending by rememberSaveable { mutableStateOf(false) }

    fun refreshPermission(deniedByAndroid: Boolean = action == LocationPermissionAction.Settings) {
        val previous = action
        action = currentAction(deniedByAndroid)
        if (action == LocationPermissionAction.None) {
            if (previous != LocationPermissionAction.None) trackingRecoveryPending = true
        } else {
            trackingRecoveryPending = false
            if (onlineRequest == LocationOnlineRequest.Granted) onlineRequest = LocationOnlineRequest.None
            if (previous == LocationPermissionAction.None) automaticRequestHandled = false
        }
    }

    fun finishLocationRequest(deniedByAndroid: Boolean) {
        refreshPermission(deniedByAndroid)
        onlineRequest = onlineRequest.complete(action)
        locationInFlight = false
    }

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        // A dismissal has no decision for precise location. Only an explicit denial can lead to Settings.
        finishLocationRequest(deniedByAndroid = result[fineLocation] == false)
    }
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        notificationsInFlight = false
    }

    fun readyForPermission() =
        signedInNow && resumed && !locationInFlight && !notificationsInFlight

    fun requestLocation(allowSettings: Boolean, acceptConsent: Boolean = false) {
        if (!readyForPermission()) return
        if (!disclosureAccepted) {
            if (!acceptConsent) return
            preferences.edit().putBoolean("disclosure_accepted", true).apply()
            disclosureAccepted = true
        }
        refreshPermission()
        if (!allowSettings && !shouldRequestLocationForSharing(action, disclosureAccepted, automaticRequestHandled)) {
            return
        }
        automaticRequestHandled = true
        when (action) {
            LocationPermissionAction.Request -> {
                if (allowSettings) onlineRequest = LocationOnlineRequest.AwaitingResult
                locationInFlight = true
                permission.launch(arrayOf(fineLocation, Manifest.permission.ACCESS_COARSE_LOCATION))
            }
            LocationPermissionAction.Settings -> {
                if (allowSettings) {
                    onlineRequest = LocationOnlineRequest.AwaitingSettings
                    locationInFlight = true
                    context.startActivity(
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                            data = Uri.fromParts("package", context.packageName, null)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        },
                    )
                }
            }
            LocationPermissionAction.None -> if (allowSettings) {
                onlineRequest = LocationOnlineRequest.Granted
            }
        }
    }

    // Retain a user request until the activity and permission launcher are ready.
    LaunchedEffect(manualRequestPending, signedIn, sessionIdentity, resumed, locationInFlight, notificationsInFlight) {
        if (manualRequestPending && readyForPermission()) {
            manualRequestPending = false
            if (onlineRequestOwner == sessionIdentity) {
                requestLocation(allowSettings = true, acceptConsent = true)
            }
        }
    }

    DisposableEffect(lifecycle, context, activity) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    if (onlineRequest == LocationOnlineRequest.AwaitingSettings) {
                        finishLocationRequest(deniedByAndroid = true)
                    } else {
                        refreshPermission()
                    }
                    resumed = true
                }
                Lifecycle.Event.ON_PAUSE -> resumed = false
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(preferences) {
        // Older versions persisted an attempt, which can outlive Android's permission decision.
        if (preferences.contains("asked")) preferences.edit().remove("asked").apply()
    }
    LaunchedEffect(signedIn, resumed, trackingRecoveryPending) {
        if (signedIn && resumed && trackingRecoveryPending) {
            restoreLocation()
            trackingRecoveryPending = false
        }
    }

    val ready = readyForPermission()
    fun onlineGrantPending() = signedInNow && onlineRequestOwner == sessionIdentity &&
        onlineRequest == LocationOnlineRequest.Granted && disclosureAccepted &&
        action == LocationPermissionAction.None

    CompositionLocalProvider(
        LocalLocationAccess provides LocationAccess(
            action = action,
            disclosureAccepted = disclosureAccepted,
            trackingNeedsPermission = trackingNeedsPermission,
            canRequestLocation = signedIn && !manualRequestPending && !locationInFlight,
            canAutomaticallyRequest = ready && !manualRequestPending && shouldRequestLocationForSharing(action, disclosureAccepted, automaticRequestHandled),
            canRequestNotifications = ready && !manualRequestPending,
            onlineGrantPending = onlineGrantPending(),
            consumeOnlineGrant = {
                onlineGrantPending().also { pending ->
                    if (pending) {
                        onlineRequest = LocationOnlineRequest.None
                        onlineRequestOwner = null
                    }
                }
            },
            request = {
                onlineRequestOwner = sessionIdentity
                manualRequestPending = true
            },
            requestAutomatically = { if (!manualRequestPending) requestLocation(allowSettings = false) },
            requestNotifications = {
                val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                    PackageManager.PERMISSION_GRANTED
                if (readyForPermission() && !manualRequestPending &&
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
