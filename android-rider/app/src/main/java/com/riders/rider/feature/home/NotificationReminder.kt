package com.riders.rider.feature.home

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.riders.rider.core.design.LocalAppDark
import com.riders.rider.core.design.RidersColors
import com.riders.rider.feature.availability.LocalLocationAccess
import com.riders.rider.feature.offers.domain.RiderNotificationAccess
import com.riders.rider.feature.offers.domain.riderNotificationSwitchOn
import com.riders.rider.feature.profile.presentation.notificationAccess
import com.riders.rider.feature.profile.presentation.openNotificationSettings

internal enum class ReminderSession {
    Ready, Showing, Dismissed;

    fun visible(online: Boolean, accountId: String, enabled: Boolean) =
        online && accountId.isNotBlank() && !enabled && this != Dismissed

    /** Hides the card until the rider goes offline. Nothing is stored. */
    fun dismiss(): ReminderSession = Dismissed

    fun refresh(availability: String?, enabled: Boolean): ReminderSession = when {
        availability == "OFFLINE" -> Ready
        this == Dismissed -> Dismissed
        enabled -> Ready
        else -> this
    }
}

/** The reminder is for a rider who is online and receiving. A paused rider can still go offline. */
internal fun reminderOnline(showGoOffline: Boolean, receiving: Boolean?): Boolean {
    return showGoOffline && receiving != false
}

// Keep the session in the shell even when a request or another tab replaces Home.
@Composable
internal fun rememberNotificationReminder(
    accountId: String,
    availability: String?,
    online: Boolean,
    preferenceOn: Boolean,
    error: String?,
    enablePreference: () -> Unit,
): @Composable () -> Unit {
    val context = LocalContext.current
    val permissions = LocalLocationAccess.current
    var session by rememberSaveable(accountId) { mutableStateOf(ReminderSession.Ready) }
    var enabling by rememberSaveable(accountId) { mutableStateOf(false) }
    // The host becomes ready again after a permission result or returning from Settings.
    val ready = permissions.canRequestNotifications
    val access = remember(context, ready) { notificationAccess(context) }
    val enabled = riderNotificationSwitchOn(preferenceOn, access)
    LaunchedEffect(accountId, availability, enabled) {
        session = session.refresh(availability, enabled)
    }
    LaunchedEffect(accountId, ready, access, enabling) {
        if (ready && enabling && access == RiderNotificationAccess.Granted) {
            enabling = false
            if (!preferenceOn) enablePreference()
        }
    }
    return {
        if (session.visible(online, accountId, enabled)) {
            val entrance = remember { MutableTransitionState(session != ReminderSession.Ready).apply { targetState = true } }
            LaunchedEffect(accountId) {
                if (session == ReminderSession.Ready) session = ReminderSession.Showing
            }
            AnimatedVisibility(visibleState = entrance, enter = slideInVertically(tween(190)) { -it / 4 }) {
                ReminderCard(
                    onDismiss = {
                        session = session.dismiss()
                        enabling = false
                    },
                    onEnable = {
                        when (access) {
                            RiderNotificationAccess.Granted -> enablePreference()
                            RiderNotificationAccess.CanAsk -> {
                                enabling = true
                                permissions.requestNotifications()
                            }
                            RiderNotificationAccess.Blocked -> {
                                enabling = true
                                openNotificationSettings(context)
                            }
                        }
                    },
                    ready = ready,
                    error = error,
                )
            }
        }
    }
}

@Composable
private fun ReminderCard(
    onDismiss: () -> Unit,
    onEnable: () -> Unit,
    ready: Boolean,
    error: String?,
) {
    val dark = LocalAppDark.current
    Box(Modifier.fillMaxWidth().safeDrawingPadding().padding(horizontal = 12.dp, vertical = 4.dp),
        contentAlignment = Alignment.TopCenter) {
        Surface(
            modifier = Modifier.widthIn(max = 440.dp).fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            color = RidersColors.sheet,
            contentColor = RidersColors.text,
            shadowElevation = 6.dp,
        ) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Notifications are off", fontSize = 16.sp, fontWeight = FontWeight.SemiBold, lineHeight = 20.sp)
                Text("Enable notifications so you don't miss incoming delivery requests.",
                    fontSize = 14.sp, lineHeight = 18.sp, color = RidersColors.text.copy(alpha = 0.8f))
                if (error != null) Text(error, color = RidersColors.error, fontSize = 13.sp, lineHeight = 16.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val padding = PaddingValues(horizontal = 8.dp, vertical = 2.dp)
                    val button = Modifier.weight(1f).heightIn(min = 40.dp)
                    Button(onClick = onDismiss, modifier = button, contentPadding = padding,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (dark) Color(0xFF35413D) else Color(0xFFF1F3F4),
                            contentColor = if (dark) RidersColors.text else Color(0xFF374151),
                        )) { Text("Dismiss") }
                    Button(onClick = onEnable, enabled = ready, modifier = button, contentPadding = padding,
                        colors = ButtonDefaults.buttonColors(RidersColors.primary, Color.White)) { Text("Enable") }
                }
            }
        }
    }
}
