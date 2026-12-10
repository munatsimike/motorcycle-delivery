package com.riders.rider.core.design

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import com.riders.rider.core.refresh.acceptManualPull
import com.riders.rider.core.refresh.showPullSpinner
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.riders.rider.R

enum class RidersButtonTone {
    Primary,
    Danger,
}

enum class RidersAvailability {
    Offline,
    Available,
    Busy,
}

@Composable
fun RidersBrandLogo(modifier: Modifier = Modifier) {
    Row(
        modifier = modifier.semantics { contentDescription = "Riders Delivery" },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Image(
            painter = painterResource(R.drawable.riders_brand_r),
            contentDescription = null,
            modifier = Modifier.size(width = 60.dp, height = 48.dp),
            contentScale = ContentScale.Fit,
        )
        Column {
            Text(
                "iders",
                color = RidersColors.text,
                fontSize = 36.sp,
                fontWeight = FontWeight.ExtraBold,
                lineHeight = 40.sp,
            )
            Text(
                "DELIVERY",
                color = RidersColors.textSecondary,
                fontSize = 12.sp,
                fontWeight = FontWeight.Normal,
                letterSpacing = 4.sp,
                lineHeight = 16.sp,
            )
        }
    }
}

@Composable
fun RidersBrandMark(modifier: Modifier = Modifier) {
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        Image(
            painter = painterResource(R.drawable.rider_cutout),
            contentDescription = null,
            modifier = Modifier.size(width = 116.dp, height = 87.dp),
            contentScale = ContentScale.Fit,
        )
        RidersBrandLogo()
    }
}

@Composable
fun ZimbabweFlag(modifier: Modifier = Modifier) {
    Image(
        painter = painterResource(R.drawable.zimbabwe_flag),
        contentDescription = "Zimbabwe",
        modifier = modifier
            .width(28.dp)
            .height(22.dp)
            .clip(RoundedCornerShape(2.dp)),
        contentScale = ContentScale.Crop,
    )
}

@Composable
fun PhoneWithFlag(
    phone: String,
    style: TextStyle,
    color: Color,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
    ) {
        if (phone.trimStart().startsWith("+263")) {
            ZimbabweFlag()
        }
        Text(phone, style = style, color = color)
    }
}

@Composable
fun RidersPrimaryButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    loadingLabel: String? = null,
    icon: Int? = null,
    compact: Boolean = false,
) {
    val inactive = !enabled || loading
    Box(
        modifier = modifier
            .defaultMinSize(minHeight = if (compact) 44.dp else 56.dp)
            .alpha(if (inactive) 0.6f else 1f)
            .clip(RoundedCornerShape(RidersRadius.pill))
            .background(RidersColors.primary)
            .clickable(enabled = !inactive, role = Role.Button, onClick = onClick)
            .padding(
                horizontal = RidersSpacing.lg,
                vertical = if (compact) RidersSpacing.xs else RidersSpacing.md,
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (loading) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
            ) {
                CircularProgressIndicator(
                    modifier = Modifier.size(22.dp),
                    color = RidersColors.textInverse,
                    strokeWidth = 2.dp,
                )
                if (loadingLabel != null) {
                    Text(loadingLabel, style = RidersType.bodyStrong, color = RidersColors.textInverse)
                }
            }
        } else {
            ButtonLabel(label, RidersColors.textInverse, icon)
        }
    }
}

@Composable
fun RidersSecondaryButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    tone: RidersButtonTone = RidersButtonTone.Primary,
    @Suppress("UNUSED_PARAMETER") soft: Boolean = true,
    bordered: Boolean = false,
    compact: Boolean = false,
    containerColor: Color = RidersColors.surface,
    contentColor: Color? = null,
    icon: Int? = null,
    loadingLabel: String? = null,
    regular: Boolean = false,
) {
    val inactive = !enabled || loading
    val accent = contentColor ?: if (tone == RidersButtonTone.Danger) RidersColors.destructive else RidersColors.primary
    val fill = containerColor
    Box(
        modifier = modifier
            .defaultMinSize(minHeight = if (compact) 44.dp else 56.dp)
            .alpha(if (inactive) 0.6f else 1f)
            .clip(RoundedCornerShape(RidersRadius.pill))
            .background(fill)
            .then(
                if (bordered) {
                    Modifier.border(1.dp, accent, RoundedCornerShape(RidersRadius.pill))
                } else {
                    Modifier
                },
            )
            .clickable(enabled = !inactive, role = Role.Button, onClick = onClick)
            .padding(
                horizontal = RidersSpacing.lg,
                vertical = if (compact) RidersSpacing.xs else RidersSpacing.md,
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (loading) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
            ) {
                CircularProgressIndicator(modifier = Modifier.size(22.dp), color = accent, strokeWidth = 2.dp)
                if (loadingLabel != null) {
                    Text(
                        loadingLabel,
                        style = if (regular) RidersType.body else RidersType.bodyStrong,
                        color = accent,
                    )
                }
            }
        } else {
            ButtonLabel(label, accent, icon, regular)
        }
    }
}

