package com.riders.rider.feature.wallet.presentation

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.riders.rider.core.network.ApiResult
import com.riders.rider.core.network.WalletSummaryResponse
import com.riders.rider.core.network.text
import com.riders.rider.feature.wallet.data.WalletPage
import com.riders.rider.feature.wallet.data.WalletRepository
import com.riders.rider.feature.wallet.domain.EcocashAttemptView
import com.riders.rider.feature.wallet.domain.WalletBoard
import com.riders.rider.feature.wallet.domain.WalletRefresh
import com.riders.rider.feature.wallet.domain.RiderEarningsView
import com.riders.rider.feature.wallet.domain.WalletSummary
import com.riders.rider.feature.wallet.domain.WalletTransactionFilter
import com.riders.rider.feature.wallet.domain.earningsForCurrency
import com.riders.rider.feature.wallet.domain.earningsHarareToday
import com.riders.rider.feature.wallet.domain.earningsPointDate
import com.riders.rider.feature.wallet.domain.earningsUsesWeekChart
import com.riders.rider.feature.wallet.domain.walletAfterPage
import com.riders.rider.feature.wallet.domain.walletAfterRefresh
import com.riders.rider.core.refresh.listedRefresh
import com.riders.rider.feature.wallet.domain.manualAttemptCheck
import com.riders.rider.feature.wallet.domain.mergeAttempts
import com.riders.rider.feature.wallet.domain.shouldLoadWalletPage
import com.riders.rider.feature.wallet.domain.topUpsFollowCurrency
import com.riders.rider.feature.wallet.domain.visibleAttempts
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.Job

enum class WalletHistoryTab { TRANSACTIONS, EARNINGS }

data class WalletUi(
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val paging: Boolean = false,
    val currency: String = "USD",
    val usd: WalletSummary? = null,
    val zig: WalletSummary? = null,
    val board: WalletBoard = WalletBoard(),
    val tab: WalletHistoryTab = WalletHistoryTab.EARNINGS,
    val transactionFilter: WalletTransactionFilter = WalletTransactionFilter.All,
    val attempts: List<EcocashAttemptView> = emptyList(),
    val attemptCursor: String? = null,
    val attemptError: String? = null,
    val checkingPaymentId: String? = null,
    val earningsPeriod: String = "week",
    val earningsFrom: String? = null,
    val earningsTo: String? = null,
    val selectedEarningsDay: String? = null,
    val earningsChart: RiderEarningsView? = null,
    val earnings: RiderEarningsView? = null,
    val earningsLoading: Boolean = true,
    val earningsError: String? = null,
)

