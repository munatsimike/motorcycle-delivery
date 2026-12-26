package com.riders.rider.feature.wallet.presentation

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneOffset
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.riders.rider.R
import com.riders.rider.core.design.RidersChangingText
import com.riders.rider.core.design.RidersColors
import com.riders.rider.core.design.RidersCenteredContent
import com.riders.rider.core.design.RidersEmptyState
import com.riders.rider.core.design.RidersFailureNotice
import com.riders.rider.core.design.RidersTransientNotice
import com.riders.rider.core.design.RidersLoadingState
import com.riders.rider.core.design.RidersChoiceSheet
import com.riders.rider.core.design.RidersFilterMenu
import com.riders.rider.core.design.RidersMintBackdrop
import com.riders.rider.core.design.RidersSheetOption
import com.riders.rider.core.design.RidersPullRefresh
import com.riders.rider.core.design.RidersRadius
import com.riders.rider.core.design.RidersSpacing
import com.riders.rider.core.design.RidersType
import com.riders.rider.feature.wallet.domain.EcocashAttemptView
import com.riders.rider.feature.wallet.domain.EARNINGS_PERIODS
import com.riders.rider.feature.wallet.domain.RiderEarningsView
import com.riders.rider.feature.wallet.domain.WalletTransactionFilter
import com.riders.rider.feature.wallet.domain.RiderEarningsPoint
import com.riders.rider.feature.wallet.domain.earningsChartPoints
import com.riders.rider.feature.wallet.domain.earningsGraphVisible
import com.riders.rider.feature.wallet.domain.earningsShowsEmptyState
import com.riders.rider.feature.wallet.domain.earningsPeriodIcon
import com.riders.rider.feature.wallet.domain.earningsPeriodLabel
import com.riders.rider.feature.wallet.domain.earningsSelectorLabel
import com.riders.rider.feature.wallet.domain.showsPromotionalCredits
import com.riders.rider.feature.wallet.domain.walletEntryMatches
import com.riders.rider.feature.wallet.domain.WalletEntry
import com.riders.rider.feature.wallet.domain.WalletSummary
import com.riders.rider.feature.wallet.domain.ecocashAttemptTitle
import com.riders.rider.feature.wallet.domain.manualAttemptCheck
import com.riders.rider.feature.wallet.domain.displayedWalletCredit
import com.riders.rider.feature.wallet.domain.showsBorrowingLimit
import com.riders.rider.feature.wallet.domain.walletBalanceIsNegative
import com.riders.rider.feature.wallet.domain.statementAmount
import com.riders.rider.feature.wallet.domain.statementReference
import com.riders.rider.feature.wallet.domain.walletActivityLabel
import com.riders.rider.feature.wallet.domain.walletEntryLabel
import com.riders.rider.feature.wallet.domain.WALLET_TOP_UP_REQUIRED
import com.riders.rider.feature.wallet.domain.signedWalletLabel
import com.riders.rider.feature.wallet.domain.topUpsFollowCurrency
import com.riders.rider.feature.wallet.domain.walletMoneyLabel
import com.riders.rider.feature.wallet.domain.walletPaymentMethodLabel
import com.riders.rider.feature.wallet.domain.zigTopUpNotice