@Composable
fun RidersInlineAction(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    loadingLabel: String? = null,
    color: Color = RidersColors.primary,
    style: TextStyle = RidersType.body.copy(fontWeight = FontWeight.Medium),
    textAlign: TextAlign = TextAlign.Center,
) {
    Row(
        modifier
            .heightIn(min = 22.dp)
            .alpha(if (loading) 0.6f else 1f)
            .clickable(enabled = enabled && !loading, role = Role.Button, onClick = onClick),
        horizontalArrangement = if (textAlign == TextAlign.End) Arrangement.End else Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (loading) {
            CircularProgressIndicator(
                modifier = Modifier.size(22.dp),
                color = color,
                strokeWidth = 2.dp,
            )
            Spacer(Modifier.width(RidersSpacing.sm))
        }
        Text(
            if (loading && loadingLabel != null) loadingLabel else label,
            style = style,
            color = color,
            textAlign = textAlign,
        )
    }
}

@Composable
private fun ButtonLabel(label: String, color: Color, icon: Int?, regular: Boolean = false) {
    val style = if (regular) RidersType.body else RidersType.bodyStrong
    if (icon == null) {
        Text(label, style = style, color = color, textAlign = TextAlign.Center)
        return
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
    ) {
        Icon(
            painter = painterResource(icon),
            contentDescription = null,
            modifier = Modifier.size(22.dp),
            tint = color,
        )
        Text(label, style = style, color = color, textAlign = TextAlign.Center)
    }
}

@Composable
fun RidersCard(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    prominent: Boolean = false,
    emphasizePress: Boolean = false,
    containerColor: Color = RidersColors.background,
    borderColor: Color = RidersColors.border,
    bordered: Boolean = true,
    bottomPadding: androidx.compose.ui.unit.Dp = RidersSpacing.lg,
    elevation: Dp = 4.dp,
    shadowColor: Color = RidersColors.shadow,
    topPadding: Dp = RidersSpacing.lg,
    itemSpacing: Dp = RidersSpacing.sm,
    content: @Composable () -> Unit,
) {
    val shape = RoundedCornerShape(if (prominent) RidersRadius.xl else RidersRadius.lg)
    val motion = rememberRidersMotion()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (emphasizePress) offerPressScale(pressed, motion.enabled) else 1f,
        animationSpec = tween(motion.duration(RidersMotion.PRESS_MS)),
        label = "card-press",
    )
    val clickable = if (onClick == null) {
        Modifier
    } else {
        Modifier.clickable(
            interactionSource = interaction,
            indication = LocalIndication.current,
            role = Role.Button,
            onClick = onClick,
        )
    }
    Column(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .shadow(elevation = elevation, shape = shape, ambientColor = shadowColor, spotColor = shadowColor)
            .clip(shape)
            .background(containerColor)
            .then(if (bordered) Modifier.border(1.dp, borderColor, shape) else Modifier)
            .then(clickable)
            .padding(start = RidersSpacing.lg, end = RidersSpacing.lg, top = topPadding, bottom = bottomPadding),
        verticalArrangement = Arrangement.spacedBy(itemSpacing),
    ) {
        content()
    }
}

