package com.riders.rider.feature.auth.presentation

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import com.riders.rider.core.design.RidersColors
import com.riders.rider.core.design.RidersRadius
import com.riders.rider.core.design.RidersSpacing
import com.riders.rider.core.design.RidersTextField
import com.riders.rider.core.design.RidersType
import com.riders.rider.core.network.ApiResult
import com.riders.rider.core.network.text
import com.riders.rider.feature.auth.data.AddressMatch
import com.riders.rider.feature.auth.data.AuthRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.util.UUID

data class AddressSearchState(
    val suggestions: List<AddressMatch> = emptyList(),
    val searching: Boolean = false,
    val message: String? = null,
    val searched: Boolean = false,
    val query: String = "",
)

/** Ordinary text updates must not reopen a dismissed list for the same query. */
internal fun addressSearchResumes(heldQuery: String?, typed: String): Boolean {
    if (heldQuery == null) {
        return true
    }
    return typed.trim() != heldQuery
}

/** Only a deliberate tap/focus on the same address may restore cached suggestions. */
internal fun reopenAddressSuggestions(
    heldQuery: String?,
    typed: String,
    cached: AddressSearchState?,
): AddressSearchState? {
    val query = typed.trim()
    return cached?.takeIf {
        query.length >= 3 && heldQuery == query && it.query == query && it.suggestions.isNotEmpty()
    }
}

internal enum class AddressSuggestionTapTarget { Outside, Input, Inside }

internal fun addressSuggestionTapTarget(group: Rect?, input: Rect?, point: Offset): AddressSuggestionTapTarget =
    when {
        group == null -> AddressSuggestionTapTarget.Inside
        !group.contains(point) -> AddressSuggestionTapTarget.Outside
        input?.contains(point) == true -> AddressSuggestionTapTarget.Input
        else -> AddressSuggestionTapTarget.Inside
    }

/** Coordinates are read at the time of each tap, including after scrolling or IME resize. */
internal class AddressSuggestionTapScope {
    var host: LayoutCoordinates? = null
    var group: LayoutCoordinates? = null
    var input: LayoutCoordinates? = null

    fun target(position: Offset): AddressSuggestionTapTarget {
        val point = host?.takeIf { it.isAttached }?.localToRoot(position)
            ?: return AddressSuggestionTapTarget.Inside
        return addressSuggestionTapTarget(
            group?.takeIf { it.isAttached }?.boundsInRoot(),
            input?.takeIf { it.isAttached }?.boundsInRoot(),
            point,
        )
    }
}

/** Observe, never consume, taps on the form. Dismiss on release so buttons can receive the tap. */
@Composable
internal fun Modifier.addressSuggestionTaps(
    scope: AddressSuggestionTapScope,
    onDismiss: () -> Unit,
    onReopen: () -> Unit,
): Modifier {
    val dismiss by rememberUpdatedState(onDismiss)
    val reopen by rememberUpdatedState(onReopen)
    return onGloballyPositioned { scope.host = it }
        .pointerInput(scope) {
            val touchSlop = viewConfiguration.touchSlop
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                val target = scope.target(down.position)
                if (target == AddressSuggestionTapTarget.Inside) return@awaitEachGesture

                var isTap = true
                var pressed: Boolean
                do {
                    val event = awaitPointerEvent(PointerEventPass.Final)
                    val change = event.changes.firstOrNull { it.id == down.id }
                    if (change == null ||
                        (change.position - down.position).getDistance() > touchSlop ||
                        event.changes.any { it.id != down.id && it.pressed }
                    ) {
                        isTap = false
                    }
                    pressed = event.changes.any { it.pressed }
                } while (pressed)

                if (isTap) {
                    when (target) {
                        AddressSuggestionTapTarget.Outside -> dismiss()
                        AddressSuggestionTapTarget.Input -> reopen()
                        AddressSuggestionTapTarget.Inside -> Unit
                    }
                }
            }
        }
}