@Composable
fun WalletScreen(
    onBack: () -> Unit = {},
    showBack: Boolean = true,
    inShell: Boolean = false,
    model: WalletViewModel = hiltViewModel(),
) {
    val ui by model.ui.collectAsStateWithLifecycle()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                model.refresh()
            }
        }
        // Lifecycle observers are caught up to the current state on registration.
        // ON_RESUME handles initial entry and later returns without a second refresh.
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    var showTopUp by rememberSaveable { mutableStateOf(false) }
    var filterOpen by rememberSaveable { mutableStateOf(false) }
    var customStartOpen by rememberSaveable { mutableStateOf(false) }
    var customEndOpen by rememberSaveable { mutableStateOf(false) }
    var customStart by rememberSaveable { mutableStateOf<String?>(null) }
    val summaryForTopUp = if (ui.currency == "ZWG") ui.zig else ui.usd
    if (showTopUp && summaryForTopUp != null) {
        EcocashTopUpSheet(
            currency = summaryForTopUp.currency,
            usdBalance = ui.usd?.balance ?: "0.00",
            balanceLabel = signedWalletLabel(summaryForTopUp.currency, summaryForTopUp.balance),
            onDismiss = { showTopUp = false },
            onWalletChanged = { model.refresh() },
        )
    }
    RidersPullRefresh(
        refreshing = ui.refreshing,
        onRefresh = { model.refresh(fromUser = true) },
        modifier = Modifier
            .fillMaxSize()
            .background(RidersColors.canvas)
            .then(if (inShell) Modifier else Modifier.navigationBarsPadding()),
    ) {
    val board = ui.board
    BoxWithConstraints(Modifier.fillMaxSize()) {
    val historyMinHeight = (maxHeight - 280.dp).coerceAtLeast(360.dp)
    if (board.summary == null) {
        Box(Modifier.fillMaxSize()) {
            RidersMintBackdrop(Modifier.fillMaxSize())
            Column(
                Modifier
                    .fillMaxSize()
                    .then(if (inShell) Modifier else Modifier.statusBarsPadding())
                    .padding(horizontal = RidersSpacing.lg)
                    .padding(top = RidersSpacing.lg, bottom = 40.dp),
            ) {
                if (showBack) {
                    WalletTitle(onBack = onBack)
                }
                RidersCenteredContent(Modifier.fillMaxWidth().weight(1f)) {
                    when {
                        ui.loading -> RidersLoadingState("Loading your wallet")
                        board.error != null -> RidersFailureNotice(
                            message = board.error.orEmpty(),
                            title = "Wallet unavailable",
                            onRetry = { model.refresh() },
                        )
                    }
                }
            }
        }
    } else Column(
        Modifier
            .fillMaxSize()
            .background(RidersColors.background)
            .verticalScroll(rememberScrollState()),
    ) {
        val summary = board.summary
        Box(Modifier.fillMaxWidth().clipToBounds()) {
            RidersMintBackdrop(Modifier.matchParentSize())
            Column(
                Modifier
                    .fillMaxWidth()
                    .then(if (inShell) Modifier else Modifier.statusBarsPadding())
                    .padding(horizontal = RidersSpacing.lg)
                    .padding(top = RidersSpacing.lg, bottom = 40.dp),
                verticalArrangement = Arrangement.spacedBy(RidersSpacing.lg),
            ) {
                if (showBack) {
                    WalletTitle(onBack = onBack)
                }
                WalletPicker(selected = ui.currency, onSelect = model::selectCurrency)
                BalanceCard(
                    summary = summary,
                    onTopUp = { showTopUp = true },
                )
            }
        }
        val activityEmpty = board.entries.isEmpty()
        Column(
                Modifier
                    .fillMaxWidth()
                    .then(if (activityEmpty) Modifier.height(historyMinHeight) else Modifier.heightIn(min = historyMinHeight))
                    .pullUp(32.dp)
                    .clip(RoundedCornerShape(topStart = RidersRadius.xl, topEnd = RidersRadius.xl))
                    .background(RidersColors.background)
                    .padding(horizontal = RidersSpacing.lg)
                    .padding(top = RidersSpacing.md, bottom = RidersSpacing.xxl),
                verticalArrangement = Arrangement.spacedBy(RidersSpacing.lg),
            ) {
                if (board.error != null && ui.tab == WalletHistoryTab.TRANSACTIONS) {
                    RidersTransientNotice(message = board.error, passive = true)
                }
                if (ui.attemptError != null && ui.tab == WalletHistoryTab.TRANSACTIONS && ui.transactionFilter == WalletTransactionFilter.TopUps) {
                    RidersTransientNotice(message = ui.attemptError, passive = true)
                }
                HistoryHeading(
                    canSeeAll = ui.tab == WalletHistoryTab.TRANSACTIONS && (
                        board.nextCursor != null ||
                            (ui.transactionFilter == WalletTransactionFilter.TopUps && ui.attemptCursor != null)
                        ),
                    enabled = !ui.paging && !ui.refreshing,
                    onSeeAll = model::loadMore,
                )
                HistoryTabs(selected = ui.tab, onSelect = model::selectHistory)
                if (ui.tab == WalletHistoryTab.TRANSACTIONS) {
                    ActivityFilter(
                        ui = ui,
                        onOpen = { filterOpen = true },
                    )
                    TransactionHistory(ui = ui, onLoadMore = model::loadMore)
                    if (ui.transactionFilter == WalletTransactionFilter.TopUps) {
                        TopUpHistory(
                            ui = ui,
                            usdBalance = ui.usd?.balance ?: "0.00",
                            onLoadMore = model::loadMore,
                            onCheck = model::checkAttempt,
                        )
                    }
                } else {
                    EarningsPane(
                        ui = ui,
                        onRetry = { model.refresh() },
                        onOpenFilter = { filterOpen = true },
                        onSelectDay = { point -> model.selectEarningsDay(point.start) },
                        modifier = Modifier.pullUp(8.dp),
                    )
                }
            }
        }
    }
    }
    ActivityFilterSheet(
        visible = filterOpen,
        ui = ui,
        onTransactionFilter = {
            model.selectTransactionFilter(it)
            filterOpen = false
        },
        onEarningsPeriod = {
            filterOpen = false
            if (it == "custom") {
                customStart = null
                customStartOpen = true
            } else {
                model.selectEarningsPeriod(it)
            }
        },
        onDismiss = { filterOpen = false },
    )
    EarningsDatePicker(
        visible = customStartOpen,
        title = "Start date",
        onDismiss = { customStartOpen = false },
        onConfirm = { date ->
            customStart = date
            customStartOpen = false
            customEndOpen = true
        },
    )
    EarningsDatePicker(
        visible = customEndOpen,
        title = "End date",
        onDismiss = { customEndOpen = false },
        onConfirm = { date ->
            val start = customStart
            customEndOpen = false
            if (start != null) {
                model.selectCustomEarningsRange(start, date)
            }
        },
    )
}