@Composable
fun RidersStatusIndicator(
    availability: RidersAvailability,
    modifier: Modifier = Modifier,
) {
    val (label, color, fill) = when (availability) {
        RidersAvailability.Available, RidersAvailability.Busy -> Triple("Online", RidersColors.primaryDark, RidersColors.primaryLight)
        RidersAvailability.Offline -> Triple("Offline", RidersColors.textSecondary, RidersColors.surface)
    }
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(RidersRadius.pill))
            .background(fill)
            .border(1.dp, RidersColors.border, RoundedCornerShape(RidersRadius.pill))
            .padding(horizontal = RidersSpacing.md, vertical = RidersSpacing.xs)
            .semantics { contentDescription = "Availability $label" },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(10.dp)
                .clip(CircleShape)
                .background(if (availability == RidersAvailability.Offline) RidersColors.textSecondary else RidersColors.primary),
        )
        Spacer(Modifier.width(RidersSpacing.sm))
        Text(label, style = RidersType.captionStrong, color = color)
    }
}

@Composable
fun RidersLoadingState(
    message: String,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = RidersSpacing.xl)
            .semantics { contentDescription = message },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        CircularProgressIndicator(modifier = Modifier.size(36.dp), color = RidersColors.primary, strokeWidth = 3.dp)
        Text(message, style = RidersType.caption, color = RidersColors.textSecondary, textAlign = TextAlign.Center)
    }
}

@Composable
fun RidersCenteredContent(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    BoxWithConstraints(modifier) {
        val viewport = maxHeight
        Box(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState()),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = viewport),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                content()
            }
        }
    }
}

@Composable
fun RidersPullRefresh(
    refreshing: Boolean,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val state = rememberPullToRefreshState()
    var fingerDown by remember { mutableStateOf(false) }
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = {
            if (acceptManualPull(fingerDown)) onRefresh()
        },
        modifier = modifier.pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) {
                    val first = awaitPointerEvent(PointerEventPass.Initial)
                    if (first.changes.any { it.pressed }) fingerDown = true
                    val settled = awaitPointerEvent(PointerEventPass.Final)
                    if (settled.changes.none { it.pressed }) fingerDown = false
                }
            }
        },
        state = state,
        indicator = {
            if (showPullSpinner(refreshing, fingerDown && state.distanceFraction > 0f)) {
                PullToRefreshDefaults.Indicator(
                    state = state,
                    isRefreshing = refreshing,
                    modifier = Modifier.align(Alignment.TopCenter),
                    color = RidersColors.primary,
                    containerColor = RidersColors.background,
                )
            }
        },
    ) {
        content()
    }
}

@Composable
fun RidersParcelEmptyState(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
) {
    RidersEmptyState(
        title = title,
        body = body,
        modifier = modifier,
        image = R.drawable.parcel_box,
    )
}

@Composable
fun RidersEmptyState(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
    image: Int? = null,
    imageSize: Dp = 40.dp,
    compactTop: Boolean = false,
    showSurface: Boolean = true,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .then(
                if (showSurface) {
                    Modifier
                        .clip(RoundedCornerShape(RidersRadius.lg))
                        .background(RidersColors.background)
                } else {
                    Modifier
                },
            )
            .padding(
                start = RidersSpacing.xl,
                top = if (compactTop) RidersSpacing.md else RidersSpacing.xl,
                end = RidersSpacing.xl,
                bottom = RidersSpacing.xl,
            ),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(RidersSpacing.sm),
    ) {
        if (image != null) {
            Image(
                painter = painterResource(image),
                contentDescription = null,
                modifier = Modifier.size(imageSize),
                contentScale = ContentScale.Fit,
            )
        }
        Text(title, style = RidersType.heading, color = RidersColors.text, textAlign = TextAlign.Center)
        Text(body, style = RidersType.body, color = RidersColors.textSecondary, textAlign = TextAlign.Center)
    }
}

fun isConnectionFailure(message: String?): Boolean {
    if (message.isNullOrBlank()) {
        return false
    }
    val text = message.lowercase()
    return "network request failed" in text || "timed out" in text || "check your connection" in text
}

@Suppress("UNUSED_PARAMETER")
@Composable
fun RidersNetworkNotice(
    onRetry: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    ReportNetworkNotice(active = true)
}

@Composable
fun RidersFailureNotice(
    message: String,
    modifier: Modifier = Modifier,
    title: String? = null,
    onRetry: (() -> Unit)? = null,
) {
    val availability = rememberNetworkStatus(transportFailure = isConnectionFailure(message), backendFailure = false)
    when {
        showNetworkUnavailableWarning(availability, isConnectionFailure(message)) -> {
            RidersNetworkNotice(onRetry = onRetry, modifier = modifier)
        }
        isConnectionFailure(message) && availability == NetworkAvailability.BackendUnavailable -> {
            RidersErrorState(message = message, title = title, modifier = modifier, onRetry = onRetry)
        }
        isConnectionFailure(message) -> Unit
        else -> RidersErrorState(message = message, title = title, modifier = modifier, onRetry = onRetry)
    }
}

