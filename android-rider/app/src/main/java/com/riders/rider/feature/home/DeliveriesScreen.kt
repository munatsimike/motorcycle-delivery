package com.riders.rider.feature.home

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.zIndex
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.riders.rider.R
import com.riders.rider.core.design.RidersBottomSheet
import com.riders.rider.core.design.RidersColors
import com.riders.rider.core.design.RidersRadius
import com.riders.rider.core.design.RidersSpacing
import com.riders.rider.core.design.RidersType
import com.riders.rider.feature.delivery.domain.DeliveryListSort
import com.riders.rider.feature.delivery.domain.HistoryStatus
import com.riders.rider.feature.delivery.presentation.AssignmentListPane
import com.riders.rider.feature.delivery.presentation.CompletedDeliveriesPane
import com.riders.rider.feature.delivery.presentation.CompletedDeliveriesViewModel
import com.riders.rider.feature.bids.presentation.BidBoardScreen
import com.riders.rider.core.network.OfferResponse
import com.riders.rider.feature.offers.presentation.OffersScreen
import com.riders.rider.feature.offers.presentation.OfferViewModel
import com.riders.rider.navigation.DeliveryBoardTab
import com.riders.rider.navigation.defaultDeliveryBoardTab
import com.riders.rider.navigation.deliveryBoardTabLabel
import com.riders.rider.navigation.deliveryBoardTabs

private enum class DeliveryContent(val label: String, val icon: Int) {
    All("All", R.drawable.ic_view_grid_outline),
    Parcel("Parcel", R.drawable.ic_nav_deliveries),
    Document("Doc", R.drawable.ic_file_document_outline),
    Food("Food", R.drawable.ic_silverware_fork_knife),
}

private fun DeliveryContent.kind(): String? = when (this) {
    DeliveryContent.All -> null
    DeliveryContent.Parcel -> "Parcel"
    DeliveryContent.Document -> "Document"
    DeliveryContent.Food -> "Food"
}

@Composable
fun DeliveriesScreen(
    @Suppress("UNUSED_PARAMETER") onAccepted: (String) -> Unit,
    onOpenDelivery: (String) -> Unit,
    onOpenCompleted: (String) -> Unit,
    boardTab: DeliveryBoardTab = defaultDeliveryBoardTab(),
    model: HomeViewModel = hiltViewModel(),
) {
    val ui by model.ui.collectAsStateWithLifecycle()
    var tab by remember(boardTab) { mutableStateOf(boardTab) }
    var content by remember { mutableStateOf(DeliveryContent.All) }
    var sort by remember { mutableStateOf(DeliveryListSort.Newest) }
    var sortOpen by remember { mutableStateOf(false) }
    var filterOpen by remember { mutableStateOf(false) }
    val availability = ui.onboarding?.availability
    val sheetShape = RoundedCornerShape(topStart = RidersRadius.xl, topEnd = RidersRadius.xl)
    Box(
        Modifier
            .fillMaxSize()
            .background(RidersColors.canvas),
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        0f to RidersColors.mintStart.copy(alpha = 0.72f),
                        0.62f to RidersColors.mintMid.copy(alpha = 0.35f),
                        1f to RidersColors.mintEnd.copy(alpha = 0.55f),
                    ),
                ),
        )
        Column(
            Modifier
                .fillMaxSize()
                .padding(top = RidersSpacing.md)
                .clip(sheetShape)
                .background(RidersColors.background),
        ) {
        val tabs = deliveryBoardTabs()
        val selected = if (tab in tabs) tab else defaultDeliveryBoardTab()
        val contentKind = content.kind()
        val historyModel = if (selected == DeliveryBoardTab.Completed) hiltViewModel<CompletedDeliveriesViewModel>() else null
        val historyStatus = if (historyModel != null) historyModel.ui.collectAsStateWithLifecycle().value.historyStatus else HistoryStatus.All
        Column(
            Modifier.padding(horizontal = RidersSpacing.lg, vertical = RidersSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(RidersSpacing.md),
        ) {
            if (tabs.size > 1) {
                DeliveryTabs(
                    tabs = tabs,
                    selected = selected,
                    onSelect = { tab = it },
                )
            }
            DeliveryToolbar(
                filterLabel = if (historyModel != null) historyStatus.label else content.label,
                sort = sort,
                onFilter = {
                    sortOpen = false
                    filterOpen = true
                },
                onSort = {
                    filterOpen = false
                    sortOpen = true
                },
            )
        }
        if (historyModel != null) {
            HistoryFilterSheet(
                visible = filterOpen,
                selected = historyStatus,
                onSelect = {
                    historyModel.selectHistory(it)
                    filterOpen = false
                },
                onDismiss = { filterOpen = false },
            )
        } else {
            DeliveryFilterSheet(
                visible = filterOpen,
                selected = content,
                onSelect = {
                    content = if (it == content || it == DeliveryContent.All) DeliveryContent.All else it
                    filterOpen = false
                },
                onDismiss = { filterOpen = false },
            )
        }
        DeliverySortSheet(
            visible = sortOpen,
            selected = sort,
            onSelect = {
                sort = it
                sortOpen = false
            },
            onDismiss = { sortOpen = false },
        )
        when (selected) {
            DeliveryBoardTab.Pending -> BidBoardScreen(
                contentKind = contentKind,
                sort = sort,
                availability = availability,
                receiving = ui.onboarding?.receiving,
                modifier = Modifier.weight(1f),
            )
            DeliveryBoardTab.Completed -> CompletedDeliveriesPane(
                onOpen = onOpenCompleted,
                sort = sort,
                modifier = Modifier.weight(1f),
                model = checkNotNull(historyModel),
            )
            DeliveryBoardTab.New,
            DeliveryBoardTab.Active -> AssignmentListPane(
                onOpen = onOpenDelivery,
                availability = availability,
                receiving = ui.onboarding?.receiving,
                contentKind = contentKind,
                sort = sort,
                modifier = Modifier.weight(1f),
            )
        }
        }
    }
}