private fun Modifier.pullUp(overlap: Dp): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    val shift = overlap.roundToPx()
    layout(placeable.width, (placeable.height - shift).coerceAtLeast(0)) {
        placeable.placeRelative(0, -shift)
    }
}

@Composable
private fun WalletTitle(onBack: () -> Unit) {
    Icon(
        painter = painterResource(R.drawable.ic_chevron_left),
        contentDescription = "Back",
        modifier = Modifier
            .size(28.dp)
            .clickable(role = Role.Button, onClick = onBack),
        tint = RidersColors.text,
    )
}

@Composable
private fun WalletPicker(selected: String, onSelect: (String) -> Unit) {
    SegmentedControl(
        options = listOf("USD" to "USD Wallet", "ZWG" to "ZiG Wallet"),
        selected = selected,
        onSelect = onSelect,
    )
}

@Composable
private fun <T> SegmentedControl(
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(RidersRadius.pill))
            .background(RidersColors.surface)
            .padding(RidersSpacing.xs),
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.xs),
    ) {
        options.forEach { (value, title) ->
            val active = selected == value
            Box(
                Modifier
                    .weight(1f)
                    .defaultMinSize(minHeight = 40.dp)
                    .clip(RoundedCornerShape(RidersRadius.pill))
                    .background(if (active) RidersColors.background else Color.Transparent)
                    .clickable(role = Role.Button) { onSelect(value) }
                    .semantics { this.selected = active }
                    .padding(horizontal = RidersSpacing.xs, vertical = RidersSpacing.sm),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    title,
                    style = RidersType.caption.copy(fontWeight = if (active) FontWeight.Bold else FontWeight.Medium),
                    color = if (active) RidersColors.primaryDark else RidersColors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun BalanceCard(summary: WalletSummary, onTopUp: () -> Unit) {
    val zig = summary.currency.equals("ZWG", ignoreCase = true)
    val shape = RoundedCornerShape(RidersRadius.xl)
    Column(
        Modifier
            .fillMaxWidth()
            .shadow(8.dp, shape, ambientColor = RidersColors.shadow, spotColor = RidersColors.shadow)
            .clip(shape)
            .background(RidersColors.background)
            .padding(horizontal = RidersSpacing.lg, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RidersSpacing.xs)) {
                Text(if (zig) "ZiG Wallet" else "USD Wallet", style = RidersType.caption, color = RidersColors.textSecondary)
                RidersChangingText(
                    value = signedWalletLabel(summary.currency, summary.balance),
                    style = RidersType.title.copy(fontSize = 24.sp, fontWeight = FontWeight.Bold, lineHeight = 38.sp),
                    color = if (walletBalanceIsNegative(summary.balance)) RidersColors.error else RidersColors.text,
                )
            }
            Box(
                modifier = Modifier
                    .height(40.dp)
                    .clip(RoundedCornerShape(RidersRadius.pill))
                    .background(RidersColors.primary)
                    .clickable(role = Role.Button, onClick = onTopUp)
                    .padding(horizontal = RidersSpacing.xxl),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    "Top up",
                    style = RidersType.bodyStrong,
                    color = RidersColors.textInverse,
                )
            }
        }
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
        ) {
            if (showsBorrowingLimit(summary.currency)) {
                BalanceOption(
                    icon = R.drawable.ic_hand_coin_outline,
                    label = "Credit",
                    value = displayedWalletCredit(summary),
                    modifier = Modifier.weight(1f),
                )
            }
            if (zig) {
                BalanceOption(
                    icon = R.drawable.ic_hand_coin_outline,
                    label = "Credit",
                    value = displayedWalletCredit(summary),
                    modifier = Modifier.weight(1f),
                )
            }
            BalanceOption(
                icon = R.drawable.ic_gauge_outline,
                label = "Commission",
                value = walletMoneyLabel(summary.currency, summary.reservedFees),
                modifier = Modifier.weight(1f),
            )
        }
        if (summary.newDeliveriesRestricted) {
            Text(WALLET_TOP_UP_REQUIRED, style = RidersType.body, color = RidersColors.error)
        }
    }
}