@HiltViewModel
class WalletViewModel @Inject constructor(
    private val wallets: WalletRepository,
) : ViewModel() {
    private val state = MutableStateFlow(WalletUi())
    val ui: StateFlow<WalletUi> = state.asStateFlow()
    private var request: Job? = null
    private var generation = 0L
    private var currencyChosen = false

    fun refresh(fromUser: Boolean = false) {
        val token = ++generation
        request?.cancel()
        request = viewModelScope.launch {
                val hasSummary = state.value.board.summary != null
                val chrome = listedRefresh(fromUser, blank = !hasSummary)
                state.update {
                    it.copy(
                        refreshing = chrome.refreshing,
                        loading = chrome.loading,
                        paging = if (chrome.refreshing || chrome.loading) false else it.paging,
                    )
                }
                try {
                    val summary = wallets.summary()
                    val serverWallet = (summary as? ApiResult.Ok)?.value?.activeWallet
                    val selected = if (!currencyChosen && (serverWallet == "USD" || serverWallet == "ZWG")) {
                        serverWallet
                    } else {
                        state.value.currency
                    }
                    val page = wallets.transactions(cursor = null, currency = selected)
                    val attempts = if (topUpsFollowCurrency(selected)) wallets.ecocashAttempts(cursor = null) else null
                    val loadedEarnings = loadEarnings(selected)
                    if (token != generation) return@launch
                    state.update { current ->
                        val refreshed = walletRefresh(summary, page, selected)
                        val attemptPage = attempts as? ApiResult.Ok
                        val nextAttempts = when {
                            attemptPage != null -> visibleAttempts(selected, attemptPage.value.attempts)
                            !topUpsFollowCurrency(selected) -> emptyList()
                            else -> current.attempts
                        }
                        if (current.currency != selected && currencyChosen) {
                            current.copy(usd = refreshed.usd ?: current.usd, zig = refreshed.zig ?: current.zig)
                        } else {
                            current.copy(
                                currency = selected,
                                usd = refreshed.usd ?: current.usd,
                                zig = refreshed.zig ?: current.zig,
                                board = walletAfterRefresh(current.board, refreshed.refresh),
                                attempts = nextAttempts,
                                attemptCursor = if (attemptPage != null) attemptPage.value.nextCursor else current.attemptCursor,
                                attemptError = if (attempts is ApiResult.Err) attempts.error.text() else null,
                                earningsChart = loadedEarnings.chart ?: current.earningsChart.takeIf { loadedEarnings.error != null && current.currency == selected },
                                earnings = loadedEarnings.summary ?: current.earnings.takeIf { loadedEarnings.error != null && current.currency == selected },
                                earningsError = loadedEarnings.error,
                                earningsLoading = false,
                            )
                        }
                    }
                } finally {
                    if (token == generation) {
                        state.update { it.copy(loading = false, refreshing = false, paging = false, earningsLoading = false) }
                    }
                }
        }
    }

    fun selectHistory(tab: WalletHistoryTab) {
        state.update { it.copy(tab = tab) }
    }

    fun selectTransactionFilter(filter: WalletTransactionFilter) {
        state.update { it.copy(transactionFilter = filter) }
    }

    fun selectEarningsPeriod(period: String) {
        if (period != "today" && period != "week" && period != "month" && period != "year" && period != "custom") return
        if (period == "custom") return
        if (
            period == state.value.earningsPeriod &&
            state.value.selectedEarningsDay == null &&
            state.value.earningsError == null
        ) return
        state.update {
            it.copy(
                earningsPeriod = period,
                earningsFrom = null,
                earningsTo = null,
                selectedEarningsDay = if (period == "today") earningsHarareToday() else null,
                earningsLoading = true,
                earningsError = null,
                earnings = null,
                earningsChart = null,
            )
        }
        refresh()
    }

    fun selectEarningsDay(start: String) {
        val day = earningsPointDate(start) ?: return
        val current = state.value
        if (current.selectedEarningsDay == day) {
            state.update {
                it.copy(
                    earningsPeriod = "week",
                    earningsFrom = null,
                    earningsTo = null,
                    selectedEarningsDay = null,
                    earningsLoading = true,
                    earningsError = null,
                    earnings = null,
                )
            }
            refresh()
            return
        }
        state.update {
            it.copy(
                selectedEarningsDay = day,
                earningsLoading = true,
                earningsError = null,
            )
        }
        refresh()
    }

    fun selectCustomEarningsRange(from: String, to: String) {
        if (from.isBlank() || to.isBlank()) return
        state.update {
            it.copy(
                earningsPeriod = "custom",
                earningsFrom = from,
                earningsTo = to,
                selectedEarningsDay = null,
                earningsLoading = true,
                earningsError = null,
                earnings = null,
                earningsChart = null,
            )
        }
        refresh()
    }

    fun checkAttempt(paymentId: String) {
        val attempt = state.value.attempts.firstOrNull { it.paymentId == paymentId } ?: return
        if (!manualAttemptCheck(attempt.state) || state.value.checkingPaymentId != null) return
        val token = ++generation
        state.update { it.copy(checkingPaymentId = paymentId) }
        viewModelScope.launch {
            try {
                wallets.lookupEcocash(paymentId)
                val page = wallets.ecocashAttempts(cursor = null)
                if (token != generation) return@launch
                if (page is ApiResult.Ok) {
                    val rows = visibleAttempts(state.value.currency, page.value.attempts)
                    state.update { it.copy(attempts = rows, attemptCursor = page.value.nextCursor, attemptError = null, checkingPaymentId = null) }
                    if (rows.any { it.paymentId == paymentId && it.state == "credited" }) {
                        refresh()
                    }
                } else if (page is ApiResult.Err) {
                    state.update { it.copy(attemptError = page.error.text()) }
                }
            } finally {
                if (token == generation) state.update { it.copy(checkingPaymentId = null) }
            }
        }
    }

    fun loadMore() {
        if (state.value.tab == WalletHistoryTab.EARNINGS) {
            return
        }
        if (state.value.transactionFilter == WalletTransactionFilter.TopUps && state.value.board.nextCursor == null) {
            loadMoreAttempts()
            return
        }
        if (!shouldLoadWalletPage(state.value.board.nextCursor, state.value.loading || state.value.refreshing || state.value.paging || request?.isActive == true)) {
            return
        }
        val cursor = state.value.board.nextCursor ?: return
        val currency = state.value.currency
        val token = ++generation
        state.update { it.copy(paging = true) }
        request = viewModelScope.launch {
                try {
                    val page = wallets.transactions(cursor, currency)
                    if (token != generation || state.value.currency != currency) return@launch
                    when (page) {
                        is ApiResult.Ok -> state.update { current ->
                            current.copy(
                                board = walletAfterPage(
                                    current.board,
                                    entries = page.value.entries,
                                    nextCursor = page.value.nextCursor?.takeUnless { it == cursor },
                                    error = null,
                                ),
                            )
                        }
                        is ApiResult.Err -> state.update { current ->
                            current.copy(
                                board = walletAfterPage(
                                    current.board,
                                    entries = null,
                                    nextCursor = null,
                                    error = page.error.text(),
                                ),
                            )
                        }
                    }
                } finally {
                    if (token == generation) state.update { it.copy(paging = false) }
                }
        }
    }

    private fun loadMoreAttempts() {
        if (!topUpsFollowCurrency(state.value.currency)) return
        if (!shouldLoadWalletPage(state.value.attemptCursor, state.value.loading || state.value.refreshing || state.value.paging || request?.isActive == true)) {
            return
        }
        val cursor = state.value.attemptCursor ?: return
        val token = ++generation
        state.update { it.copy(paging = true) }
        request = viewModelScope.launch {
            try {
                val page = wallets.ecocashAttempts(cursor)
                if (token != generation || !topUpsFollowCurrency(state.value.currency)) return@launch
                when (page) {
                    is ApiResult.Ok -> state.update { current ->
                        current.copy(
                            attempts = mergeAttempts(current.attempts, visibleAttempts(current.currency, page.value.attempts)),
                            attemptCursor = page.value.nextCursor?.takeUnless { it == cursor },
                            attemptError = null,
                        )
                    }
                    is ApiResult.Err -> state.update { it.copy(attemptError = page.error.text()) }
                }
            } finally {
                if (token == generation) state.update { it.copy(paging = false) }
            }
        }
    }

    private suspend fun loadEarnings(currency: String): LoadedEarnings {
        val current = state.value
        val chartPeriod = if (earningsUsesWeekChart(current.earningsPeriod)) "week" else current.earningsPeriod
        val chartFrom = current.earningsFrom.takeIf { chartPeriod == "custom" }
        val chartTo = current.earningsTo.takeIf { chartPeriod == "custom" }
        val chartResult = wallets.earnings(chartPeriod, currency, chartFrom, chartTo)
        val chartView = (chartResult as? ApiResult.Ok)?.value?.let { earningsForCurrency(it, currency) }
        val selectedDay = current.selectedEarningsDay
        val summaryResult = when {
            selectedDay != null -> wallets.earnings("custom", currency, selectedDay, selectedDay)
            current.earningsPeriod == "today" -> wallets.earnings("today", currency)
            chartPeriod == current.earningsPeriod -> chartResult
            else -> wallets.earnings(current.earningsPeriod, currency, current.earningsFrom, current.earningsTo)
        }
        val summaryView = (summaryResult as? ApiResult.Ok)?.value?.let { earningsForCurrency(it, currency) }
        val error = when {
            chartResult is ApiResult.Err -> chartResult.error.text()
            chartResult is ApiResult.Ok && chartView == null -> "Earnings are unavailable"
            summaryResult is ApiResult.Err -> summaryResult.error.text()
            summaryResult is ApiResult.Ok && summaryView == null -> "Earnings are unavailable"
            else -> null
        }
        return LoadedEarnings(chartView, summaryView, error)
    }

    fun selectCurrency(currency: String) {
        if (currency != "USD" && currency != "ZWG") return
        currencyChosen = true
        if (currency == state.value.currency) return
        state.update { current ->
            current.copy(
                currency = currency,
                board = current.board.copy(
                    summary = if (currency == "ZWG") current.zig else current.usd,
                    entries = emptyList(),
                    nextCursor = null,
                    error = null,
                ),
                paging = true,
                selectedEarningsDay = if (current.earningsPeriod == "today") earningsHarareToday() else null,
                earnings = null,
                earningsChart = null,
                earningsLoading = true,
                earningsError = null,
            )
        }
        refresh()
    }

}