@Composable
private fun DeliveryToolbar(
    filterLabel: String,
    sort: DeliveryListSort,
    onFilter: () -> Unit,
    onSort: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val selectedSort = sortChoices.first { it.sort == sort }
    Row(
        modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ToolbarMenu(
            label = filterLabel,
            leading = R.drawable.ic_filter,
            contentDescription = "Filter deliveries, $filterLabel",
            onClick = onFilter,
        )
        ToolbarMenu(
            label = selectedSort.shortLabel,
            leading = R.drawable.ic_sort,
            contentDescription = "Sort deliveries, ${selectedSort.label}",
            onClick = onSort,
        )
    }
}

@Composable
private fun ToolbarMenu(
    label: String,
    leading: Int,
    contentDescription: String,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(RidersRadius.pill)
    Row(
        Modifier
            .clip(shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = RidersSpacing.md, vertical = RidersSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.xs),
    ) {
        Image(
            painterResource(leading),
            contentDescription = contentDescription,
            modifier = Modifier.size(18.dp),
            colorFilter = ColorFilter.tint(RidersColors.text),
        )
        Text(label, style = RidersType.caption.copy(fontWeight = FontWeight.SemiBold), color = RidersColors.text)
        Image(
            painterResource(R.drawable.ic_chevron_down),
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            colorFilter = ColorFilter.tint(RidersColors.textSecondary),
        )
    }
}

@Composable
private fun DeliveryFilterSheet(
    visible: Boolean,
    selected: DeliveryContent,
    onSelect: (DeliveryContent) -> Unit,
    onDismiss: () -> Unit,
) {
    ChoiceSheet(visible = visible, title = "Filter", onDismiss = onDismiss) {
        DeliveryContent.entries.forEach { item ->
            val isSelected = item == selected
            SheetOption(
                label = if (item == DeliveryContent.Document) "Document" else item.label,
                icon = item.icon,
                selected = isSelected,
                onClick = { onSelect(item) },
            )
        }
    }
}

@Composable
private fun HistoryFilterSheet(
    visible: Boolean,
    selected: HistoryStatus,
    onSelect: (HistoryStatus) -> Unit,
    onDismiss: () -> Unit,
) {
    ChoiceSheet(visible = visible, title = "Filter", onDismiss = onDismiss) {
        HistoryStatus.entries.forEach { status ->
            SheetOption(
                label = status.label,
                icon = when (status) {
                    HistoryStatus.All -> R.drawable.ic_view_grid_outline
                    HistoryStatus.Delivered -> R.drawable.ic_check
                    HistoryStatus.Cancelled -> R.drawable.ic_close
                },
                selected = status == selected,
                onClick = { onSelect(status) },
            )
        }
    }
}

@Composable
private fun DeliverySortSheet(
    visible: Boolean,
    selected: DeliveryListSort,
    onSelect: (DeliveryListSort) -> Unit,
    onDismiss: () -> Unit,
) {
    ChoiceSheet(visible = visible, title = "Sort by", onDismiss = onDismiss) {
        sortChoices.forEach { choice ->
            SheetOption(
                label = choice.label,
                icon = choice.icon,
                selected = choice.sort == selected,
                onClick = { onSelect(choice.sort) },
            )
        }
    }
}

@Composable
private fun ChoiceSheet(
    visible: Boolean,
    title: String,
    onDismiss: () -> Unit,
    options: @Composable () -> Unit,
) {
    val sheetShape = RoundedCornerShape(topStart = RidersRadius.xl, topEnd = RidersRadius.xl)
    RidersBottomSheet(visible = visible, onDismiss = onDismiss, handle = false) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(sheetShape)
                .background(RidersColors.background)
                .padding(RidersSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
        ) {
            Text(title, style = RidersType.heading, color = RidersColors.text)
            options()
        }
    }
}