@Composable
private fun BalanceOption(
    icon: Int,
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier,
        horizontalAlignment = Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(RidersSpacing.xs),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
        ) {
            Icon(
                painter = painterResource(icon),
                contentDescription = null,
                modifier = Modifier.size(20.dp),
                tint = Color(0xFF65736D),
            )
            Text(label, style = RidersType.caption, color = RidersColors.textSecondary, maxLines = 1)
        }
        RidersChangingText(
            value = value,
            modifier = Modifier.padding(start = 28.dp),
            style = RidersType.bodyStrong,
            color = RidersColors.text,
            textAlign = TextAlign.Start,
            maxLines = 1,
        )
    }
}

@Composable
private fun ActivityFilter(
    ui: WalletUi,
    onOpen: () -> Unit,
) {
    val label = if (ui.tab == WalletHistoryTab.EARNINGS) {
        if (ui.earningsPeriod == "custom" && ui.earningsFrom != null && ui.earningsTo != null) {
            "${ui.earningsFrom} – ${ui.earningsTo}"
        } else {
            earningsPeriodLabel(ui.earningsPeriod)
        }
    } else {
        ui.transactionFilter.label
    }
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        RidersFilterMenu(
            label = label,
            contentDescription = if (ui.tab == WalletHistoryTab.EARNINGS) {
                "Filter earnings, $label"
            } else {
                "Filter transactions, $label"
            },
            onClick = onOpen,
        )
    }
}

@Composable
private fun ActivityFilterSheet(
    visible: Boolean,
    ui: WalletUi,
    onTransactionFilter: (WalletTransactionFilter) -> Unit,
    onEarningsPeriod: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    RidersChoiceSheet(visible = visible, title = "Filter", onDismiss = onDismiss) {
        if (ui.tab == WalletHistoryTab.EARNINGS) {
            EARNINGS_PERIODS.forEach { (period, label) ->
                RidersSheetOption(
                    label = label,
                    icon = earningsPeriodIcon(period),
                    selected = ui.earningsPeriod == period,
                    onClick = { onEarningsPeriod(period) },
                )
            }
        } else {
            WalletTransactionFilter.entries.forEach { filter ->
                RidersSheetOption(
                    label = filter.label,
                    icon = filter.icon,
                    selected = ui.transactionFilter == filter,
                    onClick = { onTransactionFilter(filter) },
                )
            }
        }
    }
}

