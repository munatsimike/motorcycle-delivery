package com.riders.rider.feature.home

import android.content.Context
import android.os.SystemClock
import com.riders.rider.core.session.SessionStore
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.riders.rider.core.design.RiderNetwork
import com.riders.rider.core.network.ApiError
import com.riders.rider.core.refresh.clearListedRefresh
import com.riders.rider.core.refresh.homePageLoading
import com.riders.rider.core.refresh.homePullIndicator
import com.riders.rider.core.network.ApiResult
import com.riders.rider.core.network.WalletSummaryResponse
import com.riders.rider.core.network.text
import com.riders.rider.feature.availability.data.AvailabilityRepository
import com.riders.rider.feature.availability.RiderLocationHub
import com.riders.rider.feature.availability.data.currentLocationRequired
import com.riders.rider.feature.delivery.data.ActiveDeliveryStore
import com.riders.rider.feature.delivery.data.AssignmentRepository
import com.riders.rider.feature.delivery.domain.HISTORY_CUSTOMER_CANCELLATION
import com.riders.rider.feature.delivery.domain.invalidatesHistory
import com.riders.rider.feature.delivery.domain.ASSIGNMENT_RECOVERY_ATTEMPTS
import com.riders.rider.feature.delivery.domain.ASSIGNMENT_RECOVERY_DELAY_MS
import com.riders.rider.feature.delivery.domain.ASSIGNMENT_RECOVERY_MESSAGE
import com.riders.rider.feature.delivery.domain.AssignmentCertainty
import com.riders.rider.feature.delivery.domain.CommittedParcel
import com.riders.rider.feature.delivery.domain.assignmentFailureIsUncertain
import com.riders.rider.feature.delivery.domain.automaticAssignmentRetry
import com.riders.rider.feature.delivery.domain.hasCommittedV2
import com.riders.rider.feature.delivery.domain.recoverAssignments
import com.riders.rider.feature.delivery.domain.retryWhenConnectivityReturns
import com.riders.rider.feature.delivery.domain.ActiveDelivery
import com.riders.rider.feature.delivery.domain.DeliveryRecoveryCoordinator
import com.riders.rider.feature.bids.domain.OFFERS_NOT_AVAILABLE
import com.riders.rider.feature.offers.domain.shouldLoadHomeDocuments
import com.riders.rider.feature.offers.notification.PendingOffer
import com.riders.rider.feature.onboarding.data.OnboardingRepository
import com.riders.rider.feature.onboarding.data.VerificationRepository
import com.riders.rider.feature.onboarding.domain.RiderOnboarding
import com.riders.rider.feature.onboarding.domain.RiderReadiness
import com.riders.rider.feature.onboarding.domain.applicationAwaitingReview
import com.riders.rider.feature.onboarding.domain.riderReadiness
import com.riders.rider.feature.profile.domain.riderAccountId
import com.riders.rider.feature.wallet.data.WalletRepository
import com.riders.rider.feature.wallet.domain.dashboardWallet
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

data class HomeUi(
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val changingAvailability: Boolean = false,
    val pendingOnline: Boolean? = null,
    val onboarding: RiderOnboarding? = null,
    val readiness: RiderReadiness? = null,
    val active: ActiveDelivery? = null,
    val shift: HomeShift = homeShift(null, false, null),
    val error: String? = null,
    val connectionFailure: Boolean = false,
    val backendFailure: Boolean = false,
    val networkRecoveryOutstanding: Boolean = false,
    val fullName: String = "",
    val accountId: String = "",
    val walletBalance: String? = null,
    val walletCurrency: String? = null,
    val walletInsufficient: Boolean = false,
    val usdDebtBalance: String? = null,
    val walletRestricted: Boolean = false,
    val activeDeliveryTotal: Int? = null,
    val flexibleCount: Int? = null,
    val expressCount: Int? = null,
    val committedV2: Boolean = false,
    val assignmentsUnknown: Boolean = false,
    val assignmentRefreshPending: Boolean = false,
    val applicationSubmitted: Boolean = false,
)