private data class LoadedWallets(
    val refresh: WalletRefresh,
    val usd: WalletSummary?,
    val zig: WalletSummary?,
)

private data class LoadedEarnings(
    val chart: RiderEarningsView?,
    val summary: RiderEarningsView?,
    val error: String?,
)

private fun walletRefresh(
    summary: ApiResult<WalletSummaryResponse>,
    page: ApiResult<WalletPage>,
    selected: String,
): LoadedWallets {
    val response = (summary as? ApiResult.Ok)?.value
    val usd = response?.toSummary()
    val zig = response?.zig?.toSummary() ?: if (usd != null) emptyZig() else null
    val loaded = if (selected == "ZWG") zig else usd
    val history = page as? ApiResult.Ok
    val refresh = when {
        loaded != null && history != null -> WalletRefresh.Ready(
            summary = loaded,
            entries = history.value.entries,
            nextCursor = history.value.nextCursor,
        )
        loaded != null -> WalletRefresh.SummaryOnly(loaded, (page as ApiResult.Err).error.text())
        summary is ApiResult.Err -> WalletRefresh.Failed(summary.error.text())
        else -> WalletRefresh.Failed((page as ApiResult.Err).error.text())
    }
    return LoadedWallets(refresh, usd, zig)
}

private fun emptyZig(): WalletSummary = WalletSummary(
    balance = "0.00",
    borrowingLimit = "0.00",
    borrowingLimitSource = "NONE",
    reservedFees = "0.00",
    availableCapacity = "0.00",
    currency = "ZWG",
    promotionalBalance = "0.00",
    availablePromotionalCredit = "0.00",
)

private fun com.riders.rider.core.network.ZigWalletResponse.toSummary(): WalletSummary = WalletSummary(
    balance = balance,
    borrowingLimit = "0.00",
    borrowingLimitSource = "NONE",
    reservedFees = reservedFees,
    availableCapacity = availableCapacity,
    currency = "ZWG",
    promotionalBalance = promotionalBalance,
    availablePromotionalCredit = availablePromotionalCredit,
)

private fun WalletSummaryResponse.toSummary(): WalletSummary = WalletSummary(
    balance = balance,
    borrowingLimit = borrowingLimit,
    borrowingLimitSource = borrowingLimitSource,
    reservedFees = reservedFees,
    availableCapacity = availableCapacity,
    currency = currency,
    promotionalBalance = promotionalBalance,
    availablePromotionalCredit = availablePromotionalCredit,
    newDeliveriesRestricted = newDeliveriesRestricted,
)
