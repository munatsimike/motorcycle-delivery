package com.riders.rider

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import com.riders.rider.feature.auth.data.AddressMatch
import com.riders.rider.feature.auth.presentation.AddressSearchState
import com.riders.rider.feature.auth.presentation.AddressSuggestionTapTarget
import com.riders.rider.feature.auth.presentation.addressSearchResumes
import com.riders.rider.feature.auth.presentation.addressSuggestionTapTarget
import com.riders.rider.feature.auth.presentation.reopenAddressSuggestions
import com.riders.rider.feature.auth.presentation.registrationRelocationKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AddressSearchTest {
    @Test
    fun ordinaryTextUpdatesDoNotReopenDismissedSuggestions() {
        assertTrue(addressSearchResumes(null, "12 Samora"))
        assertFalse(addressSearchResumes("12 Samora", "12 Samora"))
        assertFalse(addressSearchResumes("12 Samora", "  12 Samora  "))
        assertTrue(addressSearchResumes("12 Samora", "12 Samora Machel"))
        assertTrue(addressSearchResumes("12 Samora", ""))
    }

    @Test
    fun tappingOutsideTheAddressGroupDismissesButTappingASuggestionDoesNot() {
        val group = Rect(10f, 20f, 310f, 260f)
        val input = Rect(10f, 20f, 310f, 90f)
        assertEquals(AddressSuggestionTapTarget.Outside, addressSuggestionTapTarget(group, input, Offset(50f, 280f)))
        assertEquals(AddressSuggestionTapTarget.Outside, addressSuggestionTapTarget(group, input, Offset(5f, 80f)))
        assertEquals(AddressSuggestionTapTarget.Input, addressSuggestionTapTarget(group, input, Offset(50f, 50f)))
        assertEquals(AddressSuggestionTapTarget.Inside, addressSuggestionTapTarget(group, input, Offset(50f, 150f)))
        assertEquals(AddressSuggestionTapTarget.Inside, addressSuggestionTapTarget(null, null, Offset.Zero))
    }

    @Test
    fun explicitlyReopeningTheSameAddressRestoresCachedSuggestionsOnly() {
        val cached = AddressSearchState(
            query = "12 Samora",
            searched = true,
            suggestions = listOf(AddressMatch("12 Samora Machel Avenue", "place-id")),
        )
        assertEquals(cached, reopenAddressSuggestions("12 Samora", " 12 Samora ", cached))
        assertNull(reopenAddressSuggestions("12 Samora", "13 Samora", cached))
        assertNull(reopenAddressSuggestions(null, "12 Samora", cached))
        assertNull(reopenAddressSuggestions("12 Samora", "12 Samora", null))
        assertNull(reopenAddressSuggestions("12 Samora", "12 Samora", cached.copy(suggestions = emptyList())))
        assertNull(reopenAddressSuggestions("12", "12", cached.copy(query = "12")))
    }

    @Test
    fun addressRelocationWaitsForDifferentKeyboardHeightsToSettle() {
        listOf(160 to 104, 260 to 200, 320 to 300).forEach { (keyboard, group) ->
            assertNull(registrationRelocationKey(keyboard / 2, keyboard, group, allowClosedIme = false))
            assertEquals(keyboard to group, registrationRelocationKey(keyboard, keyboard, group, allowClosedIme = false))
            assertNull(registrationRelocationKey(keyboard / 2, 0, group, allowClosedIme = false))
            assertNull(registrationRelocationKey(0, 0, group, allowClosedIme = false))
        }
    }

    @Test
    fun addressRelocationRechecksWhenSuggestionsExpandTheFocusedGroup() {
        assertNull(registrationRelocationKey(240, 240, 0, allowClosedIme = false))
        assertEquals(0 to 96, registrationRelocationKey(0, 0, 96, allowClosedIme = true))
        assertEquals(240 to 96, registrationRelocationKey(240, 240, 96, allowClosedIme = false))
        assertEquals(240 to 200, registrationRelocationKey(240, 240, 200, allowClosedIme = false))
    }
}