@Composable
private fun EarningsPane(
    ui: WalletUi,
    onRetry: () -> Unit,
    onOpenFilter: () -> Unit,
    onSelectDay: (RiderEarningsPoint) -> Unit,
    modifier: Modifier = Modifier,
) {
    val chart = ui.earningsChart ?: ui.earnings
    Column(modifier, verticalArrangement = Arrangement.spacedBy(RidersSpacing.md)) {
        when {
            ui.earningsLoading && ui.earnings == null -> {
                EarningsDateSelector(ui = ui, onOpen = onOpenFilter)
                RidersLoadingState("Loading earnings")
            }
            ui.earningsError != null && ui.earnings == null -> {
                EarningsDateSelector(ui = ui, onOpen = onOpenFilter)
                RidersFailureNotice(
                    message = ui.earningsError,
                    title = "Earnings unavailable",
                    onRetry = onRetry,
                )
            }
            ui.earnings != null && earningsShowsEmptyState(
                summary = ui.earnings,
                chart = chart,
            ) -> {
                EarningsDateSelector(ui = ui, onOpen = onOpenFilter)
                RidersEmptyState(
                    title = "No earnings",
                    body = "Earnings for completed deliveries will appear here.",
                    image = R.drawable.wallet_empty,
                    imageSize = 48.dp,
                )
            }
            ui.earnings == null -> {
                EarningsDateSelector(ui = ui, onOpen = onOpenFilter)
                RidersLoadingState("Loading earnings")
            }
            else -> EarningsTotals(
                ui = ui,
                earnings = ui.earnings,
                chart = chart ?: ui.earnings,
                onOpenFilter = onOpenFilter,
                onSelectDay = onSelectDay,
            )
        }
        if (ui.earningsError != null && ui.earnings != null) {
            RidersTransientNotice(message = ui.earningsError, passive = true)
        }
    }
}

@Composable
private fun EarningsDateSelector(
    ui: WalletUi,
    onOpen: () -> Unit,
) {
    val label = earningsSelectorLabel(
        period = ui.earningsPeriod,
        from = ui.earningsFrom,
        to = ui.earningsTo,
        selectedDay = ui.selectedEarningsDay,
        chart = ui.earningsChart,
    )
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Start,
    ) {
        RidersFilterMenu(
            label = label,
            contentDescription = "Filter earnings, $label",
            onClick = onOpen,
        )
    }
}

@Composable
private fun EarningsTotals(
    ui: WalletUi,
    earnings: RiderEarningsView,
    chart: RiderEarningsView,
    onOpenFilter: () -> Unit,
    onSelectDay: (RiderEarningsPoint) -> Unit,
) {
    val feeAmount = earnings.platformFees
    val displayedFee = if (feeAmount.toBigDecimalOrNull()?.signum() == 1) "-$feeAmount" else feeAmount
    val points = earningsChartPoints(chart)
    val chartReady = earningsGraphVisible(chart)
    val scrollable = chart.period == "month" ||
        (chart.period == "custom" && points.size > 7)
    val periodLabel = earningsSelectorLabel(
        period = ui.earningsPeriod,
        from = ui.earningsFrom,
        to = ui.earningsTo,
        selectedDay = ui.selectedEarningsDay,
        chart = chart,
    )

    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .background(Color.White)
                .padding(vertical = RidersSpacing.sm),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            RidersFilterMenu(
                label = periodLabel,
                contentDescription = "Filter earnings, $periodLabel",
                onClick = onOpenFilter,
                modifier = Modifier
                    .weight(1f, fill = false)
                    .pullUp(RidersSpacing.xs),
            )
            Column(
                horizontalAlignment = Alignment.Start,
                verticalArrangement = Arrangement.spacedBy(RidersSpacing.xs),
            ) {
                Text(
                    "Net earnings",
                    style = RidersType.caption,
                    color = RidersColors.textSecondary,
                    textAlign = TextAlign.Start,
                )
                Text(
                    walletMoneyLabel(earnings.currency, earnings.net),
                    style = RidersType.title.copy(fontSize = 24.sp, lineHeight = 30.sp),
                    color = Color.Black,
                    textAlign = TextAlign.Start,
                )
            }
        }
        if (chartReady) {
            EarningsChart(
                points = points,
                scrollable = scrollable,
                grain = chart.grain,
                selectedDay = ui.selectedEarningsDay,
                onSelectDay = onSelectDay,
                modifier = Modifier.pullUp(12.dp),
            )
            Spacer(Modifier.height(RidersSpacing.lg))
        } else {
            Spacer(Modifier.height(RidersSpacing.md))
        }
        Column(verticalArrangement = Arrangement.spacedBy(RidersSpacing.md)) {
            EarningsRow("Deliveries", earnings.completedDeliveries.toString())
            EarningsRow("Gross earnings", walletMoneyLabel(earnings.currency, earnings.gross))
            EarningsRow("Platform fees", walletMoneyLabel(earnings.currency, displayedFee))
            if (showsPromotionalCredits(earnings.promotionalCredits)) {
                EarningsRow(
                    "Promotional credits",
                    walletMoneyLabel(earnings.currency, earnings.promotionalCredits),
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EarningsDatePicker(
    visible: Boolean,
    title: String,
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    if (!visible) return
    val picker = rememberDatePickerState()
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(
                onClick = {
                    val millis = picker.selectedDateMillis ?: return@TextButton
                    onConfirm(Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate().toString())
                },
            ) { Text("OK") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    ) {
        DatePicker(state = picker, title = { Text(title, modifier = Modifier.padding(RidersSpacing.lg)) })
    }
}

@Composable
private fun EarningsRow(label: String, value: String) {
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            label,
            modifier = Modifier.weight(1f),
            style = RidersType.body.copy(fontSize = 14.sp, lineHeight = 20.sp),
            color = RidersColors.textSecondary,
        )
        Text(
            value,
            style = RidersType.bodyStrong.copy(fontSize = 14.sp, lineHeight = 20.sp),
            color = RidersColors.text,
            textAlign = TextAlign.End,
        )
    }
}

@Composable
private fun HistoryHeading(canSeeAll: Boolean, enabled: Boolean, onSeeAll: () -> Unit) {
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text("Activity", style = RidersType.heading, color = RidersColors.text)
        if (canSeeAll) {
            Text(
                "See all",
                style = RidersType.captionStrong,
                color = RidersColors.primary,
                modifier = Modifier
                    .clip(RoundedCornerShape(RidersRadius.pill))
                    .background(RidersColors.primaryLight)
                    .clickable(enabled = enabled, role = Role.Button, onClick = onSeeAll)
                    .padding(horizontal = RidersSpacing.md, vertical = RidersSpacing.xs),
            )
        }
    }
}

