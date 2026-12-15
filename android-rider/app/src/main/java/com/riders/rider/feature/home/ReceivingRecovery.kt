package com.riders.rider.feature.home

import com.riders.rider.core.session.SessionStore
import com.riders.rider.feature.availability.SharedFix
import com.riders.rider.feature.availability.domain.isDispatchUsable
import com.riders.rider.feature.delivery.domain.isCommittedV2Parcel
import com.riders.rider.feature.onboarding.domain.RiderOnboarding
import com.riders.rider.feature.onboarding.domain.needsOnboarding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

data class ReceivingTarget(val owner: String, val action: ReceivingAlignment)

/**
 * Automatic online retries are only for a rider who should be receiving and is not
 * held by a delivery this client cannot safely release. A legacy or unpriced assignment
 * stays busy. Several priced V2 deliveries may still be released together.
 */
fun recoveryTarget(
    owner: String,
    onboard: RiderOnboarding,
    active: List<com.riders.rider.feature.delivery.domain.CommittedParcel>?,
): ReceivingTarget? {
    val action = receivingAlignment(onboard.availability, onboard.receiving)
    if (action != ReceivingAlignment.Enable && action != ReceivingAlignment.ReleaseBusy) return null
    if (needsOnboarding(onboard) || active == null) return null
    if (action == ReceivingAlignment.ReleaseBusy && active.any {
            !isCommittedV2Parcel(it.serviceClass) || it.agreedPrice.isNullOrBlank()
        }
    ) return null
    return ReceivingTarget(owner, action)
}

enum class RecoveryResult { Updated, MissingLocation, Stop }

/**
 * Retries Enable and ReleaseBusy only. Each attempt still has to pass the normal
 * current-location gate. A newer offline choice, sign-out, or account change drops
 * the pending attempt, including a response that arrives after that choice.
 */
class ReceivingRecovery(
    private val scope: CoroutineScope,
    private val sessions: SessionStore,
    private val offlineOwner: StateFlow<String?>,
    private val fixes: StateFlow<SharedFix?>,
    private val attempt: suspend (ReceivingTarget) -> RecoveryResult,
    private val onLocationFailure: () -> Unit,
    private val onUpdated: () -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private var job: Job? = null
    private var target: ReceivingTarget? = null
    private var settled: ReceivingTarget? = null
    private var exhausted: ReceivingTarget? = null
    private var exhaustedFixAt: Long? = null
    private var generation = 0

    init {
        scope.launch {
            sessions.identity.collect { identity ->
                val pending = target
                if (pending != null && (pending.owner != identity || pending.owner == offlineOwner.value)) {
                    cancel()
                }
            }
        }
        scope.launch {
            offlineOwner.collect { owner ->
                if (owner != null && owner == target?.owner) cancel()
            }
        }
    }

    fun reconcile(next: ReceivingTarget?) {
        if (next == null || !current(next)) {
            cancel()
            return
        }
        if (settled == next || (exhausted == next && !usableFixAfter(exhaustedFixAt))) return
        if (target == next && job?.isActive == true) return
        job?.cancel()
        exhausted = null
        val ticket = ++generation
        target = next
        job = scope.launch {
            val waits = longArrayOf(5_000L, 15_000L, 30_000L)
            var seenFix = fixes.value?.atMillis
            for (index in 0..waits.size) {
                if (ticket != generation || !current(next)) return@launch
                when (val result = oneAttempt(next, ticket)) {
                    null -> return@launch
                    RecoveryResult.Updated, RecoveryResult.Stop -> return@launch
                    RecoveryResult.MissingLocation -> Unit
                }
                if (index == waits.size) break
                withTimeoutOrNull(waits[index]) { awaitFixAfter(seenFix) }
                seenFix = fixes.value?.atMillis ?: seenFix
            }
            if (ticket != generation || !current(next)) return@launch
            exhausted = next
            exhaustedFixAt = fixes.value?.atMillis ?: seenFix
            // One quiet gap covers a dashboard whose location service is not publishing.
            // After that, only a newer usable fix wakes another single attempt.
            withTimeoutOrNull(QUIET_RETRY_MS) { awaitFixAfter(exhaustedFixAt) }
            if (ticket != generation || !current(next)) return@launch
            when (oneAttempt(next, ticket)) {
                null, RecoveryResult.Updated, RecoveryResult.Stop -> return@launch
                RecoveryResult.MissingLocation -> exhaustedFixAt = fixes.value?.atMillis ?: exhaustedFixAt
            }
            while (ticket == generation && current(next)) {
                awaitFixAfter(exhaustedFixAt)
                if (ticket != generation || !current(next)) return@launch
                when (oneAttempt(next, ticket)) {
                    null, RecoveryResult.Updated, RecoveryResult.Stop -> return@launch
                    RecoveryResult.MissingLocation -> exhaustedFixAt = fixes.value?.atMillis ?: exhaustedFixAt
                }
            }
        }
    }

    private suspend fun oneAttempt(next: ReceivingTarget, ticket: Int): RecoveryResult? {
        val result = attempt(next)
        currentCoroutineContext().ensureActive()
        if (ticket != generation || !current(next)) return null
        when (result) {
            RecoveryResult.Updated -> {
                settled = next
                onUpdated()
            }
            RecoveryResult.Stop -> Unit
            RecoveryResult.MissingLocation -> onLocationFailure()
        }
        return result
    }

    fun cancel() {
        generation += 1
        target = null
        settled = null
        exhausted = null
        exhaustedFixAt = null
        job?.cancel()
        job = null
    }

    private fun current(request: ReceivingTarget) =
        sessions.isCurrent(request.owner) && offlineOwner.value != request.owner

    private fun usableFixAfter(previousAt: Long?): Boolean {
        val sample = fixes.value ?: return false
        if (previousAt != null && sample.atMillis <= previousAt) return false
        return isDispatchUsable(now() - sample.atMillis, sample.fix.accuracyMetres)
    }

    private suspend fun awaitFixAfter(previousAt: Long?) {
        fixes.first { sample ->
            sample != null &&
                (previousAt == null || sample.atMillis > previousAt) &&
                isDispatchUsable(now() - sample.atMillis, sample.fix.accuracyMetres)
        }
    }
}

internal const val QUIET_RETRY_MS = 60_000L