@Composable
fun RidersErrorState(
    message: String,
    modifier: Modifier = Modifier,
    title: String? = null,
    retryLabel: String? = null,
    onRetry: (() -> Unit)? = null,
) {
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(RidersSpacing.md),
    ) {
        if (title != null) {
            Text(title, style = RidersType.captionStrong, color = RidersColors.textSecondary, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
        }
        Text(message, style = RidersType.caption, color = RidersColors.error, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
        if (retryLabel != null && onRetry != null) {
            RidersSecondaryButton(
                label = retryLabel,
                onClick = onRetry,
                bordered = false,
                containerColor = RidersColors.background,
                icon = R.drawable.ic_refresh,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

fun Modifier.ridersFocusRing(focused: Boolean, color: Color = RidersColors.focusRing): Modifier {
    if (!focused) {
        return this
    }
    return this.drawBehind {
        val spread = 4.dp.toPx()
        drawRoundRect(
            color = color,
            topLeft = Offset(-spread, -spread),
            size = Size(size.width + spread * 2, size.height + spread * 2),
            cornerRadius = CornerRadius(RidersRadius.md.toPx() + spread, RidersRadius.md.toPx() + spread),
        )
    }
}

@Composable
fun RidersTextField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    enabled: Boolean = true,
    error: String? = null,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    prefix: String? = null,
    compact: Boolean = false,
    bringIntoViewOnFocus: Boolean = true,
) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    val bringIntoView = remember { BringIntoViewRequester() }
    if (bringIntoViewOnFocus) {
        val imeBottom = WindowInsets.ime.getBottom(LocalDensity.current)
        LaunchedEffect(focused, enabled, imeBottom) {
            if (focused && enabled) {
                bringIntoView.bringIntoView()
            }
        }
    }
    val shape = RoundedCornerShape(RidersRadius.md)
    val borderColor = when {
        error != null -> RidersColors.error
        focused -> RidersColors.primary
        else -> RidersColors.border
    }
    val borderWidth = if (focused || error != null) 2.dp else 1.dp
    Column(modifier.bringIntoViewRequester(bringIntoView)) {
        Text(label, style = RidersType.captionStrong, color = RidersColors.text)
        Spacer(Modifier.height(if (compact) RidersSpacing.xs else RidersSpacing.md))
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = if (compact) 48.dp else 58.dp)
                .ridersFocusRing(
                    focused = error != null || (focused && enabled),
                    color = if (error != null) RidersColors.errorRing else RidersColors.focusRing,
                )
                .background(if (enabled) RidersColors.background else RidersColors.surface, shape)
                .border(borderWidth, borderColor, shape)
                .padding(horizontal = RidersSpacing.lg, vertical = if (compact) RidersSpacing.sm else RidersSpacing.lg),
            enabled = enabled,
            textStyle = ridersFieldTextStyle(if (enabled) RidersColors.text else RidersColors.textSecondary),
            keyboardOptions = keyboardOptions,
            visualTransformation = visualTransformation,
            singleLine = true,
            interactionSource = interaction,
            cursorBrush = SolidColor(RidersColors.primary),
            decorationBox = { inner ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (prefix != null) {
                        Text(
                            prefix,
                            modifier = Modifier.padding(end = RidersSpacing.xs),
                            style = ridersFieldTextStyle(RidersColors.textSecondary),
                        )
                    }
                    Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty() && placeholder != null) {
                            Text(placeholder, style = ridersFieldTextStyle(RidersColors.textSecondary))
                        }
                        inner()
                    }
                }
            },
        )
        if (error != null) {
            Spacer(Modifier.height(RidersSpacing.sm))
            Text(error, style = RidersType.caption, color = RidersColors.error)
        } else if (!compact) {
            Spacer(Modifier.height(RidersSpacing.md))
        }
    }
}

internal fun ridersFieldTextStyle(color: Color): TextStyle = TextStyle(
    color = color,
    fontSize = 17.sp,
    fontWeight = FontWeight.Normal,
    lineHeight = TextUnit.Unspecified,
    platformStyle = PlatformTextStyle(includeFontPadding = false),
)