@HiltViewModel
class HomeViewModel @Inject constructor(
    @param:ApplicationContext private val context: Context,
    private val onboarding: OnboardingRepository,
    private val availability: AvailabilityRepository,
    private val deliveries: ActiveDeliveryStore,
    private val assignments: AssignmentRepository,
    private val identity: VerificationRepository,
    private val wallets: WalletRepository,
    private val pendingOffers: PendingOffer,
    private val sessions: SessionStore,
    locationHub: RiderLocationHub,
) : ViewModel() {
    private val state = MutableStateFlow(HomeUi(accountId = riderAccountId(sessions.read()?.accessToken)))
    val ui: StateFlow<HomeUi> = state.asStateFlow()
    private val dashboardBusy = MutableStateFlow(false)
    private var refreshTicket = 0
    private var eventRefreshQueued = false
    private var onlineAfterLocationGrant: Job? = null
    private var pendingOffline: Job? = null
    private val receivingRecovery = ReceivingRecovery(
        scope = viewModelScope,
        sessions = sessions,
        offlineOwner = availability.offlineOwner,
        fixes = locationHub.fixes,
        attempt = ::recoverReceiving,
        onLocationFailure = {
            if (state.value.error == null) state.value = state.value.copy(error = currentLocationRequired.message)
        },
        onUpdated = ::refreshForDeliveryEvent,
    )

    private fun refreshForDeliveryEvent() {
        if (dashboardBusy.value) eventRefreshQueued = true else refresh()
    }

    private fun drainEventRefresh() {
        if (eventRefreshQueued) { eventRefreshQueued = false; refresh() }
    }

    init {
        viewModelScope.launch {
            wallets.updates.collect { wallet ->
                applyWallet(wallet)
            }
        }
        viewModelScope.launch {
            pendingOffers.acceptedArrivals.collect {
                refreshForDeliveryEvent()
                wallets.summary()
            }
        }
    }
    init {
        viewModelScope.launch {
            pendingOffers.customerCancelledArrivals.collect {
                if (invalidatesHistory(HISTORY_CUSTOMER_CANCELLATION)) assignments.invalidateCompleted()
                refreshForDeliveryEvent()
                wallets.summary()
            }
        }
    }
    private var recoveryAttempts = 0
    private var homeVisits = 0
    private var lastWalletUpdateAt: Long? = null

    init {
        viewModelScope.launch {
            RiderNetwork.connectivityRestored.collect {
                availability.noteConnectivityRestored()
                if (retryWhenConnectivityReturns(state.value.assignmentRefreshPending, networkAvailable = true)) {
                    recoveryAttempts = 0
                    refresh()
                }
            }
        }
        RiderNetwork.ensureInstalled(context)
    }

    fun refresh() {
        startRefresh(fromUser = false)
    }

    fun pullRefresh() {
        startRefresh(fromUser = true)
    }

    fun onHomeShown() {
        val visitsSoFar = homeVisits
        homeVisits += 1
        if (shouldRefreshWalletOnHomeVisit(visitsSoFar) &&
            lastWalletUpdateAt?.let { SystemClock.elapsedRealtime() - it in 0L..30_000L } != true) {
            refreshWallet()
        }
    }

    private fun refreshWallet() {
        viewModelScope.launch { wallets.summary() }
    }

    private fun startRefresh(fromUser: Boolean) {
        if (dashboardBusy.value) {
            if (fromUser && homePullIndicator(true, state.value.readiness != null, state.value.error != null)) {
                state.value = state.value.copy(refreshing = true)
            }
            return
        }
        dashboardBusy.value = true
        val ticket = ++refreshTicket
        val current = state.value
        val showIndicator = homePullIndicator(
            fromUser = fromUser,
            contentVisible = current.readiness != null,
            errorVisible = current.error != null,
        )
        state.value = current.copy(refreshing = showIndicator)
        val wallet = fromUser || current.walletBalance == null
        val profile = fromUser || current.fullName.isBlank()
        viewModelScope.launch {
            try {
                load(
                    confirmedAvailability = null,
                    notice = null,
                    confirmedReceiving = null,
                    includeWallet = wallet,
                    includeProfile = profile,
                    refreshTicket = ticket,
                    shareInFlight = !fromUser,
                )
            } finally {
                if (ticket == refreshTicket) {
                    val cleared = clearListedRefresh(ticket, refreshTicket, state.value.loading, state.value.refreshing)
                    state.value = state.value.copy(loading = cleared.loading, refreshing = cleared.refreshing)
                    dashboardBusy.value = false
                    scheduleAssignmentRecovery()
                    drainEventRefresh()
                }
            }
        }
    }

    fun goOnline() {
        if (onlineAfterLocationGrant?.isActive == true) return
        changeAvailability(online = true)
    }

    fun goOnlineAfterLocationGrant() {
        if (onlineAfterLocationGrant?.isActive == true || state.value.changingAvailability) return
        val identity = sessions.snapshot().identity
        onlineAfterLocationGrant = viewModelScope.launch {
            // The permission result can arrive while Home is refreshing its eligibility data.
            dashboardBusy.first { !it }
            val current = state.value
            if (sessions.isCurrent(identity) && !current.loading &&
                current.onboarding?.availability == "OFFLINE" &&
                current.shift.showGoOnline && current.readiness?.canGoOnline == true
            ) {
                changeAvailability(online = true)
            }
        }
    }

    fun goOffline() {
        onlineAfterLocationGrant?.cancel()
        receivingRecovery.cancel()
        availability.requestOffline()
        if (pendingOffline?.isActive == true) return
        val owner = sessions.identity.value
        pendingOffline = viewModelScope.launch {
            while (true) {
                when (nextOfflineStep(
                    sessionCurrent = sessions.isCurrent(owner),
                    offlineWanted = availability.offlineOwner.value == owner,
                    dashboardBusy = dashboardBusy.value,
                    changingAvailability = state.value.changingAvailability,
                )) {
                    OfflineStep.Abandon -> return@launch
                    OfflineStep.Wait -> {
                        if (dashboardBusy.value) dashboardBusy.first { !it }
                        if (state.value.changingAvailability) state.first { !it.changingAvailability }
                    }
                    OfflineStep.Send -> if (changeAvailability(online = false)) return@launch
                }
            }
        }
    }

    private fun changeAvailability(online: Boolean): Boolean {
        val started = beginAvailabilityChange(
            AvailabilityChange(
                availability = state.value.onboarding?.availability,
                changing = dashboardBusy.value || state.value.changingAvailability,
            ),
        ) ?: return false
        receivingRecovery.cancel()
        dashboardBusy.value = true
        ++refreshTicket
        val owner = sessions.identity.value
        state.value = state.value.copy(
            changingAvailability = started.changing,
            pendingOnline = online,
            error = null,
        )
        viewModelScope.launch {
            try {
                val result = if (online) availability.online() else availability.offline()
                if (!sessions.isCurrent(owner)) return@launch
                if (result == null) {
                    state.value = state.value.copy(changingAvailability = false, pendingOnline = null)
                    return@launch
                }
                when (result) {
                    is ApiResult.Ok -> {
                        val confirmed = confirmAvailability(
                            AvailabilityChange(started.availability, changing = true),
                            result.value.availability,
                            result.value.message,
                        )
                        load(
                            confirmed.availability,
                            confirmed.error,
                            confirmedReceiving = null,
                            includeWallet = false,
                            includeProfile = state.value.fullName.isBlank(),
                        )
                    }
                    is ApiResult.Err -> {
                        val failed = failAvailability(
                            AvailabilityChange(started.availability, changing = true),
                            result.error.text(),
                        )
                        if (!online) {
                            load(
                                confirmedAvailability = null,
                                notice = failed.error,
                                confirmedReceiving = null,
                                includeWallet = false,
                                includeProfile = state.value.fullName.isBlank(),
                            )
                        } else {
                            state.value = state.value.copy(
                                changingAvailability = failed.changing,
                                pendingOnline = null,
                                error = failed.error,
                            )
                        }
                    }
                }
            } finally {
                dashboardBusy.value = false
                scheduleAssignmentRecovery()
                drainEventRefresh()
            }
        }
        return true
    }

    private suspend fun load(
        confirmedAvailability: String?,
        notice: String?,
        confirmedReceiving: Boolean?,
        includeWallet: Boolean = true,
        includeProfile: Boolean = true,
        refreshTicket: Int? = null,
        shareInFlight: Boolean = false,
    ) {
        if (refreshTicket != null && refreshTicket != this.refreshTicket) {
            return
        }
        val stored = deliveries.read()
        val previous = state.value
        state.value = previous.copy(
            loading = homePageLoading(previous.readiness != null),
            changingAvailability = confirmedAvailability != null || previous.changingAvailability,
            error = null,
            active = stored,
            shift = homeShift(
                confirmedAvailability ?: previous.onboarding?.availability,
                previous.readiness?.canAcceptDeliveries == true,
                stored,
                recovering = true,
                marketplace = previous.onboarding?.receiving != null,
            ),
        )
        val snapshot = sessions.snapshot()
        val snapshotSession = snapshot.session
        val snapshotStarted = SystemClock.elapsedRealtime()
        val (onboard, profileName) = coroutineScope {
            val onboardCall = async { onboarding.loadCurrent(shareInFlight = shareInFlight) }
            val profileCall = async {
                if (!includeProfile && previous.fullName.isNotBlank()) {
                    previous.fullName
                } else {
                    (identity.profile(shareInFlight = shareInFlight) as? ApiResult.Ok)?.value?.fullName?.trim()?.takeIf { it.isNotEmpty() }
                }
            }
            onboardCall.await() to profileCall.await()
        }
        val approval = (onboard as? ApiResult.Ok)?.value?.approvalStatus ?: previous.onboarding?.approvalStatus
        val includeDocuments = shouldLoadHomeDocuments(approval, identity.documentsConfirmedFor(approval))
        val (wallet, stamped, submitted) = coroutineScope {
            val walletCall = if (includeWallet) async { wallets.summary() } else null
            val assignmentsCall = async { assignments.refreshStamped() }
            val licenceCall = if (includeDocuments) async { identity.licence() } else null
            val motorcyclesCall = if (includeDocuments) async { identity.motorcycles() } else null
            val walletResult = walletCall?.await()
            val assignmentResult = assignmentsCall.await()
            val licenceResult = licenceCall?.await()
            val motorcycleResult = motorcyclesCall?.await()
            val applicationSubmitted = if (approval == "APPROVED") {
                if (licenceResult is ApiResult.Ok && motorcycleResult is ApiResult.Ok) {
                    identity.confirmApprovedDocuments()
                }
                false
            } else if (licenceResult is ApiResult.Ok && motorcycleResult is ApiResult.Ok) {
                applicationAwaitingReview(
                    approvalStatus = approval ?: "PENDING",
                    hasLicenceImage = licenceResult.value != null,
                    licenceReviewStatus = licenceResult.value?.reviewStatus,
                    motorcycleStatuses = motorcycleResult.value.map { it.verificationStatus },
                )
            } else {
                previous.applicationSubmitted
            }
            val loadedWallet = (walletResult as? ApiResult.Ok)?.value
            HomeLoad(loadedWallet, assignmentResult, applicationSubmitted)
        }
        if (wallet != null) lastWalletUpdateAt = SystemClock.elapsedRealtime()
        val listed = stamped.result
        val recovery = DeliveryRecoveryCoordinator(
            read = deliveries::read,
            write = deliveries::write,
            clear = deliveries::clear,
            lookup = assignments::lookup,
        ).reconcile()
        val active = recovery.visible
        if (!sessions.isCurrent(snapshot.identity)) return
        val rawOnboard = (onboard as? ApiResult.Ok)?.value
        val loaded = if (rawOnboard != null &&
            receivingAlignment(rawOnboard.availability, rawOnboard.receiving) == ReceivingAlignment.Disable
        ) {
            when (val result = availability.offline()) {
                is ApiResult.Ok -> rawOnboard.copy(availability = result.value.availability, receiving = false)
                is ApiResult.Err, null -> rawOnboard
            }
        } else rawOnboard
        if (loaded != null) {
            assignments.rememberMarketplace(loaded.receiving != null)
        }
        val current = previous.onboarding
        val shown = when {
            loaded != null && confirmedAvailability != null && loaded.availability != "BUSY" ->
                loaded.copy(availability = confirmedAvailability)
            loaded != null -> loaded
            current != null && confirmedReceiving != null -> current.copy(
                availability = confirmedAvailability ?: current.availability,
                receiving = confirmedReceiving,
            )
            current != null && confirmedAvailability != null -> current.copy(availability = confirmedAvailability)
            else -> current
        }
        val readiness = shown?.let { riderReadiness(it) }
        val marketplace = shown?.receiving != null
        val failureUncertain = listed is ApiResult.Err && assignmentFailureIsUncertain(listed.error)
        val assignmentState = recoverAssignments(
            fetchSucceeded = listed is ApiResult.Ok,
            fetched = (listed as? ApiResult.Ok)?.value.orEmpty(),
            confirmed = assignments.current(),
            confirmedThisProcess = assignments.hasConfirmedAssignments(),
            failureUncertain = failureUncertain,
        )
        val committedV2 = assignmentState.certainty == AssignmentCertainty.Confirmed &&
            hasCommittedV2(assignmentState.parcels.map { parcel -> parcel.serviceClass })
        val assignmentsUnknown = assignmentState.certainty == AssignmentCertainty.Unknown
        val counts = workloadFor(!assignmentsUnknown && (marketplace || committedV2), listed, previous)
        if (refreshTicket != null && refreshTicket != this.refreshTicket) {
            return
        }
        if (confirmedAvailability == null && confirmedReceiving == null && rawOnboard != null &&
            receivingAlignment(rawOnboard.availability, rawOnboard.receiving) == ReceivingAlignment.None) {
            availability.applyDashboardSharing(rawOnboard, stamped, snapshotSession, snapshotStarted)
        } else {
            availability.applySharing()
        }
        if (!sessions.isCurrent(snapshot.identity)) return
        val target = loaded?.let {
            recoveryTarget(snapshot.identity, it, (listed as? ApiResult.Ok)?.value)
        }
        val onboardFailure = (onboard as? ApiResult.Err)?.error
        val offline = recovery.offline || (
            onboardFailure != null
                && onboardFailure.isRecoverable()
                && dashboardFailure(onboardFailure) != DashboardFailure.MarketplaceDisabled
            )
        val assignmentError = if ((marketplace || committedV2) && listed is ApiResult.Err && !assignmentsUnknown) listed.error else null
        val shift = homeShift(
            shown?.availability,
            readiness?.canAcceptDeliveries == true,
            active,
            recovering = false,
            recoveryFailed = offline,
            marketplace = marketplace,
        )
        val signals = homeNetworkSignals(
            notice = notice,
            onboard = onboardFailure,
            assignments = (listed as? ApiResult.Err)?.error,
            assignmentsUnknown = assignmentsUnknown,
            assignmentError = assignmentError,
            recoveryOffline = recovery.offline,
            recoveryMessage = shift.recoveryMessage,
        )
        state.value = HomeUi(
            loading = false,
            refreshing = false,
            changingAvailability = false,
            onboarding = shown,
            readiness = readiness ?: previous.readiness,
            active = active,
            shift = shift,
            error = when {
                !notice.isNullOrBlank() -> notice
                onboard is ApiResult.Err && dashboardFailure(onboard.error) == DashboardFailure.Authentication -> onboard.error.text()
                listed is ApiResult.Err && dashboardFailure(listed.error) == DashboardFailure.Authentication -> listed.error.text()
                onboard is ApiResult.Err && dashboardFailure(onboard.error) == DashboardFailure.MarketplaceDisabled -> OFFERS_NOT_AVAILABLE
                assignmentError != null && dashboardFailure(assignmentError) == DashboardFailure.MarketplaceDisabled -> OFFERS_NOT_AVAILABLE
                onboard is ApiResult.Err && !onboard.error.isRecoverable() -> onboard.error.text()
                assignmentsUnknown -> ASSIGNMENT_RECOVERY_MESSAGE
                recovery.offline && shift.recoveryMessage == null -> "Your current delivery could not be loaded. Check your connection and try again."
                onboard is ApiResult.Err && shift.recoveryMessage == null -> onboard.error.text()
                assignmentError != null && shift.recoveryMessage == null -> assignmentError.text()
                else -> null
            },
            connectionFailure = signals.connectionFailure,
            backendFailure = signals.backendFailure,
            networkRecoveryOutstanding = networkRecoveryOutstanding(
                refreshPending = listed is ApiResult.Err && failureUncertain,
                completedAttempts = recoveryAttempts,
                maxAttempts = ASSIGNMENT_RECOVERY_ATTEMPTS,
            ),
            fullName = profileName ?: previous.fullName,
            accountId = riderAccountId(sessions.read()?.accessToken).ifBlank { previous.accountId },
            walletBalance = if (wallet == null) state.value.walletBalance else dashboardWallet(wallet.activeWallet, wallet.balance, wallet.zig?.balance).balance,
            walletCurrency = if (wallet == null) state.value.walletCurrency else dashboardWallet(wallet.activeWallet, wallet.balance, wallet.zig?.balance).currency,
            walletInsufficient = if (wallet == null) state.value.walletInsufficient else dashboardWallet(wallet.activeWallet, wallet.balance, wallet.zig?.balance).insufficient,
            usdDebtBalance = if (wallet == null) state.value.usdDebtBalance else dashboardWallet(wallet.activeWallet, wallet.balance, wallet.zig?.balance).let { shown ->
                if (shown.showUsdDebt) shown.usdBalance else null
            },
            walletRestricted = wallet?.newDeliveriesRestricted ?: state.value.walletRestricted,
            activeDeliveryTotal = when {
                assignmentsUnknown -> null
                listed is ApiResult.Ok -> dashboardActiveCount(listed.value)
                else -> previous.activeDeliveryTotal
            },
            flexibleCount = counts?.flexible,
            expressCount = counts?.express,
            committedV2 = committedV2,
            assignmentsUnknown = assignmentsUnknown,
            assignmentRefreshPending = listed is ApiResult.Err && failureUncertain,
            applicationSubmitted = submitted,
        )
        receivingRecovery.reconcile(target)
    }

    fun retryLocationSharing() {
        viewModelScope.launch { availability.retryLocationSharing() }
    }

    private suspend fun recoverReceiving(target: ReceivingTarget): RecoveryResult {
        dashboardBusy.first { !it }
        var changed = false
        val result = availability.onlineIfCurrent(target.owner) {
            // GPS may take 15 seconds. Read both authoritative values after the wait.
            dashboardBusy.first { !it }
            val fresh = (onboarding.loadCurrent() as? ApiResult.Ok)?.value ?: return@onlineIfCurrent false
            if (!sessions.isCurrent(target.owner)) return@onlineIfCurrent false
            val listed = assignments.refreshStamped()
            val active = (listed.result as? ApiResult.Ok)?.value ?: return@onlineIfCurrent false
            changed = recoveryTarget(target.owner, fresh, active) != target
            !changed && assignments.isCurrent(listed)
        }
        return when {
            changed || result is ApiResult.Ok -> RecoveryResult.Updated
            result is ApiResult.Err && result.error === currentLocationRequired -> RecoveryResult.MissingLocation
            else -> RecoveryResult.Stop
        }
    }

    private fun applyWallet(wallet: WalletSummaryResponse) {
        lastWalletUpdateAt = SystemClock.elapsedRealtime()
        val shown = dashboardWallet(wallet.activeWallet, wallet.balance, wallet.zig?.balance)
        state.value = state.value.copy(
            walletBalance = shown.balance,
            walletCurrency = shown.currency,
            walletInsufficient = shown.insufficient,
            usdDebtBalance = if (shown.showUsdDebt) shown.usdBalance else null,
            walletRestricted = wallet.newDeliveriesRestricted,
        )
    }

    private fun scheduleAssignmentRecovery() {
        val pending = state.value.assignmentRefreshPending
        if (!pending) {
            recoveryAttempts = 0
            return
        }
        if (!automaticAssignmentRetry(recoveryAttempts)) {
            return
        }
        recoveryAttempts += 1
        viewModelScope.launch {
            delay(ASSIGNMENT_RECOVERY_DELAY_MS)
            refresh()
        }
    }
}

private data class HomeLoad<TWallet, TListed>(
    val wallet: TWallet,
    val listed: TListed,
    val submitted: Boolean,
)

private fun workloadFor(
    showWorkload: Boolean,
    listed: ApiResult<List<CommittedParcel>>,
    previous: HomeUi,
): WorkloadCounts? {
    if (!showWorkload) {
        return null
    }
    if (listed is ApiResult.Ok) {
        return workloadCounts(listed.value.map { assignment -> assignment.serviceClass })
    }
    val flexible = previous.flexibleCount ?: return null
    return WorkloadCounts(flexible, previous.expressCount ?: 0)
}

private fun ApiError.isRecoverable(): Boolean = dashboardFailureIsRecoverable(this)