@Composable
private fun SheetOption(
    label: String,
    icon: Int,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(RidersRadius.md))
            .background(if (selected) RidersColors.surface else RidersColors.background)
            .clickable(role = Role.RadioButton, onClick = onClick)
            .semantics { this.selected = selected }
            .padding(vertical = RidersSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        Image(
            painterResource(icon),
            contentDescription = null,
            modifier = Modifier.size(20.dp),
            colorFilter = ColorFilter.tint(if (selected) RidersColors.primaryDark else RidersColors.textSecondary),
        )
        Text(
            label,
            style = RidersType.body.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
            color = if (selected) RidersColors.primaryDark else RidersColors.text,
            modifier = Modifier.weight(1f),
        )
        Box(
            Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(if (selected) RidersColors.primary else RidersColors.background)
                .border(1.dp, if (selected) RidersColors.primary else RidersColors.border, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (selected) {
                Image(
                    painterResource(R.drawable.ic_check),
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    colorFilter = ColorFilter.tint(RidersColors.textInverse),
                )
            }
        }
    }
}

@Composable
fun AvailableRequestsPage(
    onOpen: (OfferResponse) -> Unit,
    availability: String?,
    receiving: Boolean?,
    modifier: Modifier = Modifier,
    model: OfferViewModel,
) {
    var content by rememberSaveable { mutableStateOf(DeliveryContent.All) }
    var sort by rememberSaveable { mutableStateOf(DeliveryListSort.Newest) }
    var sortOpen by remember { mutableStateOf(false) }
    var filterOpen by remember { mutableStateOf(false) }
    Column(modifier.fillMaxSize().background(RidersColors.background)) {
        Column(
            Modifier.padding(horizontal = RidersSpacing.lg, vertical = RidersSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(RidersSpacing.md),
        ) {
            DeliveryToolbar(
                filterLabel = content.label,
                sort = sort,
                onFilter = {
                    sortOpen = false
                    filterOpen = true
                },
                onSort = {
                    filterOpen = false
                    sortOpen = true
                },
            )
        }
        DeliveryFilterSheet(
            visible = filterOpen,
            selected = content,
            onSelect = {
                content = if (it == content || it == DeliveryContent.All) DeliveryContent.All else it
                filterOpen = false
            },
            onDismiss = { filterOpen = false },
        )
        DeliverySortSheet(
            visible = sortOpen,
            selected = sort,
            onSelect = {
                sort = it
                sortOpen = false
            },
            onDismiss = { sortOpen = false },
        )
        OffersScreen(
            inShell = true,
            availability = availability,
            receiving = receiving,
            modifier = Modifier.weight(1f),
            contentKind = content.kind(),
            sort = sort,
            unbidOnly = true,
            browseOnOpen = onOpen,
            model = model,
        )
    }
}

private val sortChoices = listOf(
    SortChoice(DeliveryListSort.Oldest, "Date: oldest to newest", "Date", R.drawable.ic_sort_ascending),
    SortChoice(DeliveryListSort.Newest, "Date: newest to oldest", "Date", R.drawable.ic_sort_descending),
    SortChoice(DeliveryListSort.Shortest, "Distance: shortest to longest", "Distance", R.drawable.ic_sort_ascending),
    SortChoice(DeliveryListSort.Longest, "Distance: longest to shortest", "Distance", R.drawable.ic_sort_descending),
    SortChoice(DeliveryListSort.Lowest, "Price: lowest to highest", "Price", R.drawable.ic_sort_ascending),
    SortChoice(DeliveryListSort.Highest, "Price: highest to lowest", "Price", R.drawable.ic_sort_descending),
)

private data class SortChoice(val sort: DeliveryListSort, val label: String, val shortLabel: String, val icon: Int)

@Composable
private fun DeliveryTabs(
    tabs: List<DeliveryBoardTab>,
    selected: DeliveryBoardTab,
    onSelect: (DeliveryBoardTab) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(RidersRadius.pill))
            .background(RidersColors.surface)
            .padding(RidersSpacing.xs),
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.xs),
    ) {
        tabs.forEach { tab ->
            val isSelected = tab == selected
            Box(
                Modifier
                    .weight(1f)
                    .defaultMinSize(minHeight = 40.dp)
                    .clip(RoundedCornerShape(RidersRadius.pill))
                    .background(if (isSelected) RidersColors.background else Color.Transparent)
                    .clickable(role = Role.Button, onClick = { onSelect(tab) })
                    .semantics { this.selected = isSelected }
                    .padding(horizontal = RidersSpacing.xs, vertical = RidersSpacing.sm),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    deliveryBoardTabLabel(tab),
                    style = RidersType.caption.copy(fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium),
                    color = if (isSelected) RidersColors.primaryDark else RidersColors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