@Composable
private fun HistoryTabs(selected: WalletHistoryTab, onSelect: (WalletHistoryTab) -> Unit) {
    SegmentedControl(
        options = listOf(WalletHistoryTab.EARNINGS to "Earnings", WalletHistoryTab.TRANSACTIONS to "Transactions"),
        selected = selected,
        onSelect = onSelect,
    )
}

@Composable
private fun TransactionHistory(ui: WalletUi, onLoadMore: () -> Unit) {
    val board = ui.board
    val entries = board.entries.filter { walletEntryMatches(it.type, ui.transactionFilter) }
    if (ui.paging && !ui.refreshing) RidersLoadingState("Loading transactions")
    if (entries.isEmpty() && !ui.paging && !ui.refreshing && ui.transactionFilter != WalletTransactionFilter.TopUps) {
        RidersEmptyState(
            title = "No wallet activity",
            body = "Platform fees and credits will appear here.",
            image = R.drawable.wallet_empty,
            imageSize = 48.dp,
        )
    } else if (entries.isNotEmpty()) {
        Column(Modifier.fillMaxWidth()) {
            entries.forEachIndexed { index, entry ->
                EntryRow(entry)
                if (index < entries.lastIndex) {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .padding(start = 34.dp)
                            .height(1.dp)
                            .background(RidersColors.border),
                    )
                }
            }
        }
    }
    if (board.nextCursor != null && !ui.paging && !ui.refreshing) {
        androidx.compose.material3.TextButton(onClick = onLoadMore) { Text("Load more") }
    }
}

@Composable
private fun TopUpHistory(
    ui: WalletUi,
    usdBalance: String,
    onLoadMore: () -> Unit,
    onCheck: (String) -> Unit,
) {
    if (!topUpsFollowCurrency(ui.currency)) {
        Text(zigTopUpNotice(usdBalance), style = RidersType.body, color = RidersColors.textSecondary)
        return
    }
    if (ui.paging && !ui.refreshing) RidersLoadingState("Loading top-ups")
    if (ui.attempts.isEmpty() && !ui.paging && !ui.refreshing && ui.attemptError == null) {
        RidersEmptyState(
            title = "No EcoCash top-ups",
            body = "Payment attempts will appear here. They are not part of the wallet balance.",
            image = R.drawable.wallet_empty,
            imageSize = 48.dp,
        )
    } else {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RidersSpacing.md)) {
            ui.attempts.forEach { attempt -> AttemptRow(attempt, checking = ui.checkingPaymentId == attempt.paymentId, onCheck = onCheck) }
        }
    }
    if (ui.attemptCursor != null && !ui.paging && !ui.refreshing) {
        androidx.compose.material3.TextButton(onClick = onLoadMore) { Text("Load more") }
    }
}