@HiltViewModel
class AddressSearchViewModel @Inject constructor(
    private val auth: AuthRepository,
) : ViewModel() {
    private val state = MutableStateFlow(AddressSearchState())
    val ui: StateFlow<AddressSearchState> = state.asStateFlow()
    private var sessionToken = UUID.randomUUID().toString()
    private var generation = 0
    private var searchJob: Job? = null
    private var heldQuery: String? = null
    private var cachedSuggestions: AddressSearchState? = null
    private var selecting = false

    fun onTyped(text: String) {
        val query = text.trim()
        if (!addressSearchResumes(heldQuery, text)) {
            return
        }
        heldQuery = null
        cachedSuggestions = null
        selecting = false
        val current = ++generation
        searchJob?.cancel()
        if (query.length < 3) {
            sessionToken = UUID.randomUUID().toString()
            state.value = AddressSearchState()
            return
        }
        searchJob = viewModelScope.launch {
            delay(500)
            if (current != generation) {
                return@launch
            }
            state.value = AddressSearchState(searching = true, query = query)
            val next = when (val result = auth.searchAddresses(query, sessionToken)) {
                is ApiResult.Ok -> AddressSearchState(suggestions = result.value, searched = true, query = query)
                is ApiResult.Err -> AddressSearchState(message = result.error.text(), query = query)
            }
            if (current == generation) {
                state.value = next
            }
        }
    }

    /** Hides the list and drops a response that is still on the way. The typed address stays. */
    fun dismiss(currentText: String) {
        // A tap on another control must not interrupt a suggestion already being resolved.
        if (selecting) return
        val query = currentText.trim()
        val current = state.value
        if (current.query == query && current.suggestions.isNotEmpty()) {
            cachedSuggestions = current
        } else if (cachedSuggestions?.query != query) {
            cachedSuggestions = null
        }
        heldQuery = query
        generation += 1
        searchJob?.cancel()
        state.value = AddressSearchState()
    }

    fun reopen(currentText: String) {
        val restored = reopenAddressSuggestions(heldQuery, currentText, cachedSuggestions) ?: return
        heldQuery = null
        state.value = restored
    }

    /** Leaves the editor. A late response must not open suggestions on the next visit. */
    fun abandon() {
        heldQuery = null
        cachedSuggestions = null
        selecting = false
        generation += 1
        searchJob?.cancel()
        state.value = AddressSearchState()
    }

    fun select(match: AddressMatch, onChosen: (String) -> Unit) {
        val current = ++generation
        searchJob?.cancel()
        cachedSuggestions = null
        heldQuery = null
        selecting = true
        state.value = AddressSearchState(searching = true)
        searchJob = viewModelScope.launch {
            val resolved = when (val result = auth.resolveAddress(match.placeId, sessionToken)) {
                is ApiResult.Ok -> result.value.ifBlank { match.label }
                is ApiResult.Err -> match.label
            }
            if (current != generation) {
                return@launch
            }
            sessionToken = UUID.randomUUID().toString()
            selecting = false
            heldQuery = resolved.trim()
            state.value = AddressSearchState()
            onChosen(resolved)
        }
    }
}

