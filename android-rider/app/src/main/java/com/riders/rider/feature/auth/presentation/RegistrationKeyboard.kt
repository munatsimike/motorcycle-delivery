package com.riders.rider.feature.auth.presentation

import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import kotlinx.coroutines.flow.collectLatest

internal fun registrationRelocationKey(
    imeBottom: Int,
    targetBottom: Int,
    contentHeight: Int,
    allowClosedIme: Boolean,
): Pair<Int, Int>? = (imeBottom to contentHeight).takeIf {
    imeBottom == targetBottom && contentHeight > 0 && (allowClosedIme || imeBottom > 0)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Modifier.revealFocusedContent(focused: Boolean): Modifier {
    val requester = remember { BringIntoViewRequester() }
    var contentHeight by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val ime = WindowInsets.ime
    val target = WindowInsets.imeAnimationTarget

    LaunchedEffect(focused, density, ime, target) {
        if (!focused) return@LaunchedEffect
        var requested = false

        // The scroll container already follows the focused input during IME resize.
        // Request the whole group after layout, including when async suggestions change its size.
        snapshotFlow {
            registrationRelocationKey(
                imeBottom = ime.getBottom(density),
                targetBottom = target.getBottom(density),
                contentHeight = contentHeight,
                allowClosedIme = !requested,
            )
        }.collectLatest { layout ->
            if (layout != null) {
                requested = true
                withFrameNanos { }
                requester.bringIntoView()
            }
        }
    }

    return bringIntoViewRequester(requester).onSizeChanged { contentHeight = it.height }
}