@Composable
private fun AttemptRow(attempt: EcocashAttemptView, checking: Boolean, onCheck: (String) -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = RidersSpacing.sm), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(ecocashAttemptTitle(attempt.state), style = RidersType.bodyStrong, color = RidersColors.text)
            Text(walletMoneyLabel(attempt.currency, attempt.amount), style = RidersType.bodyStrong, color = RidersColors.text)
        }
        Text(walletActivityLabel(attempt.createdAt), style = RidersType.caption, color = RidersColors.textSecondary)
        attempt.referenceCode?.let { Text(it, style = RidersType.caption, color = RidersColors.textSecondary) }
        if (manualAttemptCheck(attempt.state)) {
            Text(
                if (checking) "Checking status" else "Check status",
                style = RidersType.captionStrong,
                color = RidersColors.primary,
                modifier = Modifier.clickable(enabled = !checking, role = Role.Button) { onCheck(attempt.paymentId) },
            )
        }
    }
}

@Composable
private fun EntryRow(entry: WalletEntry) {
    val tone = entryTone(entry)
    val detail = historyDetail(entry)
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = RidersSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        Icon(
            painter = painterResource(tone.icon),
            contentDescription = null,
            modifier = Modifier.size(22.dp),
            tint = RidersColors.text,
        )
        val method = rowMethodLabel(entry)
        val reference = statementReference(entry.receipt, entry.reason)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(method ?: tone.title, style = RidersType.bodyStrong, color = RidersColors.text, maxLines = 1)
            Text(walletActivityLabel(entry.createdAt), style = RidersType.caption, color = RidersColors.textSecondary, maxLines = 1)
            if (reference != null && method != "EcoCash" && method != "Cash") {
                Text(reference, style = RidersType.caption, color = RidersColors.textSecondary, maxLines = 1)
            }
        }
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(statementAmount(entry.currency, entry.type, entry.amount), style = RidersType.bodyStrong, color = tone.amount, maxLines = 1)
            if (detail != null && detail != reference && method != "Cash") {
                Text(detail, style = RidersType.caption, color = RidersColors.textSecondary, maxLines = 1)
            }
        }
    }
}

private data class EntryTone(
    val title: String,
    val icon: Int,
    val amount: Color,
)

private fun rowMethodLabel(entry: WalletEntry): String? {
    walletPaymentMethodLabel(entry.method?.trim()?.uppercase())?.let { return it }
    val receipt = entry.receipt.orEmpty()
    return when {
        receipt.startsWith("EcoCash") -> "EcoCash"
        entry.type == "TOP_UP" && receipt.startsWith("Receipt") -> "Cash"
        else -> null
    }
}

private fun entryTone(entry: WalletEntry): EntryTone {
    when (rowMethodLabel(entry)) {
        "Cash" -> return EntryTone("Top-up", R.drawable.ic_cash, RidersColors.primary)
        "EcoCash" -> return EntryTone("Top-up", R.drawable.ic_cellphone, RidersColors.primary)
    }
    if (entry.type == "PLATFORM_FEE") {
        return EntryTone("Platform fee", R.drawable.ic_motorbike, RidersColors.error)
    }
    val credit = entryCredit(entry.amount)
    val welcome = entry.type == "WELCOME_BONUS" || entry.type == "PROMOTIONAL_CREDIT"
    return EntryTone(
        title = walletEntryLabel(entry.type),
        icon = if (welcome || credit) R.drawable.ic_gift else R.drawable.ic_receipt,
        amount = if (credit) RidersColors.primary else RidersColors.error,
    )
}

private fun historyDetail(entry: WalletEntry): String? {
    if (rowMethodLabel(entry) != null) {
        return null
    }
    val receipt = entry.receipt?.takeIf { it.isNotBlank() }
    if (receipt != null) {
        return receipt
    }
    return entry.reason?.takeIf { it.isNotBlank() }
}

private fun entryCredit(amount: String): Boolean = !walletBalanceIsNegative(amount)