@Composable
internal fun RegistrationAddressField(
    value: String,
    onValueChange: (String) -> Unit,
    enabled: Boolean,
    placeholder: String? = null,
    imeAction: ImeAction = ImeAction.Next,
    model: AddressSearchViewModel = hiltViewModel(),
    registrationViewportHeight: Dp? = null,
    fieldSpacing: Dp = 0.dp,
    tapScope: AddressSuggestionTapScope? = null,
) {
    val ui by model.ui.collectAsStateWithLifecycle()
    val currentValue by rememberUpdatedState(value)
    DisposableEffect(model, tapScope) {
        onDispose {
            model.abandon()
            tapScope?.group = null
            tapScope?.input = null
        }
    }
    val visibleSuggestions = if (enabled && ui.query == value.trim()) ui.suggestions else emptyList()
    val onTyped: (String) -> Unit = { next ->
        onValueChange(next)
        if (enabled) model.onTyped(next)
    }
    val onSelect: (AddressMatch) -> Unit = { model.select(it, onValueChange) }
    var focused by remember { mutableStateOf(false) }
    val ime = WindowInsets.ime
    val density = LocalDensity.current
    val keyboardOpen by remember(ime, density) { derivedStateOf { ime.getBottom(density) > 0 } }
    val hasSuggestions = visibleSuggestions.isNotEmpty()
    val boundSuggestions = registrationViewportHeight != null && enabled && focused && keyboardOpen && hasSuggestions
    val reveal = if (registrationViewportHeight != null) {
        Modifier.revealFocusedContent(focused && enabled)
    } else {
        Modifier
    }
    Column(
        Modifier
            .onGloballyPositioned { tapScope?.group = it }
            .onFocusChanged { state ->
                val wasFocused = focused
                focused = state.hasFocus
                if (wasFocused && !focused) {
                    model.dismiss(currentValue)
                } else if (!wasFocused && focused && enabled) {
                    model.reopen(currentValue)
                }
            }
            .focusGroup()
            .then(reveal)
            .then(if (boundSuggestions && registrationViewportHeight != null) Modifier.heightIn(max = registrationViewportHeight) else Modifier),
        verticalArrangement = Arrangement.spacedBy(if (boundSuggestions) 0.dp else fieldSpacing),
    ) {
        AddressSearchInput(
            value, onTyped, enabled, placeholder, imeAction,
            modifier = Modifier.onGloballyPositioned { tapScope?.input = it },
            bringIntoViewOnFocus = registrationViewportHeight == null,
        )
        if (enabled) AddressSearchFeedback(ui, value)
        if (enabled) {
            AddressSuggestions(
                visibleSuggestions,
                onSelect,
                modifier = if (boundSuggestions) {
                    Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())
                } else {
                    Modifier
                },
            )
        }
        if (hasSuggestions) AddressAttribution()
    }
}

@Composable
private fun AddressSearchInput(
    value: String,
    onTyped: (String) -> Unit,
    enabled: Boolean,
    placeholder: String?,
    imeAction: ImeAction,
    modifier: Modifier = Modifier,
    bringIntoViewOnFocus: Boolean = true,
) {
    RidersTextField(
        label = "Address",
        value = value,
        onValueChange = onTyped,
        modifier = modifier,
        placeholder = placeholder,
        enabled = enabled,
        keyboardOptions = KeyboardOptions(
            capitalization = KeyboardCapitalization.Sentences,
            imeAction = imeAction,
        ),
        bringIntoViewOnFocus = bringIntoViewOnFocus,
    )
}

@Composable
private fun AddressSearchFeedback(ui: AddressSearchState, value: String) {
    if (ui.searching) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(
                modifier = Modifier.size(16.dp),
                strokeWidth = 2.dp,
                color = RidersColors.primary,
            )
            Spacer(Modifier.width(RidersSpacing.sm))
            Text("Searching addresses", style = RidersType.caption, color = RidersColors.textSecondary)
        }
        Spacer(Modifier.height(RidersSpacing.sm))
    }
    val message = ui.message
    if (message != null) {
        Text(message, style = RidersType.caption, color = RidersColors.textSecondary)
        Spacer(Modifier.height(RidersSpacing.sm))
    }
    if (ui.searched && !ui.searching && ui.query == value.trim() && ui.suggestions.isEmpty() && ui.message == null) {
        Text(
            "No matching addresses yet. You can keep what you typed and continue.",
            style = RidersType.caption,
            color = RidersColors.textSecondary,
        )
        Spacer(Modifier.height(RidersSpacing.sm))
    }
}

@Composable
private fun AddressSuggestions(
    suggestions: List<AddressMatch>,
    onSelect: (AddressMatch) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(RidersSpacing.sm)) {
        suggestions.forEach { suggestion ->
            Text(
                suggestion.label,
                style = RidersType.body,
                color = RidersColors.text,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(RidersColors.primaryLight, RoundedCornerShape(RidersRadius.md))
                    .clickable { onSelect(suggestion) }
                    .padding(horizontal = RidersSpacing.lg, vertical = RidersSpacing.sm),
            )
        }
    }
}

@Composable
private fun AddressAttribution() {
    Spacer(Modifier.height(RidersSpacing.xs))
    Text("Google Maps", style = RidersType.small, color = RidersColors.textSecondary)
    Spacer(Modifier.height(RidersSpacing.sm))
}
