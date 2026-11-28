package com.riders.rider.feature.auth.presentation

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.riders.rider.BuildConfig
import com.riders.rider.core.network.ApiResult
import com.riders.rider.core.network.text
import com.riders.rider.core.session.SessionStore
import com.riders.rider.feature.auth.data.AuthRepository
import com.riders.rider.feature.auth.data.VerifyOutcome
import com.riders.rider.feature.auth.domain.AppEntry
import com.riders.rider.feature.auth.domain.DeviceReplacementNotice
import com.riders.rider.feature.auth.domain.appEntry
import com.riders.rider.feature.auth.domain.recoverUncertainSession
import com.riders.rider.feature.availability.data.AvailabilityRepository
import com.riders.rider.feature.auth.domain.isVerificationCode
import com.riders.rider.feature.auth.domain.normalizeRiderAddress
import com.riders.rider.feature.auth.domain.normalizeRiderName
import com.riders.rider.feature.auth.domain.normalizeRiderPhone
import androidx.lifecycle.SavedStateHandle
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import android.os.SystemClock
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class FormState(
    val loading: Boolean = false,
    val error: String? = null,
    val completedPhone: String? = null,
    val registrationToken: String? = null,
    val prefillName: String? = null,
    val prefillAddress: String? = null,
    val lockDetails: Boolean = false,
    val useExistingLogin: Boolean = false,
    val whatsapp: Boolean = false,
    val secondsRemaining: Int = 0,
    val resending: Boolean = false,
)

@HiltViewModel
class SignInViewModel @Inject constructor(
    private val auth: AuthRepository,
) : ViewModel() {
    private val state = MutableStateFlow(FormState())
    val ui: StateFlow<FormState> = state.asStateFlow()

    fun startWhatsAppLogin(phone: String) {
        val normalized = try {
            normalizeRiderPhone(phone, allowDutchTestNumbers = BuildConfig.DEBUG)
        } catch (error: IllegalArgumentException) {
            state.value = FormState(error = error.message)
            return
        }
        viewModelScope.launch {
            state.value = FormState(loading = true)
            state.value = when (val result = auth.startWhatsAppLogin(normalized)) {
                is ApiResult.Ok -> FormState(completedPhone = normalized, whatsapp = true)
                is ApiResult.Err -> FormState(error = result.error.text())
            }
        }
    }
}

@HiltViewModel
class RegisterViewModel @Inject constructor(
    private val auth: AuthRepository,
) : ViewModel() {
    private val state = MutableStateFlow(FormState())
    val ui: StateFlow<FormState> = state.asStateFlow()

    fun startWhatsAppRegistration(phone: String, consent: Boolean) {
        if (!consent) {
            state.value = FormState(error = "Consent to WhatsApp authentication messages is required")
            return
        }
        val normalizedPhone = try {
            normalizeRiderPhone(phone, allowDutchTestNumbers = BuildConfig.DEBUG)
        } catch (error: IllegalArgumentException) {
            state.value = FormState(error = error.message)
            return
        }
        viewModelScope.launch {
            state.value = FormState(loading = true)
            state.value = when (val result = auth.startWhatsAppRegistration(normalizedPhone)) {
                is ApiResult.Ok -> FormState(completedPhone = normalizedPhone, whatsapp = true)
                is ApiResult.Err -> FormState(error = result.error.text())
            }
        }
    }
}

@HiltViewModel
class AccountViewModel @Inject constructor(
    private val auth: AuthRepository,
    savedState: SavedStateHandle,
) : ViewModel() {
    val phone: String = savedState.get<String>("phone").orEmpty()
    val initialName: String = savedState.get<String>("name").orEmpty()
    val initialAddress: String = savedState.get<String>("address").orEmpty()
    val lockDetails: Boolean = savedState.get<String>("locked") == "true"
    private val token: String = savedState.get<String>("token").orEmpty()
    private val state = MutableStateFlow(FormState())
    val ui: StateFlow<FormState> = state.asStateFlow()

    fun submit(name: String, address: String) {
        if (token.isBlank()) {
            state.value = FormState(error = "Verify your phone number again.")
            return
        }
        val normalizedName = if (lockDetails && initialName.isNotBlank()) {
            initialName
        } else {
            try {
                normalizeRiderName(name)
            } catch (error: IllegalArgumentException) {
                state.value = FormState(error = error.message)
                return
            }
        }
        val normalizedAddress = try {
            normalizeRiderAddress(address)
        } catch (error: IllegalArgumentException) {
            state.value = FormState(error = error.message)
            return
        }
        viewModelScope.launch {
            state.value = FormState(loading = true)
            state.value = when (val result = auth.completeRegistration(token, normalizedName, normalizedAddress)) {
                is ApiResult.Ok -> FormState(completedPhone = phone)
                is ApiResult.Err -> FormState(error = result.error.text())
            }
        }
    }
}

