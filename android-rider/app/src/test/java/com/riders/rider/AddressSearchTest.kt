package com.riders.rider

import com.riders.rider.feature.auth.presentation.addressSearchResumes
import com.riders.rider.feature.auth.presentation.registrationRelocationKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AddressSearchTest {
    @Test
    fun suggestionsStayClosedUntilTheAddressTextChanges() {
        assertTrue(addressSearchResumes(null, "12 Samora"))
        assertFalse(addressSearchResumes("12 Samora", "12 Samora"))
        assertFalse(addressSearchResumes("12 Samora", "  12 Samora  "))
        assertTrue(addressSearchResumes("12 Samora", "12 Samora Machel"))
        assertTrue(addressSearchResumes("12 Samora", ""))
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
