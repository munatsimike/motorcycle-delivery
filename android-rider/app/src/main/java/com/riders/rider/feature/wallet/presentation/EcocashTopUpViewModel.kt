package com.riders.rider.feature.wallet.presentation

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.riders.rider.BuildConfig
import com.riders.rider.core.network.ApiError
import com.riders.rider.core.network.ApiResult
import com.riders.rider.core.network.text
import com.riders.rider.core.network.EcocashChargeResponse
import com.riders.rider.core.session.SessionStore
import com.riders.rider.feature.wallet.data.WalletRepository
import com.riders.rider.feature.wallet.domain.EcocashAttemptView
import com.riders.rider.feature.wallet.domain.EcocashChargeRequest
import com.riders.rider.feature.wallet.domain.EcocashDraft
import com.riders.rider.feature.wallet.domain.EcocashFailureKind
import com.riders.rider.feature.wallet.domain.EcocashGateway
import com.riders.rider.feature.wallet.domain.EcocashOutcome
import com.riders.rider.feature.wallet.domain.EcocashPaymentSession
import com.riders.rider.feature.wallet.domain.EcocashPaymentUi
import com.riders.rider.feature.wallet.domain.EcocashRecoveryStore
import com.riders.rider.feature.wallet.domain.EcocashServerPayment
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.UUID

fun ecocashCallFailure(error: ApiError): EcocashOutcome.Failed {
    val kind = when (error) {
        is ApiError.Conflict -> EcocashFailureKind.CONFLICT
        is ApiError.Validation -> EcocashFailureKind.VALIDATION
        ApiError.Forbidden -> EcocashFailureKind.VALIDATION
        ApiError.Unavailable -> EcocashFailureKind.UNAVAILABLE
        is ApiError.Unexpected -> when {
            error.message.contains("not found", ignoreCase = true) -> EcocashFailureKind.NOT_FOUND
            error.message.contains("unavailable", ignoreCase = true) -> EcocashFailureKind.UNAVAILABLE
            else -> EcocashFailureKind.SAME_KEY
        }
        else -> EcocashFailureKind.SAME_KEY
    }
    return EcocashOutcome.Failed(kind, error.text())
}

@HiltViewModel
class EcocashTopUpViewModel @Inject constructor(
    wallets: WalletRepository,
    recovery: EcocashRecoveryStore,
    private val sessions: SessionStore,
) : ViewModel() {
    private val session = EcocashPaymentSession(
        store = recovery,
        gateway = RepositoryGateway(wallets),
        now = { System.currentTimeMillis() },
        newKey = { UUID.randomUUID().toString() },
        initiationEnabled = { BuildConfig.ECOCASH_TOP_UP_ENABLED },
    )
    private val state = MutableStateFlow(session.ui)
    val ui: StateFlow<EcocashPaymentUi> = state.asStateFlow()
    private var pollJob: Job? = null
    private var account: String? = null

    init {
        viewModelScope.launch {
            sessions.identity.collect { identity ->
                if (account != null && account != identity) {
                    pollJob?.cancel()
                    session.clearMemory()
                    state.value = session.ui
                }
                account = identity
            }
        }
    }

    fun open(currency: String) {
        viewModelScope.launch {
            state.value = session.open(currency)
            if (session.foreground) watch(true)
        }
    }

    fun confirm(draft: EcocashDraft) {
        viewModelScope.launch {
            state.value = session.confirm(draft)
            if (session.foreground) watch(true)
        }
    }

    fun check() {
        viewModelScope.launch {
            state.value = session.check()
        }
    }

    fun retry() {
        viewModelScope.launch {
            state.value = session.retry()
            if (session.foreground) watch(true)
        }
    }

    fun watch(visible: Boolean) {
        session.watch(visible)
        pollJob?.cancel()
        if (!visible) return
        pollJob = viewModelScope.launch {
            while (isActive && session.foreground) {
                session.poll()
                state.value = session.ui
                val wait = session.delayUntilNextPoll() ?: return@launch
                delay(wait)
            }
        }
    }

    private class RepositoryGateway(
        private val wallets: WalletRepository,
    ) : EcocashGateway {
        override suspend fun charge(request: EcocashChargeRequest): EcocashOutcome<EcocashServerPayment> {
            return wallets.chargeEcocash(request.key, request.amount, request.endUserId).toPayment()
        }

        override suspend fun recover(request: EcocashChargeRequest): EcocashOutcome<EcocashAttemptView> {
            return when (val result = wallets.recoverEcocash(request.key, request.amount, request.endUserId)) {
                is ApiResult.Ok -> EcocashOutcome.Ok(result.value)
                is ApiResult.Err -> ecocashCallFailure(result.error)
            }
        }

        override suspend fun lookup(paymentId: String): EcocashOutcome<EcocashServerPayment> {
            return wallets.lookupEcocash(paymentId).toPayment()
        }

        override suspend fun attempts(): EcocashOutcome<List<EcocashAttemptView>> {
            return when (val result = wallets.ecocashAttempts(cursor = null)) {
                is ApiResult.Ok -> EcocashOutcome.Ok(result.value.attempts)
                is ApiResult.Err -> ecocashCallFailure(result.error)
            }
        }

        override suspend fun refreshWallet() {
            wallets.summary()
        }
    }
}

private fun ApiResult<EcocashChargeResponse>.toPayment(): EcocashOutcome<EcocashServerPayment> {
    return when (this) {
        is ApiResult.Ok -> EcocashOutcome.Ok(
            EcocashServerPayment(
                paymentId = value.paymentId,
                status = value.status,
                amount = value.amount,
                currency = value.currency,
                referenceCode = value.referenceCode,
                replayed = value.replayed,
            ),
        )
        is ApiResult.Err -> ecocashCallFailure(error)
    }
}