@HiltViewModel
class OtpViewModel @Inject constructor(
    private val auth: AuthRepository,
) : ViewModel() {
    private var resendAvailableAt = 0L
    private val state = MutableStateFlow(FormState())
    val ui: StateFlow<FormState> = state.asStateFlow()

    init {
        beginResendCooldown()
        viewModelScope.launch {
            while (true) {
                publishSecondsRemaining()
                delay(1_000)
            }
        }
    }

    fun submit(flow: String, phone: String, code: String) {
        if (state.value.loading || state.value.resending) {
            return
        }
        if (!isVerificationCode(code)) {
            state.value = FormState(error = "Verification code is invalid", secondsRemaining = remainingSeconds())
            return
        }
        viewModelScope.launch {
            state.value = FormState(loading = true, secondsRemaining = remainingSeconds())
            state.value = when (val result = auth.verify(flow, phone, code)) {
                is ApiResult.Ok -> when (val outcome = result.value) {
                    VerifyOutcome.SignedIn -> FormState(completedPhone = phone, secondsRemaining = remainingSeconds())
                    VerifyOutcome.UseExistingLogin -> FormState(useExistingLogin = true, secondsRemaining = remainingSeconds())
                    is VerifyOutcome.NeedsAccount -> FormState(
                        registrationToken = outcome.registrationToken,
                        prefillName = outcome.fullName,
                        prefillAddress = outcome.address,
                        lockDetails = outcome.lockDetails,
                        secondsRemaining = remainingSeconds(),
                    )
                }
                is ApiResult.Err -> FormState(error = result.error.text(), secondsRemaining = remainingSeconds())
            }
        }
    }

    fun resend(flow: String, phone: String) {
        if (flow != "whatsapp" && flow != "whatsapp_login" && flow != "login") {
            return
        }
        if (state.value.loading || state.value.resending || remainingSeconds() > 0) {
            return
        }
        viewModelScope.launch {
            state.value = state.value.copy(resending = true, error = null, secondsRemaining = remainingSeconds())
            state.value = when (val result = auth.resend(flow, phone)) {
                is ApiResult.Ok -> {
                    beginResendCooldown()
                    FormState(secondsRemaining = remainingSeconds())
                }
                is ApiResult.Err -> FormState(error = result.error.text(), secondsRemaining = remainingSeconds())
            }
        }
    }

    private fun beginResendCooldown() {
        resendAvailableAt = SystemClock.elapsedRealtime() + RESEND_COOLDOWN_MS
        publishSecondsRemaining()
    }

    private fun remainingSeconds(): Int {
        return ((resendAvailableAt - SystemClock.elapsedRealtime() + 999) / 1_000).toInt().coerceAtLeast(0)
    }

    private fun publishSecondsRemaining() {
        val remaining = remainingSeconds()
        if (state.value.secondsRemaining != remaining) {
            state.value = state.value.copy(secondsRemaining = remaining)
        }
    }
}

private const val RESEND_COOLDOWN_MS = 60_000L

data class SessionUi(
    val entry: AppEntry = AppEntry.SignedOut,
    val notice: String? = null,
    val identity: String? = null,
)

@HiltViewModel
class SessionViewModel @Inject constructor(
    private val sessions: SessionStore,
    private val availability: AvailabilityRepository,
) : ViewModel() {
    private val state = MutableStateFlow(SessionUi())
    val ui: StateFlow<SessionUi> = state.asStateFlow()

    init {
        publish()
        viewModelScope.launch {
            sessions.session.collect {
                publish()
                if (sessions.read() == null) {
                    runCatching { availability.applySharing() }
                }
            }
        }
        viewModelScope.launch {
            sessions.refreshUncertain.collect { publish() }
        }
        viewModelScope.launch {
            sessions.identity.collect { publish() }
        }
    }

    private fun publish() = synchronized(sessions) {
        recoverUncertainSession(sessions)
        val snapshot = sessions.snapshot()
        val signedIn = snapshot.session != null
        if (signedIn) {
            DeviceReplacementNotice.clear()
        }
        state.value = SessionUi(
            entry = appEntry(signedIn),
            notice = if (signedIn) null else DeviceReplacementNotice.peek(),
            identity = snapshot.identity,
        )
    }
}
