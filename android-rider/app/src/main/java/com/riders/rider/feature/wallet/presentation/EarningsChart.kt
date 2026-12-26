package com.riders.rider.feature.wallet.presentation

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.riders.rider.core.design.RidersColors
import com.riders.rider.core.design.RidersType
import com.riders.rider.feature.wallet.domain.RiderEarningsPoint
import com.riders.rider.feature.wallet.domain.earningsChartAmountLabel
import com.riders.rider.feature.wallet.domain.earningsDaySelectable
import com.riders.rider.feature.wallet.domain.earningsDaySelected

@Composable
fun EarningsChart(
    points: List<RiderEarningsPoint>,
    scrollable: Boolean,
    grain: String,
    selectedDay: String?,
    onSelectDay: (RiderEarningsPoint) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (points.isEmpty()) {
        return
    }
    val scroll = rememberScrollState()
    val plotted = points.filter { it.plotted }
    val maxNet = plotted.maxOfOrNull { it.net.toDoubleOrNull() ?: 0.0 }?.coerceAtLeast(0.01) ?: 0.01
    val selecting = selectedDay != null
    val chartHeight = 90.dp
    val labelSpace = 20.dp
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val minPoint = 44.dp
        val chartWidth = if (scrollable) maxOf(maxWidth, minPoint * points.size) else maxWidth
        LaunchedEffect(scrollable, points.size, scroll.maxValue) {
            if (scrollable && scroll.maxValue > 0) {
                scroll.scrollTo(scroll.maxValue)
            }
        }
        Column(
            modifier
                .fillMaxWidth()
                .then(if (scrollable) Modifier.horizontalScroll(scroll) else Modifier),
        ) {
            Box(
                Modifier
                    .width(chartWidth)
                    .height(labelSpace + chartHeight),
            ) {
                Canvas(Modifier.fillMaxSize()) {
                    val plottedIndexes = points.mapIndexedNotNull { index, point -> index.takeIf { point.plotted } }
                    if (plottedIndexes.isEmpty()) {
                        return@Canvas
                    }
                    val top = labelSpace.toPx() + 18.dp.toPx()
                    val bottom = size.height - 6.dp.toPx()
                    fun xFor(index: Int): Float = pointCenterX(index, points.size, size.width)
                    fun yFor(net: String): Float {
                        val value = (net.toDoubleOrNull() ?: 0.0).coerceAtLeast(0.0)
                        val ratio = (value / maxNet).toFloat()
                        return bottom - (bottom - top) * ratio
                    }
                    val lineAlpha = if (selecting) 0.28f else 1f
                    val line = Path()
                    val fill = Path()
                    plottedIndexes.forEachIndexed { order, index ->
                        val x = xFor(index)
                        val y = yFor(points[index].net)
                        if (order == 0) {
                            line.moveTo(x, y)
                            fill.moveTo(x, bottom)
                            fill.lineTo(x, y)
                        } else {
                            line.lineTo(x, y)
                            fill.lineTo(x, y)
                        }
                    }
                    val lastX = xFor(plottedIndexes.last())
                    fill.lineTo(lastX, bottom)
                    fill.close()
                    drawPath(
                        path = fill,
                        brush = Brush.verticalGradient(
                            colors = listOf(
                                RidersColors.primary.copy(alpha = 0.20f * lineAlpha),
                                Color.Transparent,
                            ),
                            startY = top,
                            endY = bottom,
                        ),
                    )
                    drawPath(
                        path = line,
                        color = RidersColors.primary.copy(alpha = lineAlpha),
                        style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
                    )
                    plottedIndexes.forEach { index ->
                        val selected = earningsDaySelected(points[index], selectedDay)
                        val pointAlpha = if (selecting && !selected) 0.28f else 1f
                        drawCircle(
                            color = RidersColors.primary.copy(alpha = pointAlpha),
                            radius = if (selected) 4.dp.toPx() else 3.dp.toPx(),
                            center = Offset(xFor(index), yFor(points[index].net)),
                        )
                    }
                }
                Row(Modifier.fillMaxSize()) {
                    points.forEach { point ->
                        val selected = earningsDaySelected(point, selectedDay)
                        val selectable = earningsDaySelectable(point, grain)
                        val showAmount = point.plotted && (!selecting || selected)
                        val value = (point.net.toDoubleOrNull() ?: 0.0).coerceAtLeast(0.0)
                        val ratio = (value / maxNet).toFloat().coerceIn(0f, 1f)
                        val usable = chartHeight - 24.dp
                        val pointLift = 6.dp + usable * ratio
                        Box(
                            Modifier
                                .weight(1f)
                                .fillMaxHeight()
                                .then(
                                    if (selectable) {
                                        Modifier.clickable(role = Role.Button) { onSelectDay(point) }
                                    } else {
                                        Modifier
                                    },
                                ),
                        ) {
                            if (showAmount) {
                                Text(
                                    earningsChartAmountLabel(point.net),
                                    modifier = Modifier
                                        .align(Alignment.BottomCenter)
                                        .padding(bottom = pointLift + 4.dp)
                                        .fillMaxWidth(),
                                    style = RidersType.small,
                                    color = Color.Black,
                                    textAlign = TextAlign.Center,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }
            Row(Modifier.width(chartWidth)) {
                points.forEach { point ->
                    val selected = earningsDaySelected(point, selectedDay)
                    val selectable = earningsDaySelectable(point, grain)
                    Text(
                        point.label,
                        modifier = Modifier
                            .weight(1f)
                            .then(
                                if (selectable) {
                                    Modifier.clickable(role = Role.Button) { onSelectDay(point) }
                                } else {
                                    Modifier
                                },
                            ),
                        style = RidersType.small,
                        color = if (selected) RidersColors.primary else RidersColors.textSecondary,
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

private fun pointCenterX(index: Int, count: Int, width: Float): Float {
    if (count <= 0) return 0f
    return width * (index + 0.5f) / count
}
